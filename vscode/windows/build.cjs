const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function compile(output, sources, options = []) {
  const compiler = ['Framework64', 'Framework']
    .map((name) => path.join(process.env.SystemRoot, 'Microsoft.NET', name, 'v4.0.30319', 'csc.exe'))
    .find((file) => fs.existsSync(file));
  if (!compiler) throw Error('Build requires the Windows .NET Framework C# compiler.');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  execFileSync(
    compiler,
    ['/nologo', '/target:winexe', '/optimize+', '/codepage:65001', '/out:' + output, ...options, ...sources],
    { stdio: 'inherit' },
  );
}

if (require.main === module)
  compile(path.resolve(__dirname, '../dist/ConEditorOpen.exe'), [path.join(__dirname, 'ConEditorOpen.cs')]);
module.exports = compile;
