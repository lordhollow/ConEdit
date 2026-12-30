const { test } = require('node:test'),
  assert = require('node:assert/strict');
const { collectChanges, changeLabel } = require('../out/changes');
const { decode } = require('../out/encoding');
const source = (name, text) => decode(Buffer.from(text), name);
test('snapshots keep both sides after saving, repeated detection and dismissal', () => {
  const a = source('a.txt', 'one'),
    b = source('a.txt', 'two');
  const pending = collectChanges(new Map(), [a], [b], false);
  const change = pending.get(a.name);
  assert.equal(changeLabel(change, 'local'), '競合');
  assert.equal(changeLabel(change, 'one'), '外部変更');
  assert.equal(collectChanges(pending, [a], [{ ...b }], false).get('a.txt'), change);
  assert.equal(collectChanges(pending, [a], [a], false).size, 0);
  const done = collectChanges(pending, [a], [b], true);
  a.body = b.body = 'changed';
  const kept = collectChanges(done, [b], [b], false).get('a.txt');
  assert.equal(kept.before.body, 'one');
  assert.equal(kept.disk.body, 'two');
  assert.equal(changeLabel(kept), '外部反映済');
});
test('added, removed, encoding-only and reordered chapters', () => {
  const a = source('a', 'a'),
    b = source('b', 'b'),
    c = source('c', 'c');
  const d = collectChanges(new Map(), [a, b], [c, b], true);
  assert.equal(changeLabel(d.get('a')), '外部削除');
  assert.equal(changeLabel(d.get('c')), '外部追加');
  assert.equal(collectChanges(new Map(), [a, b], [b, a], true).size, 0);
  assert.equal(collectChanges(new Map(), [a], [source('a', '\ufeffa')], true).size, 1);
});
