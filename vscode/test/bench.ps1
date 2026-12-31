param([string]$SampleZip)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$hostRoot = Join-Path $root '.host'
$runName = 'bench-' + [guid]::NewGuid()
$dir = Join-Path $hostRoot $runName
$sample = Join-Path $dir 'sample'
$previous = $env:CONEDITOR_BENCH

function Assert-BenchmarkDirectory([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Resolve-Path -LiteralPath $Path).ProviderPath -ne $Path) {
        throw "Unexpected benchmark directory: $Path"
    }
}

if (!(Test-Path -LiteralPath $hostRoot)) { New-Item -ItemType Directory -Path $hostRoot | Out-Null }
Assert-BenchmarkDirectory $hostRoot
New-Item -ItemType Directory -Path $dir | Out-Null
$created = $false
try {
    if ($SampleZip) {
        Assert-BenchmarkDirectory $dir
        New-Item -ItemType Directory -Path $sample | Out-Null
        $created = $true
        Expand-Archive -LiteralPath $SampleZip -DestinationPath $sample
    }
    $env:CONEDITOR_BENCH = $dir
    code --new-window --disable-extensions --skip-welcome --skip-release-notes --user-data-dir "$dir/data" --extensions-dir "$dir/extensions" --extensionDevelopmentPath="$root" --extensionTestsPath="$root/test/bench.cjs" --wait
    if ($LASTEXITCODE -ne 0) { throw "VS Code benchmark failed ($LASTEXITCODE)" }
    Get-Content -LiteralPath (Join-Path $dir 'results.json')
} finally {
    $env:CONEDITOR_BENCH = $previous
    if ($created -and (Test-Path -LiteralPath $sample)) {
        # Never derive the removal target from the supplied ZIP path or enumerate other runs.
        Assert-BenchmarkDirectory $hostRoot
        Assert-BenchmarkDirectory $dir
        Assert-BenchmarkDirectory $sample
        if ((Split-Path $dir) -ne $hostRoot -or (Split-Path $dir -Leaf) -ne $runName -or
            $sample -ne (Join-Path $dir 'sample') -or
            (Get-ChildItem -LiteralPath $sample -Recurse -Force -Attributes ReparsePoint)) {
            throw "Refusing to remove an unexpected path in $sample"
        }
        Remove-Item -LiteralPath $sample -Recurse -Force
    }
}
