$ErrorActionPreference = 'SilentlyContinue'
# A service is not a game.
#
# vgc and vgk are boot-start: they are Running on every machine with Valorant installed, game
# open or not, so their state says "the anti-cheat is installed", which is not the question POOF
# needs answered. Only the game and the Riot client are activity; their presence is what makes
# POOF stand down, and only for the work that would collide with them.
$out = [ordered]@{ active = $false; loaded = $false; reason = ''; services = @(); processes = @() }
foreach ($name in @('vgc', 'vgk')) {
    $svc = Get-Service -Name $name -ErrorAction SilentlyContinue
    if ($svc) {
        $out.services += $name + ':' + $svc.Status
        if ($svc.Status -eq 'Running') { $out.loaded = $true }
    }
}
# The game itself, and the client that keeps it running. Deliberately not vgc or vgk: those are
# the boot-start service and driver, and asking whether they exist answers a different question.
foreach ($p in @('VALORANT-Win64-Shipping', 'RiotClientServices')) {
    $proc = Get-Process -Name $p -ErrorAction SilentlyContinue
    if ($proc) { $out.processes += $p; $out.active = $true }
}
if ($out.active) {
    $out.reason = 'Valorant or the Riot client is open. POOF will not stop processes or touch Riot''s own files while the game is running; everything else still works.'
} elseif ($out.loaded) {
    $out.reason = 'Vanguard is loaded on this machine, but the game is not open.'
}
$out | ConvertTo-Json -Compress
