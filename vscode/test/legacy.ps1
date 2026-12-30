# Exercise the original order class with a minimal stand-in for the UI's binder.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$folder = Join-Path $root ('.host/legacy-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $folder | Out-Null
$source = Get-Content (Join-Path $root '../ConEditor/BinderContentOrder.cs') -Raw -Encoding UTF8
Add-Type -TypeDefinition ($source + @'
namespace ConEditor {
 public class Item { public string FileNameBody; }
 public class Binder: List<Item> { public string Path; }
 public static class Report { public static void Export(Exception e){throw e;} }
}
'@)
$binder = [ConEditor.Binder]::new()
$binder.Path = $folder
$names = @('file&10.txt','file&2.txt','file&3.txt')
foreach ($name in $names) {
    $item = [ConEditor.Item]::new()
    $item.FileNameBody = $name
    $binder.Add($item)
    [IO.File]::WriteAllText((Join-Path $folder $name), $name)
}
$order = [ConEditor.BinderContentOrder]::new($binder)
if (!$order.Save()) { throw 'Legacy save failed' }
Push-Location $root
try {
@'
const {load}=require('./out/io'),{prepareMigration,changeOrder}=require('./out/chapters'),assert=require('node:assert/strict');
const folder=process.argv[2],names=load(folder).sources.map(s=>s.name);
assert.deepEqual(names,['file&10.txt','file&2.txt','file&3.txt']);
prepareMigration(folder,'xml','json',names).write();
const next=names.slice().reverse();
changeOrder(folder,names,next);
prepareMigration(folder,'json','xml',next).write();
'@ | node - $folder
    if ($LASTEXITCODE) { throw 'JSON migration failed' }
} finally { Pop-Location }
$order.Load() | Out-Null
if (($order.Sort($names) -join ',') -ne 'file&3.txt,file&2.txt,file&10.txt') { throw 'Legacy read failed' }
Write-Output 'Legacy XML/JSON round trip PASS'
