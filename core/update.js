'use strict';
/**
 * The updater. POOF is offline except for two moments: checking for a release, and
 * downloading one. There is no timer, no background poll and no request while the window is
 * closed. Nothing here runs on the process that owns the window except the state file read.
 *
 * A downloaded installer is only run if its SHA-256 matches the SHA256SUMS.txt published
 * beside it. A mismatch is a hard stop, not a warning.
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const paths = require('./paths');
const downloads = require('./downloads');
const netcount = require('./netcount');
const appupdate = require('./appupdate');

const REPO = 'Abdelrhman41620/poof';

// The small update is built and published; this flag is what stops the app from offering it
// before the download, the staged install, the launcher's handshake and the rig's failure steps
// are all in place. A size on screen that is not what gets downloaded is the one thing the app
// is not allowed to do.
const SMALL_UPDATE_READY = true;
const API = 'https://api.github.com/repos/' + REPO + '/releases/latest';
const UA = 'POOF-updater';
const WEEK = 7 * 86400000;

function stateFile() {
  return path.join(paths.base, 'update-state.json');
}

function readState() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) || {}; } catch (_) { return {}; }
}

/**
 * The request the elevated helper works from. It is a file, not a command line, because a path
 * with a space in it cannot survive the trip: PowerShell's Start-Process joins an argument list
 * with plain spaces and quotes nothing, so "C:\Program Files\POOF\resources\app" arrives as two
 * arguments and the helper used to get "C:\Program". The helper reads this file instead and the
 * command line carries one flag with no spaces in it.
 */
function requestFile() {
  return path.join(paths.base, 'update-request.json');
}

function writeRequest(request) {
  paths.ensure();
  const data = {
    at: new Date().toISOString(),
    file: String(request.file || ''),
    appDir: String(request.appDir || ''),
    sha256: String(request.sha256 || ''),
    pid: Number(request.pid) || 0
  };
  fs.writeFileSync(requestFile(), JSON.stringify(data, null, 2), 'utf8');
  return data;
}

function readRequest() {
  try { return JSON.parse(fs.readFileSync(requestFile(), 'utf8')) || {}; } catch (_) { return {}; }
}

function clearRequest() {
  try { fs.rmSync(requestFile(), { force: true }); } catch (_) {}
}

/** Wait for a process to be gone. The old build has to be off the files before they are moved. */
function waitForExit(pid, ms) {
  return new Promise((resolve) => {
    const started = Date.now();
    const done = (ok) => resolve({ ok, pid: Number(pid) || 0, waited: Date.now() - started });
    if (!Number(pid)) return done(true);
    const tick = () => {
      let alive = false;
      try {
        process.kill(pid, 0);
        alive = true;
      } catch (e) {
        // EPERM means it is there and we may not signal it; anything else means it is gone.
        alive = !!(e && e.code === 'EPERM');
      }
      if (!alive) return done(true);
      if (Date.now() - started >= ms) return done(false);
      setTimeout(tick, 250);
    };
    tick();
  });
}

function writeState(patch) {
  paths.ensure();
  const next = Object.assign(readState(), patch);
  try { fs.writeFileSync(stateFile(), JSON.stringify(next, null, 2), 'utf8'); } catch (_) {}
  return next;
}

function parts(v) {
  return String(v || '').replace(/^v/i, '').split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
}

function isNewer(latest, current) {
  const a = parts(latest);
  const b = parts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

// The only hosts the updater may ever talk to. A redirect anywhere else is refused, so a
// release page cannot hand us a plain-http sums file and an installer to match it.
const HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
]);

function assertSafe(url) {
  let u;
  try { u = new URL(url); } catch (_) { throw new Error('not a URL: ' + url); }
  if (u.protocol !== 'https:') throw new Error('refusing a non-https request to ' + u.host);
  if (!HOSTS.has(u.hostname.toLowerCase())) throw new Error('refusing to talk to ' + u.hostname);
  return u;
}

/** The host of a URL, for the request counter. */
function hostOf(url) {
  try { return new URL(url).hostname; } catch (_) { return 'unknown'; }
}

