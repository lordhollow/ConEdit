[CmdletBinding(DefaultParameterSetName='Install')]
param(
    [Parameter(ParameterSetName='Remove',Mandatory)][switch]$Remove,
    [Parameter(ParameterSetName='Open',Mandatory)][string]$FilePath,
    [switch]$Preview
)
$ErrorActionPreference = 'Stop'
if ($FilePath) {
    $payload = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($FilePath)).TrimEnd('=').Replace('+','-').Replace('/','_')
    $uri = "vscode://lordhollow.coneditor/open?$payload"
    if ($Preview) { return $uri }
    Start-Process -FilePath $uri
    return
}
$key = 'HKCU:\Software\Classes\SystemFileAssociations\.txt\shell\LordHollow.ConEditor'
if ($Remove) {
    if ($Preview) { return $key }
    if (Test-Path -LiteralPath $key) { Remove-Item -LiteralPath $key -Recurse }
    return
}
$exe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$command = '"{0}" -NoProfile -NonInteractive -WindowStyle Hidden -File "{1}" -FilePath "%1"' -f $exe,$PSCommandPath
if ($Preview) { return $command }
New-Item -Path "$key\command" -Force | Out-Null
Set-Item -LiteralPath $key -Value ('ConEditor' + [char]0x3067 + [char]0x958b + [char]0x304f)
Set-Item -LiteralPath "$key\command" -Value $command
