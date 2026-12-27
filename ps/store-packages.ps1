# Store package registrations whose package folder is gone.
# Read-only: the AppModel repository is enumerated and the folder each package names is checked
# against the disk. Nothing is written and nothing is deleted.
#
# A packaged app registers itself here, and the registration can outlive the package folder: the
# app was removed badly, or its files were deleted under it. Windows then lists a package that
# cannot start. POOF reports these and does not remove them by hand - a repository key is not a
# leftover to delete on a guess.
param([int]$Limit = 600)
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ scanned = 0; entries = @(); error = $null; complete = $false }
try {
    $root = 'HKLM:\SOFTWARE\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages'
    if (-not (Test-Path -LiteralPath $root)) {
        $out.error = 'no package repository on this machine'
    } else {
        $count = 0
        foreach ($k in (Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue)) {
            if ($count -ge $Limit) { break }
            $count++
            $out.scanned++
            $p = Get-ItemProperty -LiteralPath $k.PSPath -ErrorAction SilentlyContinue
            if (-not $p) { continue }
            $folder = [string]$p.PackageRootFolder
            if (-not $folder) { $folder = [string]$p.Path }
            if (-not $folder) { continue }
            $folder = [Environment]::ExpandEnvironmentVariables($folder)
            $out.entries += [ordered]@{
                name = $k.PSChildName
                key = 'HKLM\SOFTWARE\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages\' + $k.PSChildName
                folder = $folder
                exists = [bool](Test-Path -LiteralPath $folder)
            }
        }
        $out.complete = $count -lt $Limit
    }
} catch {
    $out.error = $_.Exception.Message
}
ConvertTo-Json -InputObject $out -Compress -Depth 4
