param([Parameter(Mandatory = $true)][string]$Path)
# What is this binary, before POOF runs it as administrator?
$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ path = $Path; resolved = ''; status = 'Unknown'; signer = ''; issuer = ''; error = '' }

$resolved = $Path
if (-not (Test-Path -LiteralPath $Path)) {
    $cand = Join-Path $env:SystemRoot ('System32\' + $Path)
    if (Test-Path -LiteralPath $cand) { $resolved = $cand }
}
if (-not (Test-Path -LiteralPath $resolved)) {
    $out.error = 'the file is not there'
    $out | ConvertTo-Json -Compress
    exit 0
}
$out.resolved = $resolved

$sig = Get-AuthenticodeSignature -LiteralPath $resolved
if ($sig) {
    $out.status = [string]$sig.Status
    if ($sig.SignerCertificate) {
        $out.signer = [string]$sig.SignerCertificate.Subject
        $out.issuer = [string]$sig.SignerCertificate.Issuer
    }
    if ($sig.Status -ne 'Valid' -and $sig.StatusMessage) { $out.error = [string]$sig.StatusMessage }
}
$out | ConvertTo-Json -Compress
