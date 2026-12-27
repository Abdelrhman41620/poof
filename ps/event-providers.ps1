# Event-log providers whose own binary is gone.
# Read-only: the publisher keys are enumerated and their recorded file names are checked against
# the disk. Nothing is written and nothing is deleted here.
#
# A provider is a registration Windows keeps for the event log: the publisher key names the DLL
# that formats its messages. When the program that installed it is removed and the DLL goes with
# it, the registration stays, and the event log keeps a provider that can never format a message.
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ scanned = 0; entries = @(); error = $null }
try {
    $root = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WINEVT\Publishers'
    if (-not (Test-Path -LiteralPath $root)) {
        $out.error = 'no publisher key on this machine'
    } else {
        foreach ($k in (Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue)) {
            $out.scanned++
            $p = Get-ItemProperty -LiteralPath $k.PSPath -ErrorAction SilentlyContinue
            if (-not $p) { continue }
            $name = [string]$p.'(default)'
            $resource = [string]$p.ResourceFileName
            $message = [string]$p.MessageFileName
            $file = ''
            if ($resource) { $file = $resource } elseif ($message) { $file = $message }
            if (-not $file) { continue }
            # A resource can be a bare path or an "@file,-1234" reference; keep the path part.
            $file = ($file -replace '^@', '') -replace ',-?\d+$', ''
            $file = [Environment]::ExpandEnvironmentVariables($file)
            $out.entries += [ordered]@{
                guid = $k.PSChildName; name = $name; file = $file
                exists = [bool](Test-Path -LiteralPath $file)
            }
        }
    }
} catch {
    $out.error = $_.Exception.Message
}
ConvertTo-Json -InputObject $out -Compress -Depth 4
