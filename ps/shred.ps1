param([Parameter(Mandatory=$true)][string]$Path, [int]$Passes = 3)
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ path = $Path; ok = $false; passes = $Passes; error = '' }
$lp = if ($Path.StartsWith('\\?\')) { $Path } else { '\\?\' + $Path }
try {
    $len = (New-Object System.IO.FileInfo($lp)).Length
    $buf = New-Object byte[] 1048576
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    for ($p = 0; $p -lt $Passes; $p++) {
        $fs = [System.IO.File]::Open($lp, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        try {
            $written = 0
            while ($written -lt $len) {
                $rng.GetBytes($buf)
                $chunk = [Math]::Min($buf.Length, $len - $written)
                $fs.Write($buf, 0, $chunk)
                $written += $chunk
            }
            $fs.Flush($true)
        } finally { $fs.Close() }
    }
    [System.IO.File]::SetAttributes($lp, [System.IO.FileAttributes]::Normal)
    [System.IO.File]::Delete($lp)
    $out.ok = $true
} catch { $out.error = $_.Exception.Message }
$out | ConvertTo-Json -Compress
