const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { load, save, records, inspect, recover, decode } = require('../out/io');
const { Binder } = require('../out/core');
const clean = () => false;
function fixture(t) {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'coneditor-')));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const root = path.join(folder, 'records');
  const file = (n) => path.join(folder, n);
  fs.writeFileSync(file('章1.txt'), '\ufeff一\r\n二');
  fs.writeFileSync(file('章2.txt'), '二\n');
  fs.writeFileSync(file('章10.txt'), '');
  const { sources } = load(folder);
  return { folder, root, file, sources };
}
test('preserve BOM, EOL and untouched timestamps', (t) => {
  const { folder, root, file, sources } = fixture(t);
  const mtime = fs.statSync(file('章2.txt')).mtimeMs;
  save(root, folder, sources, ['二\n三', '二\n', '新'], clean);
  assert.equal(fs.readFileSync(file('章1.txt'), 'utf8'), '\ufeff二\r\n三');
  assert.equal(fs.statSync(file('章2.txt')).mtimeMs, mtime);
  assert.equal(fs.readFileSync(file('章10.txt'), 'utf8'), '新');
  save(root, folder, sources, ['二\n三', '三\n', '新'], clean);
  assert.deepEqual(records(root), []);
});
test('legacy XML and unsupported input', (t) => {
  const { file, folder } = fixture(t);
  fs.writeFileSync(
    file('order.xml'),
    '<ArrayOfString><string>章10.txt</string><string>章10.txt</string><string>../x.txt</string></ArrayOfString>',
  );
  assert.equal(load(folder).sources[0].name, '章10.txt');
  assert.ok(load(folder).warning);
  fs.writeFileSync(file('order.xml'), '<broken>');
  assert.throws(() => load(folder));
  for (const raw of [Buffer.from([0xff]), Buffer.from('a\r\nb\n'), Buffer.from('a\0')])
    assert.throws(() => decode(raw, 'x'));
});
test('preflight conflicts prevent all writes', (t) => {
  const { folder, root, file, sources } = fixture(t);
  const run = (dirty) => save(root, folder, sources, ['a', 'b', 'c'], dirty);
  assert.throws(() => run((p) => p.endsWith('2.txt')));
  fs.writeFileSync(file('章2.txt'), '外部');
  assert.throws(() => run(clean));
  assert.equal(fs.readFileSync(file('章1.txt'), 'utf8'), '\ufeff一\r\n二');
});
test('read-only file prevents even first write', (t) => {
  const { folder, root, file, sources } = fixture(t);
  fs.chmodSync(file('章2.txt'), 0o444);
  try {
    assert.throws(() => save(root, folder, sources, ['a', 'b', 'c'], clean));
    assert.deepEqual(fs.readFileSync(file('章1.txt')), sources[0].raw);
  } finally {
    fs.chmodSync(file('章2.txt'), 0o644);
  }
});
test('disk full during staging leaves originals and no journal', (t) => {
  const { folder, root, sources } = fixture(t);
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (name, ...args) => {
    if (name.endsWith('-1.tmp')) throw Error('ENOSPC');
    return write(name, ...args);
  });
  assert.throws(() => save(root, folder, sources, ['a', 'b', 'c'], clean), /ENOSPC/);
  assert.deepEqual(load(folder).sources, sources);
  assert.deepEqual(records(root), []);
  assert.ok(!fs.readdirSync(folder).some((name) => name.endsWith('.tmp')));
});
test('partial write, external conflict and rollback', (t) => {
  const { folder, root, file, sources } = fixture(t);
  let count = 0;
  assert.throws(
    () =>
      save(root, folder, sources, ['a', 'b', 'c'], clean, (a, b) => {
        if (++count === 2) throw Error('ENOSPC');
        fs.renameSync(a, b);
      }),
    /1\/3/,
  );
  const [r] = records(root);
  assert.deepEqual(
    inspect(r).map((j) => j.state),
    ['反映済み', '未反映', '未反映'],
  );
  fs.writeFileSync(file('章1.txt'), '外部');
  assert.throws(() => recover(r, clean));
  fs.writeFileSync(file('章1.txt'), '\ufeffa');
  recover(r, clean);
  assert.deepEqual(load(folder).sources, sources);
});
test('child exits during save, next process recovers', (t) => {
  const { folder, root, sources } = fixture(t);
  const result = spawnSync(
    process.execPath,
    [
      '-e',
      `
        const {load,save}=require('./out/io');
        const {folder,sources}=load(process.argv[1]);
        save(process.argv[2],folder,sources,['a','b','c'],()=>false,(a,b)=>{
            require('fs').renameSync(a,b);process.exit(42);
        });`,
      folder,
      root,
    ],
    { cwd: path.resolve(__dirname, '..') },
  );
  assert.equal(result.status, 42);
  recover(records(root)[0], clean);
  assert.deepEqual(load(folder).sources, sources);
  assert.equal(
    fs.readdirSync(folder).some((n) => n.endsWith('.tmp')),
    false,
  );
});
const voice = path.resolve(__dirname, '../../Sample/voice');
test('voice on disposable copy', { skip: !fs.existsSync(voice) }, (t) => {
  const { folder, root, file } = fixture(t);
  const files = fs.readdirSync(voice).filter((n) => n.endsWith('.txt'));
  for (const n of files) fs.copyFileSync(path.join(voice, n), file(n));
  const { sources, index } = load(file('v_9.txt'));
  const series = files
    .filter((n) => /^v_\d+\.txt$/.test(n))
    .sort((a, b) => a.localeCompare(b, 'ja', { numeric: true }));
  assert.deepEqual(
    sources.map((s) => s.name),
    series,
  );
  assert.equal(sources[index].name, 'v_9.txt');
  const last = sources.length - 1;
  const b = new Binder(sources);
  const bodies = b.verify(b.text);
  bodies[0] += '変更';
  bodies[last] += '変更';
  save(root, folder, sources, bodies, clean);
  for (const [i, s] of sources.entries()) {
    const expected = Buffer.concat([
      fs.readFileSync(path.join(voice, s.name)),
      Buffer.from(i === 0 || i === last ? '変更' : ''),
    ]);
    assert.deepEqual(fs.readFileSync(file(s.name)), expected);
  }
});

test('interrupted conversion records both encodings for readable recovery', (t) => {
  const { folder, root, file } = fixture(t);
  fs.writeFileSync(file('章1.txt'), Buffer.from('93fa967b', 'hex'));
  const { sources } = load(folder);
  let count = 0;
  assert.throws(() =>
    save(
      root,
      folder,
      sources,
      ['日本語', 'new', 'last'],
      clean,
      (src, dest) => {
        if (++count === 2) throw Error('ENOSPC');
        fs.renameSync(src, dest);
      },
      'utf8',
    ),
  );
  const record = records(root)[0];
  const [item] = inspect(record);
  assert.equal(item.originalEncoding, 'cp932');
  assert.equal(decode(item.before, 'test', item.originalEncoding).body, '日本');
  assert.equal(decode(item.after, 'test', item.savedEncoding).body, '日本語');
  recover(record, clean);
  assert.deepEqual(fs.readFileSync(file('章1.txt')), sources[0].raw);
});
