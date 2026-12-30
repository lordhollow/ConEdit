import MarkdownIt = require('markdown-it');
import * as fs from 'node:fs';
import * as path from 'node:path';
import { encode, Source } from './encoding';

export function splitMarkdown(text: string, level: number) {
  if (!Number.isInteger(level) || level < 1 || level > 6) throw Error('H1 ～ H6 を選択してください。');
  const offsets = [0];
  for (const match of text.matchAll(/\n/g)) offsets.push(match.index + 1);
  const tokens = new MarkdownIt('commonmark').parse(text, {});
  const cuts = tokens
    .filter((t) => t.type === 'heading_open' && t.level === 0 && t.tag === 'h' + level)
    .map((t) => offsets[t.map![0]]);
  if (!cuts.length) throw Error('本文中に H' + level + ' の見出しが見つかりません。');
  if (cuts[0] !== 0) cuts.unshift(0);
  return cuts.map((start, i) => text.slice(start, cuts[i + 1]));
}

// Never overwrite an existing directory, even if it looks like a prior export.
export function exportParts(source: Source, parts: string[], folder: string) {
  const { name, ext } = path.parse(source.name);
  const files = parts.map((part, index) => ({
    file: path.join(folder, name + '_' + String(index + 1).padStart(3, '0') + ext),
    bytes: encode(source, part),
  }));
  fs.mkdirSync(folder);
  const created: string[] = [];
  try {
    for (const { file, bytes } of files) {
      const fd = fs.openSync(file, 'wx');
      created.push(file);
      try {
        fs.writeFileSync(fd, bytes);
      } finally {
        fs.closeSync(fd);
      }
    }
    return created;
  } catch (error) {
    for (const file of created) fs.unlinkSync(file);
    if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
    throw error;
  }
}
