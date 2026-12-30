import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Binder } from './core';
import { Encoding, encodings, Source } from './encoding';

export interface Entry {
  name: string;
  base: string;
  body: string;
  encoding: Encoding;
  crlf: boolean;
}
export interface Draft {
  version: 1;
  input: string;
  folder: string;
  pid: number;
  updated: number;
  entries: Entry[];
  rescue?: string;
}
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export function snapshot(
  input: string,
  folder: string,
  sources: Source[],
  binder: Binder,
  text: string,
): Draft | undefined {
  const draft: Draft = { version: 1, input, folder, pid: process.pid, updated: Date.now(), entries: [] };
  // Never reconstruct chapter boundaries by guessing after a rejected edit.
  if (binder.blocked || text !== binder.text) return { ...draft, rescue: text };
  sources.forEach(({ name, body, raw, encoding, crlf }, i) => {
    const current = binder.body(i);
    if (body !== current) draft.entries.push({ name, body: current, base: hash(raw), encoding, crlf });
  });
  return draft.entries.length ? draft : undefined;
}
export function draftDirectory(defaultRoot: string, custom: string) {
  if (!custom) return path.join(defaultRoot, 'drafts');
  if (!path.isAbsolute(custom)) throw Error('バックアップ先は絶対パスで指定してください。');
  return path.resolve(custom, 'ConEditor-drafts');
}
export const filename = () => 'coneditor-' + randomUUID() + '.json';
export function writeDraft(file: string, draft: Draft) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(draft), { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
const safeName = (name: unknown): name is string =>
  typeof name === 'string' && !/[\\/:\r\n\0]/.test(name) && /\.(md|txt)$/i.test(name);
export function readDraft(file: string): Draft {
  if (!fs.lstatSync(file).isFile()) throw Error('バックアップが通常ファイルではありません。');
  const d = JSON.parse(fs.readFileSync(file, 'utf8')) as Draft;
  if (
    d?.version !== 1 ||
    !Number.isSafeInteger(d.pid) ||
    d.pid < 0 ||
    !Number.isSafeInteger(d.updated) ||
    typeof d.folder !== 'string' ||
    !path.isAbsolute(d.folder) ||
    typeof d.input !== 'string' ||
    !path.isAbsolute(d.input) ||
    !(path.relative(d.folder, d.input) === '' || safeName(path.relative(d.folder, d.input))) ||
    !Array.isArray(d.entries) ||
    d.entries.some(
      (e) =>
        !e ||
        !safeName(e.name) ||
        typeof e.body !== 'string' ||
        /[\r\0]/.test(e.body) ||
        typeof e.base !== 'string' ||
        !/^[a-f0-9]{64}$/.test(e.base) ||
        !encodings.includes(e.encoding) ||
        typeof e.crlf !== 'boolean',
    ) ||
    new Set(d.entries.map((e) => e.name)).size !== d.entries.length ||
    (d.entries.length ? d.rescue !== undefined : typeof d.rescue !== 'string')
  )
    throw Error('バックアップの形式が不正です。');
  return d;
}
export function inUse(d: Draft) {
  if (!d.pid) return false;
  try {
    process.kill(d.pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
export function listDrafts(root: string) {
  const result: { file: string; draft: Draft }[] = [];
  if (!fs.existsSync(root)) return result;
  for (const name of fs.readdirSync(root)) {
    if (!/^coneditor-[a-f0-9-]{36}\.json$/.test(name)) continue;
    const file = path.join(root, name);
    try {
      result.push({ file, draft: readDraft(file) });
    } catch (e) {
      if (fs.existsSync(file)) console.warn('ConEditor: バックアップを読めません', file);
    }
  }
  return result.sort((a, b) => b.draft.updated - a.draft.updated);
}
export function restorePlan(d: Draft, folder: string, sources: Source[]) {
  if (d.rescue !== undefined || path.relative(d.folder, folder) !== '')
    throw Error('元の結合文書と一致しません。');
  const lookup = new Map(sources.map((s, i) => [s.name, i]));
  return d.entries.map((entry) => {
    const i = lookup.get(entry.name);
    if (i === undefined || hash(sources[i].raw) !== entry.base || sources[i].encoding !== entry.encoding)
      throw Error(entry.name + ' が変更または削除されました。別タブで開いて内容を確認してください。');
    return { i, entry };
  });
}
