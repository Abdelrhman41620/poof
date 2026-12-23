param([Parameter(Mandatory = $true)][string]$Path)
# What is this binary, before POOF runs it as administrator?
#
# Two questions, answered separately because Windows answers them separately:
#   embedded  - does the file itself carry an Authenticode signature, and who signed it
#   status    - what does Windows say about that signature (Valid / Invalid / HashMismatch)
# Most Windows system binaries are catalog-signed rather than embedded-signed, so a system
# file can be perfectly trusted and still have no embedded signature. Both facts are
# reported; the gate blocks on Invalid and HashMismatch only.
$ErrorActionPreference = 'SilentlyContinue'

$out = [ordered]@{
    path         = $Path
    resolved     = ''
    exists       = $false
    status       = 'Unknown'
    statusText   = ''
    signer       = ''
    issuer       = ''
    embedded     = $false
    languageMode = ''
    psVersion    = ''
    error        = ''
}

try { $out.languageMode = [string]$ExecutionContext.SessionState.LanguageMode } catch { }
try { $out.psVersion = [string]$PSVersionTable.PSVersion } catch { }

$resolved = $Path
if (-not (Test-Path -LiteralPath $Path)) {
    $cand = Join-Path $env:SystemRoot ('System32\' + $Path)
    if (Test-Path -LiteralPath $cand) { $resolved = $cand }
}
$out.resolved = $resolved
$out.exists = [bool](Test-Path -LiteralPath $resolved)
if (-not $out.exists) {
    $out.error = 'the file is not there: ' + $resolved
    $out | ConvertTo-Json -Compress
    exit 0
}

# 1. What Windows says about the signature.
$sig = $null
try {
    $sig = Get-AuthenticodeSignature -LiteralPath $resolved -ErrorAction Stop
} catch {
    $out.error = 'Get-AuthenticodeSignature: ' + $_.Exception.Message
}
if ($sig) {
    $out.status = [string]$sig.Status
    try { $out.statusText = [string]$sig.StatusMessage } catch { }
    if ($sig.SignerCertificate) {
        $out.signer = [string]$sig.SignerCertificate.Subject
        $out.issuer = [string]$sig.SignerCertificate.Issuer
        $out.embedded = $true
    }
}

# 2. The certificate itself, which is present whenever the file carries a signature even if
#    the chain could not be checked on this machine.
if (-not $out.embedded) {
    try {
        $cert = [System.Security.Cryptography.X509Certificates.X509Certificate]::CreateFromSignedFile($resolved)
        if ($cert) {
            $out.embedded = $true
            $out.signer = [string]$cert.Subject
            $out.issuer = [string]$cert.Issuer
            if ($out.status -ne 'Valid' -and $out.status -ne 'Invalid' -and $out.status -ne 'HashMismatch') {
                # There is a signature, Windows just could not verify the chain here.
                $out.status = 'Signed'
            }
        }
    } catch {
        if (-not $out.error) { $out.error = 'no embedded certificate: ' + $_.Exception.Message }
    }
}

if (-not $out.embedded -and ($out.status -eq 'Unknown' -or $out.status -eq '')) {
    $out.status = 'NotSigned'
}

$out | ConvertTo-Json -Compress
