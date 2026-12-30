import * as v from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Binder } from './core';
import { Source } from './encoding';
import {
  Draft,
  draftDirectory,
  filename,
  inUse,
  listDrafts,
  readDraft,
  restorePlan,
  snapshot,
  writeDraft,
} from './drafts';

interface Book {
  binder: Binder;
  uri: v.Uri;
  sources?: Source[];
  folder?: string;
  input?: string;
}
interface Slot {
  id: string;
  file?: string;
  version?: number;
}
export function installBackup(
  context: v.ExtensionContext,
  books: ReadonlyMap<string, Book>,
  open: (uri: v.Uri) => Promise<unknown>,
) {
  const slots = new Map<string, Slot>();
  const config = () => v.workspace.getConfiguration('coneditor.backup');
  const directory = () =>
    draftDirectory(context.globalStorageUri.fsPath, config().get('directory', '').trim());
  const enabled = () => config().get('enabled', true);
  const previous = () => context.globalState.get<string[]>('draftFolders', []);
  let timer: NodeJS.Timeout | undefined;
  let lastError = '';
  function warn(error: unknown) {
    const message = 'ConEditor: バックアップを確認してください。' + String(error);
    if (lastError !== message) void v.window.showWarningMessage(message);
    lastError = message;
  }
  function store(book: Book, doc: v.TextDocument, closing = false, force = false) {
    if (!book.sources || !book.folder || !book.input) return;
    const key = book.uri.toString();
    let slot = slots.get(key);
    if (!slot) {
      if (!doc.isDirty && !book.binder.blocked) return;
      slot = { id: filename() };
      slots.set(key, slot);
    }
    if (!force && !closing && slot.version === doc.version) return;
    const draft = snapshot(book.input, book.folder, book.sources, book.binder, doc.getText());
    if (!draft) {
      if (slot.file) fs.rmSync(slot.file, { force: true });
      slots.delete(key);
      return;
    }
    const root = directory();
    const file = path.join(root, slot.id);
    if (closing) draft.pid = 0;
    writeDraft(file, draft);
    if (slot.file && file !== slot.file && path.relative(slot.file, file) !== '')
      fs.rmSync(slot.file, { force: true });
    slot.file = file;
    slot.version = doc.version;
    lastError = '';
    return file;
  }
  function checkpoint(book: Book, closing = false, doc?: v.TextDocument) {
    const key = book.uri.toString();
    const d = doc ?? v.workspace.textDocuments.find((d) => d.uri.toString() === key);
    if (!d) return;
    try {
      if (!enabled()) {
        const file = slots.get(key)?.file;
        if (!file) return;
        if (!book.binder.blocked && book.sources?.every((s, i) => s.body === book.binder.body(i))) {
          fs.rmSync(file, { force: true });
          slots.delete(key);
        } else if (closing) {
          writeDraft(file, { ...readDraft(file), pid: 0 });
        }
        return;
      }
      store(book, d, closing, true);
    } catch (e) {
      warn(e);
    }
  }
  function run() {
    for (const doc of v.workspace.textDocuments) {
      const book = books.get(doc.uri.toString());
      if (book)
        try {
          store(book, doc);
        } catch (e) {
          warn(e);
        }
    }
  }
  function configure() {
    clearInterval(timer);
    if (!enabled()) return;
    try {
      const root = directory();
      const roots = previous();
      if (!roots.includes(root)) void context.globalState.update('draftFolders', [root, ...roots]);
    } catch (e) {
      warn(e);
    }
    for (const slot of slots.values()) slot.version = undefined;
    const seconds = Math.min(3600, Math.max(10, config().get<number>('intervalSeconds', 60)));
    timer = setInterval(run, seconds * 1000);
  }
  function available() {
    const roots = new Set(previous());
    try {
      roots.add(directory());
    } catch (e) {
      warn(e);
    }
    return [...roots]
      .flatMap((root) => {
        try {
          return listDrafts(root);
        } catch (e) {
          warn(e);
          return [];
        }
      })
      .sort((a, b) => b.draft.updated - a.draft.updated);
  }
  async function rescue(d: Draft) {
    const entry =
      d.rescue !== undefined
        ? { body: d.rescue }
        : d.entries.length === 1
          ? d.entries[0]
          : (
              await v.window.showQuickPick(
                d.entries.map((e) => ({ label: e.name, entry: e })),
                { title: '別タブで開く章' },
              )
            )?.entry;
    if (entry)
      await v.window.showTextDocument(
        await v.workspace.openTextDocument({ content: entry.body, language: 'plaintext' }),
        { preview: false },
      );
  }
  async function restore(d: Draft) {
    await open(v.Uri.file(d.input));
    const editor = v.window.activeTextEditor;
    const book = editor && books.get(editor.document.uri.toString());
    if (!editor || !book?.sources || !book.folder || editor.document.isDirty || book.binder.blocked)
      throw Error('未保存の結合タブには復旧できません。');
    const doc = editor.document;
    const bases = book.binder.verify(doc.getText());
    if (bases.some((body, i) => body !== book.sources![i].body))
      throw Error('編集中のタブには復旧できません。');
    const plan = restorePlan(d, book.folder, book.sources);
    for (const { i, entry } of plan) {
      const file = path.join(book.folder, entry.name);
      if (!fs.lstatSync(file).isFile() || !fs.readFileSync(file).equals(book.sources[i].raw))
        throw Error(entry.name + ' の原本が変更されています。');
    }
    const ok = await editor.edit((edit) => {
      for (const { i, entry } of plan) {
        const { start, end } = book.binder.spans[i];
        edit.replace(new v.Range(doc.positionAt(start), doc.positionAt(end)), entry.body);
      }
    });
    if (!ok || book.binder.blocked || plan.some(({ i, entry }) => book.binder.body(i) !== entry.body))
      throw Error('復旧できません。別タブで開いてください。');
    for (const { i, entry } of plan)
      if (!book.sources[i].body.includes('\n')) book.sources[i].crlf = entry.crlf;
    checkpoint(book);
    void v.window.showInformationMessage(
      'ConEditor: ' +
        plan.length +
        ' 章を復旧しました。内容の確認後、元のバックアップは復旧メニューから削除できます。',
    );
  }
  async function review() {
    const choices = available().map(({ file, draft }) => ({
      label: path.basename(draft.folder) + '  ' + new Date(draft.updated).toLocaleString('ja-JP'),
      description:
        (inUse(draft) ? '編集中  ' : '') +
        (draft.rescue !== undefined ? '全文退避' : draft.entries.length + ' 章'),
      detail:
        draft.input +
        '  ' +
        draft.entries
          .slice(0, 3)
          .map((e) => e.name)
          .join('、') +
        '  [' +
        path.basename(file).slice(10, 18) +
        ']',
      file,
      draft,
    }));
    if (!choices.length) {
      void v.window.showInformationMessage('未保存のバックアップはありません。');
      return;
    }
    const selected = await v.window.showQuickPick(choices, {
      title: '未保存のバックアップを復旧',
      matchOnDetail: true,
    });
    if (!selected) return;
    const { file, draft } = selected;
    const active = inUse(draft);
    const apply = '結合タブに復旧',
      copy = '別タブで開く',
      remove = 'このバックアップを削除';
    const action = await v.window.showQuickPick(
      [...(active || draft.rescue !== undefined ? [] : [apply]), copy, ...(active ? [] : [remove])],
      { title: selected.label },
    );
    if (!action) return;
    if (action === copy) return rescue(draft);
    if (
      !(await v.window.showWarningMessage(
        action + 'しますか？',
        {
          modal: true,
          detail:
            draft.input +
            '\n' +
            (action === apply
              ? '原本と照合後に編集として反映します。VS Code の自動保存が有効な場合は保存されます。'
              : '削除は取り消せません。'),
        },
        action,
      ))
    )
      return;
    if (JSON.stringify(readDraft(file)) !== JSON.stringify(draft) || inUse(draft))
      throw Error('バックアップの状態が変わりました。');
    if (action === remove) {
      fs.unlinkSync(file);
      return;
    }
    try {
      await restore(draft);
    } catch (e) {
      if (await v.window.showWarningMessage(String(e), copy)) await rescue(draft);
    }
  }
  configure();
  context.subscriptions.push(
    v.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('coneditor.backup')) configure();
    }),
    v.commands.registerCommand('coneditor.backupNow', () => {
      const doc = v.window.activeTextEditor?.document;
      const book = doc && books.get(doc.uri.toString());
      if (!doc || !book) return;
      const file = store(book, doc, false, true);
      v.window.setStatusBarMessage(
        file ? 'バックアップしました。 ' + file : '未保存の変更はありません。',
        4000,
      );
    }),
    v.commands.registerCommand('coneditor.restoreDraft', review),
    {
      dispose() {
        clearInterval(timer);
        for (const book of books.values()) checkpoint(book, true);
      },
    },
  );
  if (available().some(({ draft }) => !inUse(draft)))
    void v.window
      .showInformationMessage('ConEditor: 未保存のバックアップがあります。', '復旧を確認')
      .then((action) => {
        if (action) return review();
      });
  return {
    checkpoint,
    beforeEdit(book: Book, doc: v.TextDocument) {
      if (enabled() && doc.isDirty) store(book, doc, false, true);
    },
    close(book: Book, doc: v.TextDocument) {
      checkpoint(book, true, doc);
      slots.delete(book.uri.toString());
    },
    restore,
  };
}
