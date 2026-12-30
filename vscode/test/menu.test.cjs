const { test } = require('node:test');
const assert = require('node:assert/strict');
const { contributes } = require('../package.json');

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
  for (const action of ['append', 'insert', 'up', 'down', 'move', 'saveChapter', 'review'])
    assert.ok(ids.has('coneditor.' + action), action);
  for (const id of ids) {
    const command = contributes.commands.find((c) => c.command === id);
    const expected =
      id === 'coneditor.review' ? view.when + ' || resourceScheme == conedit-review' : view.when;
    assert.equal(command.enablement, expected, id);
  }
});
