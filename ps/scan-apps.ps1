param([switch]$IncludeStore)
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

$roots = @(
    @{ path = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'machine'; arch = 'x64'; view = 64 },
    @{ path = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'machine'; arch = 'x86'; view = 32 },
    @{ path = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'user'; arch = 'user'; view = 64 }
)

$apps = New-Object System.Collections.ArrayList
$seen = @{}

foreach ($root in $roots) {
    if (-not (Test-Path $root.path)) { continue }
    foreach ($sub in (Get-ChildItem -Path $root.path -ErrorAction SilentlyContinue)) {
        $props = $null
        try { $props = Get-ItemProperty -LiteralPath $sub.PSPath -ErrorAction Stop } catch { continue }
        $name = $props.DisplayName
        if ([string]::IsNullOrWhiteSpace($name)) { continue }
        if ($props.SystemComponent -eq 1) { continue }
        if ($props.ParentKeyName) { continue }
        if ($props.ReleaseType -in @('Security Update', 'Update Rollup', 'Hotfix', 'ServicePack')) { continue }
        $keyPath = $root.path.Replace('HKLM:\', 'HKLM\').Replace('HKCU:\', 'HKCU\') + '\' + $sub.PSChildName
        $dedupe = ($name + '|' + $props.DisplayVersion).ToLower()
        if ($seen.ContainsKey($dedupe)) { continue }
        $seen[$dedupe] = $true
        $loc = [string]$props.InstallLocation
        $exists = $false
        if ($loc -and $loc.Trim().Length -gt 2) {
            try { $exists = Test-Path -LiteralPath $loc.Trim('"') } catch { $exists = $false }
        }
        [void]$apps.Add([ordered]@{
            id            = $keyPath
            name          = [string]$name
            version       = [string]$props.DisplayVersion
            publisher     = [string]$props.Publisher
            installLocation = $loc
            uninstallString = [string]$props.UninstallString
            quietUninstallString = [string]$props.QuietUninstallString
            modifyPath    = [string]$props.ModifyPath
            icon          = [string]$props.DisplayIcon
            sizeKB        = [int]($props.EstimatedSize)
            installDate   = [string]$props.InstallDate
            scope         = $root.scope
            arch          = $root.arch
            view          = $root.view
            keyPath       = $keyPath
            locationExists = $exists
            isStore       = $false
            noRemove      = ($props.NoRemove -eq 1)
            urlInfo       = [string]$props.URLInfoAbout
        })
    }
}

if ($IncludeStore) {
    try {
        $pkgs = Get-AppxPackage -ErrorAction Stop | Where-Object { -not $_.IsFramework -and -not $_.IsResourcePackage }
        foreach ($p in $pkgs) {
            if ($seen.ContainsKey(($p.Name + '|' + $p.Version).ToLower())) { continue }
            $label = $p.Name
            try {
                $manifest = Get-AppxPackageManifest -Package $p.PackageFullName -ErrorAction Stop
                $display = $manifest.Package.Properties.DisplayName
                if ($display -and -not $display.StartsWith('ms-resource')) { $label = $display }
            } catch { }
            [void]$apps.Add([ordered]@{
                id = 'APPX\' + $p.PackageFullName
                name = [string]$label
                version = [string]$p.Version
                publisher = [string]$p.Publisher
                installLocation = [string]$p.InstallLocation
                uninstallString = ''
                quietUninstallString = ''
                modifyPath = ''
                icon = ''
                sizeKB = 0
                installDate = ''
                scope = 'store'
                arch = 'store'
                view = 0
                keyPath = [string]$p.PackageFullName
                locationExists = $true
                isStore = $true
                noRemove = $false
                urlInfo = ''
            })
        }
    } catch { }
}

ConvertTo-Json -InputObject @($apps) -Compress -Depth 4
