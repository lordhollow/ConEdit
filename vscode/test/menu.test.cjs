const { test } = require('node:test');
const assert = require('node:assert/strict');
const { contributes } = require('../package.json');

test('the editor groups ConEditor commands without hiding file and review entry points', () => {
  const menus = contributes.menus;
  const context = menus['editor/context'];
  const group = context.filter((item) => item.when === 'resourceScheme == conedit');
  assert.equal(group.length, 1);
  const id = group[0].submenu;
  assert.ok(contributes.submenus.some((s) => s.id === id && s.label === 'ConEditor'));
  const entries = menus[id];
  assert.deepEqual(
    entries.map((e) => e.command),
    [
      'saveChapter',
      'saveSelection',
      'pickChapter',
      'openOriginal',
      'append',
      'insert',
      'move',
      'renameChapters',
      'deleteChapter',
      'convertOrder',
      'review',
      'reload',
      'unify',
    ].map((a) => 'coneditor.' + a),
  );
  for (const item of entries) {
    const cmd = contributes.commands.find((c) => c.command === item.command);
    assert.equal(cmd.category, 'ConEditor');
    assert.doesNotMatch(cmd.title, /^ConEditor:/);
    assert.equal(item.when, cmd.command === 'coneditor.saveSelection' ? 'editorHasSelection' : undefined);
  }
  for (const key of ['editor/context', 'editor/title/context', 'explorer/context']) {
    assert.ok(
      menus[key].some((e) => e.command === 'coneditor.open' && e.when.startsWith('resourceScheme == file ')),
    );
  }
  assert.ok(
    context.some((e) => e.command === 'coneditor.review' && e.when === 'resourceScheme == conedit-review'),
  );
});

test('only one of the in-tab split and join buttons occupies the same title slot', () => {
  const find = (id) => contributes.menus['editor/title'].find((item) => item.command === id);
  const split = find('coneditor.splitInGroup'),
    join = find('coneditor.joinInGroup');
  assert.equal(split.group, join.group);
  assert.equal(split.when, 'resourceScheme == conedit && !sideBySideEditorActive');
  assert.equal(join.when, 'resourceScheme == conedit && sideBySideEditorActive');
});
test('chapter menus use the active book even when the selected resource is a file', () => {
  const view = contributes.views.explorer.find((v) => v.id === 'coneditor.chapters');
  assert.equal(view.when, 'coneditor.active');
  const items = contributes.menus['view/item/context'].filter((item) => item.when.includes(view.id));
  const ids = new Set(items.map((item) => item.command));
  for (const action of [
    'append',
    'insert',
    'up',
    'down',
    'move',
    'renameChapters',
    'deleteChapter',
    'saveChapter',
    'review',
  ])
    assert.ok(ids.has('coneditor.' + action), action);
  for (const id of ids) {
    const command = contributes.commands.find((c) => c.command === id);
    const expected =
      id === 'coneditor.review' ? view.when + ' || resourceScheme == conedit-review' : view.when;
    assert.equal(command.enablement, expected, id);
  }
});
