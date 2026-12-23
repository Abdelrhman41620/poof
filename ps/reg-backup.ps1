param(
    [Parameter(Mandatory=$true)][string]$Key,
    [Parameter(Mandatory=$true)][string]$OutFile,
    [ValidateSet('32','64','auto')][string]$View = 'auto'
)
# The backup is written through the .NET registry API, not by shelling out to reg.exe.
# reg.exe is a native program and a key name with a space is exactly where that breaks:
# the export failed, and the executor then refused to delete the key it could not back up.
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ key = $Key; file = $OutFile; ok = $false; bytes = 0; error = '' }
$dir = Split-Path -Parent $OutFile
if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }

$hiveMap = @{ 'HKLM' = 'LocalMachine'; 'HKCU' = 'CurrentUser'; 'HKCR' = 'ClassesRoot'; 'HKU' = 'Users'; 'HKCC' = 'CurrentConfig' }
$longHive = @{ 'HKLM' = 'HKEY_LOCAL_MACHINE'; 'HKCU' = 'HKEY_CURRENT_USER'; 'HKCR' = 'HKEY_CLASSES_ROOT'; 'HKU' = 'HKEY_USERS'; 'HKCC' = 'HKEY_CURRENT_CONFIG' }
$parts = $Key -split '\\', 2
if ($parts.Count -lt 2 -or -not $hiveMap.ContainsKey($parts[0].ToUpper())) {
    $out.error = 'unsupported key path'
    $out | ConvertTo-Json -Compress
    exit 0
}
$hive = $parts[0].ToUpper()
$sub = $parts[1]

function Get-View([string]$v) {
    if ($v -eq '32') { return [Microsoft.Win32.RegistryView]::Registry32 }
    return [Microsoft.Win32.RegistryView]::Registry64
}

function Q([string]$s) { return '"' + (($s -replace '\\', '\\\\') -replace '"', '\"') + '"' }
function HexBytes([byte[]]$b) { return (($b | ForEach-Object { $_.ToString('x2') }) -join ',') }

function Val($name, $value, $kind) {
    $n = '@'
    if ([string]$name -ne '') { $n = Q ([string]$name) }
    switch ([string]$kind) {
        'String' { return $n + '=' + (Q ([string]$value)) }
        'ExpandString' {
            $b = [System.Text.Encoding]::Unicode.GetBytes([string]$value + [char]0)
            return $n + '=hex(2):' + (HexBytes $b)
        }
        'MultiString' {
            $joined = (@($value) -join [char]0) + [char]0 + [char]0
            $b = [System.Text.Encoding]::Unicode.GetBytes($joined)
            return $n + '=hex(7):' + (HexBytes $b)
        }
        'DWord' { return $n + '=dword:' + ([uint32]$value).ToString('x8') }
        'QWord' {
            $b = [System.BitConverter]::GetBytes([uint64]$value)
            return $n + '=hex(b):' + (HexBytes $b)
        }
        'Binary' { return $n + '=hex:' + (HexBytes ([byte[]]$value)) }
        default { return $n + '=' + (Q ([string]$value)) }
    }
}

$lines = New-Object System.Collections.ArrayList
[void]$lines.Add('Windows Registry Editor Version 5.00')
[void]$lines.Add('')

function Emit($k, [string]$path) {
    [void]$lines.Add('[' + $path + ']')
    foreach ($vn in @($k.GetValueNames())) {
        try {
            $kind = $k.GetValueKind($vn)
            $value = $k.GetValue($vn)
            [void]$lines.Add((Val $vn $value $kind))
        } catch { }
    }
    [void]$lines.Add('')
    foreach ($sk in @($k.GetSubKeyNames())) {
        try {
            $child = $k.OpenSubKey($sk)
            if ($child) { Emit $child ($path + '\' + $sk); $child.Close() }
        } catch { }
    }
}

$views = if ($View -eq 'auto') { @('64','32') } else { @($View) }
foreach ($v in $views) {
    $root = $null
    try {
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hiveMap[$hive], (Get-View $v))
        if ($base) { $root = $base.OpenSubKey($sub); $base.Close() }
    } catch { }
    if (-not $root) { continue }
    $lines.Clear()
    [void]$lines.Add('Windows Registry Editor Version 5.00')
    [void]$lines.Add('')
    Emit $root ($longHive[$hive] + '\' + $sub)
    $root.Close()
    $f = $OutFile
    if ($views.Count -gt 1) { $f = $OutFile -replace '\.reg$', ('.' + $v + '.reg') }
    try {
        [System.IO.File]::WriteAllLines($f, [string[]]$lines.ToArray(), (New-Object System.Text.UTF8Encoding($false)))
    } catch {
        $out.error = 'could not write ' + $f + ': ' + $_.Exception.Message
        continue
    }
    $size = 0
    try { $size = (Get-Item -LiteralPath $f).Length } catch { $size = 0 }
    if ($size -gt 0) {
        $out.ok = $true
        $out.file = $f
        $out.bytes = $size
        break
    }
}
if (-not $out.ok -and -not $out.error) { $out.error = 'the key does not exist or exported nothing' }
$out | ConvertTo-Json -Compress
