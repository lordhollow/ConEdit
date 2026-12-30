[CmdletBinding()]
param([switch]$Remove, [switch]$Preview)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'ConEditor'
$exe = Join-Path $dir 'ConEditorOpen.exe'
$link = Join-Path ([Environment]::GetFolderPath('SendTo')) 'ConEditor.lnk'
if ($Preview) { return $link }
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($link)
if ((Test-Path -LiteralPath $link) -and $shortcut.TargetPath -ne $exe) {
    throw 'A different ConEditor shortcut already exists in SendTo.'
}
if ($Remove) {
    if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link }
    if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe }
    return
}
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler)) { $compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
New-Item -ItemType Directory -Path $dir -Force | Out-Null
$build = Join-Path $dir ([guid]::NewGuid().ToString()+'.exe')
& $compiler /nologo /target:winexe /optimize+ "/out:$build" (Join-Path $PSScriptRoot 'ConEditorOpen.cs')
if ($LASTEXITCODE -ne 0) { throw 'Could not build ConEditorOpen' }
Move-Item -LiteralPath $build -Destination $exe -Force
$shortcut.TargetPath = $exe
$shortcut.Arguments = ''
$shortcut.WorkingDirectory = $dir
$shortcut.Description = 'Open in ConEditor for VS Code'
$shortcut.Save()
Get-Item -LiteralPath $link