/** One request, following redirects, with a hard timeout. */
function get(url, opts = {}) {
  const depth = opts.depth || 0;
  return new Promise((resolve, reject) => {
    if (depth > 5) return reject(new Error('too many redirects'));
    let host = '';
    try { host = assertSafe(url).hostname; } catch (e) { return reject(e); }
    const req = https.get(url, {
      headers: Object.assign({ 'User-Agent': UA, Accept: 'application/vnd.github+json' }, opts.headers || {}),
      timeout: opts.timeout || 20000
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(get(res.headers.location, Object.assign({}, opts, { depth: depth + 1 })));
      }
      if (res.statusCode !== 200) {
        res.resume();
        try { netcount.add(host, 0, false); } catch (_) {}
        return reject(new Error('HTTP ' + res.statusCode + ' from ' + url));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        // Counted here, where the request actually finishes: this is the number the screen shows.
        try { netcount.add(host, body.length, true); } catch (_) {}
        resolve({ headers: res.headers, body });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => { req.destroy(new Error('the request timed out')); });
    req.on('error', reject);
  });
}

async function fetchText(url) {
  const r = await get(url, { headers: { Accept: 'text/plain' } });
  return r.body.toString('utf8');
}

/*
 * The live probe.
 *
 * The release page answers /releases/latest with a redirect to the tag it means, so one HEAD
 * request says which version is published without an API call, without an API quota and
 * without a body: a few hundred bytes of headers, nothing else. That is the whole cost of a
 * live-update tick, which is what makes a two-minute cadence reasonable.
 */
const LATEST_PAGE = 'https://github.com/' + REPO + '/releases/latest';

function head(url, opts = {}) {
  const depth = opts.depth || 0;
  return new Promise((resolve, reject) => {
    if (depth > 5) return reject(new Error('too many redirects'));
    let host = '';
    try { host = assertSafe(url).hostname; } catch (e) { return reject(e); }
    const req = https.request(url, {
      method: 'HEAD',
      headers: Object.assign({ 'User-Agent': UA }, opts.headers || {}),
      timeout: opts.timeout || 15000
    }, (res) => {
      res.resume();
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location) {
        const next = new URL(res.headers.location, url).toString();
        return resolve(head(next, Object.assign({}, opts, { depth: depth + 1 })));
      }
      try { netcount.add(host, 0, code >= 200 && code < 400); } catch (_) {}
      resolve({ ok: code >= 200 && code < 400, status: code, url, headers: res.headers });
    });
    req.on('timeout', () => req.destroy(new Error('the request timed out')));
    req.on('error', reject);
    req.end();
  });
}

