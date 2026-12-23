param(
    [Parameter(Mandatory=$true)][string]$Key,
    [ValidateSet('32','64','auto')][string]$View = 'auto'
)
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ key = $Key; status = 'unknown'; attempts = @(); error = '' }

$hiveMap = @{ 'HKLM' = 'LocalMachine'; 'HKCU' = 'CurrentUser'; 'HKCR' = 'ClassesRoot'; 'HKU' = 'Users'; 'HKCC' = 'CurrentConfig' }
$parts = $Key -split '\\', 2
if ($parts.Count -lt 2 -or -not $hiveMap.ContainsKey($parts[0].ToUpper())) {
    $out.status = 'invalid'; $out.error = 'unsupported key path'
    $out | ConvertTo-Json -Compress; exit 0
}
$hive = $parts[0].ToUpper()
$sub = $parts[1]
$segs = $sub -split '\\'
$leaf = $segs[-1]
# A single-segment key (HKCU\Foo) has the hive root as its parent. The old range
# 0..(0-1) yielded the key itself twice, so the delete never had a parent to work in.
$parentPath = ''
if ($segs.Length -gt 1) { $parentPath = ($segs[0..($segs.Length - 2)] -join '\') }

# Everything goes through the .NET registry API. reg.exe is a native program and a key name
# with a space in it is exactly where passing arguments to a native program gets fragile.
function Get-View([string]$v) {
    if ($v -eq '32') { return [Microsoft.Win32.RegistryView]::Registry32 }
    return [Microsoft.Win32.RegistryView]::Registry64
}

function Get-State([string]$v) {
    # present | absent | unknown. Access denied is not absence, and it is not presence either:
    # the key can be asked about through its parent, which is usually still readable.
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hiveMap[$hive], (Get-View $v))
    try {
        try {
            $k = $base.OpenSubKey($sub, [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadSubTree, [System.Security.AccessControl.RegistryRights]::ReadPermissions)
            if ($k) { $k.Close(); return 'present' }
            return 'absent'
        } catch {
            try {
                $p = $base.OpenSubKey($parentPath, [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadSubTree, [System.Security.AccessControl.RegistryRights]::EnumerateSubKeys)
                if ($p) {
                    $names = @($p.GetSubKeyNames())
                    $p.Close()
                    if ($names -contains $leaf) { return 'present' }
                    return 'absent'
                }
            } catch { }
            return 'unknown'
        }
    } finally { $base.Close() }
}

function Remove-Key([string]$v) {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hiveMap[$hive], (Get-View $v))
    try {
        $parent = $base.OpenSubKey($parentPath, [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree)
        if (-not $parent) { return $false }
        try {
            $parent.DeleteSubKeyTree($leaf, $false)
            return $true
        } catch {
            $out.error = $_.Exception.Message
            return $false
        } finally { $parent.Close() }
    } finally { $base.Close() }
}

function Take-Ownership([string]$v) {
    # The right to delete a key comes from its parent's DELETE permission, so ownership is
    # taken on the parent. A single-segment key has the hive root as parent, which cannot be
    # rewritten, so the key itself is the fallback there.
    $targets = @()
    if ($parentPath -ne '') { $targets += $parentPath }
    $targets += $sub
    $touched = $false
    foreach ($t in $targets) {
        try {
            $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hiveMap[$hive], (Get-View $v))
            if (-not $base) { continue }
            $k = $base.OpenSubKey($t, [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, [System.Security.AccessControl.RegistryRights]::TakeOwnership)
            if ($k) {
                # A fresh DACL, not the old one plus a rule: AddAccessRule cannot override an
                # explicit Deny, which is exactly how a denied key survived the takeover.
                $admins = New-Object System.Security.Principal.NTAccount('BUILTIN\Administrators')
                $acl = New-Object System.Security.AccessControl.RegistrySecurity
                $acl.SetOwner($admins)
                $acl.SetAccessRuleProtection($false, $false)
                # RegistryInheritanceFlags has ContainerInherit and InheritOnly, no ObjectInherit.
                # The old flags string threw, so the takeover failed without changing anything.
                $acl.AddAccessRule((New-Object System.Security.AccessControl.RegistryAccessRule($admins, 'FullControl', 'ContainerInherit', 'None', 'Allow')))
                $k.SetAccessControl($acl)
                $k.Close()
                $base.Close()
                # Every target is done, not just the first: a Deny on the key itself is what
                # blocks the delete, and the parent's DACL cannot clear it.
                $touched = $true
                continue
            }
            $base.Close()
        } catch { $out.error = $_.Exception.Message }
    }
    return $touched
}

$views = if ($View -eq 'auto') { @('64','32') } else { @($View) }
$deleted = $false

foreach ($v in $views) {
    if ((Get-State $v) -eq 'absent') { continue }
    if (Remove-Key $v) { $out.attempts += ($v + ':dotnet-delete:ok'); $deleted = $true; continue }
    $out.attempts += ($v + ':dotnet-delete:fail')
    if (Take-Ownership $v) {
        $out.attempts += ($v + ':take-ownership:ok')
        if (Remove-Key $v) { $out.attempts += ($v + ':dotnet-delete-2:ok'); $deleted = $true }
        else { $out.attempts += ($v + ':dotnet-delete-2:fail') }
    } else {
        $out.attempts += ($v + ':take-ownership:fail')
    }
}

$states = @()
foreach ($v in $views) { $states += (Get-State $v) }
$out.states = ($states -join ',')
$stillThere = ($states -contains 'present') -or ($states -contains 'unknown')
if (-not $stillThere) { $out.status = 'deleted' }
elseif ($deleted) { $out.status = 'partial' }
else { $out.status = 'denied' }
if (($states -contains 'unknown') -and -not ($states -contains 'present')) {
    # Neither the key nor its parent could be read, so the honest answer is "cannot confirm".
    $out.status = 'unverified'
    $out.error = ($out.error + ' the key could not be read to confirm it is gone').Trim()
}
$out | ConvertTo-Json -Compress -Depth 4
