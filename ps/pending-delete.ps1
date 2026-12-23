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
    Set-ItemProperty -Path $regPath -Name PendingFileRenameOperations -Value ([string[]]$entries.ToArray()) -Type MultiString
}
if ($m.runOnce) {
    $key = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce'
    Set-ItemProperty -Path $key -Name 'POOF-PendingCleanup' -Value ([string]$m.runOnce)
    $out.runOnce = $true
}
$out | ConvertTo-Json -Compress
