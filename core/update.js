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

const REPO = 'Abdelrhman41620/poof';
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
  const appZip = picked.appZip;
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
    appAssetName: appZip ? appZip.name : '',
    appAssetUrl: appZip ? appZip.browser_download_url : '',
    appAssetSize: appZip ? appZip.size : 0,
    sumsUrl: sums ? sums.browser_download_url : ''
  };
  // firstSeenAt is when he first saw this version offered, and it is what turns the dot red.
  if (newer && prev.latestVersion !== patch.latestVersion) patch.firstSeenAt = now;
  if (!newer) patch.firstSeenAt = '';
  const st = writeState(patch);

  // Is this exact version already on disk? Only an answer when the file is there and its
  // hash still matches the sums published beside it: a file that changed, or a release that
  // was rebuilt under the same tag, is deleted and fetched again rather than trusted.
  const downloaded = await storedUpdate(patch.latestVersion, appZip ? appZip.name : (setup ? setup.name : ''), patch.sumsUrl);

  return {
    ok: true,
    current,
    latest: patch.latestVersion,
    newer,
    firstSeenAt: st.firstSeenAt || '',
    asset: setup ? { name: setup.name, url: setup.browser_download_url, size: setup.size } : null,
    app: appZip ? { name: appZip.name, url: appZip.browser_download_url, size: appZip.size } : null,
    // What will actually be downloaded: the small app zip when the release has one.
    kind: picked.kind,
    size: picked.size,
    sums: sums ? { name: sums.name, url: sums.browser_download_url } : null,
    notes: patch.releaseNotes,
    releaseUrl: patch.releaseUrl,
    downloaded,
    error: newer && !setup && !appZip ? 'the release has no files attached' : ''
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
  const appZip = list.find((a) => /^POOF-App-.*\.zip$/i.test(String((a && a.name) || ''))) || null;
  const sums = list.find((a) => /^SHA256SUMS\.txt$/i.test(String((a && a.name) || ''))) || null;
  return {
    setup,
    appZip,
    sums,
    kind: appZip ? 'app' : 'installer',
    size: appZip ? Number(appZip.size) || 0 : (setup ? Number(setup.size) || 0 : 0),
    name: appZip ? appZip.name : (setup ? setup.name : '')
  };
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
async function download(currentVersion, onProgress = () => {}, shouldAbort = () => false) {
  const st = readState();
  // The app zip first: the Electron runtime is already on disk and never needs downloading
  // again. The installer stays as the fallback for a release that has no app zip.
  const useApp = !!(st.appAssetUrl && st.appAssetName);
  const chosen = useApp
    ? { name: st.appAssetName, url: st.appAssetUrl, size: Number(st.appAssetSize || 0) }
    : { name: st.assetName, url: st.assetUrl, size: Number(st.assetSize || 0) };
  if (!chosen.url || !chosen.name) return { ok: false, error: 'no file to download' };

  // This version is already on disk and still matches its published hash: say so instead of
  // spending the bandwidth again. The caller shows it as ready to install.
  const stored = await storedUpdate(st.latestVersion, chosen.name, st.sumsUrl);
  if (stored) {
    return { ok: true, reused: true, file: stored.path, bytes: stored.size, sha256: stored.sha256, version: stored.version, kind: useApp ? 'app' : 'installer' };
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
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode + ' for the installer')); }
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
  writeState({ downloadedAt: new Date().toISOString(), downloadedFile: dest, downloadedSha256: actual, downloadedKind: useApp ? 'app' : 'installer' });
  // Kept, and remembered: the version, the file, its size, its hash and when it came down.
  downloads.record({
    version: st.latestVersion,
    name: chosen.name,
    size: received,
    sha256: actual,
    at: new Date().toISOString(),
    path: dest
  });
  return { ok: true, file: dest, bytes: received, sha256: actual, version: st.latestVersion, kind: useApp ? 'app' : 'installer' };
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
 * Run the installer and WAIT for it. The caller is a small helper process, not the app:
 * the running POOF holds its own exe open, and the installer has to replace it.
 */
async function install(file) {
  const st = readState();
  if (!file || !fs.existsSync(file)) return { ok: false, error: 'the installer is not on disk' };
  if (!st.downloadedSha256) return { ok: false, error: 'this file was never verified' };
  let hash;
  try { hash = await hashFile(file); } catch (e) { return { ok: false, error: 'the installer could not be read: ' + ((e && e.message) || e) }; }
  if (hash !== st.downloadedSha256) return { ok: false, error: 'the installer changed on disk after it was verified' };
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, ['/S'], { detached: false, stdio: 'ignore', windowsHide: true });
    } catch (e) {
      return resolve({ ok: false, error: String((e && e.message) || e) });
    }
    // No timer that calls a slow install a success: the exit code is the answer, however long
    // it takes, and the helper only starts POOF again after that.
    child.on('error', (e) => resolve({ ok: false, error: String((e && e.message) || e) }));
    child.on('close', (code) => resolve({ ok: code === 0, code, error: code === 0 ? '' : 'the installer exited with ' + code }));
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
 * Replace the app files with the ones in the verified zip. Nothing outside the app folder
 * is touched, and the archive is checked against the hash recorded at download time.
 */
