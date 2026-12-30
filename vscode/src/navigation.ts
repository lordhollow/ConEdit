import * as v from 'vscode';
import * as path from 'node:path';
import { changeLabel, ChapterChange } from './changes';
import { Binder } from './core';
import { formats, Source } from './encoding';
import { chapterInfo, chapterPreview, Heading, outline } from './outline';

interface Book {
  uri: v.Uri;
  binder: Binder;
  folder?: string;
  sources?: Source[];
  external?: { changes: Map<string, ChapterChange> };
}
interface Row {
  book: Book;
  index: number;
  current: boolean;
}

function symbols(document: v.TextDocument, book: Book) {
  const { binder } = book;
  if (binder.blocked || binder.text !== document.getText()) return [];
  const bodies = binder.bodies();
  return binder.spans.map(({ start, end }, i) => {
    const chapter = binder.chapters[i];
    const first = document.positionAt(start),
      last = document.positionAt(end);
    const parent = new v.DocumentSymbol(
      chapter.name,
      '',
      v.SymbolKind.File,
      new v.Range(first, last),
      new v.Range(first, first),
    );
    function symbol(h: Heading): v.DocumentSymbol {
      const selection = document.lineAt(first.line + h.line).range;
      const range = new v.Range(selection.start, document.lineAt(first.line + h.endLine).range.end);
      const entry = new v.DocumentSymbol(h.title, '', v.SymbolKind.String, range, selection);
      entry.children = h.children.map(symbol);
      return entry;
    }
    parent.children = outline(chapter.name, bodies[i]).map(symbol);
    return parent;
  });
}

function item({ book, index, current }: Row, showPreview = true) {
  const source = book.sources?.[index];
  const { name, size, dirty } = chapterInfo(book.binder, index, source?.crlf ?? false);
  const row = new v.TreeItem(name);
  row.id = book.uri.toString() + '#' + index;
  const change = book.external?.changes.get(name);
  if (change) row.contextValue = 'changed';
  const summary =
    (change ? changeLabel(change, book.binder.body(index)) + '  ' : '') +
    (dirty ? '● ' : '') +
    size.toLocaleString('ja-JP') +
    ' 字';
  const config = showPreview
    ? v.workspace.getConfiguration('coneditor', book.folder ? v.Uri.file(book.folder) : undefined)
    : undefined;
  const show = config?.get('chapterPreview', true);
  const limit = config?.get('tooltipLength', 30) ?? 0;
  const preview = show || limit ? chapterPreview(book.binder.body(index), limit) : undefined;
  row.description = show && preview?.line ? summary + '  ' + preview.line : summary;
  row.iconPath = current
    ? new v.ThemeIcon('arrow-right', new v.ThemeColor('textLink.foreground'))
    : new v.ThemeIcon(dirty ? 'edit' : 'file-text');
  if (change)
    row.iconPath = new v.ThemeIcon(
      change.applied ? 'diff' : 'warning',
      new v.ThemeColor(change.applied ? 'textLink.foreground' : 'editorWarning.foreground'),
    );
  row.tooltip = [
    ...(change ? ['右クリックで外部変更を比較・解決'] : []),
    current ? name + '（現在の章）' : name,
    dirty ? '未保存' : '保存済み',
    summary,
    ...(preview?.tooltip ? [preview.tooltip] : []),
    ...(source
      ? [formats[source.encoding].label, source.raw.length.toLocaleString('ja-JP') + ' バイト（保存時）']
      : []),
  ].join('\n');
  row.command = { command: 'coneditor.jump', title: '章の先頭へ移動', arguments: [index, book.uri] };
  return row;
}

