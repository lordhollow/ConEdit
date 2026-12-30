const v = require('vscode'),
  fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
module.exports = async (dir) => {
  const folder = path.join(dir, 'copilot');
  fs.mkdirSync(folder);
  const file = (n) => path.join(folder, 'book' + n + '.txt');
  fs.writeFileSync(file(1), '赤い空\r\n二行目');
  fs.writeFileSync(file(2), '赤い花');
  await v.commands.executeCommand('coneditor.open', v.Uri.file(file(1)));
  const editor = () => v.window.activeTextEditor;
  const doc = () => editor().document;
  const run = async (action, input = {}) => {
    const result = await v.lm.invokeTool('coneditor_' + action, { toolInvocationToken: undefined, input });
    return JSON.parse(result.content[0].value);
  };
  const list = () => run('listChapters');
  const decide = (accept) => v.commands.executeCommand('coneditor.testDecision', accept);
  assert.equal(v.lm.tools.filter((t) => t.name.startsWith('coneditor_')).length, 7);
  const first = await list();
  assert.equal(first.total, 2);
  await editor().edit((b) => b.insert(new v.Position(1, 3), '追記'));
  const { revision, chapters } = await list();
  assert.equal(chapters[0].dirty, true);
  const chapter = 'book1.txt';
  assert.equal((await run('readChapter', { revision, chapter })).body, '赤い空\n二行目追記');
  assert.equal((await run('search', { revision, query: '赤い' })).hits.length, 2);
  const edits = [{ chapter: '*', find: '赤い', replacement: '青い', all: true }];
  await assert.rejects(run('editChapters', { revision: first.revision, edits }));
  await assert.rejects(run('addChapter', { revision, chapter }));
  fs.writeFileSync(file(2), '別の編集');
  await assert.rejects(run('editChapters', { revision, edits }));
  assert.equal(fs.readFileSync(file(2), 'utf8'), '別の編集');
  fs.writeFileSync(file(2), '赤い花');
  await decide(false);
  assert.equal((await run('editChapters', { revision, edits })).approved, false);
  assert.equal(doc().getText(), '赤い空\n二行目追記\n赤い花');
  await decide(true);
  assert.ok((await run('editChapters', { revision, edits })).approved);
  assert.equal(doc().getText(), '青い空\n二行目追記\n青い花');
  assert.equal(fs.readFileSync(file(2), 'utf8'), '赤い花');
  await v.commands.executeCommand('undo', doc().uri);
  assert.equal(doc().getText(), '赤い空\n二行目追記\n赤い花');
  assert.ok(await doc().save());
  for (const [action, args] of [
    ['splitChapter', { chapter, line: 2 }],
    ['moveChapter', { chapter: 'book2.txt', position: 1 }],
    ['addChapter', { chapter, position: 2, body: '新章\n続き' }],
  ]) {
    await decide(true);
    assert.ok((await run(action, { revision: (await list()).revision, ...args })).approved);
    if (action === 'splitChapter') {
      assert.equal(fs.readFileSync(file(1), 'utf8'), '赤い空\r\n二行目追記');
      assert.ok(doc().isDirty);
    }
    if (doc().isDirty) assert.ok(await doc().save());
  }
  assert.deepEqual(
    (await list()).chapters.map((c) => c.name),
    [2, 4, 1, 3].map((n) => path.basename(file(n))),
  );
  assert.equal(fs.readFileSync(file(4), 'utf8'), '新章\r\n続き');
  assert.equal(fs.readFileSync(file(3), 'utf8'), '二行目追記');
  assert.equal(fs.readFileSync(file(1), 'utf8'), '赤い空\r\n');
  await v.commands.executeCommand('workbench.action.closeAllEditors');
};
