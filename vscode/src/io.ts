import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { normalize, ordered } from './core';

const bom = Buffer.from([0xef, 0xbb, 0xbf]);
export function decode(raw: Buffer, name: string) {
  const hasBom = raw.subarray(0, 3).equals(bom);
  const bytes = raw.subarray(hasBom ? 3 : 0);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes) || text.includes('\0'))
    throw Error(name + ' は UTF-8 テキストではありません。');
  if (/\r(?!\n)/.test(text) || (text.includes('\r') && /(?<!\r)\n/.test(text)))
    throw Error(name + ' の改行形式が混在、または非対応です。');
  return { name, raw, hasBom, crlf: text.includes('\r'), body: normalize(text) };
}
export type Source = ReturnType<typeof decode>;

function encode(source: Source, body: string) {
  const text = source.crlf ? body.replaceAll('\n', '\r\n') : body;
  const bytes = Buffer.from(text);
  if (
    bytes.toString() !== text ||
    body.includes('\r') ||
    body.includes('\0') ||
    (!source.hasBom && body.startsWith('\ufeff'))
  )
    throw Error(source.name + ' に保存できない文字があります。');
  return source.hasBom ? Buffer.concat([bom, bytes]) : bytes;
}

function readOrder(folder: string) {
  const file = path.join(folder, 'order.xml');
  if (!fs.existsSync(file)) return [];
  const xml = fs.readFileSync(file, 'utf8');
  if (/<!DOCTYPE/i.test(xml) || XMLValidator.validate(xml) !== true)
    throw Error('order.xml を確認してください。');
  const data = new XMLParser({
    parseTagValue: false,
    trimValues: false,
    isArray: (name) => name === 'string',
  }).parse(xml).ArrayOfString;
  if (data === '') return [];
  if (!Array.isArray(data?.string) || data.string.some((n: unknown) => typeof n !== 'string'))
    throw Error('order.xml が旧版の形式と異なります。');
  return data.string as string[];
}

export function load(input: string) {
  const resolved = fs.realpathSync.native(input);
  if (fs.lstatSync(input).isSymbolicLink()) throw Error('リンクは対象外です。');
  const anchor = fs.statSync(resolved).isDirectory() ? undefined : path.basename(resolved);
  const folder = anchor ? path.dirname(resolved) : resolved;
  const names = fs
    .readdirSync(folder, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name);
  const order = readOrder(folder);
  const list = ordered(names, order, anchor);
  if (!list.length || (anchor && !list.includes(anchor))) throw Error('対象の .txt がありません。');
  const issues: string[] = [];
  const sources: Source[] = [];
  for (const name of list) {
    if (/[\r\n]/.test(name)) throw Error('ファイル名に改行が含まれています。');
    try {
      sources.push(decode(fs.readFileSync(path.join(folder, name)), name));
    } catch (error) {
      issues.push(String(error));
    }
  }
  if (issues.length) throw Error(issues.join(' '));
  const keys = order.map((n) => n.toUpperCase());
  const existing = new Set(names.map((n) => n.toUpperCase()));
  const warning = keys.length !== new Set(keys).size || keys.some((k) => !existing.has(k));
  return { folder, sources, index: anchor ? list.indexOf(anchor) : 0, warning };
}

function check(file: string, expected: Buffer, dirty: (file: string) => boolean) {
  const stat = fs.lstatSync(file);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    fs.realpathSync.native(file) !== file ||
    dirty(file) ||
    !fs.readFileSync(file).equals(expected)
  )
    throw Error(
      path.basename(file) + ' が外部で変更、リンク、または編集中です。退避してから開き直してください。',
    );
  fs.accessSync(file, fs.constants.W_OK);
  if (!(stat.mode & 0o222)) throw Error(file + ' は読み取り専用です。');
  return stat.mode;
}

