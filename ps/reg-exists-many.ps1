param([Parameter(Mandatory=$true)][string]$KeysJson)
# Answers "do these keys still exist" for a whole list in one process start.
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ present = @() }
try { $keys = $KeysJson | ConvertFrom-Json } catch { $keys = @() }
$hiveMap = @{ 'HKLM' = 'LocalMachine'; 'HKCU' = 'CurrentUser'; 'HKCR' = 'ClassesRoot'; 'HKU' = 'Users'; 'HKCC' = 'CurrentConfig' }
$present = New-Object System.Collections.ArrayList
foreach ($k in @($keys)) {
    if ([string]::IsNullOrWhiteSpace($k)) { continue }
    $parts = $k -split '\\', 2
    if ($parts.Count -lt 2) { continue }
    $h = $parts[0].ToUpper()
    if (-not $hiveMap.ContainsKey($h)) { continue }
    $found = $false
    foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
        if ($found) { continue }
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hiveMap[$h], $view)
        if ($base) {
            $sk = $base.OpenSubKey($parts[1])
            if ($sk) { $found = $true; $sk.Close() }
            $base.Close()
        }
    }
    if ($found) { [void]$present.Add($k) }
}
$out.present = @($present)
$out | ConvertTo-Json -Compress
