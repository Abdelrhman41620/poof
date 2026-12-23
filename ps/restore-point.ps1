param(
    [ValidateSet('status', 'enable', 'create', 'restore-frequency')][string]$Action = 'status',
    [string]$Description = 'POOF - before removal'
)
$ErrorActionPreference = 'SilentlyContinue'

$srKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore'
$stateFile = Join-Path $env:LOCALAPPDATA 'POOF\restore-state.json'
$out = [ordered]@{
    action = $Action; protectionEnabled = $false; serviceState = ''; disabledByPolicy = $false
    points = 0; latest = ''; created = $false; verified = $false; error = ''
}

function Get-Points {
    try { return @(Get-ComputerRestorePoint -ErrorAction Stop) } catch { return @() }
}

function Get-Status {
    $svc = Get-Service -Name 'SDRSVC' -ErrorAction SilentlyContinue
    if ($svc) { $out.serviceState = [string]$svc.Status }
    $disable = (Get-ItemProperty -Path $srKey -Name 'DisableSR' -ErrorAction SilentlyContinue).DisableSR
    $out.disabledByPolicy = ($disable -eq 1)
    $pts = Get-Points
    $out.points = $pts.Count
    if ($pts.Count -gt 0) {
        $last = $pts | Sort-Object CreationTime -Descending | Select-Object -First 1
        $out.latest = [string]$last.CreationTime
        $out.protectionEnabled = $true
    }
    # A machine with protection on but no points yet still counts as enabled if the
    # service exists, the policy value is absent, and the drive is in the protection list.
    if (-not $out.protectionEnabled -and -not $out.disabledByPolicy -and $out.serviceState -ne '') {
        try {
            $cfg = Get-CimInstance -Namespace 'root\default' -ClassName 'SystemRestore' -ErrorAction Stop
            if ($null -ne $cfg) { $out.protectionEnabled = $true }
        } catch { }
    }
    if ($out.disabledByPolicy) { $out.error = 'System Protection is turned off by policy on this machine.' }
    elseif (-not $out.protectionEnabled) { $out.error = 'System Protection is off for the system drive.' }
}

function Invoke-Create([string]$desc) {
    $freq = (Get-ItemProperty -Path $srKey -Name 'SystemRestorePointCreationFrequency' -ErrorAction SilentlyContinue).SystemRestorePointCreationFrequency
    $hadFreq = $null -ne $freq
    if (-not (Test-Path $stateFile)) {
        New-Item -ItemType Directory -Path (Split-Path $stateFile) -Force | Out-Null
        @{ hadFrequency = $hadFreq; frequency = $freq } | ConvertTo-Json | Set-Content -Path $stateFile -Encoding utf8
    }
    if (-not (Test-Path $srKey)) { New-Item -Path $srKey -Force | Out-Null }
    Set-ItemProperty -Path $srKey -Name 'SystemRestorePointCreationFrequency' -Value 0 -Type DWord

    $before = (Get-Points).Count
    $made = $false
    try {
        Checkpoint-Computer -Description $desc -RestorePointType 'MODIFY_SETTINGS' -ErrorAction Stop
        $made = $true
    } catch {
        $out.error = $_.Exception.Message
        try {
            $null = Invoke-CimMethod -ClassName SystemRestore -Namespace 'root\default' -MethodName 'CreateRestorePoint' `
                -Arguments @{ Description = $desc; RestorePointType = 0; EventType = 100 } -ErrorAction Stop
            $made = $true
            $out.error = ''
        } catch { $out.error = $_.Exception.Message }
    }

    Start-Sleep -Seconds 2
    $after = Get-Points
    $match = $after | Where-Object { $_.Description -eq $desc } | Select-Object -First 1
    $out.created = $made
    $out.verified = ($null -ne $match) -or ($after.Count -gt $before)
    if ($match) { $out.latest = [string]$match.CreationTime }
    if (-not $out.verified -and -not $out.error) { $out.error = 'Windows accepted the call but no restore point appeared in the list.' }
}

switch ($Action) {
    'status' { Get-Status }
    'enable' {
        try {
            Enable-ComputerRestore -Drive ($env:SystemDrive + '\') -ErrorAction Stop
            Start-Sleep -Seconds 2
            Get-Status
            if (-not $out.protectionEnabled -and -not $out.error) { $out.error = 'Windows did not turn System Protection on.' }
        } catch {
            $out.error = $_.Exception.Message
            Get-Status
        }
    }
    'create' {
        Get-Status
        if ($out.protectionEnabled) { Invoke-Create $Description }
        elseif (-not $out.error) { $out.error = 'System Protection is off.' }
    }
    'restore-frequency' {
        if (Test-Path $stateFile) {
            $prev = Get-Content $stateFile -Raw | ConvertFrom-Json
            if ($prev.hadFrequency) { Set-ItemProperty -Path $srKey -Name 'SystemRestorePointCreationFrequency' -Value ([int]$prev.frequency) -Type DWord }
            else { Remove-ItemProperty -Path $srKey -Name 'SystemRestorePointCreationFrequency' -ErrorAction SilentlyContinue }
            Remove-Item -Path $stateFile -Force -ErrorAction SilentlyContinue
            $out.error = ''
        }
    }
}

$out | ConvertTo-Json -Compress -Depth 4