interface Item {
  name: string;
  before: string;
  after: string;
}
interface RecordData {
  folder: string;
  items: Item[];
}
function pending(root: string) {
  return fs.existsSync(root)
    ? fs
        .readdirSync(root)
        .filter((n) => /^[a-f0-9-]+\.json$/.test(n))
        .map((n) => path.join(root, n))
    : [];
}
export function records(root: string) {
  return pending(root).map((file) => {
    const data: RecordData = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (
      !path.isAbsolute(data.folder) ||
      data.items.some(
        (i) => path.basename(i.name) !== i.name || !/\.txt$/i.test(i.name) || i.name.includes(':'),
      )
    )
      throw Error('復旧記録を確認してください。');
    return { folder: data.folder, items: data.items, file };
  });
}

function stage(file: string, bytes: Buffer, mode: number) {
  fs.writeFileSync(file, bytes, { flag: 'wx', mode, flush: true });
}

export function save(
  root: string,
  folder: string,
  sources: Source[],
  bodies: string[],
  dirty: (file: string) => boolean,
  replace = fs.renameSync,
) {
  if (sources.length !== bodies.length) throw Error('章数が一致しません。');
  const id = randomUUID();
  const jobs = sources.flatMap((source, i) => {
    if (source.body === bodies[i]) return [];
    const file = path.join(folder, source.name);
    const mode = check(file, source.raw, dirty);
    const bytes = encode(source, bodies[i]);
    return [{ source, file, mode, bytes }];
  });
  if (!jobs.length) return;
  if (records(root).some((r) => r.folder === folder))
    throw Error('「ConEditor: 中断した保存を確認」を実行してください。');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const journal = path.join(root, id + '.json');
  const staged = jobs.map((j, i) => ({
    ...j,
    temp: path.join(folder, '.conedit-' + id + '-' + i + '.tmp'),
  }));
  const items = jobs.map(({ source, bytes }) => ({
    name: source.name,
    before: source.raw.toString('base64'),
    after: bytes.toString('base64'),
  }));
  let done = 0;
  try {
    stage(journal + '.tmp', Buffer.from(JSON.stringify({ folder, items })), 0o600);
    fs.renameSync(journal + '.tmp', journal);
    for (const j of staged) stage(j.temp, j.bytes, j.mode);
    for (const j of staged) {
      check(j.file, j.source.raw, dirty);
      replace(j.temp, j.file);
      done++;
    }
    fs.unlinkSync(journal);
    for (const j of jobs) Object.assign(j.source, decode(j.bytes, j.source.name));
  } catch (error) {
    if (done)
      throw Error(
        done +
          '/' +
          jobs.length +
          ' 件反映済み。「ConEditor: 中断した保存を確認」を実行してください。 ' +
          error,
      );
    fs.rmSync(journal, { force: true });
    throw error;
  } finally {
    for (const j of staged) fs.rmSync(j.temp, { force: true });
    fs.rmSync(journal + '.tmp', { force: true });
  }
}

export function inspect(record: ReturnType<typeof records>[number]) {
  return record.items.map((item) => {
    const file = path.join(record.folder, item.name);
    const before = Buffer.from(item.before, 'base64'),
      after = Buffer.from(item.after, 'base64');
    let state = '競合';
    try {
      const raw = fs.readFileSync(file);
      if (raw.equals(before)) state = '未反映';
      else if (raw.equals(after)) state = '反映済み';
    } catch {
      /* missing or inaccessible */
    }
    return { file, before, after, state };
  });
}

export function discard(record: ReturnType<typeof records>[number]) {
  const id = path.basename(record.file, '.json');
  record.items.forEach((item, i) => {
    const temp = path.join(record.folder, '.conedit-' + id + '-' + i + '.tmp');
    if (fs.existsSync(temp) && fs.readFileSync(temp).equals(Buffer.from(item.after, 'base64')))
      fs.unlinkSync(temp);
  });
  fs.unlinkSync(record.file);
}

export function recover(record: ReturnType<typeof records>[number], dirty: (file: string) => boolean) {
  const jobs = inspect(record);
  if (jobs.some((j) => j.state === '競合')) throw Error('外部変更があるため自動復元できません。');
  for (const j of jobs) {
    if (j.state !== '反映済み') continue;
    const temp = path.join(record.folder, '.conedit-' + randomUUID() + '.tmp');
    try {
      const mode = check(j.file, j.after, dirty);
      stage(temp, j.before, mode);
      check(j.file, j.after, dirty);
      fs.renameSync(temp, j.file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }
  discard(record);
}
