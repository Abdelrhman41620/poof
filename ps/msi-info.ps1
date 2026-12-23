param([Parameter(Mandatory=$true)][string]$ProductCode)
# What the Windows Installer keeps for one product: the registration keys, the cached .msi
# and the cached patches under C:\Windows\Installer. Those files are the orphaned leftovers
# an MSI removal leaves behind, and they are invisible in Explorer.
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ ok = $false; productCode = $ProductCode; packed = ''; cachedFiles = @(); keys = @(); patches = @(); error = '' }

function Pack-Guid([string]$g) {
    $h = ($g -replace '[{}\-]', '').ToUpper()
    if ($h.Length -ne 32) { return '' }
    $p1 = [regex]::Matches($h.Substring(0, 8), '..') | ForEach-Object { $_.Value }
    $p2 = [regex]::Matches($h.Substring(8, 4), '..') | ForEach-Object { $_.Value }
    $p3 = [regex]::Matches($h.Substring(12, 4), '..') | ForEach-Object { $_.Value }
    return ($p1[3] + $p1[2] + $p1[1] + $p1[0] + $p2[1] + $p2[0] + $p3[1] + $p3[0] + $h.Substring(16))
}

$packed = Pack-Guid $ProductCode
if (-not $packed) {
    $out.error = 'not a product code'
    $out | ConvertTo-Json -Compress
    exit 0
}
$out.packed = $packed

$installerRoot = Join-Path ($env:SystemRoot) 'Installer'
$files = New-Object System.Collections.ArrayList
$keys = New-Object System.Collections.ArrayList
$patches = New-Object System.Collections.ArrayList

function Add-Cached([string]$p) {
    if ([string]::IsNullOrWhiteSpace($p)) { return }
    if (-not (Test-Path -LiteralPath $p)) { return }
    # Only files that really live in the Installer cache: never a source .msi elsewhere.
    if ($p.ToLower().StartsWith($installerRoot.ToLower())) { [void]$files.Add($p) }
}

$productRoots = @(
    'HKLM:\SOFTWARE\Classes\Installer\Products\' + $packed,
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Installer\UserData\S-1-5-18\Products\' + $packed
)
foreach ($r in $productRoots) {
    $k = Get-Item -LiteralPath $r -ErrorAction SilentlyContinue
    if (-not $k) { continue }
    [void]$keys.Add(($r -replace '^HKLM:\\', 'HKLM\'))
    Add-Cached ([string](Get-ItemProperty -LiteralPath $r -Name 'LocalPackage' -ErrorAction SilentlyContinue).LocalPackage)
    $patchRoot = Join-Path $r 'Patches'
    $pk = Get-Item -LiteralPath $patchRoot -ErrorAction SilentlyContinue
    if ($pk) {
        foreach ($sub in @($pk.GetSubKeyNames())) {
            $patchPath = Join-Path $patchRoot $sub
            $props = Get-ItemProperty -LiteralPath $patchPath -ErrorAction SilentlyContinue
            $entry = [ordered]@{ id = $sub; key = ($patchPath -replace '^HKLM:\\', 'HKLM\'); localPackage = '' }
            $cand = [string]$props.LocalPackage
            if (-not $cand) { $cand = [string]$props.'LocalPackage' }
            if ($cand) { $entry.localPackage = $cand; Add-Cached $cand }
            [void]$patches.Add($entry)
        }
    }
}

# The patch cache keeps its own copy under Classes\Installer\Patches, packed the same way.
$patchStore = 'HKLM:\SOFTWARE\Classes\Installer\Patches'
$ps = Get-Item -LiteralPath $patchStore -ErrorAction SilentlyContinue
if ($ps) {
    foreach ($sub in @($ps.GetSubKeyNames())) {
        if ($sub -notlike ('*' + $packed.Substring(0, 8) + '*') -and $sub -ne $packed) { continue }
        $props = Get-ItemProperty -LiteralPath (Join-Path $patchStore $sub) -ErrorAction SilentlyContinue
        if ($props -and $props.LocalPackage) { Add-Cached ([string]$props.LocalPackage) }
    }
}

$out.cachedFiles = @($files | Select-Object -Unique)
$out.keys = @($keys | Select-Object -Unique)
$out.patches = @($patches)
$out.ok = $true
$out | ConvertTo-Json -Compress -Depth 5
