import * as v from 'vscode';
import { installSendTo } from './sendTo';
import { createHash, randomUUID } from 'node:crypto';
import { changeLabel } from './changes';
import { installReview } from './review';
import { ExternalChanges } from './external';
import { ensureInactive, execute, history, numbered, prepare, restore } from './operations';
import { installTools } from './copilot';
import { installBackup } from './backup';
import { Binder, ordered, series, SortOrder } from './core';
import * as path from 'node:path';
import {
  operationLock,
  orderFormat,
  OrderPreference,
  discard,
  inspect,
  load,
  records,
  recover,
  save,
  Source,
} from './io';
import { decode, encode, Encoding, encodings, formats } from './encoding';
import { exportParts, splitMarkdown } from './markdown';
import * as fs from 'node:fs';
import { installNavigation } from './navigation';
import { prepareMigration, changeOrder, moved, nextName, selectedChapters, validateName } from './chapters';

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
  crlf?: boolean[];
}

interface Session {
  binder: Binder;
  external?: ExternalChanges;
  remember?: () => Thenable<void>;
  uri: v.Uri;
  time: number;
  saved: string;
  sources?: Source[];
  folder?: string;
  input?: string;
  save: (bodies: string[], target?: Encoding) => Promise<void>;
}

export function activate(context: v.ExtensionContext) {
  installSendTo(context);
  const sessions = new Map<string, Session>();
  const backup = installBackup(context, sessions, open);
  const navigation = installNavigation(context, sessions);
  const root = path.join(context.globalStorageUri.fsPath, 'recovery');
  const key = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const dirty = (file: string) =>
    v.workspace.textDocuments.some(
      (d) => d.uri.scheme === 'file' && d.isDirty && key(d.uri.fsPath) === key(file),
    );
  const opened = new Map<string, Session>();
  const bookmarks = () => context.workspaceState.get<Bookmark[]>('recent', []);
  const preference = (folder: string) =>
    v.workspace.getConfiguration('coneditor', v.Uri.file(folder)).get<OrderPreference>('orderFormat', 'auto');
  const sortOrder = (input: string) =>
    v.workspace.getConfiguration('coneditor', v.Uri.file(input)).get<SortOrder>('sortOrder', 'numeric');
  function readGroup(input: string, forced?: Encoding, added?: { name: string; template: Source }) {
    const previous = bookmarks();
    return load(
      input,
      (folder, name, raw) => {
        if (forced) return forced;
        if (added?.name === name && raw.equals(encode(added.template, ''))) return added.template;
        const hash = digest(raw);
        for (const b of previous) {
          if (b.folder !== folder || !b.encodings) continue;
          const i = b.files.findIndex(([file]) => file === name);
          if (i >= 0)
            return b.files[i][1] === hash
              ? { encoding: b.encodings[i], crlf: b.crlf?.[i] ?? false }
              : undefined;
        }
      },
      preference(input),
      undefined,
      sortOrder(input),
    );
  }
  function tabTitle(input: string, folder: string) {
    if (fs.statSync(input).isDirectory())
      return (path.basename(folder) || path.parse(folder).root.replace(/[\\/]/g, '') || '/') + ': ConEdit';
    const name = path.basename(input);
    const pattern = series(name)?.join('*') ?? '*' + path.extname(name);
    return pattern + ': ConEdit';
  }
  const sessionId = (folder: string, sources: Source[], title: string) =>
    JSON.stringify([folder, title, ...sources.map((c) => c.name)]);
  function bind(uri: v.Uri, input: string, folder: string, sources: Source[]) {
    const title = path.posix.basename(uri.path);
    const binder = new Binder(sources);
    const remember = () =>
      context.workspaceState.update('recent', [
        {
          uri: uri.toString(),
          input,
          folder,
          files: signature(sources),
          encodings: sources.map((c) => c.encoding),
          crlf: sources.map((c) => c.crlf),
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
      remember: () => {
        backup.checkpoint(s);
        return remember();
      },
      async save(bodies, target) {
        if (s.external?.text !== undefined) throw Error('外部変更の反映中です。もう一度保存してください。');
        const modified = sources.flatMap((source, i) =>
          source.body !== bodies[i] || (target && source.encoding !== target) ? [i] : [],
        );
        save(root, folder, sources, bodies, dirty, undefined, target);
        if (v.window.activeTextEditor?.document.uri.toString() === uri.toString()) navigation(modified);
        backup.checkpoint(s);
        await remember();
      },
    };
    sessions.set(uri.toString(), s);
    opened.set(sessionId(folder, sources, title), s);
    s.external = new ExternalChanges(
      folder,
      uri,
      sources,
      (changed) => {
        const cache = new Map(sources.map((c) => [c.name, c]));
        // Recheck only the reported files for ordinary edits and our own saves.
        // A directory or order change, a missing file, manual reload and refocus
        // all require checking membership and order as well.
        if (
          changed?.size &&
          [...changed].every(
            (name) =>
              cache.has(name) && fs.lstatSync(path.join(folder, name), { throwIfNoEntry: false })?.isFile(),
          )
        ) {
          return sources.map((c) => {
            if (!changed.has(c.name)) return c;
            const raw = fs.readFileSync(path.join(folder, c.name));
            return raw.equals(c.raw) ? c : decode(raw, c.name);
          });
        }
        let target = input;
        if (!fs.existsSync(input) && key(path.dirname(input)) === key(folder)) {
          const anchor = path.basename(input);
          const candidates = ordered(
            fs
              .readdirSync(folder, { withFileTypes: true })
              .filter((e) => e.isFile())
              .map((e) => e.name),
            [],
            anchor,
            sortOrder(input),
          );
          const replacement = candidates.find((n) => !!series(anchor) === !!series(n));
          if (replacement) target = path.join(folder, replacement);
          else if (!series(anchor) && /\.txt$/i.test(anchor)) target = folder;
        }
        const group = load(target, undefined, preference(input), cache, sortOrder(input));
        if (key(group.folder) !== key(folder)) throw Error('元フォルダーが変わりました。');
        return group.sources;
      },
      () => {
        s.time = Math.max(Date.now(), s.time + 1);
        events.fire([{ type: v.FileChangeType.Changed, uri }]);
      },
      (next, updated) => {
        const oldId = sessionId(folder, sources, title);
        if (opened.get(oldId) === s) opened.delete(oldId);
        if (
          key(path.dirname(input)) === key(folder) &&
          !updated.some((c) => c.name === path.basename(input))
        ) {
          const hasNumber = !!series(path.basename(input));
          const replacement = updated.find((c) => !!series(c.name) === hasNumber);
          input = s.input = replacement ? path.join(folder, replacement.name) : folder;
        }
        sources.splice(0, sources.length, ...updated);
        opened.set(sessionId(folder, sources, title), s);
        s.binder = next;
        s.saved = next.text;
        void remember();
        lenses.fire();
        for (const editor of v.window.visibleTextEditors) {
          if (editor.document.uri.toString() !== uri.toString()) continue;
          markChapters(editor);
          if (v.window.activeTextEditor === editor) refresh();
        }
      },
      () =>
        !s.binder.blocked &&
        s.binder.text === s.saved &&
        !fs.existsSync(operationLock(root, folder)) &&
        !records(root).some((r) => r.folder === folder),
      () => updates(s),
      () => {
        void reviewChanges(s).catch((e) => v.window.showErrorMessage(String(e)));
      },
    );
    return { s, remember };
  }
  const events = new v.EventEmitter<v.FileChangeEvent[]>();
  const lenses = new v.EventEmitter<void>();
  // CodeLens is rendered asynchronously. Mark empty input lines independently,
  // without putting a placeholder in the document or its undo history.
  const emptyChapter = v.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderWidth: '1px 0 0 0',
    borderStyle: 'solid',
    borderColor: new v.ThemeColor('editorGroup.border'),
    after: {
      contentText: 'ここから本文を入力',
      color: new v.ThemeColor('editorGhostText.foreground'),
      margin: '0 0 0 1em',
    },
  });
  const band = v.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new v.ThemeColor('coneditor.chapterBackground'),
    borderColor: new v.ThemeColor('coneditor.chapterBorder'),
    borderStyle: 'solid',
    borderWidth: '1px 0 0 0',
    rangeBehavior: v.DecorationRangeBehavior.ClosedClosed,
  });
  function markChapters(editor: v.TextEditor) {
    const book = sessions.get(editor.document.uri.toString());
    if (!book) return;
    const { binder } = book;
    const enabled = v.workspace
      .getConfiguration('coneditor', book.folder ? v.Uri.file(book.folder) : null)
      .get('chapterBand', true);
    const bands: v.Range[] = [];
    if (enabled && !binder.blocked) {
      let last = -1;
      for (const range of editor.visibleRanges) {
        const start = editor.document.offsetAt(new v.Position(Math.max(0, range.start.line - 4), 0));
        const end = editor.document.offsetAt(
          new v.Position(Math.min(editor.document.lineCount - 1, range.end.line + 4), 0),
        );
        const from = Math.max(last + 1, binder.chapterAtRange(start, start));
        for (let i = from; i < binder.spans.length && binder.spans[i].start <= end; i++) {
          last = i;
          const p = editor.document.positionAt(binder.spans[i].start);
          bands.push(new v.Range(p, p));
        }
      }
    }
    editor.setDecorations(band, bands);
    const ranges = binder.blocked
      ? []
      : binder.spans.flatMap(({ start, end }) => {
          if (start !== end) return [];
          const p = editor.document.positionAt(start);
          return [new v.Range(p, p)];
        });
    editor.setDecorations(emptyChapter, ranges);
    return bands;
  }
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
  const changesStatus = v.window.createStatusBarItem(v.StatusBarAlignment.Left, 21);
  changesStatus.command = 'coneditor.review';
  changesStatus.tooltip = '章ごとに差分を表示・外部版に戻す・上書き・別名保存';
  function updates(book: { uri: v.Uri }) {
    lenses.fire();
    if (v.window.activeTextEditor?.document.uri.toString() === book.uri.toString()) {
      navigation([], true);
      refresh();
    }
  }
  const reviewChanges = installReview(context, sessions, root, dirty, updates);
  let active = false;
  function refresh(modified: readonly number[] = []) {
    navigation(modified);
    const editor = v.window.activeTextEditor;
    const s = editor && sessions.get(editor.document.uri.toString());
    const count = s?.external?.changes.size;
    if (count) {
      changesStatus.text = '$(diff) 外部変更 ' + count + ' 件';
      changesStatus.show();
    } else changesStatus.hide();
    let start = false,
      end = false,
      crosses = false;
    if (editor && s) {
      const { spans, chapters, blocked } = s.binder;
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
      const label =
        blocked || index < 0
          ? '$(warning) 境界エラー・保存停止'
          : '$(files) ' +
            caption(s, index) +
            '  ' +
            (index + 1) +
            '/' +
            chapters.length +
            ('  章内行 ' +
              (editor.selection.active.line - editor.document.positionAt(spans[index].start).line + 1));
      if (label !== status.text) status.text = label;
    }
    if (active !== !!s) {
      active = !!s;
      if (active) status.show();
      else status.hide();
      void v.commands.executeCommand('setContext', 'coneditor.active', active);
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
  let changingSplit = false;
  async function splitView(split: boolean) {
    const editor = v.window.activeTextEditor;
    if (changingSplit || !editor || !sessions.has(editor.document.uri.toString())) return;
    const group = v.window.tabGroups.activeTabGroup;
    const tab = group.activeTab;
    const stillActive = () =>
      v.window.activeTextEditor === editor &&
      v.window.tabGroups.activeTabGroup === group &&
      group.activeTab === tab;
    changingSplit = true;
    try {
      const key = 'workbench.editor.splitInGroupLayout';
      const config = v.workspace.getConfiguration();
      if (split && config.get(key) !== 'vertical') {
        // The orientation belongs to the workbench, not to a single text editor.
        const workspace = config.inspect(key)?.workspaceValue !== undefined;
        const scope = workspace ? 'このワークスペース' : 'VS Code のユーザー設定';
        const choice = await v.window.showQuickPick(
          [
            {
              label: '上下に変更して分割',
              apply: true,
              detail:
                scope + ' のタブ内分割を上下に変更します。他の文書にも適用され、分割解除後も設定は残ります。',
            },
            { label: 'キャンセル', apply: false },
          ],
          { title: 'タブ内の分割方向を左右から上下に変更しますか？', ignoreFocusOut: true },
        );
        if (!choice?.apply || !stillActive()) return;
        await config.update(
          key,
          'vertical',
          workspace ? v.ConfigurationTarget.Workspace : v.ConfigurationTarget.Global,
        );
      }
      if (!stillActive()) return;
      await v.commands.executeCommand(
        split ? 'workbench.action.splitEditorInGroup' : 'workbench.action.joinEditorInGroup',
        editor.document.uri,
      );
    } finally {
      changingSplit = false;
    }
  }
  const deny = (): never => {
    throw v.FileSystemError.NoPermissions();
  };
  context.subscriptions.push(
    events,
    lenses,
    emptyChapter,
    band,
    v.commands.registerCommand('coneditor.splitInGroup', () => splitView(true)),
    v.commands.registerCommand('coneditor.joinInGroup', () => splitView(false)),
    v.commands.registerCommand('coneditor.wrap', () =>
      v.commands.executeCommand('editor.action.toggleWordWrap'),
    ),
    v.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('coneditor.sortOrder')) {
        for (const s of sessions.values())
          if (s.input && e.affectsConfiguration('coneditor.sortOrder', v.Uri.file(s.input)))
            s.external?.schedule();
      }
      if (e.affectsConfiguration('coneditor.chapterBand')) v.window.visibleTextEditors.forEach(markChapters);
    }),
    v.window.onDidChangeVisibleTextEditors((editors) => editors.forEach(markChapters)),
    v.window.onDidChangeTextEditorVisibleRanges((e) => markChapters(e.textEditor)),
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
          return s.binder.spans.flatMap(({ start }, i) => {
            const p = document.positionAt(start);
            const header = new v.CodeLens(new v.Range(p, p), {
              title: caption(s, i),
              command: s.sources ? 'coneditor.reinterpret' : '',
              arguments: [document.uri, i],
              tooltip: 'この章の文字コードを指定して読み直す',
            });
            const name = s.binder.chapters[i].name;
            const change = s.external?.changes.get(name);
            if (!change) return [header];
            return [
              header,
              new v.CodeLens(header.range, {
                title: changeLabel(change, s.binder.body(i)) + ' ・ 比較と解決',
                command: 'coneditor.review',
                arguments: [{ chapter: name, owner: document.uri.toString() }],
                tooltip: 'この章の外部変更を確認します',
              }),
            ];
          });
        },
      },
    ),
    status,
    changesStatus,
    v.workspace.registerFileSystemProvider(
      'conedit',
      {
        onDidChangeFile: events.event,
        watch: () => new v.Disposable(() => {}),
        stat(uri) {
          const s = session(uri);
          return {
            type: v.FileType.File,
            ctime: 0,
            mtime: s.time,
            size: Buffer.byteLength(s.external?.text ?? s.saved),
          };
        },
        readFile: (uri) => {
          const s = session(uri);
          return Buffer.from(s.external?.text ?? s.saved);
        },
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
      if (!s || s.external?.changed(document) || !contentChanges.length) return;
      // Change offsets refer to the old document, before any line movements.
      const modified = contentChanges.map((c) =>
        s.binder.chapterAtRange(c.rangeOffset, c.rangeOffset + c.rangeLength),
      );
      const blocked = s.binder.blocked;
      if (s.binder.edit(contentChanges, () => document.getText()) && !blocked) {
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
      for (const editor of v.window.visibleTextEditors)
        if (editor.document === document) {
          markChapters(editor);
        }
      if (v.window.activeTextEditor?.document === document) refresh(modified);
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
    {
      dispose() {
        for (const s of sessions.values()) s.external?.dispose();
      },
    },
    v.window.onDidChangeWindowState((e) => {
      if (e.focused) for (const s of sessions.values()) s.external?.schedule();
    }),
    v.workspace.onDidSaveTextDocument((doc) => sessions.get(doc.uri.toString())?.external?.saved()),
    v.commands.registerCommand('coneditor.reload', () => {
      const doc = v.window.activeTextEditor?.document;
      if (doc) sessions.get(doc.uri.toString())?.external?.check(true);
    }),
    v.workspace.onDidCloseTextDocument((doc) => {
      const s = sessions.get(doc.uri.toString());
      if (!s) return;
      backup.close(s, doc);
      s.external?.dispose();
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
    const editor = await v.window.showTextDocument(doc, {
      preview: false,
      preserveFocus: false,
      selection: new v.Range(p, p),
    });
    markChapters(editor);
    refresh();
    return editor;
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
    const { folder, sources, index, warning, format } = readGroup(target.fsPath, forced);
    const title = tabTitle(target.fsPath, folder);
    const id = sessionId(folder, sources, title);
    const active = sessions.get(v.window.activeTextEditor?.document.uri.toString() ?? '');
    const existing =
      active?.folder &&
      active.sources &&
      sessionId(active.folder, active.sources, path.posix.basename(active.uri.path)) === id
        ? active
        : opened.get(id);
    if (existing) return focus(existing, index);
    const unsaved = sources.find((c) => dirty(path.join(folder, c.name)));
    if (unsaved) throw Error(unsaved.name + ' の未保存の変更を先に保存してください。');
    if (warning)
      void v.window.showWarningMessage('order.' + format + ' に重複または存在しないファイルがあります。');
    await present(target.fsPath, folder, sources, index, title);
  }
  async function present(
    input: string,
    folder: string,
    sources: Source[],
    index: number,
    title = tabTitle(input, folder),
  ) {
    const uri = v.Uri.from({
      scheme: 'conedit',
      path: '/' + randomUUID() + '/' + title,
    });
    const { s, remember } = bind(uri, input, folder, sources);
    await remember();
    return focus(s, index);
  }
  function activeChapter(row?: { book?: unknown; index?: number }) {
    const editor = v.window.activeTextEditor;
    const s = editor && sessions.get(editor.document.uri.toString());
    if (!editor || !s?.sources || !s.folder || !s.input || (row?.book && row.book !== s))
      throw Error('対象の結合タブで実行してください。');
    const doc = editor.document;
    const bodies = s.binder.verify(doc.getText());
    const pos = doc.offsetAt(editor.selection.active);
    const index = row?.book === s && row.index !== undefined ? row.index : s.binder.chapterAtRange(pos, pos);
    if (!s.sources[index]) throw Error('対象の章がありません。');
    return { editor, doc, s, bodies, index, sources: s.sources, folder: s.folder, input: s.input };
  }

  async function partial(selection: boolean, row?: { book?: unknown; index?: number }) {
    const { editor, doc, s, bodies, index, sources } = activeChapter(row);
    const targets = selection
      ? selectedChapters(
          s.binder,
          editor.selections.map((r) => ({
            from: doc.offsetAt(r.start),
            to: doc.offsetAt(r.end),
          })),
        )
      : new Set([index]);
    if (!targets.size) throw Error('保存する章の本文を選択してください。');
    const count = sources.filter((c, i) => targets.has(i) && c.body !== bodies[i]).length;
    const remaining = sources.some((c, i) => !targets.has(i) && c.body !== bodies[i]);
    if (!remaining && doc.isDirty) {
      if (!(await doc.save())) throw Error('保存できませんでした。');
    } else if (count) {
      // Keep the editor buffer intact. Only advance the selected on-disk baselines.
      await s.save(sources.map((c, i) => (targets.has(i) ? bodies[i] : c.body)));
      s.saved = new Binder(sources).text;
    }
    v.window.setStatusBarMessage(
      count ? count + ' 章を保存しました。' : '対象の章に変更はありません。',
      2500,
    );
  }

  async function migrate() {
    const { doc, sources, folder, input } = activeChapter();
    if (doc.isDirty) throw Error('結合文書を保存してから変換してください。');
    const names = sources.map((c) => c.name);
    const source = orderFormat(folder, preference(input));
    const exists = fs.existsSync(path.join(folder, 'order.' + source));
    const target = exists
      ? source === 'xml'
        ? 'json'
        : 'xml'
      : await v.window.showQuickPick(['json', 'xml'] as const, { title: '現在の章順を保存する形式' });
    if (target !== 'xml' && target !== 'json') return;
    const anchor = fs.statSync(input).isFile() ? path.basename(input) : undefined;
    const plan = prepareMigration(folder, source, target, names, anchor, sortOrder(input));
    const action = plan.overwrite ? '上書き' : '作成';
    const file = 'order.' + target;
    const accepted = await v.window.showWarningMessage(
      file + ' を' + action + 'しますか？',
      {
        modal: true,
        detail:
          folder +
          '\n' +
          (exists
            ? 'order.' + source + ' は残ります。以降の並べ替えは優先形式だけに反映されます。'
            : '現在の章順を記録します。'),
      },
      action,
    );
    if (!accepted) return;
    if (
      doc.isClosed ||
      doc.isDirty ||
      v.window.activeTextEditor?.document !== doc ||
      ['xml', 'json'].some((f) => dirty(path.join(folder, 'order.' + f))) ||
      orderFormat(folder, preference(input)) !== source ||
      JSON.stringify(readGroup(input).sources.map((c) => c.name)) !== JSON.stringify(names)
    )
      throw Error('章順または編集中のファイルを確認してください。');
    plan.write();
    const current = orderFormat(folder, preference(input));
    const choice = await v.window.showInformationMessage(
      file + ' を' + action + 'しました。現在の優先形式は ' + current.toUpperCase() + ' です。',
      '優先形式を設定',
    );
    if (choice) await v.commands.executeCommand('workbench.action.openSettings', 'coneditor.orderFormat');
  }
  async function manage(
    action: 'append' | 'insert' | 'up' | 'down' | 'move',
    row?: { book?: unknown; index?: number },
  ) {
    const state = activeChapter(row);
    const { doc, index, sources, folder, input } = state;
    const names = sources.map((c) => c.name);
    const anchor = fs.statSync(input).isFile() ? path.basename(fs.realpathSync.native(input)) : undefined;
    const version = doc.version;
    let next = names.slice(),
      added: string | undefined,
      position = index;
    if (action === 'append' || action === 'insert') {
      position = action === 'append' ? names.length : index;
      const value = nextName(folder, names, anchor);
      added = await v.window.showInputBox({
        title: action === 'append' ? '末尾に章を追加' : names[index] + ' の直前に章を挿入',
        prompt: '新しいファイル名（自動採番）',
        value,
        valueSelection: [0, value.length - path.extname(value).length],
        validateInput: (n) => validateName(n, folder, path.extname(names[0]), anchor),
      });
      if (!added) return;
      next.splice(position, 0, added);
    } else {
      if (action === 'move') {
        const choice = await v.window.showQuickPick(
          names.map((name, i) => ({ label: i + 1 + ' 番目', description: name, i })),
          { title: names[index] + ' の移動後の位置' },
        );
        if (!choice) return;
        position = choice.i;
      } else position += action === 'up' ? -1 : 1;
      if (position === index || position < 0 || position >= names.length) return;
      next = moved(names, index, position);
    }
    if (doc.isDirty) {
      if (
        !(await v.window.showWarningMessage(
          '章の構成を変更する前に、結合タブを保存しますか？',
          { modal: true },
          '保存して続行',
        ))
      )
        return;
      if (doc.version !== version || !(await doc.save())) return;
    }
    await restructure(state, version, next, position, added);
  }
  type ChapterState = ReturnType<typeof activeChapter>;
  function verifyDisk({ s, input, folder, sources }: ChapterState) {
    if (
      s.external?.text !== undefined ||
      fs.existsSync(operationLock(root, folder)) ||
      dirty(path.join(folder, 'order.' + orderFormat(folder, preference(input)))) ||
      records(root).some((r) => r.folder === folder) ||
      sources.some((c) => dirty(path.join(folder, c.name))) ||
      JSON.stringify(signature(readGroup(input).sources)) !== JSON.stringify(signature(sources))
    )
      throw Error(
        '未保存の元ファイル、外部変更または中断した保存があります。確認してから再実行してください。',
      );
  }
  installTools(
    context,
    activeChapter,
    verifyDisk,
    ({ s, doc }) => backup.beforeEdit(s, doc),
    (state, proposal) => {
      const { index, position, added } = proposal.structure!;
      return restructure({ ...state, index }, state.doc.version, proposal.names, position, added);
    },
  );
  async function restructure(
    state: ChapterState,
    version: number,
    next: string[],
    position: number,
    added?: string,
  ) {
    const { doc, s, sources, folder, input, index } = state;
    const names = sources.map((c) => c.name);
    const anchor = fs.statSync(input).isFile() ? path.basename(fs.realpathSync.native(input)) : undefined;
    if (
      doc.isClosed ||
      doc.isDirty ||
      doc.getText() !== s.saved ||
      doc.version !== version ||
      v.window.activeTextEditor?.document !== doc
    )
      throw Error('結合タブの状態が変わりました。確認してから再実行してください。');
    verifyDisk(state);
    const tabs = v.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => t.input instanceof v.TabInputText && t.input.uri.toString() === s.uri.toString());
    const template = sources[index];
    changeOrder(
      folder,
      names,
      next,
      anchor,
      added,
      orderFormat(folder, preference(input)),
      template,
      sortOrder(input),
    );
    const { sources: updated } = readGroup(input, undefined, added ? { name: added, template } : undefined);
    const editor = await present(input, folder, updated, position);
    for (const tab of tabs) if (!tab.isDirty) await v.window.tabGroups.close(tab, true);
    if (v.window.activeTextEditor !== editor) return;
    lenses.fire();
    if (!added) return editor;
    await v.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    if (v.window.activeTextEditor === editor) {
      editor.revealRange(editor.selection, v.TextEditorRevealType.InCenter);
    }
    return editor;
  }
  const operations = path.join(root, 'chapters');
  const occupied = (file: string) =>
    dirty(file) ||
    v.workspace.textDocuments.some((d) => {
      const session = sessions.get(d.uri.toString());
      return d.isDirty && session?.folder === path.dirname(file);
    });
  async function changeFiles(
    rename: boolean,
    row?: { book?: unknown; index?: number },
    test?: { pattern?: string; accept: boolean },
  ) {
    const state = activeChapter(row);
    const { doc, folder, sources, index, input, s } = state;
    const version = doc.version;
    if (doc.isDirty) throw Error('章の削除・一括リネームの前に結合タブを保存してください。');
    if (!rename && sources.length === 1) throw Error('最後の1章は削除できません。');
    const anchor = fs.statSync(input).isFile() ? path.basename(input) : undefined;
    const ext = path.extname(sources[index].name);
    const [prefix, suffix] = series(anchor ?? sources[index].name) ?? ['chapter_', ext];
    const pattern = rename
      ? (test?.pattern ??
        (await v.window.showInputBox({
          title: '結合タブの全章を現在の章順でリネーム',
          prompt: '開始番号と桁数を {001} のように指定してください。拡張子は維持します。',
          value: prefix + '{001}' + suffix,
          validateInput: (value) => {
            try {
              numbered(value, sources.length, ext);
            } catch (e) {
              return String(e);
            }
          },
        })))
      : undefined;
    if (rename && !pattern) return;
    const fmt = orderFormat(folder, preference(input)),
      sort = sortOrder(input);
    const { operation, names, target } = prepare(folder, sources, index, pattern, anchor, fmt, sort);
    const list = rename ? sources.map((source, i) => source.name + ' → ' + names[i]) : [sources[index].name];
    if (!test && rename) {
      const items = [
        { label: '変更内容を確認して次へ', description: sources.length + ' 章' },
        ...list.map((label) => ({ label })),
      ];
      if (
        (await v.window.showQuickPick(items, {
          title: '一括リネームのプレビュー（実行するには先頭を選択）',
        })) !== items[0]
      )
        return;
    }
    const action = rename ? '一括リネーム' : '章を削除';
    const orders = operation.items.filter((i) => /^order\.(xml|json)$/.test(i.name)).map((i) => i.name);
    const detail = [
      folder,
      ...list.slice(0, 6),
      ...(list.length > 6 ? ['ほか ' + (list.length - 6) + ' 章'] : []),
      ...(orders.length ? ['章順の更新  ' + orders.join('、')] : []),
      '復元用の原稿を拡張専用領域に保存します。',
    ].join('\n');
    if (
      !(test
        ? test.accept
        : await v.window.showWarningMessage(action + 'しますか？', { modal: true, detail }, action))
    )
      return;
    if (
      doc.isClosed ||
      doc.isDirty ||
      doc.version !== version ||
      doc.getText() !== s.saved ||
      s.sources !== sources ||
      v.window.activeTextEditor?.document !== doc ||
      orderFormat(folder, preference(input)) !== fmt ||
      sortOrder(input) !== sort
    )
      throw Error('結合タブの状態が変わりました。');
    verifyDisk(state);
    const latest = prepare(folder, sources, index, pattern, anchor, fmt, sort);
    if (JSON.stringify(latest.operation.items) !== JSON.stringify(operation.items))
      throw Error('元ファイルが変わりました。');
    const tabs = v.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => t.input instanceof v.TabInputText && t.input.uri.toString() === s.uri.toString());
    execute(operations, operation, occupied);
    const next = target ? path.join(folder, target) : folder;
    const hints = new Map(names.map((name, i) => [name, sources[rename || i < index ? i : i + 1]]));
    const updated = load(
      next,
      (_folder, name, raw) => {
        const source = hints.get(name);
        return source?.raw.equals(raw) ? source : undefined;
      },
      preference(next),
      undefined,
      sortOrder(next),
    ).sources;
    await present(next, folder, updated, Math.min(index, updated.length - 1));
    for (const tab of tabs) if (!tab.isDirty) await v.window.tabGroups.close(tab, true);
    v.window.setStatusBarMessage(
      'ConEditor: ' + action + 'しました。「削除・一括リネームを復元」から戻せます。',
      7000,
    );
  }
  async function restoreFiles(test = false) {
    const choices = history(operations).map((r) => ({
      label: (r.pending ? '中断  ' : '') + r.op.label,
      description: new Date(r.op.time).toLocaleString('ja-JP'),
      detail: r.op.folder,
      r,
    }));
    if (!choices.length) {
      void v.window.showInformationMessage('章操作の記録はありません。');
      return;
    }
    const selected = test
      ? choices[0]
      : await v.window.showQuickPick(choices, { title: '削除・一括リネームを復元' });
    if (!selected) return;
    const { r } = selected;
    const restoreLabel = '操作前に戻す',
      remove = '復元記録を削除',
      copy = '別フォルダーに取り出す';
    const action = test
      ? restoreLabel
      : await v.window.showQuickPick([restoreLabel, copy, remove], { title: selected.label });
    if (!action) return;
    if (action === copy) {
      const dir = (
        await v.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false })
      )?.[0];
      if (dir?.scheme !== 'file') return;
      const output = path.join(dir.fsPath, 'ConEditor-' + randomUUID());
      fs.mkdirSync(output);
      for (const item of r.op.items)
        if (item.before !== null)
          fs.writeFileSync(path.join(output, item.name), Buffer.from(item.before, 'base64'), { flag: 'wx' });
      void v.window.showInformationMessage('変更対象の元ファイルを取り出しました。' + output);
      return;
    }
    if (
      !test &&
      !(await v.window.showWarningMessage(
        action + ' 続行しますか？',
        {
          modal: true,
          detail:
            selected.label +
            '\n' +
            r.op.folder +
            '\n' +
            (action === remove
              ? '原稿を変更せず、復元記録を完全に削除します。'
              : '操作後の変更がある場合は停止します。'),
        },
        action,
      ))
    )
      return;
    if (action === remove) {
      ensureInactive(r);
      if (fs.readFileSync(r.file, 'utf8') !== JSON.stringify(r.op)) throw Error('記録が変更されました。');
      fs.unlinkSync(r.file);
      return;
    }
    if (records(root).some((j) => j.folder === r.op.folder)) throw Error('中断した保存を確認してください。');
    const doc = v.window.activeTextEditor?.document;
    const book = doc && sessions.get(doc.uri.toString());
    const { folder, original, target } = r.op;
    const reopen = book?.input && key(book.input) === key(target ? path.join(folder, target) : folder);
    const tabs = reopen
      ? v.window.tabGroups.all
          .flatMap((g) => g.tabs)
          .filter((t) => t.input instanceof v.TabInputText && t.input.uri.toString() === doc?.uri.toString())
      : [];
    restore(r, occupied);
    if (reopen) {
      const input = original ? path.join(folder, original) : folder;
      const group = readGroup(input);
      await present(input, folder, group.sources, group.index);
      for (const tab of tabs) if (!tab.isDirty) await v.window.tabGroups.close(tab, true);
    }
    v.window.setStatusBarMessage('ConEditor: 章操作を復元しました。', 5000);
  }
  context.subscriptions.push(
    v.commands.registerCommand('coneditor.deleteChapter', (row) => changeFiles(false, row)),
    v.commands.registerCommand('coneditor.renameChapters', (row) => changeFiles(true, row)),
    v.commands.registerCommand('coneditor.restoreChapters', () => restoreFiles()),
  );
  if (context.extensionMode === v.ExtensionMode.Test)
    context.subscriptions.push(
      v.commands.registerCommand('coneditor.testFiles', (pattern: string | undefined, accept: boolean) =>
        changeFiles(!!pattern, undefined, { pattern, accept }),
      ),
      v.commands.registerCommand('coneditor.testRestoreFiles', () => restoreFiles(true)),
    );
  if (fs.existsSync(operations) && fs.readdirSync(operations).some((n) => n.endsWith('.pending')))
    void v.window.showWarningMessage('中断した章操作があります。', '確認').then((a) => {
      if (a) return restoreFiles();
    });
  async function reinterpret(uri: v.Uri, index: number) {
    const s = session(uri);
    const doc = v.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (!doc || !s.input || !s.folder || !s.sources) return;
    if (doc.isDirty) throw Error('再読込の前に変更を保存するか退避してください。');
    const source = s.sources[index];
    const choices = encodings.flatMap((id) => {
      if (formats[id].prefix !== formats[source.encoding].prefix) return [];
      try {
        const candidate = decode(source.raw, source.name, id, source.crlf);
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
          const before = await v.workspace.openTextDocument({
            content: decode(entry.job.before, entry.label, entry.job.originalEncoding).body,
          });
          const after = await v.workspace.openTextDocument({
            content: decode(entry.job.after, entry.label, entry.job.savedEncoding).body,
          });
          await v.commands.executeCommand(
            'vscode.diff',
            before.uri,
            after.uri,
            entry.label + '  保存前 ↔ 保存予定',
          );
        }
      }
      if (action === '記録を表示') await v.commands.executeCommand('revealFileInOS', v.Uri.file(record.file));
      if (action === '現状を維持して記録を削除') discard(record);
    }
  }
  context.subscriptions.push(
    v.commands.registerCommand('coneditor.convertOrder', migrate),
    v.commands.registerCommand('coneditor.open', (uri?: v.Uri) => open(uri)),
    v.commands.registerCommand('coneditor.saveChapter', (row) => partial(false, row)),
    v.commands.registerCommand('coneditor.saveSelection', () => partial(true)),
    ...(['append', 'insert', 'up', 'down', 'move'] as const).map((action) =>
      v.commands.registerCommand('coneditor.' + action, (row) => manage(action, row)),
    ),
    v.commands.registerCommand('coneditor.reinterpret', reinterpret),
    v.commands.registerCommand('coneditor.unify', unify),
    v.commands.registerCommand('coneditor.split', split),
    v.commands.registerCommand('coneditor.recover', review),
    v.window.registerUriHandler({
      async handleUri(uri) {
        if (uri.path !== '/open' || !/^[a-zA-Z0-9_-]+$/.test(uri.query)) return;
        const file = Buffer.from(uri.query, 'base64url').toString('utf8');
        if (
          !/^[a-z]:\\[^:\r\n\0]+$/i.test(file) ||
          (!/\.(txt|md)$/i.test(file) && !fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory())
        )
          return;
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
  if (context.extensionMode === v.ExtensionMode.Test) {
    context.subscriptions.push(
      v.commands.registerCommand('coneditor.testRestore', backup.restore),
      v.commands.registerCommand(
        'coneditor.testReview',
        (name: string, action: NonNullable<Parameters<typeof reviewChanges>[2]>['action'], file?: string) => {
          const s = sessions.get(v.window.activeTextEditor!.document.uri.toString())!;
          if (!action) return [...s.external!.changes].map(([n, c]) => [n, c.applied]);
          return reviewChanges(s, name, { action, file });
        },
      ),
    );
  }
  if (context.extensionMode !== v.ExtensionMode.Production) {
    context.subscriptions.push(
      v.commands.registerCommand('coneditor.inspectBands', () =>
        markChapters(v.window.activeTextEditor!)?.map((r) => r.start.line),
      ),
      v.commands.registerCommand('coneditor.inspectStatus', () => status.text),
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
