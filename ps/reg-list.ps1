param([Parameter(Mandatory=$true)][string]$Path, [switch]$WithValues)
$ErrorActionPreference = 'SilentlyContinue'
$out = @()
if (-not (Test-Path -LiteralPath $Path)) { '[]'; exit 0 }
foreach ($k in (Get-ChildItem -LiteralPath $Path -ErrorAction SilentlyContinue)) {
    $item = [ordered]@{ name = $k.PSChildName; subkeys = 0; values = 0 }
    try { $item.subkeys = @($k.SubKeyCount) } catch { }
    if ($WithValues) {
        $p = Get-ItemProperty -LiteralPath $k.PSPath -ErrorAction SilentlyContinue
        if ($p) { $item.values = @($p.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' }).Count }
    }
    $out += $item
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 3
