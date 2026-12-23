param([switch]$RebootToFirmware)
$ErrorActionPreference = 'SilentlyContinue'
if ($RebootToFirmware) {
    & shutdown.exe /r /fw /t 0 2>&1 | Out-Null
    $ok = $LASTEXITCODE -eq 0
    [ordered]@{ rebooted = $ok; message = if ($ok) { 'Restarting into the firmware settings.' } else { 'Windows refused: this machine is not booting in UEFI mode, or the firmware has no settings menu.' } } | ConvertTo-Json -Compress
    exit 0
}
$cs = Get-CimInstance Win32_ComputerSystem
$bios = Get-CimInstance Win32_BIOS
$bb = Get-CimInstance Win32_BaseBoard
$sb = $null
try { $sb = Confirm-SecureBootUEFI } catch { $sb = $null }
[ordered]@{
    manufacturer = [string]$cs.Manufacturer
    model        = [string]$cs.Model
    biosVendor   = [string]$bios.Manufacturer
    biosVersion  = [string]$bios.SMBIOSBIOSVersion
    biosDate     = if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('yyyy-MM-dd') } else { '' }
    serial       = [string]$bios.SerialNumber
    board        = [string]$bb.Product
    boardVendor  = [string]$bb.Manufacturer
    firmwareType = [string]$env:firmware_type
    secureBoot   = $sb
    canRebootToFirmware = [bool](Test-Path 'HKLM:\SYSTEM\CurrentControlSet\Control\SecureBoot\State')
} | ConvertTo-Json -Compress
