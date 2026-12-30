const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Binder } = require('../out/core');
const { decode } = require('../out/encoding');
const {
  snapshot,
  draftDirectory,
  filename,
  writeDraft,
  listDrafts,
  readDraft,
  inUse,
  restorePlan,
} = require('../out/drafts');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coneditor-draft-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sources = ['a', 'b'].map((s, i) => decode(Buffer.from(s), i + '.txt'));
  const binder = new Binder(sources);
  binder.edit([{ rangeOffset: 0, rangeLength: 0, text: '追記' }], () => {
    throw Error();
  });
  const draft = snapshot(dir, dir, sources, binder, binder.text);
  return { dir, binder, sources, draft };
}
test('only changed chapters, hash checks, partial saves and blocked rescue', (t) => {
  const { dir, binder, sources, draft } = fixture(t);
  assert.equal(draft.entries.length, 1);
  assert.equal(draft.entries[0].body, '追記a');
  assert.equal(restorePlan(draft, dir, sources.slice().reverse())[0].i, 1);
  assert.throws(() => restorePlan(draft, dir, [sources[1]]));
  assert.throws(() => restorePlan(draft, dir, [decode(Buffer.from('x'), '0.txt')]));
  assert.throws(() => restorePlan(draft, dir, [{ ...sources[0], encoding: 'cp932' }]));
  binder.edit([{ rangeOffset: binder.spans[1].start, rangeLength: 0, text: '次' }], () => {
    throw Error();
  });
  assert.equal(snapshot(dir, dir, sources, binder, binder.text).entries.length, 2);
  sources[0].body = binder.body(0);
  assert.deepEqual(
    snapshot(dir, dir, sources, binder, binder.text).entries.map((c) => c.name),
    ['1.txt'],
  );
  sources[1].body = binder.body(1);
  assert.equal(snapshot(dir, dir, sources, binder, binder.text), undefined);
  binder.blocked = true;
  const broken = snapshot(dir, dir, sources, binder, '原稿');
  assert.equal(broken.rescue, '原稿');
  assert.throws(() => restorePlan(broken, dir, sources));
});
test('a second writer never replaces a draft and failed replacement retains the previous snapshot', (t) => {
  const { dir, draft } = fixture(t);
  assert.throws(() => draftDirectory(dir, 'relative'));
  const root = draftDirectory(dir, '');
  const a = path.join(root, filename()),
    b = path.join(root, filename());
  writeDraft(a, draft);
  writeDraft(b, { ...draft, updated: 5 });
  assert.equal(listDrafts(root).length, 2);
  assert.equal(inUse(readDraft(a)), true);
  const replace = t.mock.method(fs, 'renameSync', () => {
    throw Error('locked');
  });
  assert.throws(() => writeDraft(a, { ...draft, updated: 10 }));
  replace.mock.restore();
  assert.equal(readDraft(a).updated, draft.updated);
  assert.equal(readDraft(b).updated, 5);
  assert.equal(fs.readdirSync(root).length, 2);
});
test('a terminated process leaves its latest draft recoverable, malformed paths rejected', (t) => {
  const { dir, draft } = fixture(t);
  const file = path.join(dir, filename());
  const r = spawnSync(process.execPath, [
    '-e',
    'const d=JSON.parse(process.argv[1]);d.pid=process.pid;require(process.argv[2]).writeDraft(process.argv[3],d);process.exit(7)',
    JSON.stringify(draft),
    require.resolve('../out/drafts'),
    file,
  ]);
  assert.equal(r.status, 7);
  assert.ok(!inUse(readDraft(file)));
  assert.equal(readDraft(file).entries[0].body, '追記a');
  draft.entries[0].name = '../bad.txt';
  writeDraft(file, draft);
  assert.throws(() => readDraft(file));
});
