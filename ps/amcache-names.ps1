# What Windows' own app-compatibility inventory remembers about programs that ran here.
# Read-only in effect: the live hive is copied, the copy is loaded under HKLM, read, and
# unloaded. Nothing is written to the machine's hive and nothing is deleted.
#
# Why this exists: a vendor key that outlives its program often records no folder at all (7-Zip's
# own uninstaller empties HKLM\SOFTWARE\7-Zip\Path). The key is still evidence of a program that
# was here, but only if the machine says a program of that name ever was. Amcache is that record,
# and it outlives the uninstaller.
#
# Layout differs by Windows version: 8 used Root\File, 10 and 11 use Root\InventoryApplicationFile
# and friends. Both are walked, and any string value that looks like a program path is kept.
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ scanned = 0; entries = @(); branches = @(); error = $null; mounted = $false }
$hive = Join-Path $env:WINDIR 'AppCompat\Programs\Amcache.hve'
$tmp = Join-Path $env:TEMP ('poof-amcache-' + [guid]::NewGuid().ToString('N') + '.hve')
try {
    if (-not (Test-Path -LiteralPath $hive)) {
        $out.error = 'no amcache on this machine'
    } elseif (-not (Test-Path "$env:SystemRoot\System32\reg.exe")) {
        $out.error = 'reg.exe is not where it should be'
    } else {
        Copy-Item -LiteralPath $hive -Destination $tmp -Force
        & reg.exe load 'HKLM\POOFAmcacheRead' $tmp 2>&1 | Out-Null
        $out.mounted = (Test-Path -LiteralPath 'Registry::HKEY_LOCAL_MACHINE\POOFAmcacheRead')
        if (-not $out.mounted) { $out.error = 'the hive copy could not be loaded' }
        else {
            $seen = @{}
            $branches = @('Root\InventoryApplicationFile', 'Root\File', 'Root\InventoryApplication', 'Root\Programs')
            foreach ($branch in $branches) {
                $b = 'Registry::HKEY_LOCAL_MACHINE\POOFAmcacheRead\' + $branch
                if (-not (Test-Path -LiteralPath $b)) { continue }
                $out.branches += $branch
                foreach ($entry in (Get-ChildItem -LiteralPath $b -ErrorAction SilentlyContinue)) {
                    $out.scanned++
                    $props = Get-ItemProperty -LiteralPath $entry.PSPath -ErrorAction SilentlyContinue
                    if (-not $props) { continue }
                    $name = ''; $full = ''
                    foreach ($p in $props.PSObject.Properties) {
                        if ($p.Name -like 'PS*') { continue }
                        $v = [string]$p.Value
                        if (-not $v) { continue }
                        # A program path: a drive letter and a separator, ending in something with
                        # an extension. Anything else in this hive is bookkeeping.
                        if ($v -match '^[A-Za-z]:\\.*\.[A-Za-z0-9]{2,5}$') {
                            if (-not $full) { $full = $v }
                            if ($v -match '\.exe$') { $name = Split-Path -Leaf $v }
                        } elseif (-not $name -and $v -match '^[^\\/:*?"<>|]+\.exe$') {
                            $name = $v
                        }
                    }
                    if (-not $name -and -not $full) { continue }
                    $key = ($name + '|' + $full).ToLowerInvariant()
                    if ($seen.ContainsKey($key)) { continue }
                    $seen[$key] = 1
                    $out.entries += [ordered]@{ name = $name; path = $full }
                    if ($out.entries.Count -ge 4000) { break }
                }
                if ($out.entries.Count -ge 4000) { break }
            }
        }
        [gc]::Collect(); Start-Sleep -Milliseconds 150
        & reg.exe unload 'HKLM\POOFAmcacheRead' 2>&1 | Out-Null
    }
} catch {
    $out.error = $_.Exception.Message
} finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
}
ConvertTo-Json -InputObject $out -Compress -Depth 4
