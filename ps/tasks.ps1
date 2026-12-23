param([string]$Filter = '')
$ErrorActionPreference = 'SilentlyContinue'
$list = @()
foreach ($t in (Get-ScheduledTask -ErrorAction SilentlyContinue)) {
    if ($t.TaskPath -like '\Microsoft\*') { continue }
    $actions = ''
    try { $actions = ($t.Actions | ForEach-Object { $_.Execute + ' ' + $_.Arguments }) -join ' ; ' } catch { }
    if ($Filter) {
        $hay = ($t.TaskName + ' ' + $t.TaskPath + ' ' + $actions)
        if ($hay -notlike "*$Filter*") { continue }
    }
    $list += [ordered]@{
        name = $t.TaskName; path = $t.TaskPath; state = [string]$t.State
        actions = $actions; author = [string]$t.Author
    }
}
ConvertTo-Json -InputObject @($list) -Compress -Depth 4