/** The tag the release page resolves to, such as "v4.6.0". */
function tagFromUrl(u) {
  const m = String(u || '').match(/\/releases\/tag\/([^/?#]+)/);
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch (_) { return m[1]; }
}

async function latestTag() {
  try {
    const r = await head(LATEST_PAGE);
    const tag = tagFromUrl(r.url);
    if (!tag) return { ok: false, error: 'the release page did not name a version' };
    return { ok: true, tag, status: r.status };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/**
 * One live-update tick: is anything newer published? No download, no state written.
 * The caller decides what to do with a yes; this only answers.
 */
async function liveCheck(currentVersion) {
  const t = await latestTag();
  if (!t.ok) return { ok: false, error: t.error };
  return { ok: true, latest: t.tag, current: currentVersion, newer: isNewer(t.tag, currentVersion) };
}

function parseSums(text) {
  const map = new Map();
  // A UTF-8 BOM at the start used to stop the hash being found at all, which turned the
  // updater off silently: it read as "no entry for the installer".
  const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (const line of clean.split('\n')) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m) map.set(m[2].trim().toLowerCase(), m[1].toLowerCase());
  }
  return map;
}

/**
 * The stored copy of a version, if there is one and it can still be trusted.
 *
 * The recorded hash says what was downloaded; the published sums say what the release is
 * supposed to be; the file on disk is hashed again. All three have to agree, otherwise the
 * file is deleted and the caller is told there is nothing stored.
 */
async function storedUpdate(version, assetName, sumsUrl, fetchSums) {
  const entry = downloads.find(version);
  if (!entry) return null;
  if (!fs.existsSync(entry.path)) { downloads.remove(version); return null; }
  const read = fetchSums || ((u) => get(u, { headers: { Accept: 'text/plain' } }));
  let expected = '';
  if (sumsUrl) {
    try {
      const sums = await read(sumsUrl);
      expected = parseSums(sums.body.toString('utf8')).get(String(assetName || entry.name).toLowerCase()) || '';
    } catch (_) {
      // No sums, no trust: the file stays on disk but is not offered as ready.
      return null;
    }
  }
  if (!expected || expected !== entry.sha256) { downloads.remove(version); return null; }
  let actual = '';
  try { actual = await hashFile(entry.path); } catch (_) { downloads.remove(version); return null; }
  if (actual !== expected) { downloads.remove(version); return null; }
  return { version: entry.version, name: entry.name, size: entry.size, sha256: entry.sha256, at: entry.at, path: entry.path };
}

/**
 * Ask GitHub for the latest release. Nothing is downloaded here.
 * @returns {Promise<{ok:boolean, current:string, latest:string, newer:boolean, asset?:object, sums?:object, error?:string}>}
 */
async function check(currentVersion) {
  const current = String(currentVersion || '0.0.0');
  let res;
  try {
    // The release metadata is asked for fresh every time: no local cache, no edge cache, and a
    // different URL on each press so GitHub cannot hand back the manifest it served a minute ago.
    res = await get(API + '?t=' + Date.now(), {
      headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' }
    });
  } catch (e) {
    const st = writeState({ lastCheckedAt: new Date().toISOString(), lastError: String((e && e.message) || e) });
    return { ok: false, current, latest: st.latestVersion || '', newer: false, error: st.lastError };
  }
  let release;
  try { release = JSON.parse(res.body.toString('utf8')); } catch (_) {
    return { ok: false, current, latest: '', newer: false, error: 'the release list could not be read' };
  }
  const tag = String(release.tag_name || release.name || '');
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const picked = pickAssets(assets);
  const setup = picked.setup;
  const sums = picked.sums;
  const newer = isNewer(tag, current);

  const now = new Date().toISOString();
  const prev = readState();
  const patch = {
    lastCheckedAt: now,
    lastError: '',
    latestVersion: tag.replace(/^v/i, ''),
    releaseUrl: release.html_url || '',
    releaseName: release.name || '',
    releaseNotes: String(release.body || '').slice(0, 2000),
    assetName: setup ? setup.name : '',
    assetUrl: setup ? setup.browser_download_url : '',
    assetSize: setup ? setup.size : 0,
    // The small update's two files. Empty when a release carries only the installer, which is
    // what the check below reads to decide what it is offering.
    appAssetName: picked.appZip ? picked.appZip.name : '',
    appAssetUrl: picked.appZip ? picked.appZip.browser_download_url : '',
    appAssetSize: picked.appZip ? Number(picked.appZip.size) || 0 : 0,
    manifestName: picked.manifest ? picked.manifest.name : '',
    manifestUrl: picked.manifest ? picked.manifest.browser_download_url : '',
    // What this release will actually download. Kept in the state so the Settings card and the
    // download window still name it correctly after the app has been closed and opened again.
    kind: picked.kind,
    sumsUrl: sums ? sums.browser_download_url : ''
  };
  // firstSeenAt is when he first saw this version offered, and it is what turns the dot red.
  if (newer && prev.latestVersion !== patch.latestVersion) patch.firstSeenAt = now;
  if (!newer) patch.firstSeenAt = '';
  const st = writeState(patch);

  // Is this exact version already on disk? Only an answer when the file is there and its
  // hash still matches the sums published beside it: a file that changed, or a release that
  // was rebuilt under the same tag, is deleted and fetched again rather than trusted.
  const downloaded = await storedUpdate(patch.latestVersion, setup ? setup.name : '', patch.sumsUrl);

  return {
    ok: true,
    current,
    latest: patch.latestVersion,
    newer,
    firstSeenAt: st.firstSeenAt || '',
    asset: setup ? { name: setup.name, url: setup.browser_download_url, size: setup.size } : null,
    app: picked.appZip ? { name: picked.appZip.name, url: picked.appZip.browser_download_url, size: Number(picked.appZip.size) || 0 } : null,
    manifest: picked.manifest ? { name: picked.manifest.name, url: picked.manifest.browser_download_url } : null,
    // What will actually be downloaded: the payload when the release has one, else the installer.
    kind: picked.kind,
    size: picked.size,
    sums: sums ? { name: sums.name, url: sums.browser_download_url } : null,
    notes: patch.releaseNotes,
    releaseUrl: patch.releaseUrl,
    downloaded,
    error: newer && !setup && !picked.appZip ? 'the release has no files attached' : ''
  };
}

/**
 * Which file a release offers, and which one POOF will download.
 *
 * The app zip is the whole point of the small update: the files POOF is made of, with no
 * Electron runtime and no installer. A release that has only the Setup exe still updates, but
 * it downloads the installer, and this is the function that says so - the screen, the download
 * and the tests all read the same answer instead of three guesses.
 */
function pickAssets(assets) {
  const list = Array.isArray(assets) ? assets : [];
  const setup = list.find((a) => /^POOF-Setup-.*\.exe$/i.test(String((a && a.name) || ''))) || null;
  const sums = list.find((a) => /^SHA256SUMS\.txt$/i.test(String((a && a.name) || ''))) || null;
  // The small update: every file the version is made of, with a manifest that says what each one
  // should hash to. It carries no Electron runtime and no installer, which is why it is hundreds
  // of kilobytes instead of eighty megabytes.
  const appZip = list.find((a) => /^app-.*\.zip$/i.test(String((a && a.name) || ''))) || null;
  const manifest = list.find((a) => /^manifest-.*\.json$/i.test(String((a && a.name) || ''))) || null;
  const small = SMALL_UPDATE_READY && !!(appZip && manifest);
  // The installer is what a first install runs and what replaces the runtime; an update uses the
  // payload when the release carries one, and falls back to the installer when it does not.
  return {
    setup,
    sums,
    appZip,
    manifest,
    kind: small ? 'app' : 'installer',
    size: small ? (Number(appZip.size) || 0) : (setup ? Number(setup.size) || 0 : 0),
    name: small ? appZip.name : (setup ? setup.name : '')
  };
}

/**
 * Which file an update would download right now.
 *
 * The download window, the download itself and the Settings card all read this one answer, so a
 * person is never told the installer is coming down while the payload is what is being fetched.
 * @param {object} [st] the state the last check wrote; read from disk when it is not given
 * @returns {'app'|'installer'}
 */
function plannedKind(st) {
  const s = st || readState();
  return (SMALL_UPDATE_READY && s.appAssetUrl && s.manifestUrl) ? 'app' : 'installer';
}

/** green while it is fresh, red once a week has gone by, none when there is nothing to install. */
function dot(currentVersion) {
  const st = readState();
  if (!st.latestVersion || !isNewer(st.latestVersion, currentVersion)) return { dot: 'none', state: st };
  const seen = Date.parse(st.firstSeenAt || st.lastCheckedAt || '') || Date.now();
  return { dot: Date.now() - seen > WEEK ? 'red' : 'green', state: st };
}

/**
 * Download the installer and prove it before anyone runs it.
 * @param {(p:{received:number,total:number})=>void} onProgress
 */
async function download(currentVersion, onProgress = () => {}, shouldAbort = () => false, opts = {}) {
  const st = readState();
  // What was offered is what gets downloaded: when the check named the payload, this fetches the
  // payload. opts.installer is the screen saying "take the full installer instead".
  if (plannedKind(st) === 'app' && !(opts && opts.installer)) {
    return downloadApp(onProgress, shouldAbort);
  }
  // One file, the installer. opts.installer is still accepted so an older caller does not break,
  // but there is nothing else to choose now.
  const chosen = { name: st.assetName, url: st.assetUrl, size: Number(st.assetSize || 0) };
  if (!chosen.url || !chosen.name) return { ok: false, error: 'no file to download' };

  // This version is already on disk and still matches its published hash: say so instead of
  // spending the bandwidth again. The caller shows it as ready to install.
  const stored = await storedUpdate(st.latestVersion, chosen.name, st.sumsUrl);
  if (stored) {
    return { ok: true, reused: true, file: stored.path, bytes: stored.size, sha256: stored.sha256, version: stored.version, kind: 'installer' };
  }

  const dir = path.join(paths.base, 'Updates');
  paths.ensure();
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  const dest = path.join(dir, chosen.name);
  const tmp = dest + '.part';
  const hash = crypto.createHash('sha256');
  let received = 0;

  try {
    assertSafe(chosen.url);
    await new Promise((resolve, reject) => {
      const req = https.get(chosen.url, { headers: { 'User-Agent': UA }, timeout: 30000 }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          // One redirect: GitHub sends the asset to its CDN. The scheme and host are checked
          // there too, so this cannot be walked onto plain http or a stranger's server.
          try { assertSafe(res.headers.location); } catch (e) { return reject(e); }
          return https.get(res.headers.location, { headers: { 'User-Agent': UA }, timeout: 30000 }, handle).on('error', reject);
        }
        handle(res);
      });
      function handle(res) {
        // Name the file that failed. This said "for the installer" whatever it was fetching, so a
        // patch that 404'd told the person the installer had failed, right above a line offering
        // them the installer.
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode + ' for ' + chosen.name)); }
        const total = Number(res.headers['content-length'] || chosen.size || 0);
        const out = fs.createWriteStream(tmp);
        res.on('data', (c) => {
          if (shouldAbort()) { req.destroy(new Error('cancelled')); return; }
          received += c.length;
          try { netcount.bytes(hostOf(chosen.url), c.length); } catch (_) {}
          hash.update(c);
          onProgress({ received, total });
        });
        res.pipe(out);
        out.on('finish', () => out.close(() => resolve()));
        out.on('error', reject);
        res.on('error', reject);
      }
      req.on('timeout', () => req.destroy(new Error('the download timed out')));
      req.on('error', reject);
    });
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    return { ok: false, error: String((e && e.message) || e) };
  }

  const actual = hash.digest('hex');
  const expectedSize = Number(chosen.size || 0);
  if (expectedSize && received < expectedSize) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    return { ok: false, error: 'the download stopped early: ' + received + ' of ' + expectedSize + ' bytes' };
  }

  // The published sums file is the only thing that decides whether this file is the one
  // that was built. No sums file, no install.
  let expected = '';
  if (st.sumsUrl) {
    try {
      const sums = await get(st.sumsUrl, { headers: { Accept: 'text/plain' } });
      const map = parseSums(sums.body.toString('utf8'));
      expected = map.get(String(chosen.name).toLowerCase()) || '';
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch (_) {}
      return { ok: false, error: 'the hash file could not be read: ' + ((e && e.message) || e) };
    }
  }
  if (!expected) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    return { ok: false, error: 'the release has no SHA256SUMS.txt entry for ' + chosen.name };
  }
  if (expected !== actual) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    return { ok: false, error: 'the downloaded file does not match its published hash', expected, actual };
  }
  try { fs.renameSync(tmp, dest); } catch (e) { return { ok: false, error: 'could not keep the download: ' + e.message }; }
  writeState({ downloadedAt: new Date().toISOString(), downloadedFile: dest, downloadedSha256: actual, downloadedKind: 'installer' });
  // Kept, and remembered: the version, the file, its size, its hash and when it came down.
  downloads.record({
    version: st.latestVersion,
    name: chosen.name,
    size: received,
    sha256: actual,
    at: new Date().toISOString(),
    path: dest
  });
  return { ok: true, file: dest, bytes: received, sha256: actual, version: st.latestVersion, kind: 'installer' };
}

