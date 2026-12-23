param([string[]]$Paths = @(), [switch]$All, [switch]$ClearRunOnce)
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ removed = 0; kept = 0; runOnceCleared = $false; error = '' }
$regPath = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager'
$raw = @()
try { $raw = @((Get-ItemProperty -Path $regPath -Name PendingFileRenameOperations -ErrorAction Stop).PendingFileRenameOperations) } catch { $raw = @() }
$want = @()
foreach ($p in $Paths) {
    if ([string]::IsNullOrWhiteSpace($p)) { continue }
    $want += (('\??\' + $p) -replace '/', '\')
    $want += ($p -replace '/', '\')
}
$keep = New-Object System.Collections.ArrayList
for ($i = 0; $i -lt $raw.Count; $i += 2) {
    $src = [string]$raw[$i]
    $dst = if ($i + 1 -lt $raw.Count) { [string]$raw[$i + 1] } else { '' }
    if ([string]::IsNullOrWhiteSpace($src)) { continue }
    $drop = $All.IsPresent
    if (-not $drop) {
        foreach ($w in $want) {
            if ($src -ieq $w -or $src -like ('*' + $w)) { $drop = $true; break }
        }
    }
    if ($drop) { $out.removed++ } else { [void]$keep.Add($src); [void]$keep.Add($dst); $out.kept++ }
}
if ($out.removed -gt 0) {
    try {
        if ($keep.Count -eq 0) {
            Remove-ItemProperty -Path $regPath -Name PendingFileRenameOperations -ErrorAction Stop
        } else {
            Set-ItemProperty -Path $regPath -Name PendingFileRenameOperations -Value ([string[]]$keep.ToArray()) -Type MultiString -ErrorAction Stop
        }
    } catch {
        $out.error = 'could not rewrite the queue: ' + $_.Exception.Message
        $out.removed = 0
    }
}
# Verify against the queue as it now reads.
$after = @()
try { $after = @((Get-ItemProperty -Path $regPath -Name PendingFileRenameOperations -ErrorAction Stop).PendingFileRenameOperations) } catch { $after = @() }
$stillThere = 0
foreach ($w in $want) { if ($after -contains $w) { $stillThere++ } }
if ($stillThere -gt 0 -and $out.removed -gt 0) {
    $out.error = ($out.error + ' ' + $stillThere + ' entr(ies) are still queued').Trim()
}
$key = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce'
if (-not $ClearRunOnce.IsPresent) {
    $out | ConvertTo-Json -Compress
    exit 0
}
try {
    if ((Get-ItemProperty -Path $key -Name 'POOF-PendingCleanup' -ErrorAction Stop)) {
        Remove-ItemProperty -Path $key -Name 'POOF-PendingCleanup' -ErrorAction Stop
        $check = $null
        try { $check = (Get-ItemProperty -Path $key -Name 'POOF-PendingCleanup' -ErrorAction Stop).'POOF-PendingCleanup' } catch { $check = $null }
        $out.runOnceCleared = -not [bool]$check
    }
} catch { }
$out | ConvertTo-Json -Compress
