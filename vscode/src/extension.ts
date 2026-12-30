import * as v from 'vscode';
import { createHash, randomUUID } from 'node:crypto';
import { Binder } from './core';
import * as path from 'node:path';
import { discard, inspect, load, records, recover, save, Source } from './io';

function signature(sources: Source[]) {
  return sources.map((s) => [s.name, createHash('sha256').update(s.raw).digest('hex')]);
}
interface Bookmark {
  uri: string;
  input: string;
  files: string[][];
}

interface Session {
  binder: Binder;
  uri: v.Uri;
  time: number;
  saved: string;
  save: (bodies: string[]) => Promise<void>;
}

export function activate(context: v.ExtensionContext) {
  const sessions = new Map<string, Session>();
  const root = path.join(context.globalStorageUri.fsPath, 'recovery');
  const key = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const dirty = (file: string) =>
    v.workspace.textDocuments.some(
      (d) => d.uri.scheme === 'file' && d.isDirty && key(d.uri.fsPath) === key(file),
    );
  const opened = new Map<string, Session>();
  const bookmarks = () => context.workspaceState.get<Bookmark[]>('recent', []);
  const sessionId = (folder: string, sources: Source[]) =>
    JSON.stringify([folder, ...sources.map((c) => c.name)]);
  function bind(uri: v.Uri, input: string, folder: string, sources: Source[]) {
    const binder = new Binder(sources);
    const remember = () =>
      context.workspaceState.update('recent', [
        { uri: uri.toString(), input, files: signature(sources) },
        ...bookmarks()
          .filter((b) => b.uri !== uri.toString())
          .slice(0, 19),
      ]);
    const s: Session = {
      uri,
      binder,
      saved: binder.text,
      time: Date.now(),
      async save(bodies) {
        save(root, folder, sources, bodies, dirty);
        await remember();
      },
    };
    sessions.set(uri.toString(), s);
    opened.set(sessionId(folder, sources), s);
    return { s, remember };
  }
  const events = new v.EventEmitter<v.FileChangeEvent[]>();
  const border = v.window.createTextEditorDecorationType({
    isWholeLine: true,
    fontWeight: 'bold',
    backgroundColor: new v.ThemeColor('editor.rangeHighlightBackground'),
    color: new v.ThemeColor('textLink.foreground'),
  });
  const status = v.window.createStatusBarItem(v.StatusBarAlignment.Left, 20);
  function refresh() {
    status.hide();
    for (const editor of v.window.visibleTextEditors) {
      const s = sessions.get(editor.document.uri.toString());
      if (!s) continue;
      const { spans, chapters, blocked } = s.binder;
      editor.setDecorations(
        border,
        blocked
          ? []
          : spans.map((span) => editor.document.lineAt(editor.document.positionAt(span.header)).range),
      );
      if (editor !== v.window.activeTextEditor) continue;
      const pos = editor.document.offsetAt(editor.selection.active);
      const index = spans.findLastIndex((span) => span.header <= pos);
      status.text = blocked
        ? '$(warning) 境界エラー・保存停止'
        : '$(files) ' + chapters[index].name + '  ' + (index + 1) + '/' + chapters.length;
      status.show();
    }
  }
  function session(uri: v.Uri) {
    const s = sessions.get(uri.toString());
    if (s) return s;
    const previous = bookmarks().find((b) => b.uri === uri.toString());
    if (!previous) throw v.FileSystemError.FileNotFound('ConEditor で開き直してください。');
    const { folder, sources } = load(previous.input);
    if (JSON.stringify(previous.files) !== JSON.stringify(signature(sources)))
      throw v.FileSystemError.Unavailable(
        '元ファイルが変化しました。未保存の内容は退避してから開き直してください。',
      );
    return bind(uri, previous.input, folder, sources).s;
  }
  const deny = (): never => {
    throw v.FileSystemError.NoPermissions();
  };
  context.subscriptions.push(
    events,
    border,
    status,
    v.workspace.registerFileSystemProvider(
      'conedit',
      {
        onDidChangeFile: events.event,
        watch: () => new v.Disposable(() => {}),
        stat(uri) {
          const s = session(uri);
          return { type: v.FileType.File, ctime: 0, mtime: s.time, size: Buffer.byteLength(s.saved) };
        },
        readFile: (uri) => Buffer.from(session(uri).saved),
        async writeFile(uri, data) {
          const s = session(uri);
          const text = Buffer.from(data).toString('utf8');
          if (!Buffer.from(text).equals(data)) throw Error('仮想文書は UTF-8 で保存してください。');
          const bodies = s.binder.verify(text);
          await s.save(bodies);
          s.saved = text;
          s.time = Math.max(Date.now(), s.time + 1);
          events.fire([{ type: v.FileChangeType.Changed, uri }]);
        },
        readDirectory: deny,
        createDirectory: deny,
        delete: deny,
        rename: deny,
      },
      { isCaseSensitive: true },
    ),
    v.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
      const s = sessions.get(document.uri.toString());
      if (!s) return;
      const blocked = s.binder.blocked;
      if (s.binder.change(contentChanges, document.getText()) && !blocked)
        void v.window.showWarningMessage(
          'ConEditor: 境界を変更したため保存を停止しました。元に戻してください。',
        );
      refresh();
    }),
    v.workspace.onDidOpenTextDocument((doc) => {
      const s = sessions.get(doc.uri.toString());
      if (s && doc.getText() !== s.saved) {
        s.binder.blocked = true;
        void v.window.showWarningMessage('復元された未保存の編集内容は別タブに退避してください。');
      }
    }),
    v.window.onDidChangeActiveTextEditor(refresh),
    v.window.onDidChangeTextEditorSelection(refresh),
    v.workspace.onDidCloseTextDocument((doc) => {
      const s = sessions.get(doc.uri.toString());
      if (!s) return;
      sessions.delete(doc.uri.toString());
      for (const [id, entry] of opened) if (entry === s) opened.delete(id);
    }),
    v.commands.registerCommand('coneditor.rescue', async () => {
      const doc = v.window.activeTextEditor?.document;
      if (doc?.uri.scheme === 'conedit')
        await v.window.showTextDocument(await v.workspace.openTextDocument({ content: doc.getText() }));
    }),
  );

  async function focus(s: Session, index: number) {
    const doc = await v.workspace.openTextDocument(s.uri, { encoding: 'utf8' });
    const p = doc.positionAt(s.binder.spans[index].start);
    await v.window.showTextDocument(doc, { preview: false, selection: new v.Range(p, p) });
    refresh();
  }
  async function show(binder: Binder, save: Session['save'], title: string, index = 0) {
    const uri = v.Uri.from({ scheme: 'conedit', path: '/' + randomUUID() + '/' + title + '.txt' });
    const s = { uri, binder, save, saved: binder.text, time: Date.now() };
    sessions.set(uri.toString(), s);
    await focus(s, index);
    return s;
  }
  async function open(input?: v.Uri) {
    const target = input ?? v.window.activeTextEditor?.document.uri;
    if (target?.scheme !== 'file') throw Error('ローカルの .txt またはフォルダーを選択してください。');
    const { folder, sources, index, warning } = load(target.fsPath);
    const id = sessionId(folder, sources);
    const existing = opened.get(id);
    if (existing) return focus(existing, index);
    const unsaved = sources.find((c) => dirty(path.join(folder, c.name)));
    if (unsaved) throw Error(unsaved.name + ' の未保存の変更を先に保存してください。');
    if (warning) void v.window.showWarningMessage('order.xml に重複または存在しないファイルがあります。');
    const uri = v.Uri.from({
      scheme: 'conedit',
      path: '/' + randomUUID() + '/ConEditor - ' + path.basename(folder) + '.conedit',
    });
    const { s, remember } = bind(uri, target.fsPath, folder, sources);
    await remember();
    await focus(s, index);
  }
  async function review() {
    const pending = records(root);
    if (!pending.length) {
      void v.window.showInformationMessage('中断した保存はありません。');
      return;
    }
    for (const record of pending) {
      const jobs = inspect(record);
      const detail = jobs.map((j) => j.state + '  ' + path.basename(j.file)).join('\n');
      const action = await v.window.showWarningMessage(
        record.folder,
        { modal: true, detail },
        '保存前に復元',
        '保存前後を比較',
        '記録を表示',
        '現状を維持して記録を削除',
      );
      if (action === '保存前に復元') recover(record, dirty);
      if (action === '保存前後を比較') {
        const entry = await v.window.showQuickPick(
          jobs.map((job) => ({ label: path.basename(job.file), description: job.state, job })),
        );
        if (entry) {
          const before = await v.workspace.openTextDocument({ content: entry.job.before.toString('utf8') });
          const after = await v.workspace.openTextDocument({ content: entry.job.after.toString('utf8') });
          await v.commands.executeCommand('vscode.diff', before.uri, after.uri, entry.label + '  保存前 ↔ 保存予定');
        }
      }
      if (action === '記録を表示')
        await v.commands.executeCommand('revealFileInOS', v.Uri.file(record.file));
      if (action === '現状を維持して記録を削除') discard(record);
    }
  }
  context.subscriptions.push(
    v.commands.registerCommand('coneditor.open', open),
    v.commands.registerCommand('coneditor.recover', review),
    v.window.registerUriHandler({
      async handleUri(uri) {
        if (uri.path !== '/open' || !/^[a-zA-Z0-9_-]+$/.test(uri.query)) return;
        const file = Buffer.from(uri.query, 'base64url').toString('utf8');
        if (!/^[a-z]:\\[^\r\n\0]+\.txt$/i.test(file)) return;
        if (
          await v.window.showInformationMessage(
            'ConEditorで開きますか？',
            { modal: true, detail: file },
            '開く',
          )
        )
          await open(v.Uri.file(file));
      },
    }),
  );
  if (records(root).length)
    void v.window.showWarningMessage('ConEditor: 中断した保存があります。', '確認').then((answer) => {
      if (answer) return review();
    });
  if (context.extensionMode !== v.ExtensionMode.Production) {
    context.subscriptions.push(
      v.commands.registerCommand('coneditor.sample', () =>
        show(
          new Binder(['一章', '', '三章'].map((body, i) => ({ name: i + '.txt', body }))),
          async () => {},
          'Sample',
        ),
      ),
    );
  }
}
