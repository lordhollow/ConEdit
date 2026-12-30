$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$profileDir = Join-Path $root ('.host/' + [guid]::NewGuid())
$previous = $env:CONEDITOR_TEST_AUTOSAVE
try {
    $env:CONEDITOR_TEST_AUTOSAVE = 'yes'
    code --new-window --skip-welcome --skip-release-notes --disable-extensions --user-data-dir "$profileDir/data" --extensions-dir "$profileDir/extensions" --extensionDevelopmentPath="$root" --extensionTestsPath="$root/test/host.cjs" --wait
    $logs = Get-ChildItem "$profileDir/data/logs" -Recurse -Filter *.log
    if (-not ($logs | Select-String -SimpleMatch 'ConEditor host tests PASS')) {
        throw "ConEditor tests failed. Check $profileDir/data/logs"
    }
    Write-Output 'ConEditor host tests PASS'
} finally {
    $env:CONEDITOR_TEST_AUTOSAVE = $previous
}