/**
 * Run the verified installer silently. The caller restarts POOF afterwards.
 * The hash is checked again here, from the file on disk, so a swapped file cannot slip in
 * between the download and the run.
 */
function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (c) => h.update(c));
    stream.on('error', reject);
    stream.on('end', () => resolve(h.digest('hex')));
  });
}

/**
 * Start the installer with its own window - the same Next / Update / Finish a first install runs,
 * ending with Run - and return at once. The caller quits POOF so the installer can replace the
 * files that are running; the wizard's own Finish page starts the new version.
 */
async function install(file) {
  const st = readState();
  if (!file || !fs.existsSync(file)) return { ok: false, error: 'the installer is not on disk' };
  if (!st.downloadedSha256) return { ok: false, error: 'this file was never verified' };
  let hash;
  try { hash = await hashFile(file); } catch (e) { return { ok: false, error: 'the installer could not be read: ' + ((e && e.message) || e) }; }
  if (hash !== st.downloadedSha256) return { ok: false, error: 'the installer changed on disk after it was verified' };
  // No arguments: the installer's own window, exactly as a first install. No /S anywhere, so
  // there is no path left that replaces the app without a window he can see and stop.
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, [], { detached: true, stdio: 'ignore', windowsHide: false });
    } catch (e) {
      return resolve({ ok: false, error: String((e && e.message) || e) });
    }
    child.on('error', (e) => resolve({ ok: false, error: String((e && e.message) || e) }));
    try { child.unref(); } catch (_) {}
    // Started is what this can honestly report: the wizard owns the rest, and the version it
    // installs is proved by the app that starts from its Finish page.
    resolve({ ok: true, ui: true, pid: child.pid || 0, file });
  });
}

