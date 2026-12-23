param([switch]$Json)
$ErrorActionPreference = 'SilentlyContinue'
$items = New-Object System.Collections.ArrayList
$regPath = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager'
$raw = @()
try { $raw = @((Get-ItemProperty -Path $regPath -Name PendingFileRenameOperations -ErrorAction Stop).PendingFileRenameOperations) } catch { $raw = @() }
# The queue is pairs: source, destination. An empty destination means delete at boot.
for ($i = 0; $i -lt $raw.Count; $i += 2) {
    $src = [string]$raw[$i]
    $dst = if ($i + 1 -lt $raw.Count) { [string]$raw[$i + 1] } else { '' }
    if ([string]::IsNullOrWhiteSpace($src)) { continue }
    $clean = $src -replace '^\\\?\?\\', ''
    $op = if ([string]::IsNullOrWhiteSpace($dst)) { 'delete at reboot' } else { 'replace at reboot' }
    [void]$items.Add([ordered]@{ path = $clean; raw = $src; operation = $op; source = 'pending-file-rename' })
}
# POOF's own run-once entry, when it is still waiting.
$key = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce'
$cmd = ''
try { $cmd = [string](Get-ItemProperty -Path $key -Name 'POOF-PendingCleanup' -ErrorAction Stop).'POOF-PendingCleanup' } catch { $cmd = '' }
if (-not [string]::IsNullOrWhiteSpace($cmd)) {
    [void]$items.Add([ordered]@{ path = $cmd; raw = $cmd; operation = 'run once at sign-in'; source = 'run-once' })
}
$out = [ordered]@{ count = $items.Count; items = @($items); error = '' }
$out | ConvertTo-Json -Depth 5 -Compress
