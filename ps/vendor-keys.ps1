# Every vendor key that records where its program lived, in one fast pass.
# Walks the three hives through the .NET registry API (the cmdlet version took tens of seconds),
# expands environment variables in the value, and refuses values that are lists rather than a
# single folder - a PATH-style string with semicolons is not an install location.
$ErrorActionPreference = 'SilentlyContinue'
$names = @('installpath', 'install dir', 'installdir', 'installdirectory', 'path', 'apppath', 'exepath', 'location')
$skipKeys = @('defaultuserenvironment', 'sessions', 'environment', 'terminal server', 'windows nt')
$hives = @(
    @{ reg = 'HKLM\SOFTWARE'; root = 'LocalMachine'; sub = 'SOFTWARE' },
    @{ reg = 'HKLM\SOFTWARE\WOW6432Node'; root = 'LocalMachine'; sub = 'SOFTWARE\WOW6432Node' },
    @{ reg = 'HKCU\SOFTWARE'; root = 'CurrentUser'; sub = 'SOFTWARE' }
)
$rows = @()
$scanned = 0
foreach ($h in $hives) {
    $base = $null
    try { $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($h.root, 'Default') } catch { continue }
    if (-not $base) { continue }
    $root = $null
    try { $root = $base.OpenSubKey($h.sub) } catch { $root = $null }
    if (-not $root) { continue }
    foreach ($name in $root.GetSubKeyNames()) {
        $scanned++
        if ($skipKeys -contains $name.ToLowerInvariant()) { continue }
        $k = $null
        try { $k = $root.OpenSubKey($name) } catch { $k = $null }
        if (-not $k) { continue }
        $hitName = $null; $hitValue = $null; $pathValuePresent = $false
        foreach ($vn in $k.GetValueNames()) {
            if ($names -notcontains $vn.ToLowerInvariant()) { continue }
            $raw = [string]$k.GetValue($vn, $null, 'DoNotExpandEnvironmentNames')
            # The value exists even when it is empty, and an empty install path is itself a fact:
            # a program wrote it and something emptied it, which is what 7-Zip's own uninstaller
            # does. The name is remembered either way.
            if (-not $raw) { $pathValuePresent = $true }
            if (-not $raw -or $raw.Length -lt 4) { continue }
            if ($raw.Contains(';')) { continue }
            $expanded = $raw
            try { $expanded = [Environment]::ExpandEnvironmentVariables($raw) } catch { }
            if ($expanded.Contains('%')) { continue }
            if ($expanded.Contains(';')) { continue }
            $hitName = $vn; $hitValue = $expanded; break
        }
        # An empty husk: the key exists and holds nothing at all - no values, no subkeys. That is
        # exactly what 7-Zip's own uninstaller leaves behind, and it is a fact about the key
        # rather than a guess about it. Read before the key is closed: a closed key answers
        # nothing, and nothing would look like an empty key.
        $emptyKey = (($k.GetValueNames() | Measure-Object).Count -eq 0) -and (($k.GetSubKeyNames() | Measure-Object).Count -eq 0)
        $k.Close()
        # A key with no usable path is still returned. 7-Zip's own uninstaller empties its Path
        # value, and dropping those rows is what kept a surviving vendor key invisible to the
        # sweep in every run. Whether a pathless key is offered is decided later, against what
        # the machine remembers; here it is only reported.
        if (-not $hitName -and $pathValuePresent) { $hitName = 'path' }
        $rows += [ordered]@{ hive = $h.reg; key = $h.reg + '\' + $name; vendor = $name; valueName = $hitName; value = $hitValue; hasPath = [bool]$hitValue; pathValue = $pathValuePresent; emptyKey = $emptyKey }
    }
    $root.Close(); $base.Close()
}
ConvertTo-Json -InputObject ([ordered]@{ scanned = $scanned; rows = @($rows) }) -Compress -Depth 4
