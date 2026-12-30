const { test } = require('node:test');
const assert = require('node:assert/strict');
const { contributes } = require('../package.json');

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
