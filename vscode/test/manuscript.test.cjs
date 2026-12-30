const { test } = require('node:test');
const assert = require('node:assert/strict');
const { page, plan } = require('../out/manuscript');
const { decode } = require('../out/encoding');
function book(...bodies) {
  return {
    bodies,
    index: 0,
    sources: bodies.map((body, i) => decode(Buffer.from(body), i + '.txt', 'utf8')),
  };
}
const chapter = '0.txt';
const newName = () => '3.txt';
test('pages include unsaved text and maintain offsets across surrogate pairs and repeated hits', () => {
  const m = book('a'.repeat(7999) + '🌸\n' + '花\n'.repeat(41), 'b');
  m.bodies[1] = '未保存';
  assert.ok(page('listChapters', m, {}).chapters[1].dirty);
  const first = page('readChapter', m, { chapter });
  assert.equal(first.nextOffset, 7999);
  assert.equal(first.body + page('readChapter', m, { chapter, offset: first.nextOffset }).body, m.bodies[0]);
  const hits = page('search', m, { query: '花' });
  assert.equal(hits.nextOffset, 40);
  const last = page('search', m, { query: '花', offset: 40 });
  assert.equal(last.hits.length, 1);
  assert.equal(last.hits[0].line, 42);
  assert.throws(() => page('readChapter', m, { chapter: '../book.txt' }));
  assert.throws(() => page('search', m, { query: '' }));
});
test('edits are literal, bounded to each chapter, and validated before applying any change', () => {
  const m = book('aa', 'b');
  const batch = (...edits) => plan('editChapters', m, { edits }, newName);
  const edit = { chapter, find: 'a', replacement: '$&' };
  assert.throws(() => batch(edit));
  assert.throws(() => batch({ ...edit, chapter: '*', find: 'aa\nb', all: true }));
  const multi = { ...edit, chapter: '*', all: true };
  assert.equal(batch(multi).changes.get(chapter), '$&$&');
  assert.throws(() => batch(multi, { ...edit, find: 'z' }));
  m.sources[0].encoding = 'cp932';
  assert.throws(() => batch({ ...multi, replacement: '😀' }));
  assert.throws(() => batch({ ...multi, replacement: '\0' }));
  assert.deepEqual(m.bodies, ['aa', 'b']);
});
test('split preserves every character and rejects invalid lines and positions', () => {
  const m = book('abc\n\ndef', 'end');
  const split = (line) => plan('splitChapter', m, { chapter, line }, newName);
  const p = split(3);
  assert.equal(p.changes.get(chapter) + p.changes.get('3.txt'), m.bodies[0]);
  assert.deepEqual(p.names, [chapter, '3.txt', '1.txt']);
  for (const n of [0, 1, 4, 2.5]) assert.throws(() => split(n));
  assert.throws(() => plan('moveChapter', m, { chapter, position: 3 }, newName));
  assert.throws(() => plan('addChapter', m, { chapter, position: 0 }, newName));
});
