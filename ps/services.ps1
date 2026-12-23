param([string]$Filter = '')
$ErrorActionPreference = 'SilentlyContinue'
$list = @()
foreach ($s in (Get-CimInstance Win32_Service -ErrorAction SilentlyContinue)) {
    if ($Filter -and ($s.Name -notlike "*$Filter*") -and ($s.PathName -notlike "*$Filter*") -and ($s.DisplayName -notlike "*$Filter*")) { continue }
    $list += [ordered]@{
        name = $s.Name; display = $s.DisplayName; state = $s.State
        startMode = $s.StartMode; path = $s.PathName; pid = [int]$s.ProcessId
        description = [string]$s.Description
    }
}
ConvertTo-Json -InputObject @($list) -Compress -Depth 4
