const v = require('vscode'),
  fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
exports.run = async () => {
  const dir = process.env.CONEDITOR_RELEASE;
  assert.equal(path.relative(path.join(__dirname, '../.host'), path.dirname(dir)), '');
  assert.match(path.basename(dir), /^release-[a-f0-9-]+$/);
  const ext = v.extensions.getExtension('lordhollow.coneditor');
  assert.equal(ext.packageJSON.version, require('../package.json').version);
  assert.equal(path.relative(path.join(dir, 'extensions'), path.dirname(ext.extensionPath)), '');
  const folder = path.join(dir, 'fixture');
  const file = (n) => path.join(folder, n);
  const second = fs.existsSync(folder);
  if (!second) {
    fs.mkdirSync(folder);
    fs.writeFileSync(file('章1.txt'), '一');
    fs.writeFileSync(file('章2.txt'), '二\r\n末尾');
    fs.writeFileSync(file('order.json'), '["章2.txt","章1.txt"]');
    fs.writeFileSync(file('order.xml'), '<ArrayOfString><string>章1.txt</string></ArrayOfString>');
  }
  await ext.activate();
  for (const asset of [
    'README.md',
    'CHANGELOG.md',
    'media/icon.png',
    'media/chapters.png',
    'LICENSE.txt',
    'THIRD_PARTY_NOTICES.txt',
    'windows/ConEditorOpen.cs',
    'dist/ConEditorOpen.exe',
  ]) {
    const files = fs.readdirSync(path.join(ext.extensionPath, path.dirname(asset)));
    assert.ok(
      files.some((name) => name.toLowerCase() === path.basename(asset).toLowerCase()),
      asset,
    );
  }
  const readme = fs.readFileSync(path.join(ext.extensionPath, 'readme.md'), 'utf8');
  assert.ok(readme.includes('/master/vscode/media/chapters.png'));
  assert.equal(ext.packageJSON.icon, 'media/icon.png');
  if (process.platform === 'win32') {
    const helper = path.join(ext.extensionPath, 'dist', 'ConEditorOpen.exe');
    const probe = require('node:child_process').spawnSync(helper, ['--status'], {
      windowsHide: true,
      timeout: 15000,
    });
    assert.ok([0, 10, 11].includes(probe.status), 'SendTo status ' + probe.status);
  }
  const commands = await v.commands.getCommands();
  for (const cmd of [
    'registerSendTo',
    'unregisterSendTo',
    'deleteChapter',
    'renameChapters',
    'restoreChapters',
  ])
    assert.ok(commands.includes('coneditor.' + cmd));
  assert.equal(v.workspace.workspaceFolders?.length ?? 0, 0);
  const original = v.Uri.file(file('章1.txt'));
  await v.window.showTextDocument(original, { preview: false });
  await v.commands.executeCommand('coneditor.open');
  const editor = v.window.activeTextEditor,
    d = editor.document;
  assert.equal(d.uri.scheme, 'conedit');
  assert.equal(v.window.tabGroups.activeTabGroup.activeTab.label, '章*.txt: ConEdit');
  assert.equal(d.languageId, 'coneditor');
  assert.equal(editor.options.lineNumbers, v.TextEditorLineNumbersStyle.On);
  const tabs = v.window.tabGroups.activeTabGroup.tabs.length;
  const views = () => v.window.visibleTextEditors.filter((e) => e.document === d);
  async function expectPanes(n) {
    for (let i = 0; i < 50 && views().length !== n; i++) await new Promise((r) => setTimeout(r, 40));
    assert.equal(views().length, n);
    assert.equal(v.window.tabGroups.all.length, 1);
    assert.equal(v.window.tabGroups.activeTabGroup.tabs.length, tabs);
  }
  const splitKey = 'workbench.editor.splitInGroupLayout';
  const direction = () => v.workspace.getConfiguration().get(splitKey);
  await expectPanes(1);
  if (!second) {
    assert.equal(d.getText(), '二\n末尾\n一');
    await editor.edit((b) => b.insert(editor.selection.active, '追記'));
    assert.equal(direction(), 'horizontal');
    for (const accept of [false, true]) {
      const timer = setTimeout(
        () =>
          v.commands.executeCommand(
            accept ? 'workbench.action.acceptSelectedQuickOpenItem' : 'workbench.action.closeQuickOpen',
          ),
        600,
      );
      const stop = setTimeout(() => v.commands.executeCommand('workbench.action.closeQuickOpen'), 3500);
      try {
        await v.commands.executeCommand('coneditor.splitInGroup');
      } finally {
        clearTimeout(timer);
        clearTimeout(stop);
      }
      await expectPanes(accept ? 2 : 1);
      assert.equal(direction(), accept ? 'vertical' : 'horizontal');
    }
    assert.ok(d.isDirty);
    await v.commands.executeCommand('workbench.action.focusFirstSideEditor');
    await new Promise((r) => setTimeout(r, 150));
    await v.commands.executeCommand('coneditor.jump', 0);
    assert.equal(v.window.activeTextEditor.selection.active.line, 0);
    const firstPane = v.window.activeTextEditor;
    await v.commands.executeCommand('workbench.action.focusSecondSideEditor');
    for (let i = 0; i < 40 && v.window.activeTextEditor === firstPane; i++)
      await new Promise((r) => setTimeout(r, 40));
    assert.notEqual(v.window.activeTextEditor, firstPane);
    await v.commands.executeCommand('coneditor.jump', 1);
    assert.deepEqual(
      views()
        .map((e) => e.selection.active.line)
        .sort(),
      [0, 2],
    );
    const root = path.join(dir, 'data', 'User', 'globalStorage', ext.id, 'drafts');
    await v.commands.executeCommand('coneditor.backupNow');
    const drafts = () => fs.readdirSync(root).filter((name) => name.endsWith('.json'));
    assert.equal(drafts().length, 1);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(root, drafts()[0]), 'utf8')).entries[0].name,
      '章1.txt',
    );
    assert.ok(await d.save());
    assert.equal(drafts().length, 0);
    await v.commands.executeCommand('coneditor.joinInGroup');
    await expectPanes(1);
    assert.equal(v.window.activeTextEditor.selection.active.line, 2);
    await v.commands.executeCommand('coneditor.up');
  } else assert.equal(d.getText(), '追記一\n二\n末尾');
  assert.equal(fs.readFileSync(file('章2.txt'), 'utf8'), '二\r\n末尾');
  assert.equal(fs.readFileSync(file('章1.txt'), 'utf8'), '追記一');
  assert.deepEqual(JSON.parse(fs.readFileSync(file('order.json'), 'utf8')), ['章1.txt', '章2.txt']);
  assert.equal(
    fs.readFileSync(file('order.xml'), 'utf8'),
    '<ArrayOfString><string>章1.txt</string></ArrayOfString>',
  );
  if (second) {
    assert.equal(direction(), 'vertical');
    await v.commands.executeCommand('coneditor.splitInGroup');
    await expectPanes(2);
    await v.commands.executeCommand('coneditor.joinInGroup');
    await expectPanes(1);
    assert.equal(v.workspace.getConfiguration('editor', d).get('wordWrap'), 'on');
    await v.commands.executeCommand('coneditor.wrap');
    assert.equal(v.workspace.getConfiguration('coneditor').get('chapterBand'), true);
    fs.writeFileSync(file('章2.txt'), '外部変更');
    for (let i = 0; i < 100 && !d.getText().endsWith('外部変更'); i++)
      await new Promise((r) => setTimeout(r, 60));
    assert.equal(d.getText(), '追記一\n外部変更');
    assert.equal(d.isDirty, false);
    assert.equal(v.window.activeTextEditor.options.lineNumbers, v.TextEditorLineNumbersStyle.On);
    const labels = await v.commands.executeCommand('vscode.executeCodeLensProvider', d.uri);
    const review = labels.find((l) => l.command.command === 'coneditor.review');
    assert.match(review.command.title, /外部反映済/);
    const accept = setTimeout(
      () => v.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem'),
      500,
    );
    const cancel = setTimeout(() => v.commands.executeCommand('workbench.action.closeQuickOpen'), 3500);
    try {
      await v.commands.executeCommand(review.command.command, ...review.command.arguments);
    } finally {
      clearTimeout(accept);
      clearTimeout(cancel);
    }
    assert.equal(v.window.activeTextEditor.document.uri.scheme, 'conedit-review');
    const sides = v.workspace.textDocuments
      .filter((doc) => doc.uri.scheme === 'conedit-review')
      .map((doc) => doc.getText());
    assert.deepEqual(sides.sort(), ['二\n末尾', '外部変更'].sort());
    await v.commands.executeCommand('workbench.action.closeActiveEditor');
    await v.window.showTextDocument(d);
    for (const [action, name] of [
      ['append', '章3.txt'],
      ['insert', '章4.txt'],
    ]) {
      await v.commands.executeCommand('coneditor.chapters.focus');
      const accept = setTimeout(
        () => v.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem'),
        650,
      );
      const cancel = setTimeout(() => v.commands.executeCommand('workbench.action.closeQuickOpen'), 3500);
      try {
        await v.commands.executeCommand('coneditor.' + action);
      } finally {
        clearTimeout(accept);
        clearTimeout(cancel);
      }
      assert.equal(fs.readFileSync(file(name), 'utf8'), '');
      assert.ok(
        v.window.tabGroups.all.some((g) =>
          g.tabs.some((tab) => tab.input.uri?.toString() === original.toString()),
        ),
      );
    }
  }
  if (second) {
    const voice = path.join(dir, 'voice');
    fs.mkdirSync(voice);
    const chapter = (n) => path.join(voice, 'v_' + n + '.txt');
    for (const i of [9, 10]) fs.writeFileSync(chapter(i), String(i));
    const openLabel = async (input, expected) => {
      await v.commands.executeCommand('coneditor.open', v.Uri.file(input));
      assert.equal(v.window.tabGroups.activeTabGroup.activeTab.label, expected);
      const doc = v.window.activeTextEditor.document;
      assert.equal(doc.languageId, 'coneditor');
      return doc;
    };
    const series = await openLabel(chapter(9), 'v_*.txt: ConEdit');
    const all = await openLabel(voice, 'voice: ConEdit');
    assert.notEqual(all, series);
    assert.equal(await openLabel(chapter(10), 'v_*.txt: ConEdit'), series);
    assert.equal(await openLabel(voice, 'voice: ConEdit'), all);
    const note = path.join(voice, 'note.md');
    fs.writeFileSync(note, 'note');
    const manuscript = await openLabel(note, '*.md: ConEdit');
    const invoke = async (action, input) => {
      const result = await v.lm.invokeTool('coneditor_' + action, { toolInvocationToken: undefined, input });
      return JSON.parse(result.content[0].value);
    };
    const { revision } = await invoke('listChapters', {});
    assert.equal((await invoke('readChapter', { revision, chapter: 'note.md' })).body, 'note');
    assert.ok(!(await v.commands.getCommands()).includes('coneditor.testDecision'));
    const proposal = invoke('editChapters', {
      revision,
      edits: [{ chapter: 'note.md', find: 'note', replacement: 'changed' }],
    });
    const preview = () =>
      v.window.tabGroups.activeTabGroup.activeTab?.input?.modified?.scheme === 'conedit-proposal';
    for (let i = 0; i < 80 && !preview(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(preview());
    assert.deepEqual(
      v.workspace.textDocuments
        .filter((d) => d.uri.scheme === 'conedit-proposal')
        .map((d) => d.getText())
        .sort(),
      ['【note.md】\nchanged', '【note.md】\nnote'],
    );
    await v.commands.executeCommand('workbench.action.closeActiveEditor');
    assert.equal((await proposal).approved, false);
    assert.equal(manuscript.getText(), 'note');
  }
  await v.commands.executeCommand('workbench.action.closeAllEditors');
  fs.writeFileSync(path.join(dir, second ? 'reopened' : 'saved'), 'PASS');
};