/**
 * Can this process write into the app folder? A per-machine install under Program Files
 * cannot, and that is the case that has to go through the elevated helper instead.
 */
function canWrite(dir) {
  const probe = path.join(dir, '.poof-write-' + Date.now());
  try {
    fs.writeFileSync(probe, 'x');
    fs.rmSync(probe, { force: true });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Put a verified app zip on disk as a new version, and point POOF at it.
 *
 * The version that is running is never moved and never deleted: its folder stays exactly where it
 * is, so the process that is reading those files is not disturbed, and so a failed update has
 * something to fall back to. The steps are:
 *
 *   1. unpack into versions\.staging-<time>, which nothing reads
 *   2. check the tree is a POOF that can start
 *   3. move it to versions\<version>
 *   4. run that version's own selftest - the new build proves it starts before anything points at it
 *   5. flip current.json to the new version, atomically
 *
 * A failure at 1-4 deletes the staged folder, leaves the pointer alone, and leaves the running
 * version untouched. That is the whole point: the worst case is the version he already had.
 */
async function installVersion(file, base, opts = {}) {
  const st = readState();
  const dir = base ? path.resolve(String(base)) : '';
  if (!file || !fs.existsSync(file)) return { ok: false, error: 'the update is not on disk' };
  if (!st.downloadedSha256) return { ok: false, error: 'this file was never verified' };
  // resources\app holds the launcher, the pointer and the versions. An install made before this
  // layout has the app itself in that folder, and an app zip cannot turn one into the other
  // without moving the files that are running - which is the thing this design exists to stop.
  const versionsDir = dir ? path.join(dir, 'versions') : '';
  if (!dir || !fs.existsSync(path.join(dir, 'launcher.js')) || !fs.existsSync(versionsDir)) {
    return {
      ok: false,
      stage: 'layout',
      code: 'needs-installer',
      error: 'this install predates the safe updater: install the new Setup once, and updates work from then on'
    };
  }
  let hash;
  try { hash = await hashFile(file); } catch (e) { return { ok: false, error: 'the update could not be read: ' + ((e && e.message) || e) }; }
  if (hash !== st.downloadedSha256) return { ok: false, error: 'the update changed on disk after it was verified' };

  const staging = path.join(versionsDir, '.staging-' + Date.now());
  const cleanup = (p) => { try { fs.rmSync(p, { recursive: true, force: true }); } catch (_) {} };
  let version = '';
  try {
    const zip = require('./zip');
    try {
      zip.extract(file, staging);
    } catch (e) {
      cleanup(staging);
      return { ok: false, stage: 'extract', error: 'the update could not be unpacked: ' + ((e && e.message) || e) };
    }
    for (const need of ['package.json', path.join('electron', 'main.js'), path.join('core', 'update.js'),
      path.join('core', 'ps.js'), path.join('ui', 'index.html'), path.join('ui', 'style.css'),
      path.join('ps', 'admin.ps1'), path.join('ps', 'signature.ps1')]) {
      if (!fs.existsSync(path.join(staging, need))) throw new Error('the update is missing ' + need);
    }
    try { version = String(JSON.parse(fs.readFileSync(path.join(staging, 'package.json'), 'utf8')).version || ''); } catch (_) { version = ''; }
    if (!version || !/^\d+\.\d+\.\d+/.test(version)) throw new Error('the update does not say which version it is');
    if (!isNewer(version, st.latestVersion || version) && String(version) !== String(st.latestVersion)) {
      throw new Error('the update is ' + version + ', not the ' + st.latestVersion + ' that was checked');
    }
    // A test can stop the helper at a chosen step. Nothing sets this in a real install; it exists
    // so "the helper died mid-update" can be tested for real instead of imagined.
    if (process.env.POOF_UPDATE_STOP_AT === 'after-extract') process.exit(9);
    const target = path.join(versionsDir, version);
    cleanup(target);
    fs.renameSync(staging, target);

    // The new build proves itself before anything points at it. This is the check the old design
    // could not do: it had no way to run the new files without making them the live app.
    const proof = await (typeof opts.prove === 'function' ? opts.prove(dir, version) : proveVersion(dir, version));
    if (!proof.ok) {
      // A killed process can hold its files for a moment; the folder is retried rather than left
      // behind, and a leftover would be pruned on the next start anyway.
      for (let i = 0; i < 10; i++) {
        cleanup(target);
        if (!fs.existsSync(target)) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      return {
        ok: false,
        stage: 'selftest',
        error: 'the new version did not start on this machine (' + proof.why + '), so POOF kept ' + (st.currentVersion || 'the version it had'),
        version
      };
    }

    if (process.env.POOF_UPDATE_STOP_AT === 'before-pointer') process.exit(9);
    const pointer = readPointer(dir);
    // The version it replaces is the one that was running, never itself: a reinstall of the same
    // version has nothing to fall back to.
    const current = String(pointer.version || st.currentVersion || '');
    writePointer(dir, { version, previous: current && current !== version ? current : '' });
    return { ok: true, version, previous: pointer.version || '', dir: target, proof };
  } catch (e) {
    cleanup(staging);
    return { ok: false, error: 'the update could not be put in place: ' + ((e && e.message) || e), stage: 'swap' };
  }
}

/** The launcher's pointer: which version POOF starts, and which one it replaced. */
function readPointer(base) {
  try { return JSON.parse(fs.readFileSync(path.join(base, 'current.json'), 'utf8')) || {}; } catch (_) { return {}; }
}

function writePointer(base, data) {
  const file = path.join(base, 'current.json');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return data;
}

/**
 * Run a version's own selftest without making it the live version: the launcher takes
 * --poof-version and loads that folder instead of the pointer's.
 */
function proveVersion(base, version) {
  return new Promise((resolve) => {
    // POOF.exe, which sits two folders above resources\app. When this runs inside the app,
    // process.execPath is already that file; when a test drives it from node, it is not.
    const guess = path.resolve(base, '..', '..', 'POOF.exe');
    const exe = process.env.POOF_EXE
      || (/POOF\.exe$/i.test(process.execPath) ? process.execPath : (fs.existsSync(guess) ? guess : process.execPath));
    const started = Date.now();
    let child;
    try {
      child = spawn(exe, ['--poof-version=' + version, '--selftest', '--disable-gpu'], { windowsHide: true, stdio: 'ignore' });
    } catch (e) {
      return resolve({ ok: false, why: String((e && e.message) || e) });
    }
    const timer = setTimeout(() => {
      // Electron starts child processes of its own, so killing the parent is not enough to let go
      // of the files: the tree is killed and given a moment before the caller removes the folder.
      try { require('child_process').execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 20000 }); } catch (_) {}
      try { child.kill(); } catch (_) {}
      setTimeout(() => resolve({ ok: false, why: 'its selftest did not finish in 180s' }), 1500);
    }, 180000);
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, why: String((e && e.message) || e) }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, why: code === 0 ? '' : 'its selftest exited with ' + code, code, ms: Date.now() - started });
    });
  });
}

