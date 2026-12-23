param()
$ErrorActionPreference = 'SilentlyContinue'
# Folders whose contents may not be on this disk.
#
# OneDrive with files on demand keeps placeholders in the profile: touching them can pull the
# real file down over the network. Sweep must not do that, so before it walks anything it asks
# for the folders that carry a cloud or offline attribute, and those are skipped entirely.
$RECALL_ON_DATA_ACCESS = 0x400000
$RECALL_ON_OPEN = 0x40000
$OFFLINE = 0x1000
$out = @()
$seen = @{}
function Add-Root([string]$p, [string]$why) {
    if ([string]::IsNullOrWhiteSpace($p)) { return }
    try { $full = [System.IO.Path]::GetFullPath($p).TrimEnd('\') } catch { return }
    if ([string]::IsNullOrWhiteSpace($full)) { return }
    $k = $full.ToLowerInvariant()
    if ($seen.ContainsKey($k)) { return }
    $seen[$k] = $true
    $script:out += [ordered]@{ path = $full; why = $why }
}
foreach ($p in @($env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial, $env:OneDriveForBusiness)) {
    Add-Root $p 'OneDrive'
}
$profileRoot = $env:USERPROFILE
if ($profileRoot -and (Test-Path -LiteralPath $profileRoot)) {
    $stack = @(Get-ChildItem -LiteralPath $profileRoot -Directory -Force -ErrorAction SilentlyContinue)
    $depth = 0
    while ($stack.Count -gt 0 -and $depth -lt 3) {
        $next = @()
        foreach ($dir in $stack) {
            if ($null -eq $dir) { continue }
            $attr = 0
            try { $attr = [int]$dir.Attributes } catch { $attr = 0 }
            if (($attr -band $RECALL_ON_DATA_ACCESS) -or ($attr -band $RECALL_ON_OPEN) -or ($attr -band $OFFLINE)) {
                Add-Root $dir.FullName 'cloud or offline folder'
                continue
            }
            if ($dir.Name -like 'OneDrive*') { Add-Root $dir.FullName 'OneDrive'; continue }
            foreach ($child in @(Get-ChildItem -LiteralPath $dir.FullName -Directory -Force -ErrorAction SilentlyContinue)) { $next += $child }
        }
        $stack = $next
        $depth++
    }
}
ConvertTo-Json -InputObject @($out) -Depth 4 -Compress
