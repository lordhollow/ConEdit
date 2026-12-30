export interface Chapter {
    name: string;
    body: string;
}

// VS Code の rangeOffset と同じ UTF-16 コード単位で管理する。
export interface Change { rangeOffset: number; rangeLength: number; text: string }
export const normalize = (text: string) => text.replace(/\r\n/g, '\n');

export function series(name: string) {
    const match = /^(.*?)([0-9]+)([^0-9]*)$/u.exec(name);
    return match && [match[1], match[3]];
}

export function ordered(names: string[], specified: string[], anchor?: string) {
    const key = series(anchor ?? '');
    const files = names.filter(name => {
        const parts = series(name);
        return /\.txt$/i.test(name) && (!key || (parts &&
            parts[0] === key[0] && parts[1] === key[1]));
    });
    const lookup = new Map(files.map(n => [n.toUpperCase(), n]));
    if (lookup.size !== files.length) throw Error('大文字と小文字だけが異なるファイルがあります。');
    const result: string[] = [];
    for (const name of specified) {
        const found = lookup.get(name.toUpperCase());
        if (found) {
            result.push(found);
            lookup.delete(name.toUpperCase());
        }
    }
    const natural = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
    return result.concat([...lookup.values()].sort((a, b) =>
        natural.compare(a, b) || a.localeCompare(b, 'ja')));
}

export class Binder {
    text = '';
    spans: { start: number; end: number; header: number }[] = [];
    blocked = false;

    constructor(readonly chapters: Chapter[]) {
        this.render(chapters.map(c => c.body));
    }

    private render(bodies: string[]) {
        this.text = '';
        this.spans = bodies.map((body, i) => {
            const header = this.text.length;
            this.text += '《' + this.chapters[i].name + '》\n';
            const start = this.text.length;
            this.text += body;
            const end = this.text.length;
            this.text += '\n';
            return { start, end, header };
        });
    }

    bodies() {
        return this.spans.map(s => this.text.slice(s.start, s.end));
    }

    // Never infer ownership from editable header strings. Apply each batch
    // against the previous snapshot, including multi-cursor edits.
    change(changes: readonly Change[], next: string) {
        if (next === this.text) return this.blocked = false;
        if (this.blocked) return true;
        const bodies = this.bodies();
        for (const {rangeOffset: from, rangeLength, text} of
            [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset)) {
            const i = this.spans.findIndex(s => s.start <= from && from + rangeLength <= s.end);
            if (i < 0) return this.blocked = true;
            const pos = from - this.spans[i].start;
            bodies[i] = bodies[i].slice(0, pos) + normalize(text) + bodies[i].slice(pos + rangeLength);
        }
        const before = this.text, spans = this.spans;
        this.render(bodies);
        if (this.text !== next || next.includes('\r') || next.includes('\0')) {
            this.text = before;
            this.spans = spans;
            this.blocked = true;
        }
        return this.blocked;
    }

    verify(text: string) {
        if (this.blocked || text !== this.text)
            throw Error('境界または文書形式が変わりました。元に戻すか「ConEditor: 編集内容を別タブに退避」を実行してください。');
        return this.bodies();
    }
}
