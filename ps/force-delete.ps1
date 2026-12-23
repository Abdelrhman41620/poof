param(
    [Parameter(Mandatory=$true)][string]$Path,
    [switch]$Escalate,
    [switch]$DryRun
)
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

function To-LongPath([string]$p) {
    if ($p.StartsWith('\\?\')) { return $p }
    if ($p.StartsWith('\\')) { return '\\?\UNC\' + $p.Substring(2) }
    return '\\?\' + $p
}

$log = New-Object System.Collections.ArrayList
$target = $Path.TrimEnd('\')
if ($target.Length -eq 2 -and $target[1] -eq ':') { $target = $target + '\' }
$lp = To-LongPath $target

$result = [ordered]@{
    path = $target; status = 'unknown'; deleted = 0; failed = 0
    escalations = @(); failures = @(); dryRun = [bool]$DryRun
}

function Test-Exists([string]$p) {
    try { [void][System.IO.File]::GetAttributes($p); return $true } catch { return $false }
}

if (-not (Test-Exists $lp)) {
    $result.status = 'missing'
    $result | ConvertTo-Json -Compress -Depth 5
    exit 0
}

if ($DryRun) {
    $result.status = 'would-delete'
    $result | ConvertTo-Json -Compress -Depth 5
    exit 0
}

function Invoke-Pass([string]$rootLp) {
    $stack = New-Object System.Collections.Stack
    $stack.Push($rootLp)
    $dirs = New-Object System.Collections.ArrayList
    $ok = 0; $bad = 0
    while ($stack.Count -gt 0) {
        $cur = $stack.Pop()
        $attr = [System.IO.FileAttributes]::Normal
        try { $attr = [System.IO.File]::GetAttributes($cur) } catch {
            $bad++
            [void]$log.Add([ordered]@{ path = $cur; error = 'attributes: ' + $_.Exception.Message })
            continue
        }
        $isDir  = ($attr -band [System.IO.FileAttributes]::Directory) -ne 0
        $isLink = ($attr -band [System.IO.FileAttributes]::ReparsePoint) -ne 0
        if ($isLink) {
            try {
                if ($isDir) { [System.IO.Directory]::Delete($cur, $false) }
                else { [System.IO.File]::Delete($cur) }
                $ok++
            } catch {
                $bad++
                [void]$log.Add([ordered]@{ path = $cur; error = 'link: ' + $_.Exception.Message })
            }
            continue
        }
        if ($isDir) {
            try {
                foreach ($child in [System.IO.Directory]::EnumerateFileSystemEntries($cur)) { $stack.Push($child) }
                [void]$dirs.Add($cur)
            } catch {
                $bad++
                [void]$log.Add([ordered]@{ path = $cur; error = 'enum: ' + $_.Exception.Message })
            }
        } else {
            try {
                if ($attr -ne [System.IO.FileAttributes]::Normal) {
                    [System.IO.File]::SetAttributes($cur, [System.IO.FileAttributes]::Normal)
                }
                [System.IO.File]::Delete($cur)
                $ok++
            } catch {
                $bad++
                [void]$log.Add([ordered]@{ path = $cur; error = 'file: ' + $_.Exception.Message })
            }
        }
    }
    $sorted = @($dirs | Sort-Object -Property Length -Descending)
    foreach ($d in $sorted) {
        try {
            $a = [System.IO.File]::GetAttributes($d)
            if (($a -band [System.IO.FileAttributes]::ReadOnly) -ne 0) {
                [System.IO.File]::SetAttributes($d, ($a -bxor [System.IO.FileAttributes]::ReadOnly))
            }
            [System.IO.Directory]::Delete($d, $false)
            $ok++
        } catch {
            $bad++
            [void]$log.Add([ordered]@{ path = $d; error = 'dir: ' + $_.Exception.Message })
        }
    }
    return [ordered]@{ ok = $ok; bad = $bad }
}

$pass1 = Invoke-Pass $lp

if (-not (Test-Exists $lp)) {
    $result.status = 'deleted'
    $result.deleted = $pass1.ok
    $result.failed = 0
    $result | ConvertTo-Json -Compress -Depth 5
    exit 0
}

if ($Escalate) {
    $result.escalations += 'take-ownership'
    & takeown.exe /f $target /r /d Y 2>&1 | Out-Null
    & icacls.exe $target /reset /t /c /q 2>&1 | Out-Null
    & icacls.exe $target /grant '*S-1-5-32-544:(OI)(CI)F' /t /c /q 2>&1 | Out-Null
    & attrib.exe -R -S -H -A $target /S /D 2>&1 | Out-Null
    [void]$log.Clear()
    $pass2 = Invoke-Pass $lp
    if (-not (Test-Exists $lp)) {
        $result.status = 'deleted'
        $result.deleted = $pass2.ok
        $result.escalations += 'retry-after-acl'
        $result | ConvertTo-Json -Compress -Depth 5
        exit 0
    }
    $result.escalations += 'retry-after-acl-failed'
    $result.deleted = $pass2.ok
    $result.failed = $pass2.bad
} else {
    $result.deleted = $pass1.ok
    $result.failed = $pass1.bad
}

$result.status = 'locked'
$result.failures = @($log | Select-Object -First 25)
$result | ConvertTo-Json -Compress -Depth 5
