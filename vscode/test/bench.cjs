const v = require('vscode'),
  fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
exports.run = async () => {
  const dir = process.env.CONEDITOR_BENCH;
  if (
    !dir ||
    path.relative(path.resolve(__dirname, '../.host'), path.dirname(dir)) !== '' ||
    !/^bench-[a-f0-9-]+$/.test(path.basename(dir))
  )
    throw Error('Use test/bench.ps1');
  await v.extensions.getExtension('lordhollow.coneditor').activate();
  const results = [];
  for (const count of [100, 1000, 'sample']) {
    const folder = path.join(dir, String(count));
    if (count === 'sample') {
      if (!fs.existsSync(folder)) continue;
    } else {
      fs.mkdirSync(folder);
      for (let i = 0; i < count; i++) {
        const bytes = Math.floor(((i + 1) * 1048576) / 100) - Math.floor((i * 1048576) / 100);
        const line = '日本語の文章です。'.repeat(4) + '\n';
        const body = line.repeat(Math.floor(bytes / Buffer.byteLength(line)));
        fs.writeFileSync(path.join(folder, i + '.txt'), body + 'a'.repeat(bytes - Buffer.byteLength(body)));
      }
    }
    const now = () => performance.now(),
      start = now();
    await v.commands.executeCommand('coneditor.open', v.Uri.file(folder));
    const open = now() - start,
      editor = v.window.activeTextEditor,
      d = editor.document;
    assert.equal(d.uri.scheme, 'conedit');
    const names = fs.readdirSync(folder).sort(new Intl.Collator('ja', { numeric: true }).compare);
    const original = fs.readFileSync(path.join(folder, names[0]), 'utf8');
    await v.commands.executeCommand('coneditor.chapters.focus');
    await v.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    const times = [];
    for (let i = 0; i < 20; i++) {
      const t = now();
      assert.ok(await editor.edit((b) => b.insert(new v.Position(0, 0), '字')));
      times.push(now() - t);
    }
    const b = now();
    await v.commands.executeCommand('coneditor.backupNow');
    const backupMs = Math.round(now() - b);
    const invoke = async (name, input) => {
      const reply = await v.lm.invokeTool('coneditor_' + name, { toolInvocationToken: undefined, input });
      return JSON.parse(reply.content[0].value);
    };
    const { revision } = await invoke('listChapters', {});
    const startSearch = now();
    const result = await invoke('search', { revision, query: 'ConEdit-no-match-84f999b2' });
    assert.equal(result.hits.length, 0);
    const searchMs = Math.round(now() - startSearch);
    const t = now();
    assert.ok(await d.save());
    const save = now() - t;
    assert.equal(fs.readFileSync(path.join(folder, names[0]), 'utf8'), '字'.repeat(20) + original);
    times.sort((a, b) => a - b);
    results.push({
      version: v.version,
      files: names.length,
      openMs: Math.round(open),
      medianMs: Math.round((times[9] + times[10]) / 2),
      p95Ms: Math.round(times[18]),
      saveMs: Math.round(save),
      backupMs,
      searchMs,
      rssMiB: Math.round(process.memoryUsage().rss / 1048576),
    });
    await v.commands.executeCommand('workbench.action.closeActiveEditor');
  }
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(results, null, 2));
};
