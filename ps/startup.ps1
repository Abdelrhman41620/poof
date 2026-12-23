$ErrorActionPreference = 'SilentlyContinue'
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
            scope = $k.scope; key = $reg; view = $k.view
        }
    }
}
$folders = @(
    @{ p = (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs\StartUp'); scope = 'machine' },
    @{ p = (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'); scope = 'user' }
)
foreach ($f in $folders) {
    if (-not (Test-Path -LiteralPath $f.p)) { continue }
    foreach ($file in (Get-ChildItem -LiteralPath $f.p -File -ErrorAction SilentlyContinue)) {
        $list += [ordered]@{ kind = 'startup-folder'; name = $file.Name; command = $file.FullName; scope = $f.scope; key = $f.p; view = 0 }
    }
}
ConvertTo-Json -InputObject @($list) -Compress -Depth 4