/** Keep the version that is running and the one it replaced; a third is an old install. */
function pruneVersions(base, keep = 2) {
  const versionsDir = path.join(base || '', 'versions');
  const pointer = readPointer(base || '');
  const wanted = [pointer.version, pointer.previous].filter(Boolean).map(String);
  let left = [];
  try { left = fs.readdirSync(versionsDir); } catch (_) { return { removed: [] }; }
  const removed = [];
  for (const name of left) {
    if (wanted.indexOf(name) !== -1) continue;
    try { fs.rmSync(path.join(versionsDir, name), { recursive: true, force: true }); removed.push(name); } catch (_) {}
  }
  return { removed, kept: wanted.slice(0, keep) };
}

/**
 * How many times this version has started and drawn its window. A version that has done it twice
 * is trusted, and only then is the one it replaced removed: a version that starts once and dies
 * on the second launch is not a version worth keeping.
 */
function countStart(dir) {
  const file = path.join(String(dir || ''), '.starts');
  let n = 0;
  try { n = Number(JSON.parse(fs.readFileSync(file, 'utf8')).count) || 0; } catch (_) { n = 0; }
  n += 1;
  try { fs.writeFileSync(file, JSON.stringify({ count: n, at: new Date().toISOString() }), 'utf8'); } catch (_) {}
  return n;
}

/** A failed update is recorded so the next launch can say so instead of staying silent. */
function noteFailure(error) {
  try {
    paths.ensure();
    fs.writeFileSync(path.join(paths.base, 'update-failed.json'), JSON.stringify({ at: new Date().toISOString(), error: String(error || 'unknown') }), 'utf8');
  } catch (_) {}
}

