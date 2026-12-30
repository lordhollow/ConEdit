param([string]$SampleZip)
$ErrorActionPreference = 'Stop'
$root=Split-Path $PSScriptRoot
$dir=Join-Path $root ('.host/bench-'+[guid]::NewGuid())
New-Item -ItemType Directory -Path $dir | Out-Null
$previous=$env:CONEDITOR_BENCH
try {
 if($SampleZip){Expand-Archive -LiteralPath $SampleZip -DestinationPath "$dir/sample"}

 $env:CONEDITOR_BENCH=$dir
 code --new-window --disable-extensions --user-data-dir "$dir/data" --extensions-dir "$dir/extensions" --extensionDevelopmentPath="$root" --extensionTestsPath="$root/test/bench.cjs" --wait
 Get-Content "$dir/results.json"
} finally { $env:CONEDITOR_BENCH=$previous }
