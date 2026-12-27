# What Windows' own app-compatibility inventory remembers about programs that ran here.
# Read-only in effect: the live hive is copied, the copy is loaded, read, and unloaded. Nothing
# is written to the machine's hive and nothing is deleted.
#
# Why this exists: a vendor key that outlives its program often records no folder at all (7-Zip's
# own uninstaller empties HKLM\SOFTWARE\7-Zip\Path). The key is still evidence of a program that
# was here, but only if the machine says a program of that name ever was. Amcache is that record,
# and it survives the uninstaller.
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ scanned = 0; entries = @(); error = $null }
$hive = Join-Path $env:WINDIR 'AppCompat\Programs\Amcache.hve'
$tmp = Join-Path $env:TEMP ('poof-amcache-' + [guid]::NewGuid().ToString('N') + '.hve')
$mounted = $false
try {
    if (-not (Test-Path -LiteralPath $hive)) {
        $out.error = 'no amcache on this machine'
    } else {
        Copy-Item -LiteralPath $hive -Destination $tmp -Force
        # The hive is locked by Windows; the copy is not.
        & reg.exe load 'HKU\PoofAmcacheRead' $tmp 2>$null | Out-Null
        $mounted = $true
        $root = 'Registry::HKEY_USERS\PoofAmcacheRead\Root\File'
        $seen = @{}
        foreach ($vol in (Get-ChildItem -Path $root -ErrorAction SilentlyContinue)) {
            foreach ($entry in (Get-ChildItem -Path $vol.PSPath -ErrorAction SilentlyContinue)) {
                $out.scanned++
                $props = Get-ItemProperty -Path $entry.PSPath -ErrorAction SilentlyContinue
                if (-not $props) { continue }
                # 15 is the file name; 101 is the full path as Windows recorded it. Both are
                # strings in the same shape on Windows 10 and 11.
                $name = [string]$props.'15'
                $full = [string]$props.'101'
                if (-not $name -and -not $full) { continue }
                $key = ($name + '|' + $full).ToLowerInvariant()
                if ($seen.ContainsKey($key)) { continue }
                $seen[$key] = 1
                $out.entries += [ordered]@{ name = $name; path = $full }
            }
        }
    }
} catch {
    $out.error = $_.Exception.Message
} finally {
    if ($mounted) { & reg.exe unload 'HKU\PoofAmcacheRead' 2>$null | Out-Null }
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
}
ConvertTo-Json -InputObject $out -Compress -Depth 4
