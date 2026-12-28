$ErrorActionPreference = 'SilentlyContinue'
$store = 'HKCU:\Software\POOF\DisabledStartup'
# Where POOF keeps a Startup shortcut while it is off. Out of the Startup folder, so the scan
# cannot find it as a new item - which is how one AnyDesk entry became four.
$storeDir = Join-Path $env:LOCALAPPDATA 'POOF\DisabledStartup'

function Get-Id([string]$s) {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($s.ToLower())
    $sha = [System.Security.Cryptography.SHA1]::Create()
    return ([BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-', '').Substring(0, 16)
}

if (-not (Test-Path $store)) { New-Item -Path $store -Force | Out-Null }
if (-not (Test-Path $storeDir)) { New-Item -ItemType Directory -Path $storeDir -Force | Out-Null }

$folders = @(
    @{ p = (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\StartUp'); scope = 'machine' },
    @{ p = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'); scope = 'user' }
)

# ---- repair what the old in-place rename left on this machine -------------------------------
# Every name.lnk.poofoff(.poofoff...) chain is taken into the store once, under the name it had
# before POOF touched it, so the folder holds one file or none and the list holds one row.
foreach ($f in $folders) {
    if (-not (Test-Path -LiteralPath $f.p)) { continue }
    foreach ($file in (Get-ChildItem -LiteralPath $f.p -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '*.poofoff*' })) {
        $original = $file.Name
        while ($original -like '*.poofoff') { $original = $original.Substring(0, $original.Length - 8) }
        $target = Join-Path $f.p $original
        $id = Get-Id ('startup-folder|' + $f.p + '|' + $original + '|' + $target)
        $rec = Join-Path $store $id
        if (-not (Test-Path $rec)) {
            New-Item -Path $rec -Force | Out-Null
            Set-ItemProperty -Path $rec -Name Kind -Value 'startup-folder'
            Set-ItemProperty -Path $rec -Name Key -Value $f.p
            Set-ItemProperty -Path $rec -Name Name -Value $original
            Set-ItemProperty -Path $rec -Name Command -Value $target
            Set-ItemProperty -Path $rec -Name Path -Value $target
            Set-ItemProperty -Path $rec -Name DisabledAt -Value (Get-Date -Format o)
        }
        $held = Join-Path $storeDir ($id + '__' + $original)
        if (-not (Test-Path -LiteralPath $held)) { Move-Item -LiteralPath $file.FullName -Destination $held -Force -ErrorAction SilentlyContinue }
        else { Remove-Item -LiteralPath $file.FullName -Force -ErrorAction SilentlyContinue }
        Set-ItemProperty -Path $rec -Name Stored -Value $held
    }
}
# The records those renames created: one per suffix. Each is folded back to the original name, and
# dropped when a record for the original is already there.
foreach ($rec in (Get-ChildItem -Path $store -ErrorAction SilentlyContinue)) {
    $v = Get-ItemProperty -Path $rec.PSPath -ErrorAction SilentlyContinue
    if (-not $v) { continue }
    $p = [string]$v.Path
    if ($p -notlike '*.poofoff*') { continue }
    $orig = $p
    while ($orig -like '*.poofoff') { $orig = $orig.Substring(0, $orig.Length - 8) }
    $name = [System.IO.Path]::GetFileName($orig)
    $goodId = Get-Id ('startup-folder|' + [string]$v.Key + '|' + $name + '|' + $orig)
    if ((Test-Path (Join-Path $store $goodId)) -and ($rec.PSChildName -ne $goodId)) {
        Remove-Item -Path $rec.PSPath -Recurse -Force -ErrorAction SilentlyContinue
        continue
    }
    Set-ItemProperty -Path $rec.PSPath -Name Path -Value $orig
    Set-ItemProperty -Path $rec.PSPath -Name Command -Value $orig
    Set-ItemProperty -Path $rec.PSPath -Name Name -Value $name
}

# ---- the list ------------------------------------------------------------------------------
$list = @()
$keys = @(
    @{ p = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'; scope = 'machine'; view = 64 },
    @{ p = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce'; scope = 'machine'; view = 64 },
    @{ p = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'; scope = 'machine'; view = 32 },
    @{ p = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run'; scope = 'user'; view = 64 },
    @{ p = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce'; scope = 'user'; view = 64 }
)
foreach ($k in $keys) {
    if (-not (Test-Path $k.p)) { continue }
    $item = Get-ItemProperty -Path $k.p -ErrorAction SilentlyContinue
    if (-not $item) { continue }
    foreach ($prop in $item.PSObject.Properties) {
        if ($prop.Name -like 'PS*') { continue }
        $reg = $k.p.Replace('HKLM:\', 'HKLM\').Replace('HKCU:\', 'HKCU\')
        $list += [ordered]@{
            kind = 'run-key'; name = $prop.Name; command = [string]$prop.Value
            scope = $k.scope; key = $reg; view = $k.view; state = 'on'; disabledByPoof = $false
        }
    }
}
foreach ($f in $folders) {
    if (-not (Test-Path -LiteralPath $f.p)) { continue }
    # A .poofoff name is POOF's own old marker, never a startup item of its own.
    foreach ($file in (Get-ChildItem -LiteralPath $f.p -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike '*.poofoff*' })) {
        $list += [ordered]@{ kind = 'startup-folder'; name = $file.Name; command = $file.FullName; scope = $f.scope; key = $f.p; view = 0; state = 'on'; disabledByPoof = $false }
    }
}
# What POOF turned off is still off, and has to be on the page with a switch that puts it back:
# a list that silently drops it is how a switch becomes decoration.
if (Test-Path $store) {
    foreach ($rec in (Get-ChildItem -Path $store -ErrorAction SilentlyContinue)) {
        $v = Get-ItemProperty -Path $rec.PSPath -ErrorAction SilentlyContinue
        if (-not $v) { continue }
        $list += [ordered]@{
            kind = [string]$v.Kind; name = [string]$v.Name; command = [string]$v.Command
            scope = $(if ([string]$v.Key -like 'HKLM*') { 'machine' } else { 'user' })
            key = [string]$v.Key; view = 0; state = 'off'; disabledByPoof = $true
            disabledAt = [string]$v.DisabledAt; disabledId = [string]$rec.PSChildName
        }
    }
}
# One row per real item, always. The same thing reached the page twice once already, and a list that
# can grow a second row for one entry is a list nobody can trust. An enabled row wins over a stale
# disabled record, because the machine is the one that decides.
$seen = @{}
$out = @()
foreach ($row in $list) {
    $key = ([string]$row.kind + '|' + [string]$row.key + '|' + [string]$row.name + '|' + [string]$row.command).ToLower()
    if ($seen.ContainsKey($key)) {
        $i = $seen[$key]
        if ($out[$i].state -eq 'off' -and $row.state -eq 'on') { $out[$i] = $row }
        continue
    }
    $seen[$key] = $out.Count
    $out += $row
}
ConvertTo-Json -InputObject @($out) -Compress -Depth 4
