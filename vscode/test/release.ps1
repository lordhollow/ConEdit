param([string]$UpgradeFrom)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$version = (Get-Content "$root/package.json" -Raw -Encoding utf8 | ConvertFrom-Json).version
$dir = Join-Path $root ('.host/release-' + [guid]::NewGuid())
$previous = $env:CONEDITOR_RELEASE
try {
    $env:CONEDITOR_RELEASE = $dir
    New-Item -ItemType Directory -Path "$dir/runner","$dir/data/User" | Out-Null
    '{"name":"release-test","version":"1.0.0","publisher":"local","engines":{"vscode":"^1.100.0"}}' | Set-Content "$dir/runner/package.json" -Encoding ascii
    '{"coneditor.lineNumbers":"chapter","extensions.autoUpdate":false}' | Set-Content "$dir/data/User/settings.json" -Encoding ascii
    $profileArgs = @('--user-data-dir',"$dir/data",'--extensions-dir',"$dir/extensions")
    if ($UpgradeFrom) {
        code @profileArgs --install-extension "$UpgradeFrom"
        if ($LASTEXITCODE) { throw 'Initial install failed' }
    }
    code @profileArgs --install-extension "$root/coneditor-$version.vsix" --force
    if ($LASTEXITCODE) { throw 'Install failed' }
    foreach ($step in 'saved','reopened') {
        code @profileArgs --new-window --skip-welcome --skip-release-notes --extensionDevelopmentPath="$dir/runner" --extensionTestsPath="$root/test/release.cjs" --wait
        if (!(Test-Path "$dir/$step")) { throw "Verification failed at $step. Check $dir/data/logs" }
    }
    code @profileArgs --uninstall-extension lordhollow.coneditor
    if ($LASTEXITCODE -or (code @profileArgs --list-extensions | Select-String 'lordhollow.coneditor')) { throw 'Uninstall failed' }
    Write-Output 'VSIX release test PASS'
} finally { $env:CONEDITOR_RELEASE = $previous }
