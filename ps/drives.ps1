param()
$ErrorActionPreference = 'SilentlyContinue'
# Every drive POOF may sweep: fixed disks only. Removable and network drives are left alone,
# because a USB stick that is unplugged mid-scan and a share that hangs are not our business.
#
# This asks the filesystem directly. Get-CimInstance needs the WMI service, and a machine
# where that service is stopped used to come back with no drives at all, silently.
$out = @()
foreach ($d in [System.IO.DriveInfo]::GetDrives()) {
    if ($null -eq $d) { continue }
    try { $type = $d.DriveType } catch { continue }
    if ($type -ne [System.IO.DriveType]::Fixed) { continue }
    $name = ''
    try { $name = [string]$d.Name } catch { $name = '' }
    if ([string]::IsNullOrWhiteSpace($name)) { continue }
    $letter = $name.TrimEnd('\')
    if ($letter -notmatch '^[A-Za-z]:$') { continue }
    $label = ''
    try { $label = [string]$d.VolumeLabel } catch { $label = '' }
    $size = 0
    try { $size = [int64]$d.TotalSize } catch { $size = 0 }
    $free = 0
    try { $free = [int64]$d.AvailableFreeSpace } catch { $free = 0 }
    $fs = ''
    try { $fs = [string]$d.DriveFormat } catch { $fs = '' }
    $out += [ordered]@{
        letter = $letter.ToUpper()
        label  = $label
        size   = $size
        free   = $free
        fs     = $fs
        system = ($letter -ieq $env:SystemDrive)
    }
}
# -InputObject keeps a single drive an array. Piping one object produced an object, and the
# caller only accepted arrays, so a one-drive machine looked like no drives at all.
ConvertTo-Json -InputObject @($out) -Depth 4 -Compress
