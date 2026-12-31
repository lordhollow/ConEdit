# Exercise bench.ps1 in a disposable project with a local stand-in for the VS Code CLI.
$ErrorActionPreference = 'Stop'
$base = Join-Path (Split-Path $PSScriptRoot) ('.host/cleanup-' + [guid]::NewGuid())
$testDir = Join-Path $base 'test'
New-Item -ItemType Directory -Path $testDir | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'bench.ps1') -Destination $testDir
$source = Join-Path $base 'Sample'
New-Item -ItemType Directory -Path $source | Out-Null
$txt = Join-Path $source 'example1.txt'
$zip = Join-Path $source 'example.zip'
Set-Content -LiteralPath $txt -Value 'original'
Compress-Archive -LiteralPath $txt -DestinationPath $zip
$hash = (Get-FileHash -LiteralPath $zip).Hash
$old = $env:CONEDITOR_BENCH
function code {
    $run = $env:CONEDITOR_BENCH
    if ((Get-Content -LiteralPath "$run/sample/example1.txt") -ne 'original') { throw 'Extraction failed' }
    Set-Content -LiteralPath "$run/sample/example1.txt" -Value 'modified'
    if ($fail) { throw 'Simulated failure' }
    Set-Content -LiteralPath "$run/results.json" -Value '[]'
    Set-Variable -Name LASTEXITCODE -Scope 1 -Value 0
}
foreach ($fail in @($false, $true)) {
    try {
        & "$testDir/bench.ps1" -SampleZip $zip | Out-Null
        if ($fail) { throw 'Failure was swallowed' }
    } catch {
        if (!$fail -or $_.Exception.Message -ne 'Simulated failure') { throw }
    }
    if ($env:CONEDITOR_BENCH -ne $old) { throw 'Environment not restored' }
    if ((Get-Content -LiteralPath $txt) -ne 'original' -or (Get-FileHash -LiteralPath $zip).Hash -ne $hash) {
        throw 'Original changed'
    }
    $runs = Get-ChildItem -LiteralPath "$base/.host" -Directory
    if ($runs | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'sample') }) { throw 'Copy retained' }
    if (!($runs | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'results.json') })) { throw 'Results lost' }
}
Write-Output 'Benchmark cleanup tests PASS'
