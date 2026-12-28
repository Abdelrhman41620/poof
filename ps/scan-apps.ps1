param([switch]$IncludeStore)
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

$roots = @(
    @{ path = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'machine'; arch = 'x64'; view = 64 },
    @{ path = 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'machine'; arch = 'x86'; view = 32 },
    @{ path = 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'; scope = 'user'; arch = 'user'; view = 64 }
)

# A recorded InstallLocation is not the only place a program says where it lives. MSI installs
# often record nothing, while DisplayIcon, the uninstaller path and InstallSource all point into
# the same folder. These helpers answer "is this a real folder on this machine", so a derived
# path is only ever used when it exists.
function Test-RealFolder($p) {
    if ([string]::IsNullOrWhiteSpace($p)) { return $false }
    $t = $p.Trim().Trim('"').TrimEnd('\')
    if ($t.Length -le 3) { return $false }
    try { return [bool](Test-Path -LiteralPath $t -PathType Container) } catch { return $false }
}
function Get-ParentFolder($p) {
    if ([string]::IsNullOrWhiteSpace($p)) { return '' }
    try { return [string](Split-Path -Parent $p) } catch { return '' }
}
function Get-ExeFromCommand($cmd) {
    $c = ([string]$cmd).Trim()
    if (-not $c) { return '' }
    if ($c.StartsWith('"')) {
        $end = $c.IndexOf('"', 1)
        if ($end -gt 1) { return $c.Substring(1, $end - 1) }
        return ''
    }
    if ($c -match '^([A-Za-z]:\\[^"]*?\.exe)') { return $matches[1] }
    return ''
}

# An MSI keeps a second record of the same product under Installer\UserData, and that record
# often carries the icon and the install folder that the uninstall key does not. It is the
# same product's own data, read once, so nothing here is a guess about where a program lives.
$msiIndex = $null
function Get-MsiRecord($name) {
    if ($null -eq $script:msiIndex) {
        $script:msiIndex = @{}
        $base = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Installer\UserData\S-1-5-18\Products'
        if (Test-Path $base) {
            foreach ($p in (Get-ChildItem $base -ErrorAction SilentlyContinue)) {
                $ip = Join-Path $p.PSPath 'InstallProperties'
                try { $pr = Get-ItemProperty -LiteralPath $ip -ErrorAction Stop } catch { continue }
                if ($pr.DisplayName) { $script:msiIndex[([string]$pr.DisplayName).Trim().ToLower()] = $pr }
            }
        }
    }
    return $script:msiIndex[([string]$name).Trim().ToLower()]
}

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
        $loc = ([string]$props.InstallLocation).Trim().Trim('"')
        if ($loc.Length -gt 3) { $loc = $loc.TrimEnd('\') }
        $from = ''
        if (-not (Test-RealFolder $loc)) {
            $loc = ''
            # 1. The icon the program points at: "C:\...\app.exe,0"
            $icon = ([string]$props.DisplayIcon).Trim()
            if ($icon) {
                if ($icon.StartsWith('"')) { $icon = $icon.Trim('"') }
                $icon = ($icon -split ',')[0].Trim().Trim('"')
                if ($icon -match '\.(exe|dll|ico)$') {
                    $c = Get-ParentFolder $icon
                    if (Test-RealFolder $c) { $loc = $c; $from = 'icon' }
                }
            }
            # 2. The uninstaller's own path, when it is a program and not msiexec.
            if (-not $loc) {
                $exe = Get-ExeFromCommand $props.UninstallString
                if (-not $exe) { $exe = Get-ExeFromCommand $props.QuietUninstallString }
                if ($exe -and $exe -notmatch '(?i)msiexec\.exe$') {
                    $c = Get-ParentFolder $exe
                    if (Test-RealFolder $c) { $loc = $c; $from = 'uninstaller' }
                }
            }
            # 3. Where it was installed from.
            if (-not $loc) {
                $src = ([string]$props.InstallSource).Trim().Trim('"').TrimEnd('\')
                if (Test-RealFolder $src) { $loc = $src; $from = 'source' }
            }
            # Never accept a folder inside Windows itself: a derived path is only useful when it
            # is the program's own folder, and system32 is where every uninstaller stub lives.
            if ($loc -and $env:SystemRoot -and $loc.ToLower().StartsWith($env:SystemRoot.ToLower())) {
                $loc = ''
                $from = ''
            }
        }
        $iconOut = [string]$props.DisplayIcon
        if (-not $iconOut) {
            $rec = Get-MsiRecord $name
            if ($rec) {
                if ($rec.DisplayIcon) { $iconOut = ([string]$rec.DisplayIcon).Trim() }
                if (-not $loc) {
                    $ml = ([string]$rec.InstallLocation).Trim().Trim('"').TrimEnd('\')
                    if (Test-RealFolder $ml) {
                        if (-not ($env:SystemRoot -and $ml.ToLower().StartsWith($env:SystemRoot.ToLower()))) {
                            $loc = $ml
                            $from = 'msi'
                        }
                    }
                }
            }
        }
        $exists = [bool]$loc
        [void]$apps.Add([ordered]@{
            id            = $keyPath
            name          = [string]$name
            version       = [string]$props.DisplayVersion
            publisher     = [string]$props.Publisher
            installLocation = $loc
            locationFrom  = $from
            installSource = [string]$props.InstallSource
            uninstallString = [string]$props.UninstallString
            quietUninstallString = [string]$props.QuietUninstallString
            modifyPath    = [string]$props.ModifyPath
            icon          = $iconOut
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
                # The manifest carries the architecture: x64, x86, arm64, arm or neutral.
                arch = ([string]$p.Architecture).ToLower()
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
