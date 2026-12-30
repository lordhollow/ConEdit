const v = require('vscode');
const assert = require('node:assert/strict');
exports.run = async function() {
    await v.extensions.getExtension('lordhollow.coneditor').activate();
    const s = await v.commands.executeCommand('coneditor.sample');
    const editor = v.window.activeTextEditor;
    const d = editor.document;
    assert.equal(d.getText(), s.binder.text);
    await editor.edit(builder=>{
        builder.insert(d.positionAt(s.binder.spans[0].end),'追加');
        builder.insert(d.positionAt(s.binder.spans[2].start),'😀');
    });
    assert.equal(s.binder.blocked,false);
    assert.equal(await d.save(),true);
    assert.equal(s.saved,d.getText());
    assert.deepEqual(s.binder.bodies(),['一章追加','','😀三章']);
    await editor.edit(b=>b.delete(d.lineAt(2).rangeIncludingLineBreak));
    assert.ok(s.binder.blocked);
    await assert.rejects(v.workspace.fs.writeFile(d.uri,Buffer.from(d.getText())));
    await v.commands.executeCommand('undo');
    assert.equal(s.binder.blocked,false);
    assert.equal(d.getText(),s.saved);
    await v.commands.executeCommand('redo');
    assert.ok(s.binder.blocked);
    await v.commands.executeCommand('undo');
    console.log('ConEditor host tests PASS');
};
