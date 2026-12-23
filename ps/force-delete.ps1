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

# Strip the \\?\ prefix: the ACL cmdlets do not accept it. Passing it in meant Get-Acl and
# Set-Acl threw, the failure was swallowed, and escalation quietly did nothing.
function Get-Plain([string]$p) {
    if ($p.StartsWith('\\?\UNC\')) { return '\\' + $p.Substring(8) }
    if ($p.StartsWith('\\?\')) { return $p.Substring(4) }
    return $p
}

# Ownership and permissions are changed through .NET. The DACL is REPLACED rather than added
# to: AddAccessRule cannot override an explicit deny, which is why a folder carrying a deny
# ACE stayed undeletable after the old takeover. If the managed path refuses, the native
# tools are the fallback, passed as an argument array so a path with a space stays one
# argument. The caller's delete attempt is what proves it worked.
function Grant-FullControl([string]$p) {
    $plain = Get-Plain $p
    try {
        $item = Get-Item -LiteralPath $plain -Force -ErrorAction Stop
        # Get-Acl follows a junction and would change the permissions of its target. A
        # reparse point is deleted as a link, and its own ACL is left alone.
        if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
        $admins = New-Object System.Security.Principal.NTAccount('BUILTIN\Administrators')
        $system = New-Object System.Security.Principal.NTAccount('NT AUTHORITY\SYSTEM')
        $inherit = 'None'
        if ($item.PSIsContainer) {
            $inherit = 'ContainerInherit,ObjectInherit'
            $acl = New-Object System.Security.AccessControl.DirectorySecurity
        } else {
            $acl = New-Object System.Security.AccessControl.FileSecurity
        }
        $acl.SetOwner($admins)
        $acl.SetAccessRuleProtection($false, $false)
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($admins, 'FullControl', $inherit, 'None', 'Allow')))
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($system, 'FullControl', $inherit, 'None', 'Allow')))
        Set-Acl -LiteralPath $plain -AclObject $acl -ErrorAction Stop
        return $true
    } catch {
        try {
            & takeown.exe @('/F', $plain, '/A', '/D', 'Y') 2>&1 | Out-Null
            & icacls.exe @($plain, '/reset', '/Q', '/C') 2>&1 | Out-Null
            $probe = Get-Acl -LiteralPath $plain -ErrorAction Stop
            return $probe -ne $null
        } catch { return $false }
    }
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
                # A reparse point is never escalated: taking its ACL changes the target's.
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
                # Read-only, hidden and system all block deletion, on folders as well as files.
                $a = [System.IO.File]::GetAttributes($d)
                $block = [System.IO.FileAttributes]::ReadOnly -bor [System.IO.FileAttributes]::Hidden -bor [System.IO.FileAttributes]::System
                if (($a -band $block) -ne 0) { [System.IO.File]::SetAttributes($d, ($a -band (-bnot $block))) }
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
