import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ordered, series, SortOrder } from './core';
import { mergeOrder, orderBytes } from './chapters';
import { operationLock, orderFormat, orderSnapshot, readOrder, Source } from './io';

type Bytes = string | null;
interface Item {
  name: string;
  before: Bytes;
  after: Bytes;
}
export interface Operation {
  folder: string;
  id: string;
  pid: number;
  original?: string;
  target?: string;
  label: string;
  time: number;
  items: Item[];
}
type Busy = (file: string) => boolean;
const fold = (name: string) => name.toUpperCase();
const valid = (name: string) =>
  name === path.basename(name) &&
  !/[\\/:*?"<>|\x00-\x1f]/.test(name) &&
  !/^(con|prn|aux|nul|com\d|lpt\d)[ .]/i.test(name) &&
  name.length <= 255 &&
  /\.(txt|md)$/i.test(name);
export function numbered(pattern: string, count: number, ext: string) {
  const match = /^([^{}]*)\{(\d{1,12})\}([^{}0-9]*)$/u.exec(pattern);
  if (!match || path.extname(pattern).toLowerCase() !== ext.toLowerCase())
    throw Error('例：第{001}話' + ext + ' のように開始番号を指定してください。');
  return Array.from({ length: count }, (_, i) => {
    const name = match[1] + String(Number(match[2]) + i).padStart(match[2].length, '0') + match[3];
    if (!valid(name) || name !== name.trim()) throw Error('ファイル名を確認してください。');
    return name;
  });
}
function bytes(file: string): Bytes {
  return orderSnapshot(file)?.toString('base64') ?? null;
}
export function prepare(
  folder: string,
  sources: Source[],
  index: number,
  pattern: string | undefined,
  anchor: string | undefined,
  format: ReturnType<typeof orderFormat>,
  sort: SortOrder,
) {
  const old = sources.map((s) => s.name);
  if (!old[index] || (!pattern && old.length < 2)) throw Error('最後の1章は削除できません。');
  const names = pattern
    ? numbered(pattern, old.length, path.extname(old[0]))
    : old.filter((_, i) => i !== index);
  if (pattern && names.every((n, i) => n === old[i])) throw Error('変更するファイル名がありません。');
  const lookup = new Map(old.map((n, i) => [fold(n), i]));
  const existing = fs.readdirSync(folder);
  const extra = existing.filter((n) => !old.includes(n));
  const reserved = new Set(extra.map(fold));
  for (const name of names) {
    const found = lookup.get(fold(name));
    if (reserved.has(fold(name)) || (found !== undefined && old[found] !== name))
      throw Error(name + ' は同名ファイルと衝突します。');
  }
  const target = anchor
    ? !pattern && !series(anchor)
      ? names.find((n) => !series(n))
      : names[Math.min(index, names.length - 1)]
    : undefined;
  if (anchor && !target && /\.md$/i.test(anchor)) throw Error('削除後の Markdown の対象を特定できません。');
  if (pattern && anchor && ordered(extra, [], target).length)
    throw Error('変更先に別の連番ファイルがあります。');
  const before = new Map(sources.map((s) => [s.name, s.raw.toString('base64')]));
  const after = new Map(names.map((n, i) => [n, before.get(pattern ? old[i] : n)!]));
  const items: Item[] = [];
  for (const name of new Set([...names, ...old])) {
    const a = before.get(name) ?? null,
      b = after.get(name) ?? null;
    if (a !== b) items.push({ name, before: a, after: b });
  }
  for (const f of ['json', 'xml'] as const) {
    const name = 'order.' + f;
    const raw = bytes(path.join(folder, name));
    if (raw === null && f !== format) continue;
    const order = readOrder(folder, f);
    const selected = new Set(names.map(fold));
    let updated = order.flatMap((n) => {
      const i = lookup.get(fold(n));
      if (i === undefined) return selected.has(fold(n)) ? [] : [n];
      return pattern ? [names[i]] : i === index ? [] : [n];
    });
    if (f === format && JSON.stringify(ordered(names, updated, target, sort)) !== JSON.stringify(names))
      updated = mergeOrder(updated, names, names);
    if (JSON.stringify(updated) !== JSON.stringify(order))
      items.push({ name, before: raw, after: orderBytes(updated, f).toString('base64') });
  }
  const label = pattern ? '一括リネーム ' + pattern : '削除 ' + old[index];
  if (!items.length) throw Error('変更はありません。');
  return {
    names,
    target,
    operation: {
      folder,
      label,
      id: randomUUID(),
      pid: process.pid,
      original: anchor,
      target,
      time: Date.now(),
      items,
    },
  };
}

export function history(root: string) {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((n) => /^(?:[a-f0-9-]{36}\.done|[a-f0-9]{64}\.pending)$/.test(n))
    .map((n) => {
      const file = path.join(root, n);
      const op: Operation = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (
        !path.isAbsolute(op.folder) ||
        !/^[a-f0-9-]{36}$/.test(op.id) ||
        !Number.isSafeInteger(op.pid) ||
        op.pid <= 0 ||
        (op.original !== undefined && !valid(op.original)) ||
        (op.target !== undefined && !valid(op.target)) ||
        !Array.isArray(op.items) ||
        !op.items.length ||
        op.items.some(
          (item) =>
            (!valid(item.name) && !/^order\.(xml|json)$/.test(item.name)) ||
            [item.before, item.after].some(
              (b) =>
                b !== null && (typeof b !== 'string' || Buffer.from(b, 'base64').toString('base64') !== b),
            ),
        )
      )
        throw Error('不正な章操作の記録があります。' + file);
      return { file, op, pending: n.endsWith('.pending') };
    })
    .sort((a, b) => b.op.time - a.op.time);
}
function check(file: string, expected: Bytes, busy: Busy) {
  if (busy(file) || bytes(file) !== expected) throw Error(file + ' は変更済みまたは編集中です。');
  if (expected !== null) {
    if (!(fs.lstatSync(file).mode & 0o222)) throw Error(file + ' は読み取り専用です。');
    fs.accessSync(file, fs.constants.W_OK);
  }
}
function stagePath(op: Operation) {
  return path.join(op.folder, '.conedit-' + op.id + '.tmp');
}
function apply(op: Operation, busy: Busy, reverse: boolean, partial = false) {
  if (fs.realpathSync.native(op.folder) !== op.folder) throw Error('フォルダーの場所が変わりました。');
  const tmp = stagePath(op);
  if (partial && fs.existsSync(tmp)) {
    const content = bytes(tmp);
    if (!op.items.some((i) => i.before === content || i.after === content))
      throw Error('一時ファイルの内容を確認してください。');
    fs.unlinkSync(tmp);
  }
  const jobs = op.items
    .map(({ name, before, after }) => {
      const file = path.join(op.folder, name);
      const [from, to] = reverse ? [after, before] : [before, after];
      if (partial && bytes(file) === to) return;
      check(file, from, busy);
      return { file, from, to };
    })
    .filter((j) => j !== undefined);
  // Create destinations before removing any source. Each file is checked again immediately before replacement.
  for (const { file, from, to } of jobs.sort((a, b) => Number(a.to === null) - Number(b.to === null))) {
    if (to === null) {
      check(file, from, busy);
      fs.unlinkSync(file);
      continue;
    }
    try {
      fs.writeFileSync(tmp, Buffer.from(to, 'base64'), { flag: 'wx', flush: true });
      check(file, from, busy);
      if (from === null) fs.copyFileSync(tmp, file, fs.constants.COPYFILE_EXCL);
      else fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}
function publishJournal(file: string, op: Operation) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify({ ...op, pid: process.pid }), {
      flag: 'wx',
      flush: true,
      mode: 0o600,
    });
    fs.copyFileSync(tmp, file, fs.constants.COPYFILE_EXCL);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
export function execute(root: string, op: Operation, busy: Busy) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const id = path.join(root, op.id);
  if (fs.existsSync(stagePath(op))) throw Error('一時ファイル名が衝突しました。');
  const pending = operationLock(path.dirname(root), op.folder);
  if (fs.existsSync(pending)) throw Error('中断した章操作を先に復元してください。');
  for (const item of op.items) check(path.join(op.folder, item.name), item.before, busy);
  publishJournal(pending, op);
  try {
    apply(op, busy, false);
    fs.renameSync(pending, id + '.done');
  } catch (error) {
    try {
      apply(op, busy, true, true);
      fs.unlinkSync(pending);
    } catch {
      throw Error('章操作が中断されました。「削除・一括リネームを復元」を確認してください。' + error);
    }
    throw error;
  }
}
export function ensureInactive(record: ReturnType<typeof history>[number]) {
  if (!record.pending || record.op.pid === process.pid) return;
  try {
    process.kill(record.op.pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return;
    throw e;
  }
  throw Error('別のウィンドウが処理中のため、記録を変更できません。');
}
export function restore(record: ReturnType<typeof history>[number], busy: Busy) {
  ensureInactive(record);
  const { file, op, pending } = record;
  if (fs.readFileSync(file, 'utf8') !== JSON.stringify(op)) throw Error('復元記録が変わりました。');
  if (!pending) for (const item of op.items) check(path.join(op.folder, item.name), item.after, busy);
  const journal = operationLock(path.dirname(path.dirname(file)), op.folder);
  if (pending && journal !== file) throw Error('復元記録の場所を確認してください。');
  if (!pending) {
    publishJournal(journal, op);
    fs.unlinkSync(file);
  }
  apply(op, busy, true, true);
  fs.unlinkSync(journal);
}