export function installNavigation(context: v.ExtensionContext, books: ReadonlyMap<string, Book>) {
  const changed = new v.EventEmitter<Row[] | undefined>();
  let rows: Row[] = [];
  let current = -1;
  let lastBinder: Binder | undefined;
  const view = v.window.createTreeView<Row>('coneditor.chapters', {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getChildren: (parent) => (parent ? [] : rows),
      getParent: () => undefined,
      getTreeItem: item,
    },
  });
  let timer: NodeJS.Timeout | undefined;
  function follow() {
    clearTimeout(timer);
    const row = rows[current];
    if (!row || !view.visible) return;
    if (
      !v.workspace
        .getConfiguration('coneditor', row.book.folder ? v.Uri.file(row.book.folder) : null)
        .get('followChapter', true)
    )
      return;
    // Let the tree refresh first. Never reopen a hidden sidebar or steal focus from the editor.
    timer = setTimeout(async () => {
      if (
        !view.visible ||
        rows[current] !== row ||
        v.window.activeTextEditor?.document.uri.toString() !== row.book.uri.toString()
      )
        return;
      try {
        await view.reveal(row, { select: true, focus: false, expand: false });
      } catch (error) {
        if (view.visible && rows[current] === row)
          console.warn('ConEditor: 章一覧の追従に失敗しました', error);
      }
    }, 120);
  }
  context.subscriptions.push(view.onDidChangeVisibility(follow), { dispose: () => clearTimeout(timer) });

  if (context.extensionMode === v.ExtensionMode.Test) {
    context.subscriptions.push(
      v.commands.registerCommand('coneditor.testFollow', () =>
        view.visible ? view.selection[0]?.index : -1,
      ),
      v.commands.registerCommand('coneditor.testChapterPreview', (index: number) => {
        const { description, tooltip } = item(rows[index]);
        return { description, tooltip };
      }),
    );
  }

  function update(modified: readonly number[] = [], reset = false) {
    const editor = v.window.activeTextEditor;
    const book = editor && books.get(editor.document.uri.toString());
    const offset = editor?.document.offsetAt(editor.selection.active);
    const index =
      book && !book.binder.blocked && offset !== undefined ? book.binder.chapterAtRange(offset, offset) : -1;
    if (reset || book !== rows[0]?.book || book?.binder !== lastBinder) {
      lastBinder = book?.binder;
      current = index;
      rows = book ? book.binder.chapters.map((_, i) => ({ book, index: i, current: i === index })) : [];
      changed.fire(undefined);
      follow();
      return;
    }
    const updates = new Set(modified);
    if (current !== index) {
      updates.add(current);
      updates.add(index);
      current = index;
      follow();
    }
    const affected: Row[] = [];
    for (const i of updates) {
      if (!rows[i]) continue;
      rows[i].current = i === current;
      affected.push(rows[i]);
    }
    if (affected.length) changed.fire(affected);
  }
  async function jump(index: number, uri?: v.Uri) {
    const editor = v.window.activeTextEditor;
    const book = editor && books.get(editor.document.uri.toString());
    if (!editor || !book || book.binder.blocked || (uri && uri.toString() !== book.uri.toString())) return;
    const span = book.binder.spans[index];
    if (!span) return;
    const pos = editor.document.positionAt(span.start);
    await v.window.showTextDocument(editor.document, {
      viewColumn: editor.viewColumn,
      preview: false,
      selection: new v.Range(pos, pos),
    });
  }
  async function pick() {
    const choices = rows.map((row) => {
      const entry = item(row, false);
      return { label: entry.label as string, description: String(entry.description), row };
    });
    const result = await v.window.showQuickPick(choices, { title: '章へ移動' });
    if (result) await jump(result.row.index, result.row.book.uri);
  }
  async function original() {
    const editor = v.window.activeTextEditor;
    const book = editor && books.get(editor.document.uri.toString());
    if (!editor || !book?.folder || !book.sources || book.binder.blocked) return;
    const pos = editor.selection.active;
    const index = book.binder.chapterAtRange(editor.document.offsetAt(pos), editor.document.offsetAt(pos));
    if (index < 0) return;
    const source = book.sources[index];
    const uri = v.Uri.file(path.join(book.folder, source.name));
    const encoding = {
      cp932: 'shiftjis',
      eucjp: 'eucjp',
      utf8bom: 'utf8',
      utf8: 'utf8',
      utf16le: 'utf16le',
      utf16be: 'utf16be',
    }[source.encoding];
    const start = editor.document.positionAt(book.binder.spans[index].start);
    const local = new v.Position(pos.line - start.line, pos.character);
    const existing = v.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    const doc = existing?.isDirty ? existing : await v.workspace.openTextDocument(uri, { encoding });
    const target = doc.validatePosition(local);
    await v.window.showTextDocument(doc, { preview: false, selection: new v.Range(target, target) });
    if (doc.isDirty || chapterInfo(book.binder, index, source.crlf).dirty)
      v.window.setStatusBarMessage(
        'ConEditor: 未保存の変更があるため、元ファイルと行位置が異なる場合があります。',
        5000,
      );
  }
  context.subscriptions.push(
    view,
    changed,
    v.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('coneditor.followChapter')) follow();
      if (
        e.affectsConfiguration('coneditor.chapterPreview') ||
        e.affectsConfiguration('coneditor.tooltipLength')
      )
        changed.fire(undefined);
    }),
    v.commands.registerCommand('coneditor.jump', jump),
    v.commands.registerCommand('coneditor.pickChapter', pick),
    v.commands.registerCommand('coneditor.openOriginal', original),
    v.languages.registerDocumentSymbolProvider(
      { scheme: 'conedit' },
      {
        provideDocumentSymbols(document) {
          const book = books.get(document.uri.toString());
          return book ? symbols(document, book) : [];
        },
      },
    ),
  );
  return update;
}
