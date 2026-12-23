param([string]$Action = 'list', [int]$Sequence = -1)
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ ok = $true; available = $true; points = @(); deleted = 0; error = '' }

function Get-MyPoints {
    $all = @()
    try {
        $all = @(Get-CimInstance -ClassName SystemRestore -Namespace root\default -ErrorAction Stop)
    } catch {
        return $null
    }
    return @($all | Where-Object { [string]$_.Description -like 'POOF*' })
}

# Get-CimInstance objects have no Delete(). The supported call is SRRemoveRestorePoint from
# srclient.dll, which takes the sequence number.
function Remove-Point([int]$num) {
    try {
        if (-not ('PoofSr' -as [type])) {
            Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class PoofSr {
    [DllImport("srclient.dll", SetLastError = true)]
    public static extern int SRRemoveRestorePoint(int dwRPNum);
}
'@ -ErrorAction Stop
        }
    } catch {
        return 'could not load srclient: ' + $_.Exception.Message
    }
    try {
        $code = [PoofSr]::SRRemoveRestorePoint($num)
    } catch {
        return 'the call failed: ' + $_.Exception.Message
    }
    if ($code -eq 0) { return '' }
    return 'SRRemoveRestorePoint returned ' + $code
}

$mine = Get-MyPoints
if ($null -eq $mine) {
    $out.available = $false
    $out.error = 'this build of Windows does not offer restore points: the System Restore provider is not available'
    $out | ConvertTo-Json -Depth 5 -Compress
    exit 0
}

if ($Action -eq 'list') {
    $out.points = @($mine | ForEach-Object {
        [ordered]@{
            sequence    = [int]$_.SequenceNumber
            description = [string]$_.Description
            created     = ([string]$_.CreationTime)
            type        = [string]$_.RestoreType
        }
    })
} elseif ($Action -eq 'delete') {
    $target = @($mine | Where-Object { [int]$_.SequenceNumber -eq $Sequence })
    if ($target.Count -eq 0) {
        $out.ok = $false
        $out.error = 'that restore point is not one of POOF''s'
    } else {
        $err = Remove-Point([int]$target[0].SequenceNumber)
        # Ask again rather than trusting the return code.
        $after = Get-MyPoints
        $still = @()
        if ($null -ne $after) { $still = @($after | Where-Object { [int]$_.SequenceNumber -eq $Sequence }) }
        if ($still.Count -gt 0) {
            $out.ok = $false
            $out.error = (($err + '; it is still listed') -replace '^;\s*', '')
        } else {
            $out.deleted = 1
        }
    }
} elseif ($Action -eq 'delete-all') {
    foreach ($p in $mine) {
        $err = Remove-Point([int]$p.SequenceNumber)
        if ($err) { $out.error = ($out.error + ' ' + $err).Trim() }
    }
    $after = Get-MyPoints
    $left = @()
    if ($null -ne $after) { $left = @($after) }
    $out.deleted = [Math]::Max(0, $mine.Count - $left.Count)
    if ($left.Count -gt 0) {
        $out.ok = $false
        $out.error = ($out.error + ' ' + $left.Count + ' still listed').Trim()
    }
}

$out | ConvertTo-Json -Depth 5 -Compress
