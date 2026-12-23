param([Parameter(Mandatory=$true)][string]$Root)
# Creates a key carrying an explicit Deny ACE for the current user, which is the case that
# used to survive the takeover. Used only by --selftest. It reads the ACE back, so the check
# proves the Deny is really there before anything is deleted.
$ErrorActionPreference = 'Stop'
$out = [ordered]@{ ok = $false; parent = $Root; child = ($Root + '\Denied'); denyApplied = $false; error = '' }
$subParent = ($Root -replace '^HKCU\\', '')
$subChild = (($Root + '\Denied') -replace '^HKCU\\', '')
$base = $null
try {
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryView]::Registry64)
    $p = $base.CreateSubKey($subParent)
    $c = $base.CreateSubKey($subChild)
    if (-not $p) { throw 'could not create the parent key' }
    if (-not $c) { throw 'could not create the child key' }
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $sec = $c.GetAccessControl()
    # RegistryInheritanceFlags has no ObjectInherit: ContainerInherit is the only flag that
    # exists here. Passing ObjectInherit threw, which is why this check reported made=false
    # and why the product's own takeover never ran.
    $deny = New-Object System.Security.AccessControl.RegistryAccessRule($sid, 'FullControl', 'ContainerInherit', 'None', 'Deny')
    $sec.AddAccessRule($deny)
    $c.SetAccessControl($sec)
    $c.Close()
    $p.Close()

    # Read it back: the check is the read, not the call.
    $probe = $base.OpenSubKey($subChild)
    if (-not $probe) { throw 'the key cannot be opened after the Deny was applied' }
    $back = @($probe.GetAccessControl().GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) |
        Where-Object { $_.AccessControlType -eq 'Deny' -and $_.IdentityReference.Value -eq $sid.Value })
    $probe.Close()
    $out.denyApplied = ($back.Count -gt 0)
    $out.ok = $out.denyApplied
    if (-not $out.denyApplied) { $out.error = 'the Deny ACE is not on the key after SetAccessControl' }
} catch {
    $out.error = $_.Exception.Message
} finally {
    if ($base) { $base.Close() }
}
$out | ConvertTo-Json -Compress
