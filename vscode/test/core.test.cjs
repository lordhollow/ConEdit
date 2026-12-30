const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Binder, ordered } = require('../out/core');
const sample = () => new Binder(['😀\n\n', '', '《1.txt》'].map((body, i) => ({ name: i + '.txt', body })));
test('only the separating newline is protected, including around empty chapters', () => {
  const b = sample();
  for (const [i, { start, end }] of b.spans.entries()) {
    assert.equal(b.chapterAtRange(start, end), i);
    assert.equal(b.chapterAtRange(end, end), i);
    if (i) assert.equal(b.chapterAtRange(start - 1, start), -1);
  }
});
test('round trip and simultaneous edits including empty file', () => {
  const b = sample();
  assert.deepEqual(
    b.verify(b.text),
    b.chapters.map((c) => c.body),
  );
  const changes = b.spans.map((s) => ({
    rangeOffset: s.end,
    rangeLength: 0,
    text: '新',
  }));
  let next = b.text;
  for (const c of changes.slice().reverse())
    next = next.slice(0, c.rangeOffset) + '新' + next.slice(c.rangeOffset);
  assert.equal(b.change(changes, next), false);
  assert.deepEqual(b.verify(next), ['😀\n\n新', '新', '《1.txt》新']);
});
test('reject moving boundaries, even with same header count, allow undo', () => {
  const b = sample(),
    original = b.text;
  const moved = original.replace('\n《1.txt》', '《1.txt》\n');
  b.change([{ rangeOffset: 0, rangeLength: original.length, text: moved }], moved);
  assert.throws(() => b.verify(moved));
  assert.throws(() => b.verify(original));
  b.change([], original);
  assert.equal(b.verify(original).length, 3);
  assert.throws(() => b.verify(original + ' '));
});
test('single edits update offsets without reading the full document and still verify before saving', () => {
  const b = sample();
  const initial = b.text;
  const offset = b.spans[1].start;
  const edit = (rangeLength, text) =>
    b.edit([{ rangeOffset: offset, rangeLength, text }], () => assert.fail());
  edit(0, '猫\n🐈');
  assert.equal(b.spans[2].start, offset + 5);
  assert.equal(b.verify(initial.slice(0, offset) + '猫\n🐈' + initial.slice(offset))[1], '猫\n🐈');
  assert.throws(() => b.verify(initial));
  edit(4, '');
  assert.equal(b.verify(initial)[1], '');
});
test('series uses last numeric run and respects explicit ordering', () => {
  const files = ['v_10.txt', 'v_2.txt', 'v_1.txt', 'v_c.txt', 'z_1.txt', 'v_0.md'];
  assert.deepEqual(ordered(files, ['V_2.txt', 'v_2.txt', 'missing'], 'v_1.txt'), [
    'v_2.txt',
    'v_1.txt',
    'v_10.txt',
  ]);
  assert.equal(ordered(files, []).length, 5);
  assert.deepEqual(ordered(['a1-1x.txt', 'a2-3x.txt', 'a1-10x.txt'], [], 'a1-1x.txt'), [
    'a1-1x.txt',
    'a1-10x.txt',
  ]);
});

test('reject a drag across chapters as a batch, allow exact undo and same-content replacement', () => {
  const b = new Binder([
    { name: '1.txt', body: 'abc' },
    { name: '2.txt', body: 'def' },
  ]);
  const original = b.text;
  const moved = 'abefc\nd';
  assert.equal(
    b.edit(
      [
        { rangeOffset: 2, rangeLength: 3, text: '' },
        { rangeOffset: 7, rangeLength: 0, text: 'c\nd' },
      ],
      () => moved,
    ),
    true,
  );
  assert.throws(() => b.verify(moved));
  b.change([], original);
  assert.deepEqual(b.verify(original), ['abc', 'def']);
  assert.equal(
    b.edit([{ rangeOffset: 2, rangeLength: 3, text: 'c\nd' }], () => original),
    false,
  );
  assert.deepEqual(b.verify(original), ['abc', 'def']);
  assert.equal(
    b.edit([{ rangeOffset: 0, rangeLength: 7, text: '' }], () => ''),
    true,
  );
  assert.throws(() => b.verify(''));
});
