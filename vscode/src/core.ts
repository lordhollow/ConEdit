export interface Chapter {
  name: string;
  body: string;
}

// VS Code の rangeOffset と同じ UTF-16 コード単位で管理する。
export interface Change {
  rangeOffset: number;
  rangeLength: number;
  text: string;
}
export const normalize = (text: string) => text.replace(/\r\n/g, '\n');

export function series(name: string) {
  const match = /^(.*?)([0-9]+)([^0-9]*)$/u.exec(name);
  return match && [match[1], match[3]];
}

export type SortOrder = 'numeric' | 'lexical';
export function ordered(
  names: string[],
  specified: string[],
  anchor?: string,
  sortOrder: SortOrder = 'numeric',
) {
  const key = series(anchor ?? '');
  const markdown = anchor && /\.md$/i.test(anchor);
  const files = names.filter((name) => {
    const parts = series(name);
    return (
      (markdown ? /\.md$/i : /\.txt$/i).test(name) &&
      (!key || (parts && parts[0] === key[0] && parts[1] === key[1]))
    );
  });
  const lookup = new Map(files.map((n) => [n.toUpperCase(), n]));
  if (lookup.size !== files.length) throw Error('大文字と小文字だけが異なるファイルがあります。');
  const result: string[] = [];
  for (const name of specified) {
    const found = lookup.get(name.toUpperCase());
    if (found) {
      result.push(found);
      lookup.delete(name.toUpperCase());
    }
  }
  const collator = new Intl.Collator('ja', {
    numeric: sortOrder !== 'lexical',
    sensitivity: 'base',
  });
  return result.concat(
    [...lookup.values()].sort((a, b) => collator.compare(a, b) || a.localeCompare(b, 'ja')),
  );
}

export class Binder {
  private parts: string[] = [];
  private snapshot?: string;
  get text() {
    return (this.snapshot ??= this.parts.join('\n'));
  }
  body(index: number) {
    return this.parts[index];
  }
  spans: { start: number; end: number }[] = [];
  blocked = false;

  constructor(readonly chapters: Chapter[]) {
    this.render(chapters.map((c) => c.body));
  }

  private render(bodies: string[]) {
    this.parts = bodies;
    this.snapshot = undefined;
    let offset = 0;
    this.spans = bodies.map((body) => {
      const start = offset;
      const end = start + body.length;
      offset = end + 1;
      return { start, end };
    });
  }

  bodies() {
    return this.parts.slice();
  }

  chapterAtRange(from: number, to: number) {
    return this.spans.findIndex((s) => s.start <= from && to <= s.end);
  }

  // Common case: one edit wholly inside one chapter. Save still verifies
  // the complete UTF-8 document against the independently reconstructed text.
  edit(changes: readonly Change[], read: () => string) {
    if (this.blocked || changes.length !== 1) return this.change(changes, read());
    const { rangeOffset, rangeLength, text } = changes[0];
    const i = this.chapterAtRange(rangeOffset, rangeOffset + rangeLength);
    if (i < 0 || /[\r\0]/.test(text)) return this.change(changes, read());
    const offset = rangeOffset - this.spans[i].start;
    const body = this.parts[i];
    this.parts[i] = body.slice(0, offset) + text + body.slice(offset + rangeLength);
    this.snapshot = undefined;
    const delta = text.length - rangeLength;
    if (delta) {
      this.spans[i].end += delta;
      for (let j = i + 1; j < this.spans.length; j++) {
        this.spans[j].start += delta;
        this.spans[j].end += delta;
      }
    }
    return false;
  }

  // Never infer ownership from editable header strings. Apply each batch
  // against the previous snapshot, including multi-cursor edits.
  change(changes: readonly Change[], next: string) {
    if (next === this.text) return (this.blocked = false);
    if (this.blocked) return true;
    const bodies = this.bodies();
    for (const { rangeOffset: from, rangeLength, text } of [...changes].sort(
      (a, b) => b.rangeOffset - a.rangeOffset,
    )) {
      const i = this.chapterAtRange(from, from + rangeLength);
      if (i < 0) return (this.blocked = true);
      const pos = from - this.spans[i].start;
      bodies[i] = bodies[i].slice(0, pos) + normalize(text) + bodies[i].slice(pos + rangeLength);
    }
    const before = this.parts;
    this.render(bodies);
    if (this.text !== next || next.includes('\r') || next.includes('\0')) {
      this.render(before);
      this.blocked = true;
    }
    return this.blocked;
  }

  verify(text: string) {
    if (this.blocked || text !== this.text)
      throw Error(
        '境界または文書形式が変わりました。元に戻すか「ConEditor: 編集内容を別タブに退避」を実行してください。',
      );
    return this.bodies();
  }
}
