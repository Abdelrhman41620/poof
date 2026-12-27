# Driver packages in the driver store that no installed driver points at.
# Read-only: pnputil lists the published drivers, and the FileRepository folders are compared
# against them. Nothing is installed, removed or written.
#
# The driver store keeps every package it was ever given, and an uninstalled program's driver
# package can stay behind after the device is gone. A package whose INF is not published by
# pnputil is not in use by anything Windows knows about.
param([int]$Limit = 150)
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ published = 0; scanned = 0; entries = @(); error = $null; complete = $false }
try {
    $store = Join-Path $env:SystemRoot 'System32\DriverStore\FileRepository'
    if (-not (Test-Path -LiteralPath $store)) {
        $out.error = 'no driver store on this machine'
    } else {
        $inUse = @{}
        $lines = & pnputil.exe /enum-drivers 2>$null
        foreach ($line in $lines) {
            # "Published Name:     oem12.inf"
            $m = [regex]::Match([string]$line, 'Published Name:\s*(\S+)')
            if ($m.Success) { $inUse[$m.Groups[1].Value.ToLowerInvariant()] = 1 }
        }
        $out.published = $inUse.Count
        $count = 0
        foreach ($dir in (Get-ChildItem -LiteralPath $store -Directory -ErrorAction SilentlyContinue)) {
            if ($count -ge $Limit) { break }
            $count++
            $out.scanned++
            $infs = @(Get-ChildItem -LiteralPath $dir.FullName -Filter *.inf -File -ErrorAction SilentlyContinue)
            if (-not $infs.Count) { continue }
            $referenced = $false
            foreach ($inf in $infs) {
                if ($inUse.ContainsKey($inf.Name.ToLowerInvariant())) { $referenced = $true; break }
            }
            if ($referenced) { continue }
            # The size is what the row shows, not a full audit: one level down is enough to be
            # honest about a driver package, and a deep walk of every package is what turned one
            # stage into twenty seconds of silence.
            $bytes = 0
            try {
                foreach ($f in (Get-ChildItem -LiteralPath $dir.FullName -File -ErrorAction SilentlyContinue)) { $bytes += [int64]$f.Length }
                foreach ($sub in (Get-ChildItem -LiteralPath $dir.FullName -Directory -ErrorAction SilentlyContinue)) {
                    foreach ($f in (Get-ChildItem -LiteralPath $sub.FullName -File -ErrorAction SilentlyContinue)) { $bytes += [int64]$f.Length }
                }
            } catch { }
            $out.entries += [ordered]@{
                path = $dir.FullName; name = $dir.Name; bytes = $bytes
                inf = ($infs | Select-Object -First 1).Name
            }
        }
        $out.complete = $count -lt $Limit
    }
} catch {
    $out.error = $_.Exception.Message
}
ConvertTo-Json -InputObject $out -Compress -Depth 4
