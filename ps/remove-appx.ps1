param([Parameter(Mandatory = $true)][string]$Package)
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ ok = $false; package = $Package; message = ''; error = '' }
$pkg = Get-AppxPackage -Package $Package -ErrorAction SilentlyContinue
if (-not $pkg) { $pkg = Get-AppxPackage -ErrorAction SilentlyContinue | Where-Object { $_.PackageFullName -eq $Package -or $_.Name -eq $Package } | Select-Object -First 1 }
if (-not $pkg) { $out.error = 'package not found for this user'; $out | ConvertTo-Json -Compress; exit 0 }
try {
    Remove-AppxPackage -Package $pkg.PackageFullName -ErrorAction Stop
} catch {
    $out.error = $_.Exception.Message
}
Start-Sleep -Milliseconds 800
$still = Get-AppxPackage -Package $pkg.PackageFullName -ErrorAction SilentlyContinue
if (-not $still) { $out.ok = $true; $out.message = 'package removed'; if (-not $out.error) { $out.error = '' } }
elseif (-not $out.error) { $out.error = 'the package is still registered after Remove-AppxPackage' }
$out | ConvertTo-Json -Compress
