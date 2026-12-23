param([Parameter(Mandatory=$true)][string]$Key)
$ErrorActionPreference = 'SilentlyContinue'
$map = @{ 'HKLM' = 'LocalMachine'; 'HKCU' = 'CurrentUser' }
$parts = $Key -split '\\', 2
$out = [ordered]@{ key = $Key; exists = $false }
if ($parts.Count -eq 2 -and $map.ContainsKey($parts[0].ToUpper())) {
    foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
        try {
            $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($map[$parts[0].ToUpper()], $view)
            $k = $base.OpenSubKey($parts[1])
            if ($k) { $out.exists = $true; $k.Close() }
            $base.Close()
        } catch { }
        if ($out.exists) { break }
    }
}
$out | ConvertTo-Json -Compress
