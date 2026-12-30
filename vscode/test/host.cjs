const v = require('vscode');
const assert = require('node:assert/strict');
exports.run = async function () {
  await v.extensions.getExtension('lordhollow.coneditor').activate();
  const s = await v.commands.executeCommand('coneditor.sample');
  const editor = v.window.activeTextEditor;
  const d = editor.document;
  assert.equal(d.getText(), s.binder.text);
  await editor.edit((builder) => {
    builder.insert(d.positionAt(s.binder.spans[0].end), '追加');
    builder.insert(d.positionAt(s.binder.spans[2].start), '😀');
  });
  assert.equal(s.binder.blocked, false);
  assert.equal(await d.save(), true);
  assert.equal(s.saved, d.getText());
  assert.deepEqual(s.binder.bodies(), ['一章追加', '', '😀三章']);
  assert.equal(d.getText(), '一章追加\n\n😀三章');
  const labels = await v.commands.executeCommand('vscode.executeCodeLensProvider', d.uri);
  assert.equal(labels.length, 3);
  assert.equal(labels[1].command.title, '《1.txt》');
  await editor.edit((b) => b.delete(d.lineAt(1).rangeIncludingLineBreak));
  assert.ok(s.binder.blocked);
  await assert.rejects(v.workspace.fs.writeFile(d.uri, Buffer.from(d.getText())));
  await v.commands.executeCommand('undo');
  assert.equal(s.binder.blocked, false);
  assert.equal(d.getText(), s.saved);
  await v.commands.executeCommand('redo');
  assert.ok(s.binder.blocked);
  await v.commands.executeCommand('undo');
  const fs = require('node:fs'),
    path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'conedit-host-'));
  try {
    const name = (i) => path.join(dir, '本文' + i + '.txt');
    for (const i of [1, 2, 10]) fs.writeFileSync(name(i), '章' + i + '\r\n行末');
    fs.writeFileSync(path.join(dir, '他.txt'), Buffer.from([255]));
    const target = v.Uri.file(name(2));
    await v.window.showTextDocument(target);
    await v.commands.executeCommand('coneditor.open');
    const e = v.window.activeTextEditor;
    assert.equal(e.document.uri.scheme, 'conedit');
    assert.equal(e.document.languageId, 'coneditor');
    assert.equal(e.selection.active.line, 2);
    assert.equal(e.document.lineAt(4).text, '章10');
    await e.edit((b) => b.insert(e.selection.active, '追加\n'));
    assert.equal(await e.document.save(), true);
    assert.equal(fs.readFileSync(name(2), 'utf8'), '追加\r\n章2\r\n行末');
    await v.commands.executeCommand('coneditor.open', v.Uri.file(name(10)));
    assert.equal(v.window.activeTextEditor.document.uri.toString(), e.document.uri.toString());
    assert.equal(v.window.activeTextEditor.selection.active.line, 5);
    if (process.env.CONEDITOR_TEST_AUTOSAVE === 'yes') {
      const config = v.workspace.getConfiguration('files');
      const prior = config.inspect('autoSave').globalValue;
      try {
        await config.update('autoSave', 'afterDelay', v.ConfigurationTarget.Global);
        await e.edit((b) => b.insert(e.selection.active, '自動  '));
        for (let i = 0; i < 60 && e.document.isDirty; i++) await new Promise((r) => setTimeout(r, 100));
        assert.equal(e.document.isDirty, false);
        assert.equal(fs.readFileSync(name(10), 'utf8'), '自動  章10\r\n行末');
      } finally {
        await config.update('autoSave', prior, v.ConfigurationTarget.Global);
      }
    }
    const uri = e.document.uri;
    await v.commands.executeCommand('workbench.action.closeAllEditors');
    const reopened = await v.workspace.openTextDocument(uri);
    assert.match(reopened.getText(), /追加/);
    const jp = path.join(dir, '章1.md');
    fs.writeFileSync(jp, Buffer.from('93fa967b8cea', 'hex'));
    fs.writeFileSync(path.join(dir, '章2.md'), '次の章');
    await v.commands.executeCommand('coneditor.open', v.Uri.file(jp));
    const mixed = v.window.activeTextEditor;
    assert.equal(mixed.document.getText(), '日本語\n次の章');
    const captions = await v.commands.executeCommand('vscode.executeCodeLensProvider', mixed.document.uri);
    assert.match(captions[0].command.title, /CP932/);
    assert.match(captions[1].command.title, /UTF-8/);
    await mixed.edit((b) => b.insert(new v.Position(0, 3), '日本語'));
    assert.ok(await mixed.document.save());
    assert.equal(fs.readFileSync(jp).toString('hex'), '93fa967b8cea93fa967b8cea');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('ConEditor host tests PASS');
};
