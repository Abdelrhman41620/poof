param([Parameter(Mandatory=$true)][string]$ManifestPath)
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ registered = 0; runOnce = $false; error = '' }
try { $m = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json } catch { $out.error = 'manifest unreadable'; $out | ConvertTo-Json -Compress; exit 0 }
$paths = @($m.files)
$regPath = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager'
$existing = @()
try { $existing = @((Get-ItemProperty -Path $regPath -Name PendingFileRenameOperations -ErrorAction Stop).PendingFileRenameOperations) } catch { $existing = @() }
$entries = New-Object System.Collections.ArrayList
foreach ($e in $existing) { [void]$entries.Add($e) }
foreach ($p in $paths) {
    if ([string]::IsNullOrWhiteSpace($p)) { continue }
    $src = '\??\' + $p
    [void]$entries.Add($src)
    [void]$entries.Add('')
    $out.registered++
}
if ($out.registered -gt 0) {
    try {
        Set-ItemProperty -Path $regPath -Name PendingFileRenameOperations -Value ([string[]]$entries.ToArray()) -Type MultiString -ErrorAction Stop
    } catch {
        $out.error = 'could not write PendingFileRenameOperations: ' + $_.Exception.Message
        $out.registered = 0
    }
    $written = @()
    try { $written = @((Get-ItemProperty -Path $regPath -Name PendingFileRenameOperations -ErrorAction Stop).PendingFileRenameOperations) } catch { $written = @() }
    $queued = @($written | Where-Object { $_ -like '\??\*' })
    if ($queued.Count -lt $out.registered) {
        $out.error = 'the queue did not keep every entry (' + $queued.Count + ' of ' + $out.registered + ')'
        $out.registered = $queued.Count
    }
}
# Only arm the run-once cleanup when the queue really kept an entry of ours. A run-once entry for
# an empty manifest would start a program at sign-in to do nothing.
if ($m.runOnce -and $out.registered -gt 0) {
    $key = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce'
    try {
        Set-ItemProperty -Path $key -Name 'POOF-PendingCleanup' -Value ([string]$m.runOnce) -ErrorAction Stop
        $check = (Get-ItemProperty -Path $key -Name 'POOF-PendingCleanup' -ErrorAction Stop).'POOF-PendingCleanup'
        $out.runOnce = [bool]$check
        if (-not $out.runOnce) { $out.error = ($out.error + ' run-once entry did not stick').Trim() }
    } catch {
        $out.error = ($out.error + ' run-once entry failed: ' + $_.Exception.Message).Trim()
    }
}
$out | ConvertTo-Json -Compress
