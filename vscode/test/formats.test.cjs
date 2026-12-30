const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { encode, decode, encodings } = require('../out/encoding');
const { load, save } = require('../out/io');
const { splitMarkdown, exportParts } = require('../out/markdown');

function temp(t) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'conedit-format-')));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}
const clean = () => false;
const initial = decode(Buffer.from('原稿\r\n'), '元.md');
test('six encodings detected per chapter and preserved after edits, then unified', (t) => {
  const folder = temp(t);
  const root = path.join(folder, 'journal');
  const file = (i) => path.join(folder, '原稿' + i + '.txt');
  for (const [i, k] of encodings.entries())
    fs.writeFileSync(file(i), encode(initial, 'こんにちは\n日本語', k));
  const { sources } = load(file(0));
  assert.deepEqual(
    sources.map((s) => s.encoding),
    encodings,
  );
  const bodies = sources.map((s) => s.body + 'の追加');
  save(root, folder, sources, bodies, clean);
  for (const [i, k] of encodings.entries())
    assert.deepEqual(fs.readFileSync(file(i)), encode(initial, bodies[i], k));
  save(root, folder, sources, bodies, clean, undefined, 'utf8bom');
  assert.ok(load(file(0)).sources.every((s) => s.encoding === 'utf8bom' && s.crlf && s.body === bodies[0]));
});
test('conversion errors cancel whole batch', (t) => {
  const folder = temp(t);
  for (const i of [1, 2]) fs.writeFileSync(path.join(folder, i + '.txt'), '本文' + i);
  const { sources } = load(folder);
  assert.throws(
    () => save(path.join(folder, 'journal'), folder, sources, ['先頭', '😀'], clean, undefined, 'cp932'),
    /😀/,
  );
  assert.deepEqual(load(folder).sources, sources);
});
test('Markdown respects depth, Setext, preamble, nested quotes and fenced code', (t) => {
  const folder = temp(t);
  const text = [
    '前書き',
    '# 大',
    '## 章一',
    '### 項',
    '~~~',
    '## code',
    '~~~',
    '> ## quote',
    '第二章',
    '---',
    '終',
  ].join('\n');
  const parts = splitMarkdown(text, 2);
  assert.equal(parts.length, 3);
  assert.equal(parts.join(''), text);
  assert.equal(parts[2], '第二章\n---\n終');
  assert.throws(() => splitMarkdown(text, 5));
  const output = path.join(folder, 'chapters');
  const files = exportParts(initial, parts, output);
  assert.throws(() => exportParts(initial, parts, output));
  assert.deepEqual(
    load(files[1]).sources.map((s) => s.body),
    parts,
  );
  assert.equal(fs.readFileSync(files[2], 'utf8'), '第二章\r\n---\r\n終');
});
const voice = path.resolve(__dirname, '../../Sample/voice');
test('mixed sample folder including non-numbered CP932 files', { skip: !fs.existsSync(voice) }, () => {
  const { sources } = load(voice);
  assert.equal(sources.filter((s) => s.encoding === 'cp932').length, 2);
  for (const s of sources) assert.deepEqual(encode(s, s.body), s.raw);
});

test('new chapters inherit encoding, BOM and CRLF through empty and single-line saves', (t) => {
  const { changeOrder } = require('../out/chapters');
  for (const encoding of encodings) {
    const folder = temp(t),
      root = path.join(folder, 'journal');
    const base = decode(encode(initial, '本文\n次', encoding), '文1.txt', encoding);
    const name = '文2.txt';
    fs.writeFileSync(path.join(folder, base.name), base.raw);
    changeOrder(folder, [base.name], [base.name, name], base.name, name, 'xml', base);
    const raw = fs.readFileSync(path.join(folder, name));
    assert.deepEqual(raw, encode(base, ''));
    const { sources } = load(folder, () => base);
    assert.equal(sources[1].encoding, encoding);
    assert.equal(sources[1].crlf, true);
    save(root, folder, sources, [base.body, 'one'], clean);
    assert.equal(sources[1].crlf, true);
    save(root, folder, sources, [base.body, 'one\n二'], clean);
    assert.deepEqual(fs.readFileSync(path.join(folder, name)), encode(base, 'one\n二'));
  }
});
