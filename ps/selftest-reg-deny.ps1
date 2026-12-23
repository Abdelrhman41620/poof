param([Parameter(Mandatory=$true)][string]$Root)
# Creates a key carrying an explicit Deny ACE for the current user, which is the case that
# used to survive the takeover. Used only by --selftest.
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ ok = $false; parent = $Root; child = ($Root + '\Denied'); error = '' }
$base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryView]::Registry64)
try {
    $p = $base.CreateSubKey(($Root -replace '^HKCU\\', ''))
    $c = $base.CreateSubKey((($Root + '\Denied') -replace '^HKCU\\', ''))
    if (-not $p -or -not $c) { $out.error = 'could not create the keys'; $out | ConvertTo-Json -Compress; exit 0 }
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $sec = $c.GetAccessControl()
    $deny = New-Object System.Security.AccessControl.RegistryAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Deny')
    $sec.AddAccessRule($deny)
    $c.SetAccessControl($sec)
    $c.Close()
    $p.Close()
    $check = $base.OpenSubKey((($Root + '\Denied') -replace '^HKCU\\', ''), [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadSubTree)
    $out.ok = $true
    if ($check) { $check.Close() }
} catch {
    $out.error = $_.Exception.Message
}
$base.Close()
$out | ConvertTo-Json -Compress
