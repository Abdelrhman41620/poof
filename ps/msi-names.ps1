# The product names Windows Installer still keeps in its package cache.
# Read-only: every cached .msi is opened for reading through the Windows Installer COM object and
# nothing is installed, repaired or removed.
#
# Why this exists: a vendor key can outlive its program and record no folder at all, and the
# app-compatibility inventory does not always name the program either (7-Zip on a fresh machine
# is exactly that). The package cache is the second witness: a program installed from an MSI
# leaves its package in C:\Windows\Installer, and that file outlives its own uninstaller.
#
# The walk is time-boxed. Reading a few hundred packages takes seconds, but a machine with
# thousands must not turn one sweep stage into a minute of silence: whatever has been read when
# the box is up is what is answered, and the answer says so.
param([int]$Seconds = 8)
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ scanned = 0; names = @(); complete = $false; error = $null; ms = 0 }
$sw = [System.Diagnostics.Stopwatch]::StartNew()
try {
    $root = Join-Path $env:SystemRoot 'Installer'
    if (-not (Test-Path -LiteralPath $root)) {
        $out.error = 'no package cache on this machine'
    } else {
        $wi = New-Object -ComObject WindowsInstaller.Installer
        $seen = @{}
        $count = 0
        foreach ($f in (Get-ChildItem -LiteralPath $root -Filter *.msi -File -ErrorAction SilentlyContinue)) {
            # Bounded twice: by the clock and by a package count, so one sweep stage can never
            # turn into a minute of silence on a machine with thousands of packages.
            if ($sw.Elapsed.TotalSeconds -ge $Seconds -or $count -ge 300) { break }
            $count++
            $out.scanned++
            try {
                $db = $wi.GetType().InvokeMember('OpenDatabase', 'InvokeMethod', $null, $wi, @($f.FullName, 0))
                if (-not $db) { continue }
                $view = $db.GetType().InvokeMember('OpenView', 'InvokeMethod', $null, $db, @("SELECT ``Value`` FROM ``Property`` WHERE ``Property``='ProductName'"))
                $view.GetType().InvokeMember('Execute', 'InvokeMethod', $null, $view, $null)
                $rec = $view.GetType().InvokeMember('Fetch', 'InvokeMethod', $null, $view, $null)
                if ($rec) {
                    $name = [string]$rec.GetType().InvokeMember('StringData', 'GetProperty', $null, $rec, @(1))
                    if ($name) {
                        $k = $name.ToLowerInvariant()
                        if (-not $seen.ContainsKey($k)) { $seen[$k] = 1; $out.names += $name }
                    }
                }
                $view.GetType().InvokeMember('Close', 'InvokeMethod', $null, $view, $null) | Out-Null
            } catch { }
        }
        $out.complete = $sw.Elapsed.TotalSeconds -lt $Seconds
    }
} catch {
    $out.error = $_.Exception.Message
} finally {
    $out.ms = [int]$sw.Elapsed.TotalMilliseconds
}
ConvertTo-Json -InputObject $out -Compress -Depth 4
