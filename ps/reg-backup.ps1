param(
    [Parameter(Mandatory=$true)][string]$Key,
    [Parameter(Mandatory=$true)][string]$OutFile,
    [ValidateSet('32','64','auto')][string]$View = 'auto'
)
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ key = $Key; file = $OutFile; ok = $false; bytes = 0; error = '' }
$dir = Split-Path -Parent $OutFile
if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
$views = if ($View -eq 'auto') { @('64','32') } else { @($View) }
foreach ($v in $views) {
    $f = $OutFile
    if ($views.Count -gt 1) { $f = $OutFile -replace '\.reg$', ('.' + $v + '.reg') }
    # Arguments as an array: a key name with a space must arrive as one argument.
    & reg.exe @('export', $Key, $f, '/y', ('/reg:' + $v)) 2>&1 | Out-Null
    $size = 0
    if (Test-Path -LiteralPath $f) { $size = (Get-Item -LiteralPath $f).Length }
    if ($LASTEXITCODE -eq 0 -and $size -gt 0) {
        $out.ok = $true
        $out.file = $f
        $out.bytes = (Get-Item -LiteralPath $f).Length
        break
    }
}
if (-not $out.ok) { $out.error = 'export failed or key does not exist' }
$out | ConvertTo-Json -Compress