function takeFailure() {
  const f = path.join(paths.base, 'update-failed.json');
  try {
    if (!fs.existsSync(f)) return null;
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    fs.rmSync(f, { force: true });
    return data;
  } catch (_) { return null; }
}

/**
 * Start a helper as administrator. Nothing with a space in it is put on the command line: the
 * PowerShell is sent as -EncodedCommand (base64 UTF-16LE), so no quoting rule of any shell
 * applies, and the helper's arguments live in update-request.json instead of in the line.
 *
 * It does not wait. PowerShell's -Wait also waits for the processes the helper starts, so a
 * helper that relaunches POOF never returns and the window hangs on "installing".
 */
function spawnElevated(exe, args) {
  return new Promise((resolve) => {
    let child;
    try {
      const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";
      const commandLine = (args || []).map((a) => '"' + String(a).replace(/"/g, '\\"') + '"').join(' ');
      const script = [
        "$ErrorActionPreference = 'Stop'",
        'try {',
        '  $p = Start-Process -FilePath ' + psQuote(exe) +
          (commandLine ? ' -ArgumentList ' + psQuote(commandLine) : '') +
          ' -Verb RunAs -PassThru',
        "  Write-Output ('started:' + $p.Id)",
        '  exit 0',
        '} catch {',
        "  Write-Output ('refused:' + $_.Exception.Message)",
        '  exit 2',
        '}'
      ].join('\r\n');
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      child = require('child_process').spawn('powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true });
    } catch (e) {
      return resolve({ ok: false, error: String((e && e.message) || e) });
    }
    // stdout carries the one line this launcher writes. stderr is only used when stdout has
    // nothing useful, because PowerShell puts its own progress noise there as CLIXML.
    let out = '';
    let err = '';
    if (child.stdout) child.stdout.on('data', (c) => { out += String(c); });
    if (child.stderr) child.stderr.on('data', (c) => { err += String(c); });
    child.on('error', (e) => resolve({ ok: false, error: String((e && e.message) || e) }));
    child.on('close', (code) => {
      const text = (out.trim() || (/started:\d+|refused:/.test(err) ? err.trim() : ''));
      const noise = err.replace(/<Objs[\s\S]*$/m, '').trim();
      const refused = /refused:([\s\S]*)/.exec(text);
      if (refused) {
        return resolve({
          ok: false,
          refused: true,
          code,
          error: 'Windows did not allow the administrator prompt: ' + refused[1].trim()
        });
      }
      if (code !== 0) {
        const detail = text || noise;
        return resolve({ ok: false, code, error: 'the administrator prompt closed without starting the update' + (detail ? ': ' + detail : '') });
      }
      const started = /started:(\d+)/.exec(text);
      resolve({ ok: true, pid: started ? Number(started[1]) : 0, output: text });
    });
  });
}

function cancel() {
  // The download loop watches shouldAbort; this is the flag the IPC flips.
  cancel.flag = true;
}

/* ---------------- the small update ---------------- */

/**
 * Fetch the manifest and the payload for the version on offer.
 *
 * The payload is one archive of every file the version is made of, so a person who skipped two
 * versions is not stranded on a diff against the release before this one: the manifest says what
 * the version should look like, and the app takes from the archive only what it does not already
 * have. Both files are checked against the release's own SHA256SUMS.txt when it lists them.
 */
async function downloadApp(onProgress = () => {}, shouldAbort = () => false) {
  const st = readState();
  if (!st.appAssetUrl || !st.manifestUrl) return { ok: false, error: 'this release carries no small update, only the installer' };
  const dir = path.join(paths.base, 'Updates');
  paths.ensure();
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}

  let sums = new Map();
  if (st.sumsUrl) {
    try {
      const res = await get(st.sumsUrl, { headers: { Accept: 'text/plain' } });
      sums = parseSums(res.body.toString('utf8'));
    } catch (e) { return { ok: false, error: 'the hash file could not be read: ' + ((e && e.message) || e) }; }
  }

  let manifest = null;
  try {
    const res = await get(st.manifestUrl, { headers: { Accept: 'application/json' } });
    const raw = res.body;
    const wantManifest = sums.get(String(st.manifestName || '').toLowerCase());
    if (!wantManifest) return { ok: false, error: 'the release has no SHA256SUMS.txt entry for ' + st.manifestName };
    if (appupdate.sha256Of(raw) !== wantManifest) return { ok: false, error: 'the manifest does not match its published hash' };
    manifest = JSON.parse(raw.toString('utf8'));
    if (!manifest || !Array.isArray(manifest.files) || !manifest.files.length) throw new Error('the manifest names no files');
  } catch (e) {
    return { ok: false, error: 'the manifest could not be read: ' + ((e && e.message) || e) };
  }
  if (shouldAbort()) return { ok: false, error: 'cancelled' };

  const zipFile = path.join(dir, String(st.appAssetName || ('app-' + manifest.version + '.zip')));
  const tmp = zipFile + '.part';
  let received = 0;
  try {
    const res = await get(st.appAssetUrl, { headers: { Accept: 'application/octet-stream' } });
    const body = res.body;
    if (shouldAbort()) return { ok: false, error: 'cancelled' };
    received = body.length;
    const got = appupdate.sha256Of(body);
    const expected = sums.get(String(st.appAssetName || '').toLowerCase());
    if (expected && expected !== got) return { ok: false, error: 'the downloaded payload does not match its published hash' };
    if (!expected) return { ok: false, error: 'the release has no SHA256SUMS.txt entry for ' + st.appAssetName };
    fs.writeFileSync(tmp, body);
    try { fs.renameSync(tmp, zipFile); } catch (_) { fs.copyFileSync(tmp, zipFile); fs.rmSync(tmp, { force: true }); }
    onProgress({ received, total: Number(st.appAssetSize) || received });
    try { netcount.bytes(hostOf(st.appAssetUrl), received); } catch (_) {}
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    return { ok: false, error: String((e && e.message) || e) };
  }

  writeState({ downloadedAt: new Date().toISOString(), downloadedFile: zipFile, downloadedKind: 'app', downloadedVersion: String(manifest.version || '') });
  try {
    downloads.record({
      version: String(manifest.version || st.latestVersion || ''),
      name: path.basename(zipFile),
      size: received,
      sha256: appupdate.sha256Of(fs.readFileSync(zipFile)),
      at: new Date().toISOString(),
      path: zipFile
    });
  } catch (_) {}
  return { ok: true, kind: 'app', file: zipFile, bytes: received, version: String(manifest.version || ''), manifest };
}

/**
 * Put the version on disk beside the one that is running, verify it, then point at it.
 *
 * Nothing here touches the running version: the files are hardlinked where they are unchanged
 * and written where they are not, the whole tree is hashed against the manifest, and only then
 * is the pointer replaced. A folder that does not verify is removed and the caller is told why.
 */
async function installApp(o) {
  const st = readState();
  const versionsDir = o.versionsDir;
  const pointerFile = o.pointerFile;
  const currentDir = o.currentDir;
  if (!versionsDir || !pointerFile || !currentDir) return { ok: false, error: 'the install layout is not known' };
  if (!st.downloadedFile || !fs.existsSync(st.downloadedFile)) return { ok: false, error: 'the update is not on disk' };

  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(o.manifestFile, 'utf8'));
  } catch (_) {
    // No manifest beside the installed version: measure it. Slower, and the same answer.
    try { manifest = await appupdate.manifestOf(currentDir, o.currentVersion); } catch (e) { return { ok: false, error: 'what is installed could not be read: ' + ((e && e.message) || e) }; }
  }
  if (!manifest || !manifest.files || !manifest.files.length) return { ok: false, error: 'what is installed could not be read' };

  // The manifest of the version being installed. It comes from the release, or - for the rig,
  // which proves the failure paths with a payload it builds itself - from the caller.
  let remote = o.remote || null;
  if (!remote) {
    try {
      const res = await get(st.manifestUrl, { headers: { Accept: 'application/json' } });
      remote = JSON.parse(res.body.toString('utf8'));
    } catch (e) { return { ok: false, error: 'the manifest could not be read: ' + ((e && e.message) || e) }; }
  }
  if (!remote || !Array.isArray(remote.files) || !remote.files.length) return { ok: false, error: 'the manifest names no files' };
  if (!isNewer(remote.version, manifest.version)) return { ok: false, error: 'the version on offer is not newer than the one installed' };

  const newDir = path.join(versionsDir, String(remote.version));
  const plan = appupdate.plan(manifest, remote);
  const staged = await appupdate.stage({ currentDir, newDir, manifest: remote, zipFile: st.downloadedFile });
  if (!staged.ok) return { ok: false, error: staged.error, plan };

  // The trial mark goes in before the pointer moves. If the new version never reports itself
  // ready, the mark is still there on the next start and the launcher knows what happened.
  try { fs.writeFileSync(path.join(newDir, '.trial'), JSON.stringify({ at: new Date().toISOString(), from: manifest.version }), 'utf8'); } catch (_) {}
  try {
    await appupdate.swapPointer(pointerFile, { version: String(remote.version), previous: String(manifest.version) });
  } catch (e) {
    try { fs.rmSync(newDir, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, error: 'the version could not be switched over: ' + ((e && e.message) || e) };
  }
  return { ok: true, version: String(remote.version), previous: String(manifest.version), plan, linked: staged.linked, written: staged.written, dir: newDir };
}

module.exports = { check, dot, download, install, downloadApp, installApp, SMALL_UPDATE_READY, plannedKind, countStart, installVersion, proveVersion, pruneVersions, readPointer, writePointer, noteFailure, takeFailure, canWrite, spawnElevated, hashFile, fetchText, readState, writeState, isNewer, parseSums, storedUpdate, stateFile, REPO, cancel, assertSafe, HOSTS, pickAssets, head, latestTag, liveCheck, tagFromUrl, LATEST_PAGE, requestFile, writeRequest, readRequest, clearRequest, waitForExit };
