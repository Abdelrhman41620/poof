param()
$ErrorActionPreference = 'SilentlyContinue'
# Every drive POOF may sweep: fixed disks only. Removable and network drives are left alone,
# because a USB stick that is unplugged mid-scan and a share that hangs are not our business.
$out = @()
try {
    $vols = @(Get-CimInstance -ClassName Win32_LogicalDisk -ErrorAction Stop)
} catch {
    $vols = @()
}
foreach ($v in $vols) {
    # DriveType 3 = local disk, 2 = removable, 4 = network
    if ([int]$v.DriveType -ne 3) { continue }
    $letter = [string]$v.DeviceID
    if ([string]::IsNullOrWhiteSpace($letter)) { continue }
    $out += [ordered]@{
        letter = $letter
        label  = [string]$v.VolumeName
        size   = [int64]$v.Size
        free   = [int64]$v.FreeSpace
        fs     = [string]$v.FileSystem
        system = ($letter -ieq $env:SystemDrive)
    }
}
$out | ConvertTo-Json -Depth 4 -Compress
