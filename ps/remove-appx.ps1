param([Parameter(Mandatory = $true)][string]$Package)
# Get-AppxPackage has no -Package parameter; -Name is the one that filters, and it accepts
# either the name or the full package name. The old script passed -Package, which threw,
# and then enumerated every package and matched nothing, so $still was always empty and a
# failed removal was reported as success.
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ ok = $false; package = $Package; message = ''; error = '' }

$pkg = Get-AppxPackage -Name $Package -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $pkg) {
    $pkg = Get-AppxPackage -ErrorAction SilentlyContinue | Where-Object { $_.PackageFullName -eq $Package } | Select-Object -First 1
}
if (-not $pkg) {
    $out.error = 'package not found for this user'
    $out | ConvertTo-Json -Compress
    exit 0
}

$full = $pkg.PackageFullName
$name = $pkg.Name
try {
    Remove-AppxPackage -Package $full -ErrorAction Stop
} catch {
    $out.error = $_.Exception.Message
}

Start-Sleep -Milliseconds 800

# The verdict comes from looking again, not from the call returning.
$still = Get-AppxPackage -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.PackageFullName -eq $full } | Select-Object -First 1
if (-not $still) {
    $out.ok = $true
    $out.message = 'package removed'
} else {
    if (-not $out.error) { $out.error = 'the package is still registered after Remove-AppxPackage' }
    # A provisioned package can be removed for the user but stay staged; try that once.
    try {
        Remove-AppxPackage -Package $full -AllUsers -ErrorAction Stop
        Start-Sleep -Milliseconds 800
        $again = Get-AppxPackage -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.PackageFullName -eq $full } | Select-Object -First 1
        if (-not $again) { $out.ok = $true; $out.message = 'package removed for all users' }
        else { $out.error = 'the package is still registered after Remove-AppxPackage -AllUsers' }
    } catch {
        $out.error = ($out.error + ' / ' + $_.Exception.Message).Trim()
    }
}
$out | ConvertTo-Json -Compress
