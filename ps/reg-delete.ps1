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
$hiveName = $parts[0].ToUpper()
$sub = $parts[1]

function Test-KeyExists([string]$hive, [string]$s, [string]$v) {
    $view = if ($v -eq '32') { [Microsoft.Win32.RegistryView]::Registry32 } else { [Microsoft.Win32.RegistryView]::Registry64 }
    $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hiveMap[$hive], $view)
    $k = $base.OpenSubKey($s)
    $exists = $k -ne $null
    if ($k) { $k.Close() }
    $base.Close()
    return $exists
}

$views = if ($View -eq 'auto') { @('64','32') } else { @($View) }
$deleted = $false

foreach ($v in $views) {
    $flag = '/reg:' + $v
    $exists = Test-KeyExists $hiveName $sub $v
    if (-not $exists) { continue }
    & reg.exe delete $Key /f $flag 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) {
        $out.attempts += ($v + ':reg-delete:ok'); $deleted = $true
    } else {
        $out.attempts += ($v + ':reg-delete:fail')
        $viewEnum = if ($v -eq '32') { [Microsoft.Win32.RegistryView]::Registry32 } else { [Microsoft.Win32.RegistryView]::Registry64 }
        try {
            $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hiveMap[$hiveName], $viewEnum)
            $k = $base.OpenSubKey($sub, [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree, [System.Security.AccessControl.RegistryRights]::TakeOwnership)
            if ($k) {
                $acl = $k.GetAccessControl([System.Security.AccessControl.AccessControlSections]::Access)
                $admins = New-Object System.Security.Principal.NTAccount('BUILTIN\Administrators')
                $acl.SetOwner($admins)
                $rule = New-Object System.Security.AccessControl.RegistryAccessRule($admins, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
                $acl.AddAccessRule($rule)
                $k.SetAccessControl($acl)
                $k.Close()
                $out.attempts += ($v + ':take-ownership:ok')
                & reg.exe delete $Key /f $flag 2>&1 | Out-Null
                if ($LASTEXITCODE -eq 0) { $out.attempts += ($v + ':reg-delete-2:ok'); $deleted = $true }
                else { $out.attempts += ($v + ':reg-delete-2:fail') }
            }
            $base.Close()
        } catch {
            $out.attempts += ($v + ':take-ownership:fail:' + $_.Exception.Message)
        }
    }
}

$stillThere = $false
foreach ($v in $views) { if (Test-KeyExists $hiveName $sub $v) { $stillThere = $true } }
if (-not $stillThere) { $out.status = 'deleted' }
elseif ($deleted) { $out.status = 'partial' }
else { $out.status = 'denied' }
$out | ConvertTo-Json -Compress -Depth 4
