const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { load, readOrder, orderFormat } = require('../out/io');
const { prepareMigration, changeOrder } = require('../out/chapters');
function setup(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'coneditor-json-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = (n) => path.join(folder, n);
  const names = ['文&10.txt', '文&2.txt'];
  for (const name of names) fs.writeFileSync(file(name), name);
  const xml = file('order.xml'),
    json = file('order.json');
  fs.writeFileSync(
    xml,
    '<ArrayOfString><string>文&amp;10.txt</string><string>other.md</string><string>文&amp;2.txt</string></ArrayOfString>',
  );
  return { folder, names, xml, json };
}
test('migrate in both directions, prefer configured order and preserve unrelated entries', (t) => {
  const { folder, names, xml, json } = setup(t);
  const initial = fs.readFileSync(xml);
  assert.equal(orderFormat(folder, 'json'), 'xml');
  prepareMigration(folder, 'xml', 'json', names).write();
  assert.equal(orderFormat(folder), 'json');
  assert.deepEqual(readOrder(folder), [names[0], 'other.md', names[1]]);
  const next = [...names].reverse();
  changeOrder(folder, names, next);
  assert.deepEqual(
    load(folder).sources.map((s) => s.name),
    next,
  );
  assert.deepEqual(
    load(folder, undefined, 'xml').sources.map((s) => s.name),
    names,
  );
  assert.deepEqual(fs.readFileSync(xml), initial);
  const plan = prepareMigration(folder, 'json', 'xml', next);
  assert.ok(plan.overwrite);
  plan.write();
  assert.deepEqual(readOrder(folder, 'xml'), [next[0], 'other.md', next[1]]);
  assert.ok(fs.existsSync(json));
});
test('invalid JSON and concurrent edits never silently replace order', (t) => {
  const { folder, names, xml, json } = setup(t);
  const first = prepareMigration(folder, 'xml', 'json', names);
  fs.writeFileSync(json, '[]');
  assert.throws(() => first.write());
  const plan = prepareMigration(folder, 'xml', 'json', names);
  fs.writeFileSync(json, '["x"]');
  assert.throws(() => plan.write());
  assert.equal(fs.readFileSync(json, 'utf8'), '["x"]');
  const other = prepareMigration(folder, 'xml', 'json', names);
  fs.appendFileSync(xml, ' ');
  assert.throws(() => other.write());
  for (const bad of ['{', '{}', '[1]', '["../a"]', '[""]', '[null]', '["\\u0001"]', '["\\ud800"]']) {
    fs.writeFileSync(json, bad);
    assert.throws(() => load(folder), /order.json/);
  }
  fs.writeFileSync(json, '\ufeff["文&2.txt"]');
  assert.deepEqual(readOrder(folder), ['文&2.txt']);
});
test('JSON preference creates JSON for new order and preserves XML-free folders', (t) => {
  const { folder, names, xml, json } = setup(t);
  fs.unlinkSync(xml);
  assert.equal(orderFormat(folder), 'xml');
  const old = [...names].reverse();
  changeOrder(folder, old, names, undefined, undefined, orderFormat(folder, 'json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')), names);
  assert.ok(!fs.existsSync(xml));
});
