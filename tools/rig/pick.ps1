# Choose a file in the Windows picker that POOF opened, the way a person does: type the path in
# the file-name field and press the button. It finds the dialog by its window class and its owning
# process, so a machine in another language does not break it, and it says what it found so a
# failure is not a silent one.
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [int]$TimeoutSec = 45
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$AE = [System.Windows.Automation.AutomationElement]
$TS = [System.Windows.Automation.TreeScope]
$root = $AE::RootElement
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$dlg = $null

while (-not $dlg -and (Get-Date) -lt $deadline) {
  $cond = New-Object System.Windows.Automation.PropertyCondition($AE::ClassNameProperty, '#32770')
  $wins = $root.FindAll($TS::Children, $cond)
  foreach ($w in $wins) {
    try {
      $p = Get-Process -Id $w.Current.ProcessId -ErrorAction Stop
      # The installed app runs as POOF.exe; the rig's own launch of the same code runs as
      # electron.exe. Either is the app, and nothing else on the machine is.
      if ($p.ProcessName -like 'POOF*' -or $p.ProcessName -like 'electron*') { $dlg = $w; break }
    } catch { }
  }
  if (-not $dlg) { Start-Sleep -Milliseconds 250 }
}

# Second door: if UI Automation cannot see the dialog, drive it the way a person with a keyboard
# does - bring the window forward by its title and type the path into it.
if (-not $dlg) {
  Write-Output 'NO-UIA-DIALOG, trying the keyboard'
  $wsh = New-Object -ComObject WScript.Shell
  # The dialog has its own title, which is the one the app gave it. Activating that first is what
  # makes the keys land in the picker instead of in the window behind it.
  $dialogTitles = @('Choose what to delete')
  foreach ($dt in $dialogTitles) {
    if ($wsh.AppActivate($dt)) {
      Write-Output ('activated the picker: ' + $dt)
      Start-Sleep -Milliseconds 700
      # Alt+N is the picker's own shortcut for the file-name field. Without it the keys go to the
      # file list, and Enter accepts whatever folder happens to be selected - which is exactly
      # how the last run picked Documents instead of the file it was given.
      $wsh.SendKeys('%n')
      Start-Sleep -Milliseconds 500
      $wsh.SendKeys('^a')
      Start-Sleep -Milliseconds 200
      $wsh.SendKeys($Path)
      Start-Sleep -Milliseconds 700
      $wsh.SendKeys('{ENTER}')
      Start-Sleep -Milliseconds 1800
      Write-Output 'PICKED-BY-KEYBOARD'
      exit 0
    }
  }
  $titles = @()
  try {
    foreach ($p2 in Get-Process) {
      if ($p2.MainWindowTitle -and ($p2.ProcessName -like 'POOF*' -or $p2.ProcessName -like 'electron*')) { $titles += $p2.MainWindowTitle }
    }
  } catch { }
  foreach ($t2 in $titles) {
    Write-Output ('trying window: ' + $t2)
    if ($wsh.AppActivate($t2)) {
      Start-Sleep -Milliseconds 600
      $wsh.SendKeys($Path)
      Start-Sleep -Milliseconds 500
      $wsh.SendKeys('{ENTER}')
      Start-Sleep -Milliseconds 1200
      Write-Output 'PICKED-BY-KEYBOARD'
      exit 0
    }
  }
}

if (-not $dlg) {
  Write-Output 'NO-DIALOG'
  # What was on the desktop instead: without this a miss is unreadable, and a dialog that is
  # there under another class or another owner would look like an app that never opened one.
  try {
    Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { Write-Output ('window: ' + $_.ProcessName + ' #' + $_.Id + ' "' + $_.MainWindowTitle + '"') }
  } catch { }
  try {
    $all = $root.FindAll($TS::Children, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($w in $all) {
      try { Write-Output ('uia: class=' + $w.Current.ClassName + ' pid=' + $w.Current.ProcessId + ' name="' + $w.Current.Name + '"') } catch { }
    }
  } catch { }
  exit 1
}
Write-Output ('dialog: ' + $dlg.Current.Name)

$editCond = New-Object System.Windows.Automation.PropertyCondition($AE::AutomationIdProperty, '1148')
$edit = $dlg.FindFirst($TS::Descendants, $editCond)
if (-not $edit) { Write-Output 'NO-FILE-NAME-FIELD'; exit 1 }
$vp = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
$vp.SetValue($Path)
Start-Sleep -Milliseconds 400
Write-Output ('typed: ' + $vp.Current.Value)

$okCond = New-Object System.Windows.Automation.PropertyCondition($AE::AutomationIdProperty, '1')
$ok = $dlg.FindFirst($TS::Descendants, $okCond)
if ($ok) {
  $inv = $ok.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $inv.Invoke()
  Write-Output ('pressed: ' + $ok.Current.Name)
} else {
  Write-Output 'NO-OPEN-BUTTON'
  exit 1
}

Start-Sleep -Milliseconds 700
Write-Output 'PICKED'
exit 0
