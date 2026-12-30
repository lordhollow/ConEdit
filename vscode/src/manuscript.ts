import { moved } from './chapters';
import { normalize } from './core';
import { Source, encode } from './encoding';

export interface Manuscript {
  sources: Source[];
  bodies: string[];
  index: number;
}
export interface Request {
  revision?: string;
  chapter?: string;
  offset?: number;
  query?: string;
  position?: number;
  line?: number;
  body?: string;
  edits?: { chapter: string; find: string; replacement: string; all?: boolean }[];
}
export interface Plan {
  names: string[];
  changes: Map<string, string>;
  structure?: { index: number; position: number; added?: string };
}
function literal(value: unknown, empty = false) {
  if (typeof value !== 'string' || (!empty && !value) || /\0|\r(?!\n)/.test(value))
    throw Error('本文または検索文字列を確認してください。');
  return normalize(value);
}
function locate(sources: Source[], chapter?: string) {
  const i = sources.findIndex((s) => s.name === chapter);
  if (i < 0) throw Error('章一覧から正確なファイル名を指定してください。');
  return i;
}
export function page(action: string, { sources, bodies, index }: Manuscript, input: Request) {
  const offset = input.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('開始位置が不正です。');
  if (action === 'listChapters') {
    const chapters = sources.slice(offset, offset + 100).map((s, i) => ({
      number: offset + i + 1,
      name: s.name,
      dirty: s.body !== bodies[offset + i],
      length: bodies[offset + i].length,
    }));
    const end = offset + chapters.length;
    return {
      current: sources[index].name,
      total: sources.length,
      chapters,
      nextOffset: end < sources.length ? end : undefined,
    };
  }
  if (action === 'readChapter') {
    const body = bodies[locate(sources, input.chapter)];
    let end = Math.min(body.length, offset + 8000);
    if (end < body.length && /[\uD800-\uDBFF]/.test(body[end - 1])) end--;
    return {
      chapter: input.chapter,
      offset,
      body: body.slice(offset, end),
      nextOffset: end < body.length ? end : undefined,
    };
  }
  if (action !== 'search') throw Error('未対応の操作です。');
  const query = literal(input.query);
  const hits = [];
  let count = 0;
  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i];
    let line = 1,
      from = 0;
    for (let pos = body.indexOf(query); pos >= 0; pos = body.indexOf(query, pos + query.length)) {
      if (count++ < offset) continue;
      if (hits.length === 40) return { hits, nextOffset: offset + hits.length };
      for (; from < pos; from++) if (body[from] === '\n') line++;
      hits.push({
        chapter: sources[i].name,
        line,
        offset: pos,
        excerpt: body.slice(Math.max(0, pos - 45), pos + 110),
      });
    }
  }
  return { hits };
}

export function plan(
  action: string,
  { sources, bodies }: Manuscript,
  input: Request,
  newName: () => string,
): Plan {
  const names = sources.map((s) => s.name);
  const changes = new Map<string, string>();
  if (action === 'editChapters') {
    if (!Array.isArray(input.edits) || !input.edits.length || input.edits.length > 100)
      throw Error('編集は1～100件で指定してください。');
    let remainingGrowth = 8 * 1024 * 1024;
    for (const edit of input.edits) {
      const find = literal(edit.find),
        replacement = literal(edit.replacement, true);
      const all = edit.all === true;
      if (edit.chapter === '*' && !all) throw Error('全章の置換には all=true が必要です。');
      const targets = edit.chapter === '*' ? names.keys() : [locate(sources, edit.chapter)];
      let found = false;
      for (const i of targets) {
        const body = changes.get(names[i]) ?? bodies[i];
        const at = body.indexOf(find);
        if (at < 0) continue;
        if (!all && body.indexOf(find, at + 1) >= 0)
          throw Error(names[i] + ' で検索文字列が一意ではありません。');
        found = true;
        const count = all && replacement.length > find.length ? occurrences(body, find) : 1;
        remainingGrowth -= count * Math.max(0, replacement.length - find.length);
        if (remainingGrowth < 0) throw Error('一度に追加する本文が大きすぎます。');
        const next = body.replaceAll(find, () => replacement);
        if (next === bodies[i]) changes.delete(names[i]);
        else changes.set(names[i], next);
      }
      if (!found) throw Error('検索文字列が見つかりません。');
    }
    if (!changes.size) throw Error('変更はありません。');
    sources.forEach((s) => {
      if (changes.has(s.name)) encode(s, changes.get(s.name)!);
    });
    return { names, changes };
  }
  const index = locate(sources, input.chapter);
  if (action === 'moveChapter') {
    const position = (input.position ?? 0) - 1;
    if (position === index) throw Error('既に指定位置にあります。');
    return { names: moved(names, index, position), changes, structure: { index, position } };
  }
  const added = newName();
  let position: number;
  if (action === 'addChapter') {
    position = (input.position ?? names.length + 1) - 1;
    if (!Number.isInteger(position) || position < 0 || position > names.length)
      throw Error('追加位置が範囲外です。');
    changes.set(added, literal(input.body ?? '', true));
  } else if (action === 'splitChapter') {
    const body = bodies[index],
      line = input.line ?? 0;
    if (!Number.isInteger(line) || line < 2) throw Error('分割位置を章内の行番号で指定してください。');
    let at = 0;
    for (let n = 1; n < line; n++) {
      at = body.indexOf('\n', at) + 1;
      if (!at || at >= body.length) throw Error('分割位置が本文の範囲外です。');
    }
    position = index + 1;
    changes.set(names[index], body.slice(0, at));
    changes.set(added, body.slice(at));
  } else throw Error('未対応の操作です。');
  for (const body of changes.values()) encode(sources[index], body);
  names.splice(position, 0, added);
  return { names, changes, structure: { index, position, added } };
}
function occurrences(body: string, find: string) {
  let count = 0;
  for (let i = body.indexOf(find); i >= 0; i = body.indexOf(find, i + find.length)) count++;
  return count;
}
