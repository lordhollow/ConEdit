import { markdownHeadings } from './markdown';
import { Binder } from './core';

export interface Heading {
  title: string;
  line: number;
  level: number;
  endLine: number;
  children: Heading[];
}

export function outline(name: string, body: string): Heading[] {
  const lines = body.split('\n');
  const headings = /\.md$/i.test(name)
    ? markdownHeadings(body)
    : lines.flatMap((line, i) => {
        const match = /^(!|\*+)([^*].*)$/.exec(line);
        const title = match?.[2].trim();
        if (!match || !title) return [];
        return [{ line: i, title, level: match[1] === '!' ? 0 : match[1].length }];
      });
  const roots: Heading[] = [],
    stack: Heading[] = [];
  for (const heading of headings) {
    while (stack.length && stack[stack.length - 1].level >= heading.level) {
      stack.pop()!.endLine = heading.line - 1;
    }
    const node: Heading = { ...heading, endLine: lines.length - 1, children: [] };
    (stack.at(-1)?.children ?? roots).push(node);
    stack.push(node);
  }
  return roots;
}

const graphemes = new Intl.Segmenter('ja', { granularity: 'grapheme' });

export function chapterPreview(text: string, limit = 30) {
  // Keep the full first line for VS Code's width-dependent tree ellipsis.
  const line =
    text
      .match(/\S[^\r\n\u2028\u2029]*/u)?.[0]
      .trimEnd()
      .replace(/\t+/g, ' ') ?? '';
  if (limit <= 0) return { line, tooltip: '' };
  let count = 0;
  for (const { index } of graphemes.segment(line)) {
    if (count++ === limit) return { line, tooltip: line.slice(0, index) + '…' };
  }
  return { line, tooltip: line };
}

export function chapterInfo(binder: Binder, index: number, crlf: boolean) {
  const text = binder.body(index);
  const chapter = binder.chapters[index];
  // Match the legacy .NET String.Length including on-disk CRLF pairs.
  const size = text.length + (crlf ? (text.match(/\n/g)?.length ?? 0) : 0);
  return { name: chapter.name, dirty: chapter.body !== text, size };
}
