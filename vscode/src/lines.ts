import * as v from 'vscode';
import { Binder } from './core';

type Book = { binder: Binder; folder?: string };
export function perChapter(book: Book) {
  return (
    v.workspace
      .getConfiguration('coneditor', book.folder ? v.Uri.file(book.folder) : undefined)
      .get('lineNumbers') === 'chapter'
  );
}

// Decorations live only in the view. Positions, selections, saved bytes and
// the built-in Go to Line command always refer to the unmodified document.
export function installLines(
  context: v.ExtensionContext,
  books: ReadonlyMap<string, Book>,
  refresh: () => void,
) {
  const label = v.window.createTextEditorDecorationType({
    rangeBehavior: v.DecorationRangeBehavior.ClosedClosed,
  });
  const previous = new Map<v.TextEditor, v.TextEditorLineNumbersStyle>();
  function decorations(editor: v.TextEditor) {
    const doc = editor.document;
    const book = books.get(doc.uri.toString());
    const result: v.DecorationOptions[] = [];
    if (!book || book.binder.blocked || !perChapter(book)) return result;
    const { binder } = book;
    const digits = Math.max(3, String(doc.lineCount).length);
    let last = -1;
    for (const range of editor.visibleRanges) {
      const from = Math.max(last + 1, range.start.line - 5),
        to = Math.min(doc.lineCount - 1, range.end.line + 5);
      if (from > to) continue;
      let index = binder.chapterAtRange(
        doc.offsetAt(new v.Position(from, 0)),
        doc.offsetAt(new v.Position(from, 0)),
      );
      if (index < 0) continue;
      let first = doc.positionAt(binder.spans[index].start).line;
      for (let line = from; line <= to; line++) {
        const p = new v.Position(line, 0);
        if (doc.offsetAt(p) > binder.spans[index].end) {
          if (++index >= binder.spans.length) break;
          first = line;
        }
        const contentText = String(line - first + 1).padStart(digits, '\u2007');
        result.push({
          range: new v.Range(p, p),
          renderOptions: {
            before: {
              contentText,
              width: digits + 'ch',
              margin: '0 1.2ch 0 0',
              color: new v.ThemeColor('editorLineNumber.foreground'),
            },
          },
        });
      }
      last = to;
    }
    return result;
  }
  function paint(editor: v.TextEditor) {
    const book = books.get(editor.document.uri.toString());
    if (book && perChapter(book) && !book.binder.blocked) {
      if (!previous.has(editor))
        previous.set(editor, editor.options.lineNumbers ?? v.TextEditorLineNumbersStyle.On);
      if (editor.options.lineNumbers !== v.TextEditorLineNumbersStyle.Off)
        editor.options = { lineNumbers: v.TextEditorLineNumbersStyle.Off };
      editor.setDecorations(label, decorations(editor));
    } else if (previous.has(editor)) {
      editor.setDecorations(label, []);
      editor.options = { lineNumbers: previous.get(editor) };
      previous.delete(editor);
    }
  }
  function repaint() {
    for (const e of previous.keys()) if (!v.window.visibleTextEditors.includes(e)) previous.delete(e);
    v.window.visibleTextEditors.forEach(paint);
  }
  context.subscriptions.push(
    label,
    v.window.onDidChangeVisibleTextEditors(repaint),
    v.window.onDidChangeTextEditorVisibleRanges((e) => paint(e.textEditor)),
    v.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('coneditor.lineNumbers') || e.affectsConfiguration('editor.lineNumbers')) {
        repaint();
        refresh();
      }
    }),
    {
      dispose() {
        for (const [editor, lineNumbers] of previous) editor.options = { lineNumbers };
        previous.clear();
      },
    },
  );
  repaint();
  return { paint, decorations };
}
