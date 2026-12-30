const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  os = require('node:os'),
  fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { load, readOrder, save } = require('../out/io');
const { prepare, execute, restore, history, numbered } = require('../out/operations');
const free = () => false;
function fixture(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'conedit-ops-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (n) => path.join(dir, n);
  fs.writeFileSync(file('a1.txt'), Buffer.from('93fa967b0d0a', 'hex'));
  fs.writeFileSync(file('a2.txt'), '\ufeff第二章');
  fs.writeFileSync(file('a3.txt'), '3');
  fs.writeFileSync(file('other.txt'), 'other');
  fs.writeFileSync(file('order.json'), '["a2.txt","other.txt","a1.txt","a3.txt"]');
  fs.writeFileSync(
    file('order.xml'),
    '<ArrayOfString><string>a1.txt</string><string>a2.txt</string></ArrayOfString>',
  );
  const { sources } = load(file('a1.txt'));
  const root = file('recovery/chapters');
  const plan = (pattern, index = 0) =>
    prepare(dir, sources, index, pattern, 'a1.txt', 'json', 'numeric').operation;
  const snapshot = () =>
    Object.fromEntries(
      fs
        .readdirSync(dir)
        .filter((n) => n !== 'recovery')
        .map((n) => [n, fs.readFileSync(file(n))]),
    );
  return { file, dir, root, sources, plan, snapshot };
}
test('reversible overlapping rename preserves raw bytes, order files and unrelated entries', (t) => {
  const { root, dir, file, plan, snapshot } = fixture(t);
  const original = snapshot();
  execute(root, plan('a{1}.txt'), free);
  assert.deepEqual(readOrder(dir), ['a1.txt', 'other.txt', 'a2.txt', 'a3.txt']);
  assert.deepEqual(readOrder(dir, 'xml'), ['a2.txt', 'a1.txt']);
  assert.deepEqual(fs.readFileSync(file('a2.txt')), original['a1.txt']);
  restore(history(root)[0], free);
  assert.deepEqual(snapshot(), original);
});
test('chapter deletion refuses dirty files, last chapter and restore conflict', (t) => {
  const { root, dir, file, plan, sources, snapshot } = fixture(t);
  const original = snapshot();
  assert.throws(() => prepare(dir, sources.slice(0, 1), 0, undefined, 'a1.txt', 'json', 'numeric'));
  assert.throws(() => execute(root, plan(), () => true));
  execute(root, plan(), free);
  assert.deepEqual(readOrder(dir), ['other.txt', 'a1.txt', 'a3.txt']);
  fs.writeFileSync(file('a2.txt'), 'external');
  assert.throws(() => restore(history(root)[0], free));
  assert.equal(fs.readFileSync(file('a2.txt'), 'utf8'), 'external');
  fs.unlinkSync(file('a2.txt'));
  restore(history(root)[0], free);
  assert.deepEqual(snapshot(), original);
});
test('invalid paths, collisions, external edits and failed writes are rejected', (t) => {
  const { root, file, plan, snapshot } = fixture(t);
  for (const p of ['../{1}.txt', '{1}.md', 'x.txt', 'a{1}2.txt', 'C:{1}.txt']) assert.throws(() => plan(p));
  assert.deepEqual(numbered('第{009}話.md', 2, '.md'), ['第009話.md', '第010話.md']);
  fs.writeFileSync(file('b1.txt'), 'other');
  assert.throws(() => plan('b{1}.txt'));
  const original = snapshot();
  const unlink = fs.unlinkSync;
  const fail = t.mock.method(fs, 'unlinkSync', function (f) {
    if (f === file('a1.txt')) throw Error('locked');
    return unlink(f);
  });
  assert.throws(() => execute(root, plan('x{1}.txt'), free));
  fail.mock.restore();
  assert.deepEqual(snapshot(), original);
  assert.deepEqual(history(root), []);
});
test('terminated rename blocks saving and can be rolled back after restart', (t) => {
  const { root, dir, sources, plan, snapshot } = fixture(t);
  const original = snapshot();
  const r = spawnSync(process.execPath, [
    '-e',
    "const fs=require('node:fs'),copy=fs.copyFileSync;fs.copyFileSync=(a,b,c)=>{copy(a,b,c);if(b.endsWith('.txt'))process.exit(13)};require(process.argv[1]).execute(process.argv[2],JSON.parse(process.argv[3]),()=>false)",
    require.resolve('../out/operations'),
    root,
    JSON.stringify(plan('x{01}.txt')),
  ]);
  assert.equal(r.status, 13);
  const record = history(root)[0];
  assert.ok(record.pending);
  assert.throws(() => save(path.dirname(root), dir, sources, ['a', 'b', 'c'], free));
  restore(record, free);

  assert.deepEqual(snapshot(), original);
});

test('failed journal creation preserves both the recovery record and current manuscript', (t) => {
  const { root, plan, snapshot } = fixture(t);
  execute(root, plan(), free);
  const before = snapshot();
  const record = history(root)[0];
  const original = fs.writeFileSync;
  const mock = t.mock.method(fs, 'writeFileSync', (f, body, opts) => {
    original(f, 'incomplete', opts);
    throw Error('ENOSPC');
  });
  assert.throws(() => restore(record, free), /ENOSPC/);
  mock.mock.restore();
  assert.deepEqual(history(root), [record]);
  assert.deepEqual(snapshot(), before);
  restore(record, free);
});
