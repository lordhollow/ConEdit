import { ChapterChange, collectChanges } from './changes';
import * as fs from 'node:fs';
import * as v from 'vscode';
import { Binder } from './core';
import { Source } from './io';

// A FileSystemProvider change can be ignored by VS Code while the tab is dirty.
// Keep the last verified chapter map until the editor actually displays the new text.
export class ExternalChanges implements v.Disposable {
  changes = new Map<string, ChapterChange>();
  private watcher?: fs.FSWatcher;
  private timer?: NodeJS.Timeout;
  private pending?: { binder: Binder; sources: Source[] };
  private waiting = false;
  private disposed = false;
  private again = false;
  private warning = '';
  private names = new Set<string>();
  private full = false;
  constructor(
    folder: string,
    private uri: v.Uri,
    private sources: Source[],
    private read: (changed?: ReadonlySet<string>) => Source[],
    private notify: () => void,
    private accept: (binder: Binder, sources: Source[]) => void,
    private ready: () => boolean,
    private update: () => void,
    private review: () => void,
  ) {
    try {
      this.watcher = fs.watch(folder, { persistent: false }, (_, name) => {
        if (!name || /\.(txt|md)$|^order\.(xml|json)$/i.test(name)) this.schedule(name ?? undefined);
      });
      this.watcher.on('error', () => this.noWatch());
    } catch {
      this.noWatch();
    }
  }
  private noWatch() {
    if (!this.disposed)
      void v.window.showWarningMessage(
        'ConEditor: 元フォルダーを監視できません。右クリックから変更を再確認してください。',
      );
  }
  dispose() {
    this.disposed = true;
    this.watcher?.close();
    clearTimeout(this.timer);
    this.pending = undefined;
  }
  private record(next: Source[], applied: boolean) {
    const changes = collectChanges(this.changes, this.sources, next, applied);
    const changed =
      changes.size !== this.changes.size || [...changes].some(([n, c]) => this.changes.get(n) !== c);
    this.changes = changes;
    if (changed) this.update();
    return changed;
  }
  saved() {
    if (this.waiting) this.schedule();
  }
  schedule(name?: string) {
    if (!name) this.full = true;
    else this.names.add(name);
    clearTimeout(this.timer);
    if (!this.disposed) this.timer = setTimeout(() => this.check(), 350);
  }
  get text() {
    return this.pending?.binder.text;
  }
  changed(doc: v.TextDocument) {
    if (this.pending) {
      if (doc.getText() === this.pending.binder.text) {
        const next = this.pending;
        this.pending = undefined;
        this.record(next.sources, true);
        this.accept(next.binder, next.sources);
        if (this.again) this.schedule();
        this.again = false;
        return true;
      }
      if (doc.isDirty) {
        this.pending = undefined;
        this.schedule();
      }
    }
    if (this.waiting && !doc.isDirty) this.schedule();
    return false;
  }
  check(manual = false) {
    if (this.disposed) return;
    const doc = v.workspace.textDocuments.find((d) => d.uri.toString() === this.uri.toString());
    if (!doc) return;
    if (this.pending) {
      this.again = true;
      if (manual) this.notify();
      return;
    }
    try {
      const changed = manual || this.full || this.waiting || this.warning ? undefined : this.names;
      this.names = new Set();
      this.full = false;
      const next = this.read(changed);
      if (next.length === this.sources.length && next.every((s, i) => s === this.sources[i])) {
        this.record(next, false);
        this.waiting = false;
        this.warning = '';
        if (manual) v.window.setStatusBarMessage('ConEditor: 元ファイルに外部変更はありません。', 2200);
        return;
      }
      if (doc.isDirty || !this.ready()) {
        const updated = this.record(next, false);
        if (!this.waiting || updated || manual) {
          const names = [...this.changes.values()].filter((c) => !c.applied).map((c) => c.name);
          if (names.length)
            void v.window
              .showWarningMessage(
                'ConEditor: ' +
                  names.slice(0, 3).join('、') +
                  (names.length > 3 ? ' ほか' + (names.length - 3) + '章' : '') +
                  ' に外部変更があります。手元の編集は保持しています。',
                '変更を確認',
              )
              .then((answer) => {
                if (answer && !this.disposed) this.review();
              });
          else void v.window.showWarningMessage('ConEditor: 章順が変更されました。保存後に反映します。');
        }
        this.waiting = true;
        return;
      }
      this.warning = '';
      this.waiting = false;
      const binder = new Binder(next);
      if (doc.getText() === binder.text) {
        this.record(next, true);
        this.accept(binder, next);
      } else {
        this.pending = { binder, sources: next };
        this.notify();
      }
    } catch (error) {
      const message = String(error);
      if (manual || message !== this.warning)
        void v.window.showWarningMessage(
          'ConEditor: 外部変更を反映できません。現在の表示を維持します。' + message.slice(0, 240),
        );
      this.warning = message;
    }
  }
}
