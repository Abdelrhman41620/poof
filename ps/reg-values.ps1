param([Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference = 'SilentlyContinue'
if (-not (Test-Path -LiteralPath $Path)) { '[]'; exit 0 }
$p = Get-ItemProperty -LiteralPath $Path -ErrorAction SilentlyContinue
if (-not $p) { '[]'; exit 0 }
$out = @()
foreach ($prop in $p.PSObject.Properties) {
    if ($prop.Name -like 'PS*') { continue }
    $v = $prop.Value
    if ($v -is [byte[]]) { continue }
    $out += [ordered]@{ name = $prop.Name; value = [string]$v }
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 3