async function installApp(file, appDir) {
  const st = readState();
  if (!file || !fs.existsSync(file)) return { ok: false, error: 'the update is not on disk' };
  if (!st.downloadedSha256) return { ok: false, error: 'this file was never verified' };
  // Never move a folder that is not POOF. A cut path once pointed this at C:\Program, and the
  // only thing that stopped it was that no such folder existed.
  const dir = appDir ? path.resolve(String(appDir)) : '';
  if (!dir || !fs.existsSync(path.join(dir, 'package.json')) || !fs.existsSync(path.join(dir, 'core', 'update.js'))) {
    return { ok: false, error: 'that is not the POOF app folder: ' + (dir || '(empty)'), stage: 'guard' };
  }
  let hash;
  try { hash = await hashFile(file); } catch (e) { return { ok: false, error: 'the update could not be read: ' + ((e && e.message) || e) }; }
  if (hash !== st.downloadedSha256) return { ok: false, error: 'the update changed on disk after it was verified' };

  // Never unpack over the running app. It goes into a sibling folder, is checked, and only
  // then is the old folder moved aside. A failure at any step puts the old one back, so a
  // half-written update can never be what starts next.
  const next = dir + '.new';
  const previous = dir + '.old';
  const cleanup = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} };

  cleanup(next);
  try {
    const zip = require('./zip');
    const out = zip.extract(file, next);
    // The unpacked tree has to be a POOF that can actually start, which includes the
    // PowerShell scripts every core module calls.
    for (const need of ['package.json', path.join('electron', 'main.js'), path.join('core', 'update.js'),
      path.join('core', 'ps.js'), path.join('ui', 'index.html'), path.join('ui', 'style.css'),
      path.join('ps', 'admin.ps1'), path.join('ps', 'signature.ps1')]) {
      if (!fs.existsSync(path.join(next, need))) throw new Error('the update is missing ' + need);
    }
    cleanup(previous);
    // The old build may still be closing. A rename that fails because a file is briefly open is
    // retried before it is called a failure.
    let moved = null;
    for (let i = 0; i < 10; i++) {
      try {
        fs.renameSync(dir, previous);
        moved = null;
        break;
      } catch (e) {
        moved = e;
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    if (moved) {
      cleanup(next);
      return { ok: false, error: 'the app folder could not be moved aside: ' + ((moved && moved.message) || moved), stage: 'swap' };
    }
    try {
      fs.renameSync(next, dir);
    } catch (e) {
      // Put the old build back where it was. This is the step that keeps POOF working, so it
      // is tried three ways and its failure is reported, never swallowed.
      const restore = restoreTree(previous, dir);
      cleanup(next);
      return {
        ok: false,
        error: 'the update could not be put in place: ' + ((e && e.message) || e) + (restore.ok ? '' : ' and the old build could not be restored: ' + restore.error),
        stage: 'swap',
        restored: restore.ok
      };
    }
    return { ok: true, files: out.files.length, bytes: out.bytes, dir, previous };
  } catch (e) {
    cleanup(next);
    return { ok: false, error: 'the update could not be unpacked: ' + ((e && e.message) || e), stage: 'extract' };
  }
}

/** Put the previous tree back, by rename, then by copy, and say whether it worked. */
function restoreTree(previous, appDir) {
  try { if (fs.existsSync(appDir)) fs.rmSync(appDir, { recursive: true, force: true }); } catch (_) {}
  for (let i = 0; i < 3; i++) {
    try { fs.renameSync(previous, appDir); return { ok: true, how: 'rename' }; } catch (_) {}
  }
  try {
    fs.cpSync(previous, appDir, { recursive: true, force: true });
    return { ok: true, how: 'copy' };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/** Called at startup: the previous version's folder is only kept until the new one runs. */
function cleanupPrevious(appDir) {
  try { fs.rmSync(appDir + '.old', { recursive: true, force: true }); } catch (_) {}
  try { fs.rmSync(appDir + '.new', { recursive: true, force: true }); } catch (_) {}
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

module.exports = { check, dot, download, install, installApp, cleanupPrevious, noteFailure, takeFailure, canWrite, spawnElevated, hashFile, fetchText, readState, writeState, isNewer, parseSums, storedUpdate, stateFile, REPO, cancel, assertSafe, HOSTS, pickAssets, head, latestTag, liveCheck, tagFromUrl, LATEST_PAGE, requestFile, writeRequest, readRequest, clearRequest, waitForExit };
