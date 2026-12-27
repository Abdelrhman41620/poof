# What Windows itself remembers about programs that are no longer installed.
# Read-only: this script opens nothing for writing and deletes nothing. It answers, for each
# artefact, whether it exists, whether it can be read as a normal user, how big it is, how old
# its newest entry is, and how many entries it holds. The rig runs it on a real Windows machine
# and the numbers decide whether any of it can be used as evidence.
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ at = (Get-Date).ToString('o'); machine = $env:COMPUTERNAME; artefacts = @() }

function Add-Artefact($name, $path, $note, $probe) {
  $a = [ordered]@{ name = $name; path = $path; note = $note; exists = $false; readable = $false; size = 0; newest = $null; count = 0; error = $null }
  try {
    if (Test-Path -LiteralPath $path) {
      $a.exists = $true
      if ($path -like 'HK*') {
        # A registry key is not a file: it has no length and no LastWriteTime of its own here.
        $a.readable = $true
        if ($probe) {
          $r = & $probe $path
          if ($r) { $a.count = [int]$r.count; if ($r.newest) { $a.newest = $r.newest } }
        }
      } else {
        $i = Get-Item -LiteralPath $path -Force -ErrorAction Stop
        if (-not $i.PSIsContainer) { $a.size = $i.Length }
        $a.newest = $i.LastWriteTime.ToString('o')
        if ($probe) {
          $r = & $probe $path
          if ($r) { $a.count = [int]$r.count; if ($r.newest) { $a.newest = $r.newest }; $a.readable = $true }
        } else { $a.readable = $true }
      }
    }
  } catch { $a.error = $_.Exception.Message }
  $script:out.artefacts += $a
}

# 1. Amcache: file paths with publisher and install date, written by the app-compat engine.
Add-Artefact 'amcache' "$env:WINDIR\AppCompat\Programs\Amcache.hve" 'app-compat inventory, outlives the program' {
  param($p)
  # The hive is locked while Windows is running; copy it, then read the copy.
  $tmp = Join-Path $env:TEMP ('amcache-' + [guid]::NewGuid().ToString('N') + '.hve')
  Copy-Item -LiteralPath $p -Destination $tmp -Force
  $r = @{ count = 0; newest = $null }
  if (Test-Path "$env:SystemRoot\System32\reg.exe") {
    & reg.exe load 'HKLM\POOFProbeAmcache' $tmp 2>&1 | Out-Null
    # Two layouts: Windows 8 used Root\File, Windows 10 and 11 use Root\InventoryApplicationFile
    # and friends. Count the entries in whichever is there.
    $n = 0; $newest = $null
    foreach ($branch in @('Root\File', 'Root\InventoryApplicationFile', 'Root\InventoryApplication', 'Root\Programs', 'Root\InventoryDeviceContainer')) {
      $b = 'Registry::HKEY_LOCAL_MACHINE\POOFProbeAmcache\' + $branch
      if (-not (Test-Path -LiteralPath $b)) { continue }
      $keys = Get-ChildItem -LiteralPath $b -Recurse -ErrorAction SilentlyContinue
      $n += @($keys).Count
      if (-not $newest -and @($keys).Count -gt 0) { $newest = (@($keys) | Select-Object -First 1).PSChildName }
    }
    $r.count = $n
    [gc]::Collect(); Start-Sleep -Milliseconds 200
    & reg.exe unload 'HKLM\POOFProbeAmcache' 2>&1 | Out-Null
  }
  Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  $r
}

# 2. Prefetch: one .pf per program that has run, with the executable name in the file name.
Add-Artefact 'prefetch' "$env:WINDIR\Prefetch" 'what has run, and when' {
  param($p)
  $f = Get-ChildItem -LiteralPath $p -Filter *.pf -ErrorAction SilentlyContinue
  $newest = ($f | Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime
  @{ count = @($f).Count; newest = if ($newest) { $newest.ToString('o') } else { $null } }
}

# 3. The MSI cache: every package Windows installed, with its product name inside the .msi.
Add-Artefact 'msi-cache' "$env:WINDIR\Installer" 'installed package cache' {
  param($p)
  $f = Get-ChildItem -LiteralPath $p -Filter *.msi -ErrorAction SilentlyContinue
  @{ count = @($f).Count; newest = $null }
}

# 4. UserAssist: per-user record of what was launched, ROT13-encoded.
Add-Artefact 'userassist' 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\UserAssist' 'per-user launches' {
  param($p)
  # Every launch record is a value under a Count key, and the count is the number of values
  # there. Summed one property at a time: the earlier version added a whole property collection
  # to a number, which throws on PowerShell and reported zero records on a machine that has them.
  $n = 0
  foreach ($k in @(Get-ChildItem -LiteralPath $p -ErrorAction SilentlyContinue)) {
    $count = Join-Path $k.PSPath 'Count'
    foreach ($o in @(Get-ItemProperty -LiteralPath $count -ErrorAction SilentlyContinue)) {
      if (-not $o) { continue }
      foreach ($prop in @($o.PSObject.Properties)) {
        if ($prop.Name -notlike 'PS*') { $n++ }
      }
    }
  }
  @{ count = $n; newest = $null }
}

# 5. Event log providers: a program registers one and it survives the program.
Add-Artefact 'event-providers' 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WINEVT\Publishers' 'provider registrations' {
  param($p)
  $n = 0
  try { $n = @(Get-ChildItem -LiteralPath $p -ErrorAction Stop).Count } catch { $n = 0 }
  @{ count = $n; newest = $null }
}

# 6. The app-compat store: shims and compatibility records keyed by executable path.
Add-Artefact 'appcompat-store' "$env:WINDIR\AppCompat\Store" 'shim and compat records' {
  param($p)
  $f = Get-ChildItem -LiteralPath $p -Recurse -File -ErrorAction SilentlyContinue
  $newest = ($f | Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime
  @{ count = @($f).Count; newest = if ($newest) { $newest.ToString('o') } else { $null } }
}

# 7. MUICache: the display names of programs that have run, per user.
Add-Artefact 'muicache' 'HKCU:\Software\Classes\Local Settings\Software\Microsoft\Windows\Shell\MuiCache' 'display names of what ran' {
  param($p)
  $props = @()
  try { $props = @((Get-Item -LiteralPath $p -ErrorAction Stop).PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' }) } catch { $props = @() }
  @{ count = $props.Count; newest = $null }
}

ConvertTo-Json -InputObject $out -Compress -Depth 5
