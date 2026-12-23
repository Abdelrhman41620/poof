# POOF

**A Windows uninstaller that removes a program completely.** Not just the entry in Add/Remove
Programs: the install folder, the data folders it created later, its registry keys, its services,
its scheduled tasks, its startup entries and its shortcuts.

Nothing is removed until you have seen exactly what will go, with its size and its reason, and
approved it.

Built by VYRON. Electron 33, plain JavaScript, no native modules, no kernel driver, MIT licensed.

![POOF library](docs/screenshot-library.png)
![The removal review](docs/screenshot-review.png)

## What it does

- Lists installed programs — 64-bit, 32-bit, per-user and Microsoft Store — with the real
  footprint: the install folder plus the data the program created later.
- Runs the program's own uninstaller first, then scans for what it left behind.
- Removes files that Windows says are in use: takes ownership, clears the attributes, and unlinks
  the name even while a process still holds the file open.
- Exports every registry key to a `.reg` file, then deletes it in both the 64-bit and 32-bit views.
- Quarantines what it removes for seven days, with a restore button.
- Creates a system restore point first, and verifies it actually appears in the restore point list
  before anything is deleted.
- Writes a report for every removal: what went, what stayed, and why.
- Dry run, batch uninstall, and startup entries you can switch off without deleting them.

## What it does not touch

- No kernel driver. None is installed, loaded or shipped.
- No process injection, no API hooking, no patching of other processes, no DLL injection.
- No global hooks of any kind.
- No packing or obfuscation, and no download or execution of code at runtime.
- No network activity after install, no account, no telemetry.
- It cannot write firmware. Reading the BIOS information and restarting into the UEFI settings is
  the limit, because Windows will not load an unsigned kernel driver.

While Vanguard is running, POOF refuses the destructive half of its job and says why, rather than
risk a ban.

## Safety

- Every destructive action shows a dialog listing exactly what will be removed, from where, and
  whether it can be undone. You approve or reject it. POOF never acts silently.
- Paths that would damage Windows — the Windows folder, drive roots, the boot files — are marked
  as dangerous, listed with the reason, and left unticked. They need an explicit second
  acknowledgement.
- A restore point is created and verified before the first removal. If that fails, POOF stops and
  tells you why, with the choice to turn on System Protection, continue without it, or stop.
- Nothing is reported as removed unless the path is checked afterwards and found gone.
- Removed files go to quarantine, so there is a way back for seven days.
- Before an uninstaller runs elevated, POOF reads its Authenticode signature and reports the
  publisher. It reads embedded signatures only, so a binary that is catalog-signed — most Windows
  system files are — is reported as unsigned rather than verified. Only a signature that is
  present and invalid stops the run; an unsigned uninstaller is reported and left to your
  decision, because plenty of legitimate uninstallers are unsigned. Full catalog verification
  needs WinVerifyTrust and is not in this release.

## Build

Windows only. The app reads the registry, calls Win32 and drives PowerShell helpers; it does not
run on macOS or Linux.

    npm ci --ignore-scripts      # dependencies only; nothing downloads at install time
    npm test                     # unit tests for the pure core
    npm run dist:dir             # unpacked app into build/win-unpacked
    npm run dist:win             # NSIS installer into build/

**The three steps matter, and the order matters.** `npm run dist:win` on its own produces an
installer whose executable has no icon and no `requireAdministrator` manifest — which means POOF
would start without admin rights and fail on every HKLM write, the exact bug that made an earlier
version useless on a real machine. The full sequence is:

1. `npm run dist:dir` — build the unpacked app.
2. Stamp `build/win-unpacked/POOF.exe` with the icon, the version resource and `app.manifest`
   (which requests `requireAdministrator`). `resedit-cli` does this; on Windows `rcedit` works too.
3. `npx electron-builder --win nsis --prepackaged build/win-unpacked --config electron-builder.yml`
   — build the installer from the stamped folder.

`.github/workflows/build.yml` runs exactly this, then installs the installer it just built, runs
`POOF.exe --selftest` against the installed copy, and fails the job if any check fails.

No certificate or secret is needed to build. `signAndEditExecutable` is off in
`electron-builder.yml`, so electron-builder never looks for one.

## Tests

    npm test

Unit tests cover the pure core: the delete ladder and the order of its steps, the risk rules for
paths and registry keys, uninstall-string parsing, the plan builder, and the post-action verifier.
They need no window, no administrator rights and no Windows machine, with one exception: the plan
test that needs a real Windows path to be a valid target is skipped off Windows and runs on CI.

The Windows-only paths — the Restart Manager, the POSIX unlink, the registry takeover, the restore
point — are exercised by the CI job, which installs the built app and runs `--selftest` on it.
They have not been exercised by hand on a physical machine, and this README says so rather than
implying otherwise.

## Layout

    core/         pure logic and the Windows adapters it calls
    electron/     main process, preload, the named IPC surface
    ps/           PowerShell helpers, one job each
    ui/           the renderer: no Node, no filesystem, only the named commands
    test/         unit tests for core/
    assets/       icons
    app.manifest  requireAdministrator, per-monitor DPI, long paths

The renderer cannot reach the operating system except through the commands declared in
`electron/preload.js`. Anything that can be tested without a window lives in `core/` and has a
test.

## Licence

MIT. See [LICENSE](LICENSE).
