# Every vendor key that records where its program lived, in one fast pass.
# The cmdlet version of this (Get-ChildItem + Get-ItemProperty per key) took tens of seconds on a
# machine with a few hundred vendor keys, which is why the sweep never reached the end of this
# stage. This walks the same keys through the .NET registry API: same data, milliseconds.
$ErrorActionPreference = 'SilentlyContinue'
$names = @('installpath', 'install dir', 'installdir', 'installdirectory', 'path', 'apppath', 'exepath', 'location')
$hives = @(
    @{ reg = 'HKLM\SOFTWARE'; root = 'LocalMachine'; sub = 'SOFTWARE' },
    @{ reg = 'HKLM\SOFTWARE\WOW6432Node'; root = 'LocalMachine'; sub = 'SOFTWARE\WOW6432Node' },
    @{ reg = 'HKCU\SOFTWARE'; root = 'CurrentUser'; sub = 'SOFTWARE' }
)
$out = @()
foreach ($h in $hives) {
    $base = $null
    try { $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($h.root, 'Default') } catch { continue }
    if (-not $base) { continue }
    $root = $null
    try { $root = $base.OpenSubKey($h.sub) } catch { $root = $null }
    if (-not $root) { continue }
    foreach ($name in $root.GetSubKeyNames()) {
        $k = $null
        try { $k = $root.OpenSubKey($name) } catch { $k = $null }
        if (-not $k) { continue }
        $hitName = $null; $hitValue = $null
        foreach ($vn in $k.GetValueNames()) {
            if ($names -notcontains $vn.ToLowerInvariant()) { continue }
            $v = [string]$k.GetValue($vn, $null, 'DoNotExpandEnvironmentNames')
            if ($v -and $v.Length -gt 3) { $hitName = $vn; $hitValue = $v; break }
        }
        $k.Close()
        if (-not $hitValue) { continue }
        $out += [ordered]@{ hive = $h.reg; key = $h.reg + '\' + $name; vendor = $name; valueName = $hitName; value = $hitValue }
    }
    $root.Close(); $base.Close()
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 3
