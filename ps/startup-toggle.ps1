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
        $disabled = $rec.Path + '.poofoff'
        if (Test-Path -LiteralPath $disabled) { Rename-Item -LiteralPath $disabled -NewName ([System.IO.Path]::GetFileName($rec.Path)) -ErrorAction SilentlyContinue }
        $restored = (Test-Path -LiteralPath $rec.Path)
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
    $off = $Command + '.poofoff'
    if (Test-Path -LiteralPath $Command) {
        Rename-Item -LiteralPath $Command -NewName ([System.IO.Path]::GetFileName($Command) + '.poofoff') -ErrorAction SilentlyContinue
        $ok = Test-Path -LiteralPath $off
    } else { $ok = $false }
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
    Set-ItemProperty -Path (Join-Path $store $id) -Name DisabledAt -Value (Get-Date -Format o)
    $out.ok = $true
} else {
    $out.error = 'could not disable'
}
$out | ConvertTo-Json -Compress
