# Reads the state of the installed POOF without changing anything: the version the files
# claim, the version the exe carries, whether a process is running, where the shortcuts point,
# and what the updater left behind. Used by the upgrade test so every reading is taken the
# same way.
function Get-PoofState {
  param([string]$Tag)

  $app = 'C:\Program Files\POOF'
  $appDir = Join-Path $app 'resources\app'

  $pkgVersion = 'missing'
  $pkgFile = Join-Path $appDir 'package.json'
  if (Test-Path $pkgFile) {
    try { $pkgVersion = (Get-Content $pkgFile -Raw | ConvertFrom-Json).version } catch { $pkgVersion = 'unreadable' }
  }

  $exeVersion = 'missing'
  $exeBytes = 0
  $exeFile = Join-Path $app 'POOF.exe'
  if (Test-Path $exeFile) {
    $item = Get-Item $exeFile
    $exeVersion = $item.VersionInfo.FileVersion
    $exeBytes = $item.Length
  }

  # A file only 4.6 has: if it is here, the app files really were replaced.
  $marker = Test-Path (Join-Path $appDir 'core\shellmenu.js')

  $procs = @()
  foreach ($p in @(Get-Process POOF -ErrorAction SilentlyContinue)) {
    $path = '?'
    $started = '?'
    try { $path = $p.Path } catch { }
    try { $started = $p.StartTime.ToString('HH:mm:ss') } catch { }
    $procs += [pscustomobject]@{ id = $p.Id; started = $started; path = $path }
  }

  $sh = New-Object -ComObject WScript.Shell
  $shortcuts = @()
  $places = @(
    "$env:PUBLIC\Desktop\POOF.lnk",
    "$env:USERPROFILE\Desktop\POOF.lnk",
    "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\POOF.lnk",
    "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\POOF.lnk"
  )
  foreach ($place in $places) {
    if (Test-Path $place) {
      $target = ''
      try { $target = $sh.CreateShortcut($place).TargetPath } catch { }
      $shortcuts += [pscustomobject]@{ path = $place; target = $target }
    }
  }

  $uninstall = @()
  $roots = @('HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')
  foreach ($root in $roots) {
    foreach ($entry in @(Get-ItemProperty $root -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'POOF*' })) {
      $uninstall += [pscustomobject]@{ name = $entry.DisplayName; version = $entry.DisplayVersion; location = $entry.InstallLocation }
    }
  }

  # What the updater itself recorded: the last failure note is the reason the app would show.
  # The updater writes update-failed.json; update-failure.json is read too so an older name
  # never hides a note.
  $failure = ''
  foreach ($name in @('update-failed.json', 'update-failure.json')) {
    $failureFile = Join-Path $env:LOCALAPPDATA "POOF\$name"
    if (Test-Path $failureFile) { $failure += $name + ': ' + (Get-Content $failureFile -Raw) }
  }

  $state = ''
  $stateFile = Join-Path $env:LOCALAPPDATA 'POOF\update-state.json'
  if (Test-Path $stateFile) { $state = Get-Content $stateFile -Raw }

  $leftovers = @()
  foreach ($name in @('app.new', 'app.old')) {
    $p = Join-Path $app "resources\$name"
    if (Test-Path $p) { $leftovers += $name }
  }

  [pscustomobject]@{
    tag = $Tag
    at = (Get-Date).ToString('s')
    appPackageVersion = $pkgVersion
    exeFileVersion = $exeVersion
    exeBytes = $exeBytes
    hasShellMenuFile = $marker
    runningProcesses = $procs
    shortcuts = $shortcuts
    uninstallEntries = $uninstall
    lastUpdateFailure = $failure
    updateState = $state
    updaterLeftovers = $leftovers
  } | ConvertTo-Json -Depth 6
}
