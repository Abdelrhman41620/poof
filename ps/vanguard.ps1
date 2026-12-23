$ErrorActionPreference = 'SilentlyContinue'
$out = [ordered]@{ running = $false; reason = ''; services = @(); processes = @() }
foreach ($name in @('vgc', 'vgk')) {
    $svc = Get-Service -Name $name -ErrorAction SilentlyContinue
    if ($svc) {
        $out.services += $name + ':' + $svc.Status
        if ($svc.Status -eq 'Running') { $out.running = $true }
    }
}
foreach ($p in @('vgc', 'vgk', 'RiotClientServices', 'VALORANT-Win64-Shipping')) {
    $proc = Get-Process -Name $p -ErrorAction SilentlyContinue
    if ($proc) { $out.processes += $p; $out.running = $true }
}
if ($out.running) {
    $out.reason = 'Vanguard is running. POOF stays out of the way while an anti-cheat kernel component is loaded: it will not stop processes, take ownership or touch game files.'
}
$out | ConvertTo-Json -Compress
