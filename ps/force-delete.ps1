param(
    [Parameter(Mandatory = $true)][string]$Path,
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

# Ownership and permissions are changed through .NET, not through takeown/icacls.
# Those are native programs, and PowerShell hands a path with a space to a native program
# in a way that depends on the argument shape. .NET takes the path as a string, always.
function Grant-FullControl([string]$p) {
    try {
        $admins = New-Object System.Security.Principal.NTAccount('BUILTIN\Administrators')
        $acl = Get-Acl -LiteralPath $p -ErrorAction Stop
        $acl.SetOwner($admins)
        $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
            $admins, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule) | Out-Null
        Set-Acl -LiteralPath $p -AclObject $acl -ErrorAction Stop
        return $true
    } catch { return $false }
}

$log = New-Object System.Collections.ArrayList
$target = $Path.TrimEnd('\')
if ($target.Length -eq 2 -and $target[1] -eq ':') { $target = $target + '\' }
$lp = To-LongPath $target

$result = [ordered]@{
    path = $target; status = 'unknown'; deleted = 0; failed = 0
    escalations = @(); failures = @(); dryRun = [bool]$DryRun
}

function Test-Node([string]$p) {
    try { [void][System.IO.File]::GetAttributes($p); return $true } catch { return $false }
}

if (-not (Test-Node $lp)) {
    $result.status = 'missing'
    $result | ConvertTo-Json -Compress -Depth 5
    exit 0
}

if ($DryRun) {
    $result.status = 'would-delete'
    $result | ConvertTo-Json -Compress -Depth 5
    exit 0
}

function Invoke-Pass([string]$rootLp, [bool]$escalate) {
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
                if ($isDir) { [System.IO.Directory]::Delete($cur, $false) } else { [System.IO.File]::Delete($cur) }
                $ok++
            } catch {
                if ($escalate -and (Grant-FullControl $cur)) {
                    try {
                        if ($isDir) { [System.IO.Directory]::Delete($cur, $false) } else { [System.IO.File]::Delete($cur) }
                        $ok++
                    } catch { $bad++; [void]$log.Add([ordered]@{ path = $cur; error = 'link: ' + $_.Exception.Message }) }
                } else {
                    $bad++
                    [void]$log.Add([ordered]@{ path = $cur; error = 'link: ' + $_.Exception.Message })
                }
            }
            continue
        }

        if ($isDir) {
            try {
                foreach ($child in [System.IO.Directory]::EnumerateFileSystemEntries($cur)) { $stack.Push($child) }
                [void]$dirs.Add($cur)
            } catch {
                if ($escalate -and (Grant-FullControl $cur)) {
                    try {
                        foreach ($child in [System.IO.Directory]::EnumerateFileSystemEntries($cur)) { $stack.Push($child) }
                        [void]$dirs.Add($cur)
                    } catch { $bad++; [void]$log.Add([ordered]@{ path = $cur; error = 'enum: ' + $_.Exception.Message }) }
                } else {
                    $bad++
                    [void]$log.Add([ordered]@{ path = $cur; error = 'enum: ' + $_.Exception.Message })
                }
            }
        } else {
            try {
                if ($attr -ne [System.IO.FileAttributes]::Normal) {
                    [System.IO.File]::SetAttributes($cur, [System.IO.FileAttributes]::Normal)
                }
                [System.IO.File]::Delete($cur)
                $ok++
            } catch {
                if ($escalate -and (Grant-FullControl $cur)) {
                    try {
                        [System.IO.File]::SetAttributes($cur, [System.IO.FileAttributes]::Normal)
                        [System.IO.File]::Delete($cur)
                        $ok++
                    } catch { $bad++; [void]$log.Add([ordered]@{ path = $cur; error = 'file: ' + $_.Exception.Message }) }
                } else {
                    $bad++
                    [void]$log.Add([ordered]@{ path = $cur; error = 'file: ' + $_.Exception.Message })
                }
            }
        }
    }

    $sorted = @($dirs | Sort-Object -Property Length -Descending)
    foreach ($d in $sorted) {
        $removed = $false
        for ($attempt = 0; $attempt -lt 2 -and -not $removed; $attempt++) {
            try {
                $a = [System.IO.File]::GetAttributes($d)
                if (($a -band [System.IO.FileAttributes]::ReadOnly) -ne 0) {
                    [System.IO.File]::SetAttributes($d, ($a -bxor [System.IO.FileAttributes]::ReadOnly))
                }
                [System.IO.Directory]::Delete($d, $false)
                $removed = $true
                $ok++
            } catch {
                if ($attempt -eq 0 -and $escalate) { [void](Grant-FullControl $d) }
                else { $bad++; [void]$log.Add([ordered]@{ path = $d; error = 'dir: ' + $_.Exception.Message }) }
            }
        }
    }
    return [ordered]@{ ok = $ok; bad = $bad }
}

$pass = Invoke-Pass $lp ([bool]$Escalate)
if ($Escalate) { $result.escalations += 'acl-takeover' }

if (-not (Test-Node $lp)) {
    $result.status = 'deleted'
    $result.deleted = $pass.ok
    $result.failed = 0
} else {
    $result.status = 'locked'
    $result.deleted = $pass.ok
    $result.failed = $pass.bad
    $result.failures = @($log | Select-Object -First 25)
}

$result | ConvertTo-Json -Compress -Depth 5
