const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const compile = require('../windows/build.cjs');

test(
  'SendTo handles install, upgrade, conflict and removal within a temporary directory',
  { skip: process.platform !== 'win32' },
  (t) => {
    fs.mkdirSync(path.resolve(__dirname, '../.host'), { recursive: true });
    const tmp = fs.mkdtempSync(path.resolve(__dirname, '../.host/sendto-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const test = path.join(tmp, 'Run.cs');
    const runner = path.join(tmp, 'Run.exe');
    fs.writeFileSync(
      test,
      String.raw`
using System;
using System.IO;
internal class Run
{
    [STAThread]
    static int Main(string[] args)
    {
        string root = args[0];
        string menu = Directory.CreateDirectory(Path.Combine(root, "送る")).FullName;
        string directory = Path.Combine(root, "Local App Data");
        string source = Path.Combine(root, "launcher");
        string link = Path.Combine(menu, "ConEditor.lnk");
        string target = Path.Combine(directory, "ConEditorOpen.exe");
        Func<string,int> manage = action => ConEditorOpen.Manage(action, menu, directory, source);
        File.WriteAllText(source,"first");
        if (manage("--status") != 0 || Directory.Exists(directory)) return 1;
        if (manage("--install") != 0 || manage("--status") != 10) return 2;
        File.WriteAllText(source,"second");
        if (manage("--status") != 11 || manage("--install") != 0 || File.ReadAllText(target) != "second") return 3;
        if (manage("--remove") != 0 || File.Exists(target) || File.Exists(link)) return 4;
        if (manage("--remove") != 0 || manage("--status") != 0) return 5;
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true));
        dynamic other = shell.CreateShortcut(link);
        other.TargetPath = source;
        other.Save();
        if (manage("--install") != 4 || manage("--remove") != 4 || !File.Exists(link)) return 6;
        return 0;
    }
}
`,
    );
    compile(runner, [path.resolve(__dirname, '../windows/ConEditorOpen.cs'), test], ['/main:Run']);
    const result = spawnSync(runner, [tmp], { timeout: 15000 });
    assert.equal(result.status, 0, String(result.error ?? result.stderr));
  },
);
