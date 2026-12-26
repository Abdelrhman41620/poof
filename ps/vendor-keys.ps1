# Every vendor key that records where its program lived, in one pass.
# One call per hive listing plus one property read per key is what made this stage take minutes;
# this reads the properties as it walks and returns only the keys that name a path.
$ErrorActionPreference = 'SilentlyContinue'
$hives = @(
    @{ reg = 'HKLM\SOFTWARE'; ps = 'HKLM:\SOFTWARE' },
    @{ reg = 'HKLM\SOFTWARE\WOW6432Node'; ps = 'HKLM:\SOFTWARE\WOW6432Node' },
    @{ reg = 'HKCU\SOFTWARE'; ps = 'HKCU:\SOFTWARE' }
)
$names = @('installpath', 'install dir', 'installdir', 'installdirectory', 'path', 'apppath', 'exepath', 'location')
$out = @()
foreach ($h in $hives) {
    if (-not (Test-Path -LiteralPath $h.ps)) { continue }
    foreach ($k in (Get-ChildItem -LiteralPath $h.ps -ErrorAction SilentlyContinue)) {
        $p = Get-ItemProperty -LiteralPath $k.PSPath -ErrorAction SilentlyContinue
        if (-not $p) { continue }
        $hitName = $null; $hitValue = $null
        foreach ($prop in $p.PSObject.Properties) {
            if ($prop.Name -like 'PS*') { continue }
            if ($names -notcontains $prop.Name.ToLowerInvariant()) { continue }
            $v = [string]$prop.Value
            if ($v -and $v.Length -gt 3) { $hitName = $prop.Name; $hitValue = $v; break }
        }
        if (-not $hitValue) { continue }
        $out += [ordered]@{
            hive = $h.reg
            key = $h.reg + '\' + $k.PSChildName
            vendor = $k.PSChildName
            valueName = $hitName
            value = $hitValue
        }
    }
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 3
