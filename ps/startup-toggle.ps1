param(
    [Parameter(Mandatory=$true)][string]$Kind,
    [string]$Key = '',
    [string]$Name = '',
    [string]$Command = '',
    [string]$Scope = 'machine',
    [string]$Id = '',
    [switch]$Enable
)
$ErrorActionPreference = 'SilentlyContinue'
$store = 'HKCU:\Software\POOF\DisabledStartup'
# A Startup shortcut POOF turns off is MOVED here, out of the Startup folder. Renaming it in place
# (name.lnk -> name.lnk.poofoff) left it where the next scan found it, as a brand new item, and
# turning that one off appended another suffix: AnyDesk.lnk.poofoff.poofoff.poofoff. The folder
# stays clean now, and the file waits here until the switch puts it back under its own name.
$storeDir = Join-Path $env:LOCALAPPDATA 'POOF\DisabledStartup'
$out = [ordered]@{ ok = $false; name = $Name; enabled = $false; error = '' }

function Get-Id([string]$s) {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($s.ToLower())
    $sha = [System.Security.Cryptography.SHA1]::Create()
    return ([BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '').Substring(0, 16)
}

if (-not (Test-Path $store)) { New-Item -Path $store -Force | Out-Null }

# A row POOF itself turned off carries the store's own key name: recomputing it from the fields
# is how the switch ended up saying "not disabled" for something the app had disabled.
$id = $Id
if (-not $id -or -not (Test-Path (Join-Path $store $id))) { $id = Get-Id ($Kind + '|' + $Key + '|' + $Name + '|' + $Command) }

if ($Enable) {
    if (-not (Test-Path (Join-Path $store $id))) { $out.error = 'not disabled'; $out | ConvertTo-Json -Compress; exit 0 }
    $rec = Get-ItemProperty -Path (Join-Path $store $id)
    $restored = $false
    if ($rec.Kind -eq 'startup-folder') {
        # Back to the exact original name, from wherever it was kept: the store first, then the
        # old .poofoff shape, so a file POOF disabled in an older build still comes back.
        $original = [string]$rec.Path
        if (-not $original) { $original = [string]$rec.Command }
        $held = [string]$rec.Stored
        if ($held -and (Test-Path -LiteralPath $held)) {
            $dir = [System.IO.Path]::GetDirectoryName($original)
            if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
            if (Test-Path -LiteralPath $original) { Remove-Item -LiteralPath $original -Force -ErrorAction SilentlyContinue }
            Move-Item -LiteralPath $held -Destination $original -Force -ErrorAction SilentlyContinue
        } elseif (Test-Path -LiteralPath ($original + '.poofoff')) {
            Move-Item -LiteralPath ($original + '.poofoff') -Destination $original -Force -ErrorAction SilentlyContinue
        }
        # Read it back: the switch says enabled only when the file is there under its own name.
        $restored = (Test-Path -LiteralPath $original)
    } else {
        $ps = ([string]$rec.Key).Replace('HKLM\', 'HKLM:\').Replace('HKCU\', 'HKCU:\')
        if (-not $ps) { $out.error = 'the record has no key to restore into'; $out | ConvertTo-Json -Compress; exit 0 }
        if (-not (Test-Path $ps)) { New-Item -Path $ps -Force -ErrorAction SilentlyContinue | Out-Null }
        if (-not [string]$rec.Command) { $out.error = 'the record has no value to restore'; $out | ConvertTo-Json -Compress; exit 0 }
        # -ErrorAction Stop so the catch below sees the real refusal instead of a silent failure.
        $why = ''
        try { Set-ItemProperty -Path $ps -Name $rec.Name -Value $rec.Command -ErrorAction Stop }
        catch { $why = [string]$_.Exception.Message }
        # Read it back. A switch that says "enabled" while the value is not there is the exact
        # failure he found, so the answer comes from Windows, not from the absence of an error.
        $back = (Get-ItemProperty -Path $ps -Name $rec.Name -ErrorAction SilentlyContinue).$($rec.Name)
        $restored = ($null -ne $back -and [string]$back -ne '')
        if (-not $restored) {
            if (-not $why) { $why = 'the value is not there after writing it' }
            $out.error = 'Windows did not take the value back into ' + $ps + ' (' + $why + ')'
        }
    }
    if (-not $restored) { $out | ConvertTo-Json -Compress; exit 0 }
    Remove-Item -Path (Join-Path $store $id) -Recurse -Force
    $out.ok = $true; $out.enabled = $true
    $out | ConvertTo-Json -Compress; exit 0
}

if ($Kind -eq 'startup-folder') {
    # Out of the Startup folder, into POOF's own store under the id, so nothing the scan reads can
    # mistake it for a new item and no suffix can pile up on the real name.
    $original = $Command
    $stored = ''
    if (Test-Path -LiteralPath $original) {
        if (-not (Test-Path $storeDir)) { New-Item -ItemType Directory -Path $storeDir -Force | Out-Null }
        $stored = Join-Path $storeDir ($id + '__' + [System.IO.Path]::GetFileName($original))
        Move-Item -LiteralPath $original -Destination $stored -Force -ErrorAction SilentlyContinue
        $ok = (Test-Path -LiteralPath $stored) -and -not (Test-Path -LiteralPath $original)
    } else {
        # Already off in an older build, under a .poofoff name: take it into the store once.
        $legacy = $original
        while ($legacy -and -not (Test-Path -LiteralPath $legacy) -and $legacy -like '*.poofoff') { $legacy = $legacy.Substring(0, $legacy.Length - 8) }
        $legacyFile = $original + '.poofoff'
        if (-not (Test-Path -LiteralPath $legacyFile)) { $legacyFile = $legacy }
        if ($legacyFile -and (Test-Path -LiteralPath $legacyFile)) {
            if (-not (Test-Path $storeDir)) { New-Item -ItemType Directory -Path $storeDir -Force | Out-Null }
            $stored = Join-Path $storeDir ($id + '__' + [System.IO.Path]::GetFileName($legacy))
            Move-Item -LiteralPath $legacyFile -Destination $stored -Force -ErrorAction SilentlyContinue
            $ok = (Test-Path -LiteralPath $stored)
        } else { $ok = $false }
    }
} else {
    $ps = $Key.Replace('HKLM\', 'HKLM:\').Replace('HKCU\', 'HKCU:\')
    $val = (Get-ItemProperty -Path $ps -Name $Name -ErrorAction SilentlyContinue).$Name
    if ($null -eq $val) { $out.error = 'value not found'; $out | ConvertTo-Json -Compress; exit 0 }
    Remove-ItemProperty -Path $ps -Name $Name -Force
    $ok = -not ((Get-ItemProperty -Path $ps -Name $Name -ErrorAction SilentlyContinue).$Name)
    $Command = $val
}

if ($ok) {
    New-Item -Path (Join-Path $store $id) -Force | Out-Null
    Set-ItemProperty -Path (Join-Path $store $id) -Name Kind -Value $Kind
    Set-ItemProperty -Path (Join-Path $store $id) -Name Key -Value $Key
    Set-ItemProperty -Path (Join-Path $store $id) -Name Name -Value $Name
    Set-ItemProperty -Path (Join-Path $store $id) -Name Command -Value $Command
    Set-ItemProperty -Path (Join-Path $store $id) -Name Path -Value $Command
    if ($stored) { Set-ItemProperty -Path (Join-Path $store $id) -Name Stored -Value $stored }
    Set-ItemProperty -Path (Join-Path $store $id) -Name DisabledAt -Value (Get-Date -Format o)
    $out.ok = $true
} else {
    $out.error = 'could not disable'
}
$out | ConvertTo-Json -Compress
