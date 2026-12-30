import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { ordered, SortOrder } from './core';
import { decode, encode, Encoding, Source } from './encoding';
export { decode, Source } from './encoding';
export type OrderFormat = 'xml' | 'json';
export type OrderPreference = OrderFormat | 'auto';
export function orderFormat(folder: string, preference: OrderPreference = 'auto'): OrderFormat {
  const first = preference === 'xml' ? 'xml' : 'json';
  const other = first === 'xml' ? 'json' : 'xml';
  for (const format of [first, other] as const) {
    if (fs.lstatSync(path.join(folder, 'order.' + format), { throwIfNoEntry: false })) return format;
  }
  return preference === 'json' ? 'json' : 'xml';
}

export function orderSnapshot(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1)
    throw Error(path.basename(file) + ' は通常のファイルではありません。');
  return fs.readFileSync(file);
}

export function validOrderEntry(n: unknown): n is string {
  return (
    typeof n === 'string' &&
    n.length > 0 &&
    n !== '.' &&
    n !== '..' &&
    !/[\\/\u0000-\u001f\uD800-\uDFFF\uFFFE\uFFFF]/u.test(n)
  );
}

export function readOrder(folder: string, format: OrderFormat = orderFormat(folder)) {
  const raw = orderSnapshot(path.join(folder, 'order.' + format));
  if (!raw) return [];
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  if (format === 'json') {
    let names: unknown;
    try {
      names = JSON.parse(text);
    } catch {
      throw Error('order.json の構文を確認してください。');
    }
    if (!Array.isArray(names) || !names.every(validOrderEntry))
      throw Error('order.json はファイル名の文字列を並べた配列にしてください。');
    return names as string[];
  }
  const xml = text;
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

export function load(
  input: string,
  hint?: (
    folder: string,
    name: string,
    raw: Buffer,
  ) => Encoding | Pick<Source, 'encoding' | 'crlf'> | undefined,
  preference: OrderPreference = 'auto',
  cache?: ReadonlyMap<string, Source>,
  sortOrder?: SortOrder,
) {
  const resolved = fs.realpathSync.native(input);
  if (fs.lstatSync(input).isSymbolicLink()) throw Error('リンクは対象外です。');
  const anchor = fs.statSync(resolved).isDirectory() ? undefined : path.basename(resolved);
  const folder = anchor ? path.dirname(resolved) : resolved;
  const names = fs
    .readdirSync(folder, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name);
  const format = orderFormat(folder, preference);
  const order = readOrder(folder, format);
  const list = ordered(names, order, anchor, sortOrder);
  if (!list.length || (anchor && !list.includes(anchor))) throw Error('対象のテキストファイルがありません。');
  const issues: string[] = [];
  const sources: Source[] = [];
  for (const name of list) {
    if (/[\r\n]/.test(name)) throw Error('ファイル名に改行が含まれています。');
    try {
      const raw = fs.readFileSync(path.join(folder, name));
      const cached = cache?.get(name);
      if (cached?.raw.equals(raw)) sources.push(cached);
      else {
        const formatHint = hint?.(folder, name, raw);
        sources.push(
          typeof formatHint === 'object'
            ? decode(raw, name, formatHint.encoding, formatHint.crlf)
            : decode(raw, name, formatHint),
        );
      }
    } catch (error) {
      issues.push(String(error));
    }
  }
  if (issues.length) throw Error(issues.join(' '));
  const keys = order.map((n) => n.toUpperCase());
  const existing = new Set(names.map((n) => n.toUpperCase()));
  const warning = keys.length !== new Set(keys).size || keys.some((k) => !existing.has(k));
  return { folder, sources, format, index: anchor ? list.indexOf(anchor) : 0, warning };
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
  originalEncoding?: Encoding;
  savedEncoding?: Encoding;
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
        (i) => path.basename(i.name) !== i.name || !/\.(txt|md)$/i.test(i.name) || i.name.includes(':'),
      )
    )
      throw Error('復旧記録を確認してください。');
    return { folder: data.folder, items: data.items, file };
  });
}

function stage(file: string, bytes: Buffer, mode: number) {
  fs.writeFileSync(file, bytes, { flag: 'wx', mode, flush: true });
}

export function operationLock(root: string, folder: string) {
  return path.join(
    root,
    'chapters',
    createHash('sha256').update(folder.toLowerCase()).digest('hex') + '.pending',
  );
}
export function save(
  root: string,
  folder: string,
  sources: Source[],
  bodies: string[],
  dirty: (file: string) => boolean,
  replace = fs.renameSync,
  target?: Encoding,
) {
  if (sources.length !== bodies.length) throw Error('章数が一致しません。');
  const id = randomUUID();
  const jobs = sources.flatMap((source, i) => {
    if (source.body === bodies[i] && (!target || target === source.encoding)) return [];
    const file = path.join(folder, source.name);
    const mode = check(file, source.raw, dirty);
    const bytes = encode(source, bodies[i], target);
    return [{ source, file, mode, bytes }];
  });
  if (!jobs.length) return;
  if (fs.existsSync(operationLock(root, folder))) throw Error('中断した章操作を先に復元してください。');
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
    originalEncoding: source.encoding,
    savedEncoding: target ?? source.encoding,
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
    for (const j of jobs)
      Object.assign(j.source, decode(j.bytes, j.source.name, target ?? j.source.encoding, j.source.crlf));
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
    return {
      file,
      before,
      after,
      state,
      originalEncoding: item.originalEncoding,
      savedEncoding: item.savedEncoding,
    };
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
