# Compatibility entry point for developers using an existing checkout.
[CmdletBinding()]
param([switch]$Remove, [switch]$Preview)
$ErrorActionPreference = 'Stop'
$link = Join-Path ([Environment]::GetFolderPath('SendTo')) 'ConEditor.lnk'
if ($Preview) { return $link }
$helper = Join-Path (Split-Path $PSScriptRoot) 'dist/ConEditorOpen.exe'
if (!(Test-Path -LiteralPath $helper -PathType Leaf)) {
    throw 'Run node windows/build.cjs from the vscode directory first.'
}
$action = if ($Remove) { '--remove' } else { '--install' }
$process = Start-Process -FilePath $helper -ArgumentList $action -WindowStyle Hidden -PassThru -Wait
if ($process.ExitCode -ne 0) { throw "SendTo failed ($($process.ExitCode))" }
if (!$Remove) { Get-Item -LiteralPath $link }
