const v = require('vscode');
const assert = require('node:assert/strict');
exports.run = async function () {
  await v.extensions.getExtension('lordhollow.coneditor').activate();
  const s = await v.commands.executeCommand('coneditor.sample');
  const editor = v.window.activeTextEditor;
  const d = editor.document;
  assert.equal(d.getText(), s.binder.text);
  const preview = (index) => v.commands.executeCommand('coneditor.testChapterPreview', index);
  assert.equal((await preview(1)).description, '0 字');
  const opening = '冒'.repeat(30) + '続き';
  await editor.edit((b) =>
    b.insert(d.positionAt(s.binder.spans[1].start), '\n　\n  ' + opening + '\n次の行'),
  );
  const entry = await preview(1);
  assert.ok(entry.description.endsWith(' 字  ' + opening));
  assert.ok(entry.tooltip.split('\n').includes('冒'.repeat(30) + '…'));
  assert.doesNotMatch(entry.tooltip, /続き|次の行/);
  const previewConfig = v.workspace.getConfiguration('coneditor');
  await previewConfig.update('chapterPreview', false, v.ConfigurationTarget.Global);
  await previewConfig.update('tooltipLength', 3, v.ConfigurationTarget.Global);
  assert.doesNotMatch((await preview(1)).description, /冒/);
  assert.match((await preview(1)).tooltip, /冒冒冒…/);
  await previewConfig.update('tooltipLength', 0, v.ConfigurationTarget.Global);
  assert.doesNotMatch((await preview(1)).tooltip, /冒/);
  await previewConfig.update('chapterPreview', undefined, v.ConfigurationTarget.Global);
  await previewConfig.update('tooltipLength', undefined, v.ConfigurationTarget.Global);
  await v.commands.executeCommand('undo');
  assert.equal((await preview(1)).description, '0 字');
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
  async function settled() {
    // The editor's undo and dirty-state events arrive on separate turns.
    await new Promise((r) => setTimeout(r, 120));
    for (let i = 0; i < 50 && s.binder.blocked; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(s.binder.blocked, false);
  }
  await v.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  // Invoke the editor's paste operation directly, without touching the system clipboard.
  async function paste(text) {
    await v.commands.executeCommand('paste', { text, pasteOnNewLine: false, multicursorText: null });
    await settled();
  }
  editor.selection = new v.Selection(0, 1, 2, 2);
  await paste('貼り付け');
  assert.equal(d.getText(), s.saved, 'cross-chapter paste changed the text');
  assert.equal(d.isDirty, false);
  editor.selection = new v.Selection(0, 0, 0, 1);
  await paste('通常');
  assert.equal(d.getText(), '通常章追加\n\n😀三章');
  const unsaved = d.getText();
  editor.selection = new v.Selection(2, 0, 1, 0);
  await paste('複数行\nペースト');
  assert.equal(d.getText(), unsaved);
  assert.ok(d.isDirty);
  assert.equal(s.binder.blocked, false);
  editor.selections = [new v.Selection(0, 0, 0, 1), new v.Selection(1, 0, 2, 2)];
  await paste('複数箇所');
  assert.equal(d.getText(), unsaved);
  assert.equal(s.binder.blocked, false);
  assert.equal((await v.commands.executeCommand('vscode.executeCodeLensProvider', d.uri)).length, 3);
  await v.commands.executeCommand('undo');
  assert.equal(d.getText(), s.saved, 'undo should skip refused pastes');
  assert.equal(s.binder.blocked, false);
  await v.commands.executeCommand('redo');
  assert.equal(d.getText(), unsaved);
  await v.commands.executeCommand('redo');
  await settled();
  assert.equal(d.getText(), unsaved);
  editor.selection = new v.Selection(0, 1, 2, 2);
  await v.commands.executeCommand('type', { text: 'あ' });
  await settled();
  assert.equal(d.getText(), unsaved);
  assert.ok(d.isDirty);
  editor.selection = new v.Selection(0, 0, 2, 4);
  await v.commands.executeCommand('type', { text: '全文置換' });
  await settled();
  assert.equal(d.getText(), unsaved);
  assert.deepEqual(s.binder.bodies(), ['通常章追加', '', '😀三章']);
  editor.selection = new v.Selection(0, 0, 0, 2);
  await v.commands.executeCommand('type', { text: '一' });
  assert.equal(d.getText(), s.saved);
  await editor.edit((b) => b.delete(d.lineAt(1).rangeIncludingLineBreak));
  await settled();
  assert.equal(d.getText(), s.saved);
  await assert.rejects(v.workspace.fs.writeFile(d.uri, Buffer.from('壊れた文書')));
  await d.save();
  const fs = require('node:fs'),
    path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'conedit-host-'));
  try {
    await require('./files.cjs')(dir);
    await require('./copilot.cjs')(dir);
    const syncFile = (n) => path.join(dir, '外部' + n + '.txt');
    fs.writeFileSync(syncFile(1), '先頭');
    fs.writeFileSync(syncFile(2), '末尾');
    await v.commands.executeCommand('coneditor.open', v.Uri.file(syncFile(1)));
    const syncEditor = v.window.activeTextEditor;
    const syncDoc = syncEditor.document;
    const waitFor = async (text) => {
      for (let i = 0; i < 100 && syncDoc.getText() !== text; i++) await new Promise((r) => setTimeout(r, 60));
      assert.equal(syncDoc.getText(), text);
      assert.equal(syncDoc.isDirty, false);
      assert.equal(v.window.activeTextEditor.document.uri.toString(), syncDoc.uri.toString());
    };
    assert.equal(v.workspace.getConfiguration('editor', syncDoc).get('wordWrap'), 'on');
    await v.commands.executeCommand('coneditor.wrap');
    await v.commands.executeCommand('coneditor.wrap');
    const configSort = v.workspace.getConfiguration('coneditor');
    assert.equal(configSort.get('sortOrder'), 'numeric');
    fs.writeFileSync(syncFile(13), '十三');
    await waitFor('先頭\n末尾\n十三');
    await configSort.update('sortOrder', 'lexical', v.ConfigurationTarget.Global);
    await waitFor('先頭\n十三\n末尾');
    await syncEditor.edit((b) => b.insert(new v.Position(1, 0), '第'));
    await configSort.update('sortOrder', undefined, v.ConfigurationTarget.Global);
    await new Promise((r) => setTimeout(r, 650));
    assert.equal(syncDoc.getText(), '先頭\n第十三\n末尾');
    assert.ok(await syncDoc.save());
    await waitFor('先頭\n末尾\n第十三');
    assert.equal(fs.readFileSync(syncFile(13), 'utf8'), '第十三');
    fs.unlinkSync(syncFile(13));
    await waitFor('先頭\n末尾');
    fs.writeFileSync(syncFile(1), '更新\r\n済');
    await waitFor('更新\n済\n末尾');
    fs.writeFileSync(syncFile(3), '追加');
    await waitFor('更新\n済\n末尾\n追加');
    const bands = () => v.commands.executeCommand('coneditor.inspectBands');
    const view = v.workspace.getConfiguration('coneditor');
    assert.deepEqual(await bands(), [0, 2, 3]);
    await view.update('chapterBand', false, v.ConfigurationTarget.Global);
    assert.deepEqual(await bands(), []);
    await view.update('chapterBand', undefined, v.ConfigurationTarget.Global);
    assert.deepEqual(await bands(), [0, 2, 3]);
    const order = path.join(dir, 'order.json');
    fs.writeFileSync(order, JSON.stringify(['外部3.txt', '外部2.txt', '外部1.txt']));
    await waitFor('追加\n末尾\n更新\n済');
    fs.unlinkSync(order);
    await waitFor('更新\n済\n末尾\n追加');
    fs.unlinkSync(syncFile(3));
    await waitFor('更新\n済\n末尾');
    await syncEditor.edit((b) => b.insert(new v.Position(2, 0), '手元'));
    fs.writeFileSync(syncFile(1), '別の章');
    await v.commands.executeCommand('coneditor.reload');
    assert.equal(syncDoc.getText(), '更新\n済\n手元末尾');
    assert.ok(syncDoc.isDirty);
    assert.ok(await syncDoc.save());
    await waitFor('別の章\n手元末尾');
    assert.equal(fs.readFileSync(syncFile(2), 'utf8'), '手元末尾');
    await syncEditor.edit((b) => b.insert(new v.Position(0, 0), '入力'));
    fs.writeFileSync(syncFile(1), '競合');
    await v.commands.executeCommand('coneditor.reload');
    await assert.rejects(v.workspace.fs.writeFile(syncDoc.uri, Buffer.from(syncDoc.getText())));
    assert.equal(fs.readFileSync(syncFile(1), 'utf8'), '競合');
    assert.equal(syncDoc.getText(), '入力別の章\n手元末尾');
    // The deliberate write failure can give the notification focus.
    await v.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    assert.equal(v.window.activeTextEditor.document, syncDoc);
    await v.commands.executeCommand('undo', syncDoc.uri);
    await waitFor('競合\n手元末尾');
    fs.unlinkSync(syncFile(1));
    await waitFor('手元末尾');
    fs.writeFileSync(syncFile(2), Buffer.from('93fa967b8cea', 'hex'));
    await waitFor('日本語');
    await syncEditor.edit((b) => b.insert(new v.Position(0, 0), '日本語'));
    assert.ok(await syncDoc.save());
    assert.equal(fs.readFileSync(syncFile(2)).toString('hex'), '93fa967b8cea93fa967b8cea');
    await v.commands.executeCommand('workbench.action.closeActiveEditor');
    const review = (action, file) =>
      v.commands.executeCommand('coneditor.testReview', '競合1.txt', action, file);
    const first = path.join(dir, '競合1.txt'),
      second = path.join(dir, '競合2.txt');
    fs.writeFileSync(first, '元');
    fs.writeFileSync(second, '他');
    await v.commands.executeCommand('coneditor.open', v.Uri.file(first));
    const reviewDoc = v.window.activeTextEditor.document;
    try {
      fs.writeFileSync(first, '外部');
      await v.commands.executeCommand('coneditor.reload');
      for (let i = 0; i < 100 && reviewDoc.getText() !== '外部\n他'; i++)
        await new Promise((r) => setTimeout(r, 60));
      assert.deepEqual(await review(), [['競合1.txt', true]]);
      const changeLens = async () =>
        (await v.commands.executeCommand('vscode.executeCodeLensProvider', reviewDoc.uri)).find(
          (l) => l.command.command === 'coneditor.review',
        );
      assert.match((await changeLens()).command.title, /外部反映済/);
      await review('diff');
      const texts = v.workspace.textDocuments
        .filter((d) => d.uri.scheme === 'conedit-review')
        .map((d) => d.getText());
      assert.deepEqual(texts.sort(), ['元', '外部'].sort());
      await v.commands.executeCommand('workbench.action.closeActiveEditor');
      const re = await v.window.showTextDocument(reviewDoc);
      assert.equal(re.options.lineNumbers, v.TextEditorLineNumbersStyle.On);
      await review('restore');
      assert.equal(reviewDoc.getText(), '元\n他');
      assert.equal(fs.readFileSync(first, 'utf8'), '外部');
      await re.edit((b) => b.insert(new v.Position(1, 0), '保持'));
      fs.writeFileSync(first, '更新');
      await v.commands.executeCommand('coneditor.reload');
      assert.deepEqual(await review(), [['競合1.txt', false]]);
      assert.match((await changeLens()).command.title, /競合/);
      await review('disk');
      assert.equal(reviewDoc.getText(), '更新\n保持他');
      assert.equal(fs.readFileSync(second, 'utf8'), '他');
      await re.edit((b) => b.insert(new v.Position(0, 0), '自分'));
      fs.writeFileSync(first, '再更新');
      await v.commands.executeCommand('coneditor.reload');
      fs.writeFileSync(first, '別更新');
      await assert.rejects(review('overwrite'));
      assert.equal(fs.readFileSync(first, 'utf8'), '別更新');
      await v.commands.executeCommand('coneditor.reload');
      await review('overwrite');
      assert.equal(fs.readFileSync(first, 'utf8'), '自分更新');
      assert.equal(fs.readFileSync(second, 'utf8'), '他');
      fs.writeFileSync(first, '最終');
      await v.commands.executeCommand('coneditor.reload');
      await assert.rejects(review('copy', second));
      const copy = path.join(dir, '退避.txt');
      await review('copy', copy);
      assert.equal(fs.readFileSync(copy, 'utf8'), '自分更新');
      assert.equal(reviewDoc.getText(), '最終\n保持他');
      assert.ok(await reviewDoc.save());
      assert.equal(fs.readFileSync(first, 'utf8'), '最終');
      assert.equal(fs.readFileSync(second, 'utf8'), '保持他');
    } finally {
      if (reviewDoc.isDirty) {
        await v.window.showTextDocument(reviewDoc);
        await v.commands.executeCommand('workbench.action.files.revert');
      }
    }
    await v.commands.executeCommand('workbench.action.closeActiveEditor');
    const name = (i) => path.join(dir, '本文' + i + '.txt');
    for (const i of [1, 2, 10]) fs.writeFileSync(name(i), '章' + i + '\r\n行末');
    fs.writeFileSync(path.join(dir, '他.txt'), Buffer.from([255]));
    const target = v.Uri.file(name(2));
    await v.window.showTextDocument(target);
    await v.commands.executeCommand('coneditor.open');
    const e = v.window.activeTextEditor;
    assert.equal(e.document.uri.scheme, 'conedit');
    assert.equal(v.window.tabGroups.activeTabGroup.activeTab.label, '本文*.txt: ConEdit');
    assert.equal(e.document.languageId, 'coneditor');
    assert.equal(e.selection.active.line, 2);
    assert.equal(e.document.lineAt(4).text, '章10');
    const settings = v.workspace.getConfiguration('coneditor');
    assert.equal(e.options.lineNumbers, v.TextEditorLineNumbersStyle.On);
    await v.commands.executeCommand('coneditor.wrap');
    await v.commands.executeCommand('coneditor.wrap');
    assert.equal(e.options.lineNumbers, v.TextEditorLineNumbersStyle.On);
    assert.match(await v.commands.executeCommand('coneditor.inspectStatus'), /章内行 1/);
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
    await v.commands.executeCommand('coneditor.openOriginal');
    assert.equal(v.window.activeTextEditor.document.uri.toString(), v.Uri.file(jp).toString());
    assert.equal(v.window.activeTextEditor.document.getText(), '日本語日本語');
    const chapter = (i) => path.join(dir, '目次' + i + '.txt');
    fs.writeFileSync(chapter(1), '!第一部\n* 一章\n**第一節\n本文');
    fs.writeFileSync(chapter(2), '* 二章\n二行目');
    await v.commands.executeCommand('coneditor.open', v.Uri.file(chapter(1)));
    const nav = v.window.activeTextEditor;
    await v.commands.executeCommand('coneditor.chapters.focus');
    await v.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    // Exercise separate editor input events across the tree refresh interval,
    // including a save while the primary sidebar was last used for Search.
    for (const sidebar of ['coneditor.chapters.focus', 'workbench.view.search']) {
      await v.commands.executeCommand(sidebar);
      await v.commands.executeCommand('workbench.action.focusActiveEditorGroup');
      await v.commands.executeCommand('coneditor.jump', 1);
      nav.selection = new v.Selection(5, 3, 5, 3);
      const before = nav.document.lineAt(5).text;
      for (const text of ['甲', '乙', '丙']) {
        await v.commands.executeCommand('type', { text });
        if (text === '乙') await v.commands.executeCommand('workbench.action.files.save');
        await new Promise((resolve) => setTimeout(resolve, 350));
        assert.equal(v.window.activeTextEditor?.document, nav.document);
      }
      assert.equal(
        await v.commands.executeCommand('coneditor.testFollow'),
        sidebar === 'workbench.view.search' ? -1 : 1,
      );
      assert.equal(nav.document.lineAt(5).text, before.slice(0, 3) + '甲乙丙' + before.slice(3));
      assert.equal(
        fs.readFileSync(chapter(2), 'utf8').split('\n')[1],
        before.slice(0, 3) + '甲乙' + before.slice(3),
      );
      assert.ok(await nav.document.save());
    }
    await v.commands.executeCommand('coneditor.chapters.focus');
    await v.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await v.commands.executeCommand('coneditor.jump', 0);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await v.commands.executeCommand('coneditor.testFollow'), 0);
    await view.update('followChapter', false, v.ConfigurationTarget.Global);
    await v.commands.executeCommand('coneditor.jump', 1);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await v.commands.executeCommand('coneditor.testFollow'), 0);
    await view.update('followChapter', undefined, v.ConfigurationTarget.Global);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await v.commands.executeCommand('coneditor.testFollow'), 1);
    const outline = () => v.commands.executeCommand('vscode.executeDocumentSymbolProvider', nav.document.uri);
    const initial = await outline();
    assert.equal(initial.length, 2);
    assert.equal(initial[0].children[0].children[0].children[0].name, '第一節');
    assert.equal(initial[1].selectionRange.start.line, 4);
    await nav.edit((b) => b.insert(new v.Position(0, 0), '前書き\n'));
    assert.equal((await outline())[1].selectionRange.start.line, 5);
    await v.commands.executeCommand('coneditor.jump', 1);
    assert.equal(v.window.activeTextEditor.selection.active.line, 5);
    assert.ok(await nav.document.save());
    nav.selection = new v.Selection(6, 1, 6, 1);
    await v.commands.executeCommand('coneditor.openOriginal');
    assert.equal(v.window.activeTextEditor.document.uri.toString(), v.Uri.file(chapter(2)).toString());
    assert.equal(v.window.activeTextEditor.selection.active.line, 1);
    assert.equal(v.window.activeTextEditor.selection.active.character, 1);
    await v.commands.executeCommand('coneditor.open', target);
    const part = v.window.activeTextEditor;
    const old = [1, 2, 10].map((i) => fs.readFileSync(name(i), 'utf8'));
    const starts = [0, 2, 5];
    await part.edit((b) => starts.forEach((i) => b.insert(new v.Position(i, 0), '※')));
    part.selection = new v.Selection(2, 0, 2, 0);
    await v.commands.executeCommand('coneditor.saveChapter');
    assert.ok(part.document.isDirty);
    assert.deepEqual(
      [1, 2, 10].map((i) => fs.readFileSync(name(i), 'utf8')),
      [old[0], '※' + old[1], old[2]],
    );
    part.selection = new v.Selection(0, 0, 5, 0);
    await v.commands.executeCommand('coneditor.saveSelection');
    assert.ok(part.document.isDirty);
    assert.equal(fs.readFileSync(name(1), 'utf8'), '※' + old[0]);
    assert.equal(fs.readFileSync(name(10), 'utf8'), old[2]);
    part.selection = new v.Selection(5, 0, 5, 0);
    await v.commands.executeCommand('coneditor.saveChapter');
    assert.equal(part.document.isDirty, false);
    assert.equal(fs.readFileSync(name(10), 'utf8'), '※' + old[2]);
    await settings.update('orderFormat', 'json', v.ConfigurationTarget.Global);
    await v.commands.executeCommand('coneditor.up');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'order.json'), 'utf8')), [
      '本文1.txt',
      '本文10.txt',
      '本文2.txt',
    ]);
    await settings.update('orderFormat', undefined, v.ConfigurationTarget.Global);
    const reordered = v.window.activeTextEditor;
    assert.equal(reordered.document.lineAt(2).text, '※' + old[2].split('\r\n')[0]);
    assert.equal(reordered.selection.active.line, 2);
    async function acceptName(action) {
      const accept = setTimeout(
        () => v.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem'),
        500,
      );
      const cancel = setTimeout(() => v.commands.executeCommand('workbench.action.closeQuickOpen'), 3000);
      try {
        await v.commands.executeCommand('coneditor.' + action);
      } finally {
        clearTimeout(accept);
        clearTimeout(cancel);
      }
    }
    async function typeInNewChapter(action, number) {
      await v.commands.executeCommand('actions.find');
      await acceptName(action);
      const editor = v.window.activeTextEditor;
      const line = editor.selection.active.line;
      assert.equal(editor.document.lineAt(line).text, '');
      assert.equal(editor.options.lineNumbers, v.TextEditorLineNumbersStyle.On);
      assert.equal(fs.readFileSync(name(number), 'utf8'), '');
      const text = '新しい章' + number;
      await v.commands.executeCommand('type', { text });
      assert.equal(editor.document.lineAt(line).text, text);
      const labels = await v.commands.executeCommand('vscode.executeCodeLensProvider', editor.document.uri);
      assert.ok(
        labels.some(
          (lens) =>
            lens.range.start.line === line && lens.command.title.includes('《本文' + number + '.txt》'),
        ),
      );
      assert.ok(await editor.document.save());
      assert.equal(fs.readFileSync(name(number), 'utf8'), text);
    }

    await typeInNewChapter('insert', 11);
    assert.equal(v.window.activeTextEditor.document.lineAt(2).text, '新しい章11');
    await typeInNewChapter('append', 12);
    const appended = v.window.activeTextEditor;
    assert.equal(appended.selection.active.line, appended.document.lineCount - 1);
    const tail = appended.selection.active.line;
    await appended.edit((b) => b.insert(new v.Position(tail, 0), '長文\n'.repeat(500)));
    const last = appended.document.lineCount - 1;
    appended.revealRange(new v.Range(last, 0, last, 0), v.TextEditorRevealType.InCenter);
    assert.equal(appended.options.lineNumbers, v.TextEditorLineNumbersStyle.On);
    assert.ok(await appended.document.save());
    await v.commands.executeCommand('workbench.action.closeAllEditors');
    const folder = path.join(dir, 'draft-test');
    fs.mkdirSync(folder);
    const raw = (n) => path.join(folder, 'd' + n + '.txt');
    fs.writeFileSync(raw(1), Buffer.from('93fa967b0d0a8cea', 'hex'));
    fs.writeFileSync(raw(2), 'tail');
    fs.writeFileSync(path.join(folder, 'other.txt'), 'other');
    await v.commands.executeCommand('coneditor.open', v.Uri.file(raw(1)));
    const tabName = () => v.window.tabGroups.activeTabGroup.activeTab.label;
    assert.equal(tabName(), 'd*.txt: ConEdit');
    await acceptName('append');
    assert.equal(tabName(), 'd*.txt: ConEdit');
    const fresh = v.window.activeTextEditor;
    await fresh.edit((b) => b.insert(fresh.selection.active, '日本'));
    assert.ok(await fresh.document.save());
    assert.equal(fs.readFileSync(raw(3)).toString('hex'), '93fa967b');
    await v.commands.executeCommand('workbench.action.closeActiveEditor');
    await v.commands.executeCommand('coneditor.open', v.Uri.file(raw(3)));
    const a = v.window.activeTextEditor;
    await a.edit((b) => b.insert(a.selection.active, '語\n'));
    assert.ok(await a.document.save());
    assert.equal(fs.readFileSync(raw(3)).toString('hex'), '8cea0d0a93fa967b');
    const backupSettings = v.workspace.getConfiguration('coneditor.backup');
    assert.equal(backupSettings.get('intervalSeconds'), 60);
    await backupSettings.update('directory', dir, v.ConfigurationTarget.Global);
    await backupSettings.update('intervalSeconds', 10, v.ConfigurationTarget.Global);
    const root = path.join(dir, 'ConEditor-drafts');
    const drafts = () =>
      fs.existsSync(root)
        ? fs
            .readdirSync(root)
            .filter((n) => n.endsWith('.json'))
            .map((n) => JSON.parse(fs.readFileSync(path.join(root, n), 'utf8')))
        : [];
    await a.edit((b) => {
      b.insert(new v.Position(0, 0), '一');
      b.insert(new v.Position(2, 0), '二');
    });
    await v.commands.executeCommand('coneditor.open', v.Uri.file(folder));
    assert.equal(tabName(), 'draft-test: ConEdit');
    const b = v.window.activeTextEditor;
    await b.edit((x) => x.insert(new v.Position(0, 0), '別'));
    try {
      for (let i = 0; i < 130 && drafts().length < 2; i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(drafts().length, 2);
      const saved = drafts().find((d) => d.entries.length === 2);
      assert.ok(saved);
      assert.equal(drafts().find((d) => d.entries.length === 1).entries[0].body, '別日本\n語');
      await v.commands.executeCommand('undo');
      await v.commands.executeCommand('coneditor.backupNow');
      assert.equal(drafts().length, 1);
      await v.window.showTextDocument(a.document);
      await v.commands.executeCommand('undo');
      await v.commands.executeCommand('coneditor.testRestore', saved);
      const restored = v.window.activeTextEditor.document;
      for (let i = 0; i < 30 && !restored.isDirty; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(restored, a.document);
      assert.ok(restored.isDirty);
      assert.equal(fs.readFileSync(raw(2), 'utf8'), 'tail');
      const active = v.window.activeTextEditor;
      active.selection = new v.Selection(0, 0, 0, 0);
      await v.commands.executeCommand('coneditor.saveChapter');
      assert.equal(drafts().length, 1);
      assert.deepEqual(
        drafts()[0].entries.map((c) => c.name),
        ['d2.txt'],
      );
      assert.ok(await active.document.save());
      assert.equal(drafts().length, 0);
      assert.equal(fs.readFileSync(raw(2), 'utf8'), '二tail');
    } finally {
      for (const doc of [a.document, b.document])
        if (doc.isDirty && !doc.isClosed) {
          await v.window.showTextDocument(doc);
          await v.commands.executeCommand('workbench.action.files.revert');
        }
    }
  } finally {
    await v.commands.executeCommand('workbench.action.closeAllEditors');
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 8 }).catch((e) => console.warn(e));
  }
  console.log('ConEditor host tests PASS');
};
