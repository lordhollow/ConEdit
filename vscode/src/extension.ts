import * as v from 'vscode';
import { createHash, randomUUID } from 'node:crypto';
import { Binder } from './core';
import * as path from 'node:path';
import { discard, inspect, load, records, recover, save, Source } from './io';
import { decode, Encoding, encodings, formats } from './encoding';
import { exportParts, splitMarkdown } from './markdown';
import * as fs from 'node:fs';
import { installNavigation } from './navigation';

const digest = (raw: Buffer) => createHash('sha256').update(raw).digest('hex');
function signature(sources: Source[]) {
  return sources.map((s) => [s.name, digest(s.raw)]);
}
interface Bookmark {
  uri: string;
  input: string;
  files: string[][];
  folder?: string;
  encodings?: Encoding[];
}

interface Session {
  binder: Binder;
  uri: v.Uri;
  time: number;
  saved: string;
  sources?: Source[];
  folder?: string;
  input?: string;
  save: (bodies: string[], target?: Encoding) => Promise<void>;
}

export function activate(context: v.ExtensionContext) {
  const sessions = new Map<string, Session>();
  const navigation = installNavigation(context, sessions);
  const root = path.join(context.globalStorageUri.fsPath, 'recovery');
  const key = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const dirty = (file: string) =>
    v.workspace.textDocuments.some(
      (d) => d.uri.scheme === 'file' && d.isDirty && key(d.uri.fsPath) === key(file),
    );
  const opened = new Map<string, Session>();
  const bookmarks = () => context.workspaceState.get<Bookmark[]>('recent', []);
  function readGroup(input: string, forced?: Encoding) {
    const previous = bookmarks();
    return load(input, (folder, name, raw) => {
      if (forced) return forced;
      const hash = digest(raw);
      for (const b of previous) {
        if (b.folder !== folder || !b.encodings) continue;
        const i = b.files.findIndex(([file]) => file === name);
        if (i >= 0) return b.files[i][1] === hash ? b.encodings[i] : undefined;
      }
    });
  }
  const sessionId = (folder: string, sources: Source[]) =>
    JSON.stringify([folder, ...sources.map((c) => c.name)]);
  function bind(uri: v.Uri, input: string, folder: string, sources: Source[]) {
    const binder = new Binder(sources);
    const remember = () =>
      context.workspaceState.update('recent', [
        {
          uri: uri.toString(),
          input,
          folder,
          files: signature(sources),
          encodings: sources.map((c) => c.encoding),
        },
        ...bookmarks()
          .filter((b) => b.uri !== uri.toString())
          .slice(0, 19),
      ]);
    const s: Session = {
      uri,
      binder,
      saved: binder.text,
      time: Date.now(),
      sources,
      folder,
      input,
      async save(bodies, target) {
        save(root, folder, sources, bodies, dirty, undefined, target);
        navigation(true);
        await remember();
      },
    };
    sessions.set(uri.toString(), s);
    opened.set(sessionId(folder, sources), s);
    return { s, remember };
  }
  const events = new v.EventEmitter<v.FileChangeEvent[]>();
  const lenses = new v.EventEmitter<void>();
  function caption(s: Session, i: number) {
    const source = s.sources?.[i];
    return '《' + s.binder.chapters[i].name + '》' + (source ? '  ' + formats[source.encoding].label : '');
  }
  let atStart = false,
    atEnd = false,
    across = false;
  const status = v.window.createStatusBarItem(v.StatusBarAlignment.Left, 20);
  status.command = 'coneditor.pickChapter';
  status.tooltip = '章へ移動';
  function refresh(redraw = false) {
    navigation(redraw);
    status.hide();
    let start = false,
      end = false,
      crosses = false;
    for (const editor of v.window.visibleTextEditors) {
      const s = sessions.get(editor.document.uri.toString());
      if (!s) continue;
      const { spans, chapters, blocked } = s.binder;
      if (editor !== v.window.activeTextEditor) continue;
      const pos = editor.document.offsetAt(editor.selection.active);
      const index = s.binder.chapterAtRange(pos, pos);
      for (const selection of editor.selections) {
        const from = editor.document.offsetAt(selection.start),
          to = editor.document.offsetAt(selection.end);
        const span = spans[s.binder.chapterAtRange(from, to)];
        crosses ||= !blocked && !span;
        start ||= !blocked && (!span || (selection.isEmpty && from === span.start));
        end ||= !blocked && (!span || (selection.isEmpty && to === span.end));
      }
      status.text =
        blocked || index < 0
          ? '$(warning) 境界エラー・保存停止'
          : '$(files) ' +
            caption(s, index) +
            '  ' +
            (index + 1) +
            '/' +
            chapters.length +
            '  行 ' +
            (editor.selection.active.line - editor.document.positionAt(spans[index].start).line + 1);
      status.show();
    }
    if (start !== atStart)
      void v.commands.executeCommand('setContext', 'coneditor.atStart', (atStart = start));
    if (end !== atEnd) void v.commands.executeCommand('setContext', 'coneditor.atEnd', (atEnd = end));
    if (crosses !== across)
      void v.commands.executeCommand('setContext', 'coneditor.across', (across = crosses));
  }
  const protect = () => {
    v.window.setStatusBarMessage('ConEditor: ファイル境界をまたぐ編集はできません。', 2000);
  };
  const protectKind = v.DocumentDropOrPasteEditKind.Text.append('coneditor', 'protect');
  function session(uri: v.Uri) {
    const s = sessions.get(uri.toString());
    if (s) return s;
    const previous = bookmarks().find((b) => b.uri === uri.toString());
    if (!previous) throw v.FileSystemError.FileNotFound('ConEditor で開き直してください。');
    const { folder, sources } = readGroup(previous.input);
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
    lenses,
    v.commands.registerCommand('coneditor.protect', protect),
    v.languages.registerDocumentPasteEditProvider(
      { scheme: 'conedit' },
      {
        provideDocumentPasteEdits(document, ranges) {
          const binder = sessions.get(document.uri.toString())?.binder;
          if (
            !binder ||
            binder.blocked ||
            !ranges.some(
              (r) => binder.chapterAtRange(document.offsetAt(r.start), document.offsetAt(r.end)) < 0,
            )
          )
            return;
          protect();
          return [new v.DocumentPasteEdit('', 'ConEditor: 境界を保護', protectKind)];
        },
      },
      { providedPasteEditKinds: [protectKind], pasteMimeTypes: ['*/*'] },
    ),
    v.languages.registerCodeLensProvider(
      { scheme: 'conedit' },
      {
        onDidChangeCodeLenses: lenses.event,
        provideCodeLenses(document) {
          const s = sessions.get(document.uri.toString());
          if (!s || s.binder.blocked) return [];
          return s.binder.spans.map(({ start }, i) => {
            const p = document.positionAt(start);
            return new v.CodeLens(new v.Range(p, p), {
              title: caption(s, i),
              command: s.sources ? 'coneditor.reinterpret' : '',
              arguments: [document.uri, i],
              tooltip: 'この章の文字コードを指定して読み直す',
            });
          });
        },
      },
    ),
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
    v.workspace.onDidChangeTextDocument(async ({ document, contentChanges, reason }) => {
      const s = sessions.get(document.uri.toString());
      if (!s) return;
      const blocked = s.binder.blocked;
      if (s.binder.change(contentChanges, document.getText()) && !blocked) {
        const crossing = contentChanges.some(
          (c) =>
            c.rangeLength > 0 && s.binder.chapterAtRange(c.rangeOffset, c.rangeOffset + c.rangeLength) < 0,
        );
        // A compensating edit creates an extra undo entry which can reintroduce
        // the rejected change. Undo the active edit itself, including on redo.
        // Keep writes blocked until VS Code returns the exact verified text.
        if (
          crossing &&
          reason !== v.TextDocumentChangeReason.Undo &&
          v.window.activeTextEditor?.document === document
        ) {
          try {
            await v.commands.executeCommand('undo', document.uri);
          } catch {
            // A closed editor or failed undo must leave the save guard in place.
          }
          if (!s.binder.blocked) protect();
        }
        if (s.binder.blocked)
          void v.window.showWarningMessage(
            'ConEditor: 境界を変更したため保存を停止しました。元に戻してください。',
          );
      }
      refresh(true);
    }),
    v.workspace.onDidOpenTextDocument((doc) => {
      const s = sessions.get(doc.uri.toString());
      if (s && doc.getText() !== s.saved) {
        s.binder.blocked = true;
        void v.window.showWarningMessage('復元された未保存の編集内容は別タブに退避してください。');
      }
    }),
    v.window.onDidChangeActiveTextEditor(() => refresh()),
    v.window.onDidChangeTextEditorSelection(() => refresh()),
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
    const doc =
      v.workspace.textDocuments.find((d) => d.uri.toString() === s.uri.toString()) ??
      (await v.workspace.openTextDocument(s.uri, { encoding: 'utf8' }));
    const p = doc.positionAt(s.binder.spans[index].start);
    await v.window.showTextDocument(doc, { preview: false, selection: new v.Range(p, p) });
    refresh();
  }
  async function show(binder: Binder, save: Session['save'], title: string, index = 0) {
    const uri = v.Uri.from({ scheme: 'conedit', path: '/' + randomUUID() + '/' + title + '.conedit' });
    const s = { uri, binder, save, saved: binder.text, time: Date.now() };
    sessions.set(uri.toString(), s);
    await focus(s, index);
    return s;
  }
  async function open(input?: v.Uri, forced?: Encoding) {
    const target = input ?? v.window.activeTextEditor?.document.uri;
    if (target?.scheme !== 'file') throw Error('ローカルの .txt、.md またはフォルダーを選択してください。');
    const { folder, sources, index, warning } = readGroup(target.fsPath, forced);
    const id = sessionId(folder, sources);
    const existing = opened.get(id);
    if (existing) return focus(existing, index);
    const unsaved = sources.find((c) => dirty(path.join(folder, c.name)));
    if (unsaved) throw Error(unsaved.name + ' の未保存の変更を先に保存してください。');
    if (warning) void v.window.showWarningMessage('order.xml に重複または存在しないファイルがあります。');
    await present(target.fsPath, folder, sources, index);
  }
  async function present(input: string, folder: string, sources: Source[], index: number) {
    const uri = v.Uri.from({
      scheme: 'conedit',
      path: '/' + randomUUID() + '/ConEditor - ' + path.basename(folder) + '.conedit',
    });
    const { s, remember } = bind(uri, input, folder, sources);
    await remember();
    await focus(s, index);
  }
  async function reinterpret(uri: v.Uri, index: number) {
    const s = session(uri);
    const doc = v.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (!doc || !s.input || !s.folder || !s.sources) return;
    if (doc.isDirty) throw Error('再読込の前に変更を保存するか退避してください。');
    const source = s.sources[index];
    const choices = encodings.flatMap((id) => {
      if (formats[id].prefix !== formats[source.encoding].prefix) return [];
      try {
        const candidate = decode(source.raw, source.name, id);
        return [
          {
            label: formats[id].label,
            description: id === source.encoding ? '現在' : '',
            detail: candidate.body.slice(0, 120),
            candidate,
          },
        ];
      } catch {
        return [];
      }
    });
    const pick = await v.window.showQuickPick(choices, {
      title: source.name + ' の読み込み文字コード（ファイル変更なし）',
    });
    if (!pick || pick.candidate.encoding === source.encoding) return;
    if (doc.isDirty || doc.isClosed || !source.raw.equals(pick.candidate.raw))
      throw Error('対象が変わりました。');
    const { sources } = readGroup(s.input);
    if (JSON.stringify(signature(sources)) !== JSON.stringify(signature(s.sources)))
      throw Error('元ファイルが変更されました。開き直してください。');
    sources[index] = pick.candidate;
    const tab = v.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .find((t) => t.input instanceof v.TabInputText && t.input.uri.toString() === uri.toString());
    await present(s.input, s.folder, sources, index);
    if (tab && !tab.isDirty) await v.window.tabGroups.close(tab, true);
  }
  async function unify() {
    const doc = v.window.activeTextEditor?.document;
    const s = doc && sessions.get(doc.uri.toString());
    if (!doc || !s?.sources) throw Error('結合タブで実行してください。');
    const version = doc.version;
    const bodies = s.binder.verify(doc.getText());
    const choice = await v.window.showQuickPick(
      encodings.map((id) => ({ label: formats[id].label, id })),
      { title: 'すべての章の保存文字コードを選択' },
    );
    if (!choice) return;
    const detail = s.sources.map((c) => c.name + '  ' + formats[c.encoding].label).join('\n');
    if (
      !(await v.window.showWarningMessage(
        s.sources.length + ' 件を ' + choice.label + ' に統一し、編集中の内容も保存しますか？',
        { modal: true, detail: s.folder + '\n' + detail },
        '統一して保存',
      ))
    )
      return;
    if (doc.isClosed || doc.version !== version) throw Error('文書が変わりました。再実行してください。');
    await s.save(bodies, choice.id);
    lenses.fire();
    refresh();
    if (doc.isDirty && doc.version === version && !(await doc.save()))
      throw Error('変換済みです。タブの保存状態を確認してください。');
    void v.window.showInformationMessage(choice.label + ' に統一しました。');
  }
  async function split(input?: v.Uri) {
    const uri = input ?? v.window.activeTextEditor?.document.uri;
    if (uri?.scheme !== 'file' || !/\.(md|txt)$/i.test(uri.fsPath))
      throw Error('分割元の .md または .txt を選んでください。');
    const file = uri.fsPath;
    if (dirty(file)) throw Error('分割元を先に保存してください。');
    const source = decode(fs.readFileSync(file), path.basename(file));
    const level = await v.window.showQuickPick(
      [1, 2, 3, 4, 5, 6].map((n) => ({ label: 'H' + n, description: '#'.repeat(n) + ' 見出し', n })),
      { title: 'このレベルの見出しの直前で分割' },
    );
    if (!level) return;
    const parts = splitMarkdown(source.body, level.n);
    const name = await v.window.showInputBox({
      title: parts.length + ' ファイルの出力先（元ファイルと同じ場所に新規作成）',
      value: path.parse(file).name + '-split',
      validateInput: (x) =>
        !x.trim() || /[\\/:*?"<>|]|[. ]$/.test(x) ? '新規フォルダー名を入力してください。' : undefined,
    });
    if (!name) return;
    const folder = path.join(path.dirname(file), name);
    if (fs.existsSync(folder)) throw Error('出力先が既に存在します。別の名前を選択してください。');
    const detail = parts
      .map((part, i) => String(i + 1) + '. ' + part.split('\n', 1)[0].slice(0, 60))
      .join('\n');
    if (
      !(await v.window.showInformationMessage(
        folder + ' に ' + parts.length + ' 件を作成しますか？',
        { modal: true, detail },
        '分割する',
      ))
    )
      return;
    if (dirty(file) || !fs.readFileSync(file).equals(source.raw))
      throw Error('分割元が変わりました。再実行してください。');
    const files = exportParts(source, parts, folder);
    await open(v.Uri.file(files[0]), source.encoding);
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
          await v.commands.executeCommand(
            'vscode.diff',
            before.uri,
            after.uri,
            entry.label + '  保存前 ↔ 保存予定',
          );
        }
      }
      if (action === '記録を表示')
        await v.commands.executeCommand('revealFileInOS', v.Uri.file(record.file));
      if (action === '現状を維持して記録を削除') discard(record);
    }
  }
  context.subscriptions.push(
    v.commands.registerCommand('coneditor.open', (uri?: v.Uri) => open(uri)),
    v.commands.registerCommand('coneditor.reinterpret', reinterpret),
    v.commands.registerCommand('coneditor.unify', unify),
    v.commands.registerCommand('coneditor.split', split),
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
