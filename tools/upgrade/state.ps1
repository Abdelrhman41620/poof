# Reads the state of the installed POOF without changing anything: the version the files
# claim, the version the exe carries, whether a process is running, and where the shortcuts
# point. Used by the upgrade test so every reading is taken the same way.
function Get-PoofState {
  param([string]$Tag)

  $app = 'C:\Program Files\POOF'
  $pkgVersion = 'missing'
  $pkgFile = Join-Path $app 'resources\app\package.json'
  if (Test-Path $pkgFile) {
    try { $pkgVersion = (Get-Content $pkgFile -Raw | ConvertFrom-Json).version } catch { $pkgVersion = 'unreadable' }
  }

  $exeVersion = 'missing'
  $exeSize = 0
  $exeFile = Join-Path $app 'POOF.exe'
  if (Test-Path $exeFile) {
    $item = Get-Item $exeFile
    $exeVersion = $item.VersionInfo.FileVersion
    $exeSize = $item.Length
  }

  # A file only 4.6 has: if it is here, the app files really were replaced.
  $marker = Test-Path (Join-Path $app 'resources\app\core\shellmenu.js')

  $procs = @(Get-Process POOF -ErrorAction SilentlyContinue | ForEach-Object {
    [pscustomobject]@{
      id = $_.Id
      started = try { $_.StartTime.ToString('HH:mm:ss') } catch { '?' }
      path = try { $_.Path } catch { '?' }
    }
  })

  $sh = New-Object -ComObject WScript.Shell
  $shortcuts = @()
  foreach ($p in @("$env:PUBLIC\Desktop\POOF.lnk", "$env:USERPROFILE\Desktop\POOF.lnk", "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\POOF.lnk", "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\POOF.lnk")) {
    if (Test-Path $p) {
      $shortcuts += [pscustomobject]@{ path = $p; target = $sh.CreateShortcut($p).TargetPath }
    }
  }

  # What Windows itself says the program is, and where it thinks it lives.
  $uninstall = @()
  foreach ($root in @('HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
    Get-ItemProperty $root -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'POOF*' } | ForEach-Object {
      $uninstall += [pscustomobject]@{ name = $_.DisplayName; version = $_.DisplayVersion; location = $_.InstallLocation }
    }
  }

  [pscustomobject]@{
    tag = $Tag
    at = (Get-Date).ToString('s')
    appPackageVersion = $pkgVersion
    exeFileVersion = $exeVersion
    exeBytes = $exeSize
    hasShellMenuFile = $marker
    runningProcesses = $procs
    shortcuts = $shortcuts
    uninstallEntries = $uninstall
  } | ConvertTo-Json -Depth 6
}
