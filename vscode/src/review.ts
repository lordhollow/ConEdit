import * as fs from 'node:fs';
import * as path from 'node:path';
import * as v from 'vscode';
import { randomUUID } from 'node:crypto';
import { Binder } from './core';
import { ChapterChange, changeLabel } from './changes';
import { encode, formats, Source } from './encoding';
import { ExternalChanges } from './external';
import { records, save } from './io';

interface Book {
  uri: v.Uri;
  binder: Binder;
  sources?: Source[];
  folder?: string;
  external?: ExternalChanges;
  saved: string;
  remember?: () => Thenable<void>;
}
type Action = 'diff' | 'disk' | 'overwrite' | 'copy' | 'restore' | 'dismiss';
const stale = '章または外部ファイルが変わりました。最新の差分を確認し直してください。';

export function installReview(
  context: v.ExtensionContext,
  books: Map<string, Book>,
  root: string,
  dirty: (file: string) => boolean,
  update: (book: Book) => void,
) {
  const snapshots = new Map<string, { text: string; uri: v.Uri; change: ChapterChange; body?: string }>();
  const snapshot = (book: Book, change: ChapterChange, body: string | undefined, text: string) => {
    const uri = v.Uri.from({ scheme: 'conedit-review', path: '/' + randomUUID() + '/' + change.name });
    snapshots.set(uri.toString(), { uri: book.uri, change, body, text });
    return uri;
  };
  async function review(book: Book, name?: string, test?: { action: Action; file?: string }) {
    const { external, folder, sources, binder } = book;
    if (!external || !sources || !folder) return;
    const doc = v.workspace.textDocuments.find((d) => d.uri.toString() === book.uri.toString());
    if (!doc || binder.blocked || external.text !== undefined)
      throw Error('結合タブの状態を確認してください。');
    const current = (n: string) => binder.body(sources.findIndex((c) => c.name === n));
    const items = [...external.changes.values()].sort((a, b) => Number(a.applied) - Number(b.applied));
    if (!items.length) {
      void v.window.showInformationMessage('確認する外部変更はありません。');
      return;
    }
    const change = name
      ? external.changes.get(name)
      : (
          await v.window.showQuickPick(
            items.map((c) => ({ label: c.name, description: changeLabel(c, current(c.name)), change: c })),
            { title: '外部変更を比較・解決する章を選択' },
          )
        )?.change;
    if (!change) return;
    const { before, disk, applied } = change;
    const index = sources.findIndex((c) => c.name === change.name);
    const source = sources[index],
      body = binder.body(index);
    const version = doc.version;
    const assertFresh = () => {
      if (
        book.binder !== binder ||
        doc.isClosed ||
        version !== doc.version ||
        external.text !== undefined ||
        external.changes.get(change.name) !== change ||
        binder.blocked
      )
        throw Error(stale);
    };
    assertFresh();
    const options: { label: string; description?: string; action: Action }[] = [
      {
        label: '$(diff) 差分を表示',
        description: applied ? '反映前 ↔ 外部版' : 'ConEditor ↔ 外部版',
        action: 'diff',
      },
    ];
    if (!applied && source && disk) {
      options.push(
        { label: 'この章を外部版に戻す', description: 'この章の手元の変更を破棄', action: 'disk' },
        { label: 'ConEditor の内容で元ファイルを上書き', description: 'この章だけ保存', action: 'overwrite' },
        { label: '手元の章を別名保存して外部版に戻す', description: '新規ファイルに保存', action: 'copy' },
      );
    } else if (applied) {
      if (before && source && disk)
        options.push({
          label: '反映前の本文をこの章に戻す',
          description: '結合タブを編集',
          action: 'restore',
        });
      if (before) options.push({ label: '反映前の章を別名保存', action: 'copy' });
      options.push({ label: '確認済みにする', action: 'dismiss' });
    } else if (source) options.push({ label: '手元の章を別名保存', action: 'copy' });
    const action =
      test?.action ??
      (
        await v.window.showQuickPick(options, {
          title: change.name + '　' + changeLabel(change, body),
          placeHolder: 'この章だけを操作します',
        })
      )?.action;
    if (!action) return;
    assertFresh();
    if (!options.some((o) => o.action === action)) throw Error(stale);
    if (action === 'diff') {
      const left = applied ? before?.body : body;
      const desc = (x?: Source) => (x ? formats[x.encoding].label + ' ' + (x.crlf ? 'CRLF' : 'LF') : 'なし');
      const title =
        change.name +
        '　' +
        (applied ? '反映前' : 'ConEditor') +
        ' (' +
        desc(applied ? before : source) +
        ') ↔ 外部版 (' +
        desc(disk) +
        ')';
      await v.commands.executeCommand(
        'vscode.diff',
        snapshot(book, change, body, left ?? ''),
        snapshot(book, change, body, disk?.body ?? ''),
        title,
        { preview: true },
      );
      return;
    }
    const finish = () => {
      if (external.changes.get(change.name) === change) external.changes.delete(change.name);
      update(book);
    };
    if (action === 'dismiss') {
      finish();
      return;
    }
    const file = path.join(folder, change.name);
    if (action === 'copy') {
      const origin = applied ? before : source;
      if (!origin) return;
      const ext = path.extname(file);
      const dest = test?.file
        ? v.Uri.file(test.file)
        : await v.window.showSaveDialog({
            title: '章を新規ファイルに保存',
            defaultUri: v.Uri.file(file.slice(0, -ext.length) + '_退避' + ext),
            saveLabel: '別名保存',
          });
      if (!dest) return;
      assertFresh();
      if (
        dest.scheme !== 'file' ||
        dirty(dest.fsPath) ||
        path.resolve(dest.fsPath).toLowerCase() === path.resolve(file).toLowerCase()
      )
        throw Error('別の新規ファイルを指定してください。');
      if (fs.existsSync(dest.fsPath)) throw Error('同名ファイルが存在します。別の名前で保存してください。');
      const bytes = applied ? origin.raw : encode(origin, body);
      fs.writeFileSync(dest.fsPath, bytes, { flag: 'wx', flush: true });
      void v.window.showInformationMessage('別名保存しました。 ' + dest.fsPath);
      if (applied || !disk) return;
    } else if (!test) {
      const message =
        action === 'overwrite'
          ? '外部版をConEditorの本文で上書きしますか？'
          : action === 'restore'
            ? 'この章の現在の本文を反映前の内容に戻しますか？'
            : 'この章の手元の編集を破棄して外部版を読み込みますか？';
      if (
        !(await v.window.showWarningMessage(
          message,
          { modal: true, detail: file },
          action === 'overwrite' ? '上書き' : '戻す',
        ))
      )
        return;
    }
    if (!source || !disk) throw Error(stale);
    const editor = await v.window.showTextDocument(doc, { preview: false });
    assertFresh();
    if (
      dirty(file) ||
      records(root).some((r) => r.folder === folder) ||
      !fs.lstatSync(file).isFile() ||
      !fs.readFileSync(file).equals(disk.raw)
    ) {
      external.schedule();
      throw Error('元ファイルが変更、編集中または復旧待ちです。操作を中止しました。');
    }
    const baseline = { ...disk };
    if (action === 'overwrite') {
      save(root, folder, [baseline], [body], dirty);
    } else {
      const replacement = action === 'restore' ? before!.body : disk.body;
      if (body !== replacement) {
        const span = binder.spans[index];
        const range = new v.Range(doc.positionAt(span.start), doc.positionAt(span.end));
        if (
          !(await editor.edit((edit) => edit.replace(range, replacement))) ||
          doc.isClosed ||
          book.binder !== binder ||
          binder.blocked ||
          binder.body(index) !== replacement
        )
          throw Error(stale);
      }
    }
    if (action !== 'restore') {
      Object.assign(source, baseline);
      book.saved = new Binder(sources).text;
    }
    finish();
    if (action !== 'restore') {
      if (doc.isDirty && doc.getText() === book.saved) await doc.save();
      await book.remember?.();
      external.schedule();
    }
  }
  async function command(row?: { book?: Book; index?: number; chapter?: string; owner?: string }) {
    const uri = v.window.activeTextEditor?.document.uri;
    if (!uri) return;
    const snap = snapshots.get(uri.toString());
    const book = books.get((snap?.uri ?? uri).toString());
    if (!book || (row?.book && row.book !== book) || (row?.owner && row.owner !== uri.toString()))
      throw Error('元の結合タブを開いてください。');
    if (
      snap &&
      (book.external?.changes.get(snap.change.name) !== snap.change ||
        book.binder.body(book.binder.chapters.findIndex((c) => c.name === snap.change.name)) !== snap.body)
    )
      throw Error(stale);
    await review(
      book,
      snap?.change.name ??
        (row?.owner ? row.chapter : undefined) ??
        (row?.book && row.index !== undefined ? book.sources?.[row.index]?.name : undefined),
    );
  }
  context.subscriptions.push(
    v.workspace.registerTextDocumentContentProvider('conedit-review', {
      provideTextDocumentContent: (uri) => snapshots.get(uri.toString())?.text,
    }),
    v.workspace.onDidCloseTextDocument((doc) => snapshots.delete(doc.uri.toString())),
    v.commands.registerCommand('coneditor.review', command),
  );
  return review;
}
