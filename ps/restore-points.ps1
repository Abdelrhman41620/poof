param([string]$Action = 'list', [int]$Sequence = -1)
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ ok = $true; points = @(); deleted = 0; error = '' }
$all = @()
$out['available'] = $true
try {
    $all = @(Get-CimInstance -ClassName SystemRestore -Namespace root\default -ErrorAction Stop)
} catch {
    # Some SKUs ship without the System Restore provider. That is an answer, not a crash:
    # the page says it cannot list them here instead of showing a failure.
    $out['available'] = $false
    $out.error = 'this build of Windows does not offer restore points: ' + $_.Exception.Message
    $out | ConvertTo-Json -Depth 5 -Compress
    exit 0
}
$mine = @($all | Where-Object { [string]$_.Description -like 'POOF*' })
if ($Action -eq 'list') {
    $out.points = @($mine | ForEach-Object {
        [ordered]@{
            sequence = [int]$_.SequenceNumber
            description = [string]$_.Description
            created = ([string]$_.CreationTime)
            type = [string]$_.RestoreType
        }
    })
} elseif ($Action -eq 'delete') {
    $target = @($mine | Where-Object { [int]$_.SequenceNumber -eq $Sequence })
    if ($target.Count -eq 0) {
        $out.ok = $false
        $out.error = 'that restore point is not one of POOF''s'
    } else {
        try {
            $target[0].Delete() | Out-Null
        } catch {
            $out.ok = $false
            $out.error = 'could not delete it: ' + $_.Exception.Message
        }
        $after = @()
        try { $after = @(Get-CimInstance -ClassName SystemRestore -Namespace root\default -ErrorAction Stop) } catch { $after = @() }
        $still = @($after | Where-Object { [int]$_.SequenceNumber -eq $Sequence })
        if ($still.Count -gt 0) {
            $out.ok = $false
            $out.error = ($out.error + ' it is still listed').Trim()
        } else {
            $out.deleted = 1
        }
    }
} elseif ($Action -eq 'delete-all') {
    foreach ($p in $mine) {
        try { $p.Delete() | Out-Null; $out.deleted++ } catch { $out.error = ($out.error + ' ' + $_.Exception.Message).Trim() }
    }
}
$out | ConvertTo-Json -Depth 5 -Compress
