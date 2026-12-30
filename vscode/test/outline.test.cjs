const { test } = require('node:test');
const assert = require('node:assert/strict');
const { outline, chapterInfo, chapterPreview } = require('../out/outline');
const { Binder } = require('../out/core');

test('legacy outline closes sibling and parent ranges at the right lines', () => {
  const tree = outline('文書.TXT', '導入\n!第一部\n* 一章\n**節\n本文\n*二章\n!第二部\n***終章\n*');
  assert.deepEqual(
    tree.map((h) => [h.title, h.line, h.endLine]),
    [
      ['第一部', 1, 5],
      ['第二部', 6, 8],
    ],
  );
  assert.deepEqual(
    tree[0].children.map((h) => [h.title, h.endLine]),
    [
      ['一章', 4],
      ['二章', 5],
    ],
  );
  assert.equal(tree[0].children[0].children[0].title, '節');
  assert.equal(tree[1].children[0].level, 3);
  assert.deepEqual(outline('empty.txt', ''), []);
});

test('markdown hierarchy skips fenced text, lists and quotes and includes setext', () => {
  const tree = outline(
    '文書.md',
    '# H1\n本文\n\nH2\n---\n~~~\n# code\n~~~\n> ## quote\n\n* list\n\n#### nested\n# end',
  );
  assert.deepEqual(
    tree.map((h) => h.title),
    ['H1', 'end'],
  );
  assert.deepEqual(
    tree[0].children.map((h) => h.title),
    ['H2'],
  );
  assert.equal(tree[0].children[0].children[0].line, 12);
  assert.equal(tree[0].endLine, 12);
});

test('preview skips blank lines and indentation and stops at the first line break', () => {
  for (const text of ['', ' \t\n　\r\n']) assert.deepEqual(chapterPreview(text), { line: '', tooltip: '' });
  const line = '最初の 一行';
  assert.deepEqual(chapterPreview('\r\n　\n \t最初の\t一行　\r\n二行目'), { line, tooltip: line });
  assert.equal(chapterPreview('短文\u2028次の行').tooltip, '短文');
});

test('only the tooltip is limited to 30 graphemes, including emoji and combining marks', () => {
  const first = '文'.repeat(28) + 'か\u3099👩‍💻';
  assert.deepEqual(chapterPreview(first), { line: first, tooltip: first });
  const line = first + '続き'.repeat(50);
  assert.deepEqual(chapterPreview(line + '\n次の行'), { line, tooltip: first + '…' });
});

test('chapter sizes match original line endings, dirty state follows edits, undo and save', () => {
  const b = new Binder([
    { name: '1', body: '😀\n' },
    { name: '2', body: '' },
  ]);
  assert.equal(chapterInfo(b, 0, true).size, 4);
  assert.equal(chapterInfo(b, 0, false).size, 3);
  const text = b.text;
  const c = { rangeOffset: text.length, rangeLength: 0, text: 'あ' };
  b.change([c], text + 'あ');
  assert.deepEqual(chapterInfo(b, 1, true), { name: '2', dirty: true, size: 1 });
  assert.equal(chapterInfo(b, 0, true).dirty, false);
  b.change([{ rangeOffset: text.length, rangeLength: 1, text: '' }], text);
  assert.equal(chapterInfo(b, 1, true).dirty, false);
  b.change([c], text + 'あ');
  b.chapters[1].body = 'あ';
  assert.equal(chapterInfo(b, 1, true).dirty, false);
});
