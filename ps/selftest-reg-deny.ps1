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
    # Deny Delete only. Denying FullControl also denies ReadKey, and then the check could not
    # read its own ACE back: it blocked the proof along with the delete. Delete is the right
    # that stops DeleteSubKeyTree, which is what the product has to get past.
    $deny = New-Object System.Security.AccessControl.RegistryAccessRule($sid, 'Delete', 'ContainerInherit', 'None', 'Deny')
    $sec.AddAccessRule($deny)
    $c.SetAccessControl($sec)
    $c.Close()
    $p.Close()

    # Read it back: the check is the read, not the call.
    $probe = $base.OpenSubKey($subChild)
    if (-not $probe) { throw 'the key cannot be opened after the Deny was applied' }
    $back = @($probe.GetAccessControl().GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) |
        Where-Object {
            $_.AccessControlType -eq 'Deny' -and
            $_.IdentityReference.Value -eq $sid.Value -and
            (([int]$_.RegistryRights -band [int][System.Security.AccessControl.RegistryRights]::Delete) -ne 0)
        })
    $probe.Close()
    $out.denyApplied = ($back.Count -gt 0)
    $out.ok = $out.denyApplied
    if (-not $out.denyApplied) { $out.error = 'no Deny entry for Delete on the key after SetAccessControl' }
} catch {
    $out.error = $_.Exception.Message
} finally {
    if ($base) { $base.Close() }
}
$out | ConvertTo-Json -Compress
