const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { Binder } = require('../out/core');
const { readOrder, load } = require('../out/io');
const { changeOrder, moved, nextName, selectedChapters, validateName } = require('../out/chapters');
function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'conedit-order-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const names = ['A&B_009.txt', 'A&B_010.txt'];
  const file = (name) => path.join(folder, name);
  for (const n of names) fs.writeFileSync(file(n), n);
  return { folder, file, names };
}
test('selection ends at next chapter start and can span empty chapters', () => {
  const b = new Binder(['ab', '', 'c', 'd'].map((body, i) => ({ body, name: String(i) })));
  assert.deepEqual([...selectedChapters(b, [{ from: 0, to: 4 }])], [0, 1]);
  assert.deepEqual(
    [
      ...selectedChapters(b, [
        { from: 0, to: 1 },
        { from: 4, to: 5 },
      ]),
    ],
    [0, 2],
  );
  assert.equal(selectedChapters(b, [{ from: 0, to: 0 }]).size, 0);
});
test('numbering obeys legacy config, preserves unrelated options, rejects collisions', (t) => {
  const { folder, file, names } = fixture(t);
  const config =
    '<BinderConfigulation><Other>keep</Other><NewFilePattern pre="文" suf="_稿" min="12"/></BinderConfigulation>';
  fs.writeFileSync(file('binderConfig.xml'), config);
  assert.equal(nextName(folder, names), '文12_稿.txt');
  assert.equal(nextName(folder, names, names[0]), 'A&B_011.txt');
  for (const n of ['../file.txt', 'CON.txt', 'file.md', names[0], 'other_11.txt'])
    assert.ok(validateName(n, folder, '.txt', names[0]));
  assert.equal(fs.readFileSync(file('binderConfig.xml'), 'utf8'), config);
});
test('append uses natural order, insert and reorder survive reopening', (t) => {
  const { folder, file, names } = fixture(t);
  const added = nextName(folder, names, names[0]);
  changeOrder(folder, names, [...names, added], names[0], added);
  names.push(added);
  assert.ok(!fs.existsSync(file('order.xml')));
  const inserted = nextName(folder, names, names[0]);
  const next = [names[0], inserted, ...names.slice(1)];
  changeOrder(folder, names, next, names[0], inserted);
  assert.deepEqual(readOrder(folder), next);
  const desired = moved(next, 3, 0);
  changeOrder(folder, next, desired, names[0]);
  assert.deepEqual(
    load(file(names[0])).sources.map((s) => s.name),
    desired,
  );
  assert.equal(fs.readFileSync(file(names[0]), 'utf8'), names[0]);
});
test('keep other series and rollback new file if replacing XML fails', (t) => {
  const { folder, file, names } = fixture(t);
  const original = '<ArrayOfString><string>z1.txt</string><string>z2.txt</string></ArrayOfString>';
  fs.writeFileSync(file('order.xml'), original);
  const next = moved(names, 1, 0);
  changeOrder(folder, names, next, names[0]);
  assert.deepEqual(readOrder(folder), ['z1.txt', 'z2.txt', ...next]);
  const added = nextName(folder, names, names[0]);
  t.mock.method(fs, 'renameSync', () => {
    throw Error('locked');
  });
  assert.throws(() => changeOrder(folder, next, [added, ...next], names[0], added), /locked/);
  assert.ok(!fs.existsSync(file(added)));
  assert.deepEqual(readOrder(folder), ['z1.txt', 'z2.txt', ...next]);
  assert.throws(() => changeOrder(folder, names, next, names[0]), /変化/);
});
