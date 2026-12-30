const v = require('vscode'),
  fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
module.exports = async (dir) => {
  const folder = path.join(dir, 'files');
  fs.mkdirSync(folder);
  const file = (n) => path.join(folder, n);
  const run = (...args) => v.commands.executeCommand('coneditor.testFiles', ...args);
  const open = async (name) => v.commands.executeCommand('coneditor.open', v.Uri.file(file(name)));
  const close = () => v.commands.executeCommand('workbench.action.closeAllEditors');
  const restore = () => v.commands.executeCommand('coneditor.testRestoreFiles');
  fs.writeFileSync(file('v_1.txt'), 'A');
  fs.writeFileSync(file('v_2.txt'), 'B');
  fs.writeFileSync(file('v_3.txt'), 'C');
  await open('v_2.txt');
  await run(undefined, false);
  assert.ok(fs.existsSync(file('v_2.txt')));
  await run(undefined, true);
  assert.equal(v.window.activeTextEditor.document.getText(), 'A\nC');
  assert.ok(!fs.existsSync(file('v_2.txt')));
  await close();
  await restore();
  assert.equal(fs.readFileSync(file('v_2.txt'), 'utf8'), 'B');
  await open('v_2.txt');
  await run('第{001}話.txt', true);
  assert.equal(v.window.tabGroups.activeTabGroup.activeTab.label, '第*話.txt: ConEdit');
  assert.equal(fs.readFileSync(file('第002話.txt'), 'utf8'), 'B');
  assert.equal(v.window.activeTextEditor.document.getText(), 'A\nB\nC');
  await restore();
  assert.equal(v.window.tabGroups.activeTabGroup.activeTab.label, 'v_*.txt: ConEdit');
  assert.equal(fs.readFileSync(file('v_3.txt'), 'utf8'), 'C');
  await close();
};
