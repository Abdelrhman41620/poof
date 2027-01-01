'use strict';

/* A page opened with ?demo= is a demo page: it uses the demo data even when the real app is
 * underneath it, because a demo frame has to be the state it claims. Nothing else changes. */
const api = (location.search.indexOf('demo=') !== -1 && window.__mock)
  ? window.__mock
  : (window.poof || window.__mock || null);
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function icon(id, cls) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  if (cls) s.setAttribute('class', cls);
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#' + id);
  s.appendChild(u);
  return s;
}

const S = {
  apps: [],
  // A demo page is a picture of one screen, and those screens are built on the list: the demo
  // pages open there. The real app opens on its home screen.
  view: (typeof location !== 'undefined' && String(location.search).indexOf('demo=') !== -1) ? 'library:all' : 'home',
  cat: 'all',
  q: '',
  selected: null,
  checked: new Set(),
  plan: null,
  running: false,
  admin: false,
  // Until Windows has answered, the app does not know whether it has rights. Saying it has none
  // while the answer is still coming is the first thing he would read, and it would be a lie.
  adminKnown: false,
  skipRestorePoint: false,
  settings: { language: 'en', animations: true, sound: true, deleteMode: 'quarantine7', restorePoint: true, registryBackup: true, confirmRisky: true, startWithWindows: false, tray: true, quarantineDir: '' },
  tools: { startup: null, services: null, tasks: null, quarantine: null },
  sweep: {
    state: 'idle', items: [], sel: new Set(), result: null, refs: null, shown: { bytes: 0, items: 0 },
    filter: '', clean: {}, cleanDone: 0, cleanTotal: 0, cleanCurrent: '',
    progress: { pct: 0, phase: '', items: 0, bytes: 0, files: 0, current: '', elapsed: 0, drive: '' }
  },
  update: { dot: 'none', state: null, checking: false, downloading: false, progress: { received: 0, total: 0 }, live: null },
  // The Files page: what he dropped or chose, and what happened to it.
  files: { last: null, busy: false },
  live: null,
  downloads: null,
  reports: null,
  net: null
};

/* Every visible string goes through here. The English text is the key; the Arabic lives
 * in ui/i18n.js. A missing entry falls back to the English rather than to a blank, and
 * file paths, program names and drive letters are never translated. */
function t(s, vars) {
  const ar = (window.POOF_AR || {})[s];
  let out = (S.settings && S.settings.language === 'ar' && ar) ? ar : s;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
  return out;
}

/* Arabic does not count a noun with one form. Zero takes the singular, one takes the singular
 * after واحد, two takes the dual with no digit at all, three to ten take the plural, and eleven
 * and up go back to the singular in the accusative. English only needs a plural, but it needs
 * it from the same place, so every count in the window goes through this one function. */
const COUNT_FORMS = {
  items: { one: 'عنصر', two: 'عنصران', few: 'عناصر', many: 'عنصرًا', en: 'item' },
  folders: { one: 'مجلد', two: 'مجلدان', few: 'مجلدات', many: 'مجلدًا', en: 'folder' },
  files: { one: 'ملف', two: 'ملفان', few: 'ملفات', many: 'ملفًا', en: 'file' },
  keys: { one: 'مفتاح', two: 'مفتاحان', few: 'مفاتيح', many: 'مفتاحًا', en: 'key' },
  programs: { one: 'برنامج', two: 'برنامجان', few: 'برامج', many: 'برنامجًا', en: 'program' },
  entries: { one: 'مدخل', two: 'مدخلان', few: 'مدخلات', many: 'مدخلًا', en: 'entry' },
  services: { one: 'خدمة', two: 'خدمتان', few: 'خدمات', many: 'خدمةً', en: 'service' },
  tasks: { one: 'مهمة', two: 'مهمتان', few: 'مهام', many: 'مهمةً', en: 'task' },
  shortcuts: { one: 'اختصار', two: 'اختصاران', few: 'اختصارات', many: 'اختصارًا', en: 'shortcut' },
  reports: { one: 'تقرير', two: 'تقريران', few: 'تقارير', many: 'تقريرًا', en: 'report' }
};

function count(n, noun) {
  const num = Number(n) || 0;
  const f = COUNT_FORMS[noun];
  const arabic = S.settings && S.settings.language === 'ar';
  if (!f) return num.toLocaleString() + ' ' + t(noun);
  if (!arabic) return num.toLocaleString() + ' ' + (num === 1 ? f.en : t(noun));
  const rest = num % 100;
  if (num === 0) return '0 ' + f.one;
  if (num === 1) return f.one + ' واحد';
  if (num === 2) return f.two;
  if (rest >= 3 && rest <= 10) return num.toLocaleString() + ' ' + f.few;
  return num.toLocaleString() + ' ' + f.many;
}

/* A count line, in the shape its language counts in. The phrase comes whole from the
 * language table, so Arabic never gets an English plural rule glued onto it. */
function programCount(n) {
  const table = window.POOF_COUNT || {};
  const fn = (S.settings && S.settings.language === 'ar' && table.ar) || table.en;
  return fn ? fn(n) : n + ' programs on this machine';
}

function applyDirection() {
  const ar = S.settings && S.settings.language === 'ar';
  document.documentElement.lang = ar ? 'ar' : 'en';
  document.documentElement.dir = ar ? 'rtl' : 'ltr';
  document.body.classList.toggle('ar', ar);
  // The two pieces of text that live outside the rendered panels.
  const box = document.getElementById('search');
  if (box) box.placeholder = t('Search installed programs');
  const pill = document.getElementById('adminPill');
  if (pill && pill.querySelector('span')) {
    pill.querySelector('span').textContent = '';
    pill.title = S.admin ? t('Administrator') : t('Running without admin — click to restart');
  }
  const dz = document.getElementById('dzTitle');
  if (dz) dz.textContent = t('Drop to delete forever');
  const dzs = document.getElementById('dzSub');
  if (dzs) dzs.textContent = t('POOF deletes it from the disk. No Recycle Bin, nothing left behind.');
  const titles = [['wMin', 'Minimize'], ['wMax', 'Maximize'], ['wClose', 'Close']];
  titles.forEach(([id, key]) => {
    const b = document.getElementById(id);
    if (b) { b.title = t(key); b.setAttribute('aria-label', t(key)); }
  });
  if (typeof renderBanner === 'function') renderBanner();
}

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (!v) return '—';
  // Every unit goes through the table: a bare Latin B in Arabic is what made "144 B" read as "B 144".
  const u = [t('B'), t('KB'), t('MB'), t('GB'), t('TB')];
  let i = 0, x = v;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return (i === 0 ? x : x.toFixed(x < 10 ? 1 : 0)) + ' ' + u[i];
}
/* The download on the site is measured in decimal megabytes - 82.00 MB for 81,995,936 bytes -
 * so the update card says the same number, not 78 MB for the same file. A person comparing the
 * two numbers should not have to work out which one is lying. */
function fmtDownload(n) {
  const v = Number(n) || 0;
  if (!v) return '—';
  if (v < 1e6) return fmtBytes(v);
  return (v / 1e6).toFixed(2) + ' ' + t('MB');
}
/* A size that is zero is a size, not a missing number: "0 B" says what was measured, where a
 * dash reads as something that failed. */
function fmtSize(n) {
  const v = Number(n) || 0;
  return v ? fmtBytes(v) : '0 ' + t('B');
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/* An installed date is a date, so it is written in the language the window is in. The day and
 * the year are numbers either way; only the month is a word. */
function fmtDate(s) {
  const v = String(s || '');
  if (/^\d{8}$/.test(v)) {
    const m = MONTHS[+v.slice(4, 6) - 1] || '';
    return v.slice(6, 8) + ' ' + (m ? t(m) : '') + ' ' + v.slice(0, 4);
  }
  return v || '—';
}
function initials(name) {
  const words = String(name || '').replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w && /^[A-Za-z]/.test(w));
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
const TILE = ['#5b6ee1', '#3f8f6b', '#b4623a', '#7a5bc9', '#3d7fa8', '#a8503f', '#8a6d3f'];
function tile(i) { return TILE[i % TILE.length]; }

/* The letter a program with no icon to give is drawn with. Latin or Arabic: the first letter or
 * digit of its name, and a question mark only when the name has neither. */
function initialsOf(name) {
  const cleaned = String(name || '').replace(/[^0-9A-Za-z\u0600-\u06FF]/g, '');
  return (cleaned.charAt(0) || '?').toUpperCase();
}

/* One global scroll listener: while the wheel or the scrollbar is moving, entrance
 * animations are suppressed, so a repainted row is drawn at full opacity immediately. */
function watchScrolling() {
  let timer = 0;
  const onScroll = () => {
    document.body.classList.add('scrolling');
    clearTimeout(timer);
    timer = setTimeout(() => document.body.classList.remove('scrolling'), 160);
  };
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('wheel', onScroll, { passive: true });
  window.addEventListener('touchmove', onScroll, { passive: true });
}

function toast(msg, vars) {
  const n = $('#toast');
  // The text is translated here, so a call site never has to remember to do it.
  n.textContent = t(msg, vars);
  n.classList.add('on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => n.classList.remove('on'), 2400);
}

/* ---------------- rail ---------------- */
const RAIL = [
  { group: 'home', label: '', items: [
    { id: 'home', icon: 'i-home', key: 'home', label: t('Home') }
  ] },
  { group: 'programs', label: t('Programs'), items: [
    { id: 'library:all', icon: 'i-grid', key: 'all', label: t('All programs') },
    { id: 'library:apps', icon: 'i-app', key: 'apps', label: t('Default apps') },
    { id: 'library:system', icon: 'i-win', key: 'windows', label: t('Windows') },
    { id: 'library:store', icon: 'i-store', key: 'store', label: t('App Store') }
  ] },
  { group: 'tools', label: t('Tools'), items: [
    { id: 'files', icon: 'i-folder', key: 'files', label: t('Files') },
    { id: 'sweep', icon: 'i-broom', key: 'sweep', label: t('Sweep') },
    { id: 'tool:startup', icon: 'i-bolt', key: 'startup', label: t('Startup') },
    { id: 'tool:services', icon: 'i-wrench', key: 'services', label: t('Services') },
    { id: 'tool:tasks', icon: 'i-clock', key: 'tasks', label: t('Scheduled tasks') },
    { id: 'tool:pending', icon: 'i-refresh', key: 'pending', label: t('Pending reboot') },
    { id: 'tool:leftovers', icon: 'i-spark', key: 'leftovers', label: t('Leftovers') }
  ] },
  { group: 'safety', label: t('Safety'), items: [
    { id: 'quarantine', icon: 'i-shield', key: 'quarantine', label: t('Quarantine') },
    { id: 'reports', icon: 'i-doc', key: 'reports', label: t('Reports') }
  ] }
];

let railPillAt = null;   // where the selected pill was before this render, so it can travel

function renderRail() {
  const rail = $('#rail');
  const before = rail.querySelector('.rail-pill');
  const old = before ? { top: before.offsetTop, height: before.offsetHeight } : railPillAt;
  rail.innerHTML = '';
  for (const g of RAIL) {
    if (g.label) rail.appendChild(el('h6', '', t(g.label)));
    for (const it of g.items) {
      const b = el('button', 'nav');
      b.appendChild(icon(it.icon));
      b.appendChild(el('span', '', t(it.label || it.key)));
      const navCount = countFor(it.id);
      if (navCount != null) b.appendChild(el('em', '', String(navCount)));
      if (S.view === it.id) b.classList.add('on');
      b.onclick = () => setView(it.id);
      rail.appendChild(b);
    }
  }
  const pill = el('div', 'rail-pill');
  rail.insertBefore(pill, rail.firstChild);
  railPillAt = placePill(rail, pill, old);
  rail.appendChild(el('div', 'spacer'));
  const st = el('button', 'nav');
  st.appendChild(icon('i-gear'));
  st.appendChild(el('span', '', t('Settings')));
  if (S.update.dot === 'green' || S.update.dot === 'red') st.appendChild(el('span', 'nd ' + S.update.dot));
  if (S.view === 'settings') st.classList.add('on');
  st.onclick = () => setView('settings');
  rail.appendChild(st);
  rail.appendChild(el('div', 'version', 'POOF ' + (S.version ? String(S.version).split('.').slice(0, 2).join('.') : '4.2') + ' · by VYRON'));
}

/* One element carries the selection, so moving between two places shows the move rather than
 * blinking. It is placed from the item's own box, so it is right at any window size, and the
 * first paint puts it straight where it belongs with no travel. */
function placePill(rail, pill, from) {
  const active = rail.querySelector('.nav.on');
  if (!active) { pill.style.opacity = '0'; return null; }
  const rb = rail.getBoundingClientRect();
  const ab = active.getBoundingClientRect();
  const to = { top: ab.top - rb.top, height: ab.height };
  rail.classList.add('has-pill');
  if (!from) {
    pill.style.transition = 'none';
    pill.style.top = to.top + 'px';
    pill.style.height = to.height + 'px';
    pill.style.opacity = '1';
    requestAnimationFrame(() => { pill.style.transition = ''; });
    return to;
  }
  pill.style.transition = 'none';
  pill.style.top = to.top + 'px';
  pill.style.height = to.height + 'px';
  pill.style.opacity = '1';
  anim(pill, [
    { top: from.top + 'px', height: from.height + 'px' },
    { top: to.top + 'px', height: to.height + 'px' }
  ], { duration: 220 });
  return to;
}

/* The rail says where you can go; the view says how much is there. A number the view already
 * prints is not repeated next to the rail item that opens it - only Quarantine keeps a badge,
 * because its heading says what it is for rather than how many things are waiting. */
function countFor(id) {
  if (id === 'quarantine' && S.tools.quarantine) return S.tools.quarantine.length;
  return null;
}

function setView(id) {
  S.view = id;
  if (id.startsWith('library:')) S.cat = id.split(':')[1];
  S.checked.clear();
  renderRail();
  renderMain();
  renderDetail();
  if (id === 'tool:startup' || id === 'tool:services' || id === 'tool:tasks' || id === 'tool:pending' || id === 'quarantine') loadTool(id);
}

/* ---------------- main ---------------- */
function head(title, sub, actions) {
  const h = el('div', 'main-head');
  const box = el('div');
  box.appendChild(el('h1', '', title));
  if (sub) box.appendChild(el('p', '', sub));
  h.appendChild(box);
  if (actions) {
    const a = el('div', 'head-actions');
    actions.forEach((x) => a.appendChild(x));
    h.appendChild(a);
  }
  return h;
}

/* The search box belongs to the list, so it is shown with the list and hidden elsewhere. */
function syncSearchRow() {
  const row = document.getElementById('searchrow');
  if (!row) return;
  row.classList.toggle('on', S.view.startsWith('library:'));
}

/* ---------------- motion ---------------- */
/* One place decides how the app moves. Windows' own "show fewer animations" arrives through the
 * standard query, so the app follows the system without asking. When motion is off every helper
 * here does nothing at all, and each one is wrapped so a failed animation can never leave a
 * screen half drawn: the content is built first, the movement is decoration on top of it. */
const MOTION_QUERY = (typeof matchMedia === 'function') ? matchMedia('(prefers-reduced-motion: reduce)') : null;
let motionOff = false;
let firstPaint = true;   // the screen drawn at boot is already there; it did not arrive

let rigForceMotion = false;   // the rig photographs the motion even where this machine asks for none

function motionEnabled() {
  // The app's own switch decides this now. Windows' "show fewer animations" setting used to stop
  // the opening and every screen transition as well, which is why he saw neither on his machine
  // while the rig, which forces motion on, saw both. The pulse in the title bar still respects
  // that setting on its own, in CSS, as he asked; the screens he asked to move are not a
  // decorative flourish and do not vanish because a Windows toggle is off.
  return rigForceMotion || (!motionOff && !!(S.settings && S.settings.animations));
}

function anim(node, frames, opts) {
  if (!motionEnabled() || !node || typeof node.animate !== 'function') return null;
  try {
    return node.animate(frames, Object.assign({ duration: 140, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'both' }, opts || {}));
  } catch (_) { return null; }
}

/* Every screen arrives the same way: it lifts a little and comes into focus. */
function enterView(main) {
  anim(main, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
    { duration: 140, easing: 'cubic-bezier(.4,0,.2,1)' });
}

/* The app's own opening, the one he picked: the dot alone in the middle, the title bar sliding
 * down, the rail arriving, the plane wiping in, and the dot travelling up into the bar and
 * turning green. The screen is fully built before any of it runs, so if the motion is switched
 * off or fails, the app is simply there. */
function bootMotion() {
  if (!motionEnabled()) return;
  const bar = document.querySelector('.titlebar');
  const rail = $('#rail');
  const main = $('#main');
  const pill = $('#adminPill');
  let dot = null;
  const done = () => {
    if (dot && dot.parentNode) dot.parentNode.removeChild(dot);
    dot = null;
    if (pill) pill.style.opacity = '';
    if (bar) bar.style.transform = '';
    if (rail) rail.style.transform = '';
    if (main) main.style.clipPath = '';
  };
  try {
    anim(bar, [{ transform: 'translateY(-46px)' }, { transform: 'none' }], { duration: 380, delay: 240 });
    anim(rail, [{ transform: 'translateX(-18px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 380, delay: 380 });
    anim(main, [{ opacity: 0, clipPath: 'inset(0 100% 0 0)' }, { opacity: 1, clipPath: 'inset(0 0 0 0)' }], { duration: 520, delay: 520 });
    if (pill) {
      pill.style.opacity = '0';
      anim(pill, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 1000 });
    }
    dot = el('div', 'boot-dot');
    dot.appendChild(el('i'));
    document.body.appendChild(dot);
    const t2 = pill ? pill.getBoundingClientRect() : null;
    const cx = Math.round(window.innerWidth / 2 - 23);
    const cy = Math.round(window.innerHeight / 2 - 23);
    dot.style.left = cx + 'px';
    dot.style.top = cy + 'px';
    if (t2 && t2.width) {
      // The ring fades as it travels, so what lands in the title bar is the bare dot the app
      // shows there - the same light, with nothing drawn around it.
      anim(dot, [
        { left: cx + 'px', top: cy + 'px', width: '46px', height: '46px', background: 'rgba(255,255,255,0.05)', boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.1)' },
        { left: Math.round(t2.left + t2.width / 2 - 11) + 'px', top: Math.round(t2.top + t2.height / 2 - 11) + 'px', width: '22px', height: '22px', background: 'transparent', boxShadow: 'none' }
      ], { duration: 620, delay: 900, fill: 'forwards' });
    }
    setTimeout(done, 1700);
  } catch (_) { done(); }
}

function renderHome(main) {
  const wrap = el('div', 'welcome');
  wrap.appendChild(el('h1', '', t('Welcome.')));
  wrap.appendChild(el('div', 'welcome-rule'));
  wrap.appendChild(el('p', 'welcome-sub', t('Pick a program and POOF shows you everything it left behind. Nothing is removed until you choose it, and every removal can be put back.')));
  const go = el('button', 'btn primary welcome-go');
  go.appendChild(el('span', '', t('Choose a program')));
  go.onclick = () => setView('library:all');
  wrap.appendChild(go);
  main.appendChild(wrap);
  return wrap;
}

function renderMain() {
  syncSearchRow();
  const main = $('#main');
  main.innerHTML = '';
  const drawn = (() => {
    if (S.view === 'home') return renderHome(main);
    if (S.view.startsWith('library:')) return renderLibrary(main);
    if (S.view.startsWith('tool:')) return renderTool(main, S.view.split(':')[1]);
    if (S.view === 'quarantine') return renderQuarantine(main);
    if (S.view === 'reports') return renderReports(main);
    if (S.view === 'sweep') return renderSweep(main);
    if (S.view === 'files') return renderFiles(main);
    if (S.view === 'settings') return renderSettings(main);
  })();
  if (!firstPaint) enterView(main);
  return drawn;
}

function filtered() {
  const q = S.q.trim().toLowerCase();
  return S.apps.filter((a) => {
    if (S.cat !== 'all' && a.category !== S.cat) return false;
    if (!q) return true;
    return (a.name + ' ' + a.publisher).toLowerCase().includes(q);
  });
}

/* The header's buttons, built in one place so a tick can replace just them. */
function libActions() {
  const actions = [];
  if (S.checked.size) {
    const b = el('button', 'btn primary');
    b.appendChild(icon('i-trash'));
    b.appendChild(el('span', '', t('Remove ') + S.checked.size + (S.checked.size === 1 ? ' app' : ' apps')));
    b.onclick = () => openReview(Array.from(S.checked).map((id) => S.apps.find((a) => a.id === id)).filter(Boolean));
    actions.push(b);
  }
  const rescan = el('button', 'btn');
  rescan.appendChild(icon('i-refresh'));
  rescan.appendChild(el('span', '', t('Rescan')));
  rescan.onclick = () => loadApps(true);
  actions.push(rescan);
  return actions;
}

/* Replace the header's buttons where they are, so the title, the count and the rows stay put. */
function updateLibActions() {
  const box = document.querySelector('.main-head .head-actions');
  if (!box) return;
  box.textContent = '';
  libActions().forEach((b) => box.appendChild(b));
}

function renderLibrary(main) {
  const items = filtered();
  const actions = libActions();

  // One name for each thing, the same one in the rail, the chip and the heading.
  const catLabel = { all: 'All programs', apps: 'Default apps', system: 'Windows', store: 'App Store' }[S.cat] || 'All programs';
  main.appendChild(head(t(catLabel), programCount(items.length), actions));

  const chips = el('div', 'filters');
  [['all', t('All')], ['apps', t('Default apps')], ['system', t('Windows')], ['store', t('App Store')]].forEach(([k, label]) => {
    const c = el('button', 'chip' + (S.cat === k ? ' on' : ''), label);
    c.onclick = () => { S.cat = k; setView('library:' + k); };
    chips.appendChild(c);
  });
  main.appendChild(chips);

  const th = el('div', 'thead');
  th.appendChild(el('span', '', t('Program')));
  th.appendChild(el('span', '', t('Size')));
  th.appendChild(el('span', '', t('Installed')));
  main.appendChild(th);

  const rows = el('div', 'rows');
  // The list is rebuilt for a scan, a category change, a tick of the header count and every
  // checkbox press. Without this the container came back at the top and he lost his place in a
  // list of three hundred programs.
  const listKey = S.cat + '|' + S.q;
  if (S.libKey !== listKey) { S.libKey = listKey; S.libScroll = 0; }
  if (!items.length) {
    rows.appendChild(el('div', 'empty', S.scanError
      ? t('Could not read the program list: ') + S.scanError
      : (S.apps.length ? t('Nothing matches that search.') : 'Reading the program list…')));
    main.appendChild(rows);
    return;
  }
  const ROW_H = 58;
  const spacer = el('div');
  spacer.style.position = 'relative';
  spacer.style.height = (items.length * ROW_H) + 'px';
  rows.appendChild(spacer);
  main.appendChild(rows);

  // Only the rows in view exist in the DOM. 300 programs, ~15 nodes.
  // The first paint is the list arriving; every later one is the list scrolling. Rows that
  // animate in on every scroll repaint are what he saw as "it refreshes and jumps back".
  // A rescan that found the same programs in the same order repaints the rows where they are
  // instead of replaying the list arriving.
  let painted = !!S.listStable;
  S.listStable = false;
  let iconWaits = 0;   // a second wait, then the list is drawn: a row must never hold the list up
  const paint = () => {
    const top = rows.scrollTop;
    const height = rows.clientHeight || 600;
    const start = Math.max(0, Math.floor(top / ROW_H) - 4);
    const end = Math.min(items.length, Math.ceil((top + height) / ROW_H) + 4);
    const slice = items.slice(start, end);
    if (slice.some((a) => !a.iconDone) && iconWaits < 2) {
      // The rows in view are drawn once, when their icons are known, instead of being drawn and
      // then corrected.
      iconWaits++;
      iconsReady(slice).then(paint, paint);
      return;
    }
    spacer.classList.toggle('no-rise', painted);
    painted = true;
    spacer.textContent = '';
    for (let i = start; i < end; i++) {
      const r = appRow(items[i], i);
      r.style.position = 'absolute';
      r.style.top = (i * ROW_H) + 'px';
      r.style.left = '0';
      r.style.right = '0';
      r.style.height = ROW_H + 'px';
      spacer.appendChild(r);
    }
    S.rendered = end - start;
  };
  rows.onscroll = () => {
    S.libScroll = rows.scrollTop;
    if (rows._raf) return;
    rows._raf = requestAnimationFrame(() => { rows._raf = null; paint(); });
  };
  // The rest of the list resolves while he reads the top of it, so scrolling never meets a row
  // whose icon is still on its way.
  iconsReady(items).catch(() => {});
  if (S.libScroll) rows.scrollTop = S.libScroll;
  paint();
}

/* An icon is resolved before the row that shows it is drawn. A row used to appear with one mark
 * and swap to the program's own icon when it arrived, which reads as a row flickering under the
 * cursor; the list now waits the few milliseconds it takes, and every row is drawn once. */
const ICON_JOBS = new Map();
function iconReady(app) {
  if (!app || app.iconDone) return Promise.resolve();
  if (ICON_JOBS.has(app.id)) return ICON_JOBS.get(app.id);
  const ask = {
    path: app.icon || '',
    location: app.installLocation || '',
    name: app.name || '',
    uninstall: app.uninstallString || '',
    quiet: app.quietUninstallString || '',
    source: app.installSource || '',
    legacy: !!S.rigIconsLegacy
  };
  const asked = (() => {
    try {
      return (api && api.apps && api.apps.icon) ? api.apps.icon(ask) : Promise.resolve(null);
    } catch (_) { return Promise.resolve(null); }
  })();
  const p = asked
    .then((url) => { app.iconUrl = url || null; })
    .catch(() => { app.iconUrl = null; })
    .then(() => { app.iconDone = true; ICON_JOBS.delete(app.id); });
  ICON_JOBS.set(app.id, p);
  return p;
}

/* Resolve a batch with a few in flight at a time: a machine with three hundred programs should
 * not open three hundred icon requests at once. */
function iconsReady(apps) {
  const queue = apps.filter((a) => a && !a.iconDone);
  if (!queue.length) return Promise.resolve();
  const worker = () => (queue.length ? iconReady(queue.shift()).then(worker, worker) : Promise.resolve());
  const running = [];
  for (let i = 0; i < Math.min(6, queue.length); i++) running.push(worker());
  return Promise.all(running);
}

function appRow(app, i) {
  const row = el('div', 'row');
  if (S.selected && S.selected.id === app.id) row.classList.add('sel');
  if (S.checked.has(app.id)) row.classList.add('checked');
  row.style.animationDelay = Math.min(i * 8, 120) + 'ms';

  const pick = el('div', 'pick');
  // Ticking a program changes that row and the count in the header, and nothing else: rebuilding
  // the list for a tick is what made the whole page blink under the cursor.
  pick.onclick = (e) => {
    e.stopPropagation();
    if (S.checked.has(app.id)) S.checked.delete(app.id); else S.checked.add(app.id);
    row.classList.toggle('checked', S.checked.has(app.id));
    updateLibActions();
  };
  const nm = el('div', 'nm');
  nm.appendChild(pick);
  const ic = el('div', 'ico');
  // The program's own icon, out of its exe or the icon its uninstall entry names. Where there is
  // genuinely none, one consistent mark in the app's palette - not a coloured letter, which reads
  // as a row nobody finished.
  // A program with no icon to give gets its own letter on a tile in its own colour: a deliberate
  // mark, never the empty outlined square that reads as a row nobody finished.
  const plain = () => {
    ic.classList.add('plain');
    ic.textContent = initialsOf(app.name);
    ic.style.background = app.color || '#3d3a52';
  };
  if (app.iconUrl) {
    const img = el('img');
    // A source that will not decode is the same as no source: the row shows its lettered tile
    // rather than an image element that failed and left the square empty.
    img.onerror = () => { try { img.remove(); } catch (_) {} if (!ic.childElementCount) plain(); };
    img.src = app.iconUrl;
    ic.appendChild(img);
  } else {
    plain();
  }
  nm.appendChild(ic);
  // Names, publishers and versions are Latin text whatever the interface language is. In a
  // right-to-left row an unisolated string is cut at its start, so the row showed
  // "rosoft Office LTSC Professional Plus 2021" instead of "Microsoft Office ...".
  const txt = el('div', 'nm-txt');
  txt.appendChild(el('b', '', app.name));
  txt.appendChild(el('small', '', (app.publisher || t('Unknown publisher')) + (app.version ? ' · ' + app.version : '')));
  nm.appendChild(txt);

  row.appendChild(nm);
  row.appendChild(el('div', 'c', fmtBytes(app.sizeBytes)));
  const when = el('div', 'c when', fmtDate(app.installDate));
  row.appendChild(when);
  // Selecting a program repaints the row and the panel, not the list: rebuilding the list for a
  // click is what threw the scroll position away.
  row.onclick = () => {
    S.selected = app;
    for (const other of document.querySelectorAll('.rows .row.sel')) other.classList.remove('sel');
    row.classList.add('sel');
    renderDetail();
  };
  row.ondblclick = () => openReview([app]);
  return row;
}

/* The panel has to agree with the plan. The same scan decides what will be removed and what the
 * panel counts, so the panel is filled from the plan itself: building it here, once per program,
 * is what makes the two numbers the same number instead of two guesses about the same program. */
const PLAN_CACHE = new Map();
// True while the program list is being read: a plan build waits for it rather than racing it.
let SCANNING = false;
const PLAN_RETRY_MS = [1500, 4000, 10000, 20000, 30000];
const PLAN_TIMEOUT_MS = 120000;
/* One build per program, shared by the panel and the review dialog. Two ways to ask the same
 * question is how the two came to disagree: the panel kept its own cache and its own error
 * handling, so a build that failed for the panel left it saying "not counted" while the dialog
 * built the same plan a moment later. Everything asks here now. */
function buildPlanFor(app) {
  const cur = PLAN_CACHE.get(app.id);
  if (cur && cur.wait) return cur.wait;
  const entry = { plan: (cur && cur.plan) || null, tries: (cur && cur.tries) || 0 };
  const repaint = () => { if (S.selected && S.selected.id === app.id && String(S.view).startsWith('library:')) renderDetail(); };
  const attempt = () => {
    // A plan asked for while the program list is still being scanned waits for the scan to be
    // over. The worker runs one job at a time, and a scan that is cancelled takes every job in
    // flight with it - which is exactly the moment a row first becomes clickable.
    if (SCANNING) return new Promise((r) => setTimeout(r, 250)).then(attempt);
    const late = new Promise((_, reject) => { entry.timer = setTimeout(() => reject(new Error('the plan build did not answer')), PLAN_TIMEOUT_MS); });
    return Promise.race([Promise.resolve().then(() => api.plan.build(app, {}, S.apps)), late])
      .then((plan) => {
        if (entry.timer) clearTimeout(entry.timer);
        if (!plan) throw new Error('the plan came back empty');
        entry.plan = plan;
        entry.failed = '';
        entry.retryAt = 0;
        repaint();
        return plan;
      })
      .catch((e) => {
        if (entry.timer) clearTimeout(entry.timer);
        entry.wait = null;
        entry.plan = null;
        entry.tries += 1;
        entry.failed = String((e && e.message) || e);
        const wait = PLAN_RETRY_MS[Math.min(entry.tries - 1, PLAN_RETRY_MS.length - 1)];
        entry.retryAt = Date.now() + wait;
        // The reason goes to the console as well as the panel, so a run can say why instead of
        // showing a word and leaving everyone to guess.
        try { console.error('[plan] ' + app.id + ' :: ' + entry.failed); } catch (_) {}
        repaint();
        const again = setTimeout(() => { const now = PLAN_CACHE.get(app.id); if (now && !now.plan) repaint(); }, wait + 60);
        if (again && again.unref) again.unref();
        throw e;
      });
  };
  PLAN_CACHE.set(app.id, entry);
  entry.wait = attempt();
  entry.wait.catch(() => {});
  return entry.wait;
}

/* What the list already knows about a program, so the panel can answer on the click instead of
 * waiting for a removal plan. A plan walks the folders to add them up, which is the right cost
 * before a removal and the wrong cost for three numbers on a screen he just opened. */
function knownTotals(app) {
  return {
    bytes: Number(app.sizeBytes) || 0,
    paths: app.installLocation ? 1 : 0,
    // A store package has no uninstall key; the library knows the one key a normal program
    // leaves, and the plan counts the rest.
    keys: app.isStore ? 0 : (app.keyPath ? 1 : 0),
    measured: app.sizeSource === 'measured'
  };
}

/* The plan, if it has arrived. Asks for it when there is none and nothing is in flight: the
 * panel never waits on the answer, it shows what it knows and lets the plan refine it. */
function planState(app) {
  const entry = PLAN_CACHE.get(app.id);
  if (entry && entry.plan) return { plan: entry.plan };
  if (!entry || (!entry.wait && (!entry.retryAt || Date.now() >= entry.retryAt))) {
    buildPlanFor(app).catch(() => {});
  }
  return { plan: null, why: (entry && entry.failed) || '' };
}

function renderDetail() {
  const d = $('#detail');
  d.innerHTML = '';
  // The welcome screen is the whole window: the side panel is not there at all while it is on
  // screen, not an empty card taking a third of the width beside the welcome.
  const shell = document.querySelector('.shell');
  if (shell) shell.classList.toggle('home', S.view === 'home');
  if (S.view === 'home') return;
  if (S.view === 'sweep') return renderSweepSide(d);
  if (S.view !== 'library:all' && !S.view.startsWith('library:')) return renderSideInfo(d);
  const app = S.selected;
  if (!app) {
    d.appendChild(el('div', 'empty', t('Select a program to see what it leaves behind.')));
    return;
  }
  const card = el('div', 'card');
  // The program's own icon, bare: no plate and no rounded square. A program with no icon to give
  // gets its own letter on a tile in its own colour, the same mark the row carries, and never an
  // empty square: the two places have to agree or the card looks like a different program.
  const big = el('div', 'big');
  if (app.iconUrl) {
    const img = el('img');
    img.onerror = () => {
      try { img.remove(); } catch (_) {}
      big.classList.add('plain');
      big.textContent = initialsOf(app.name);
      big.style.background = app.color || '#3d3a52';
    };
    img.src = app.iconUrl;
    big.appendChild(img);
    card.appendChild(big);
  } else if (!app.iconDone) {
    // Not known yet: the card is drawn again once it is, rather than showing a box that changes.
    iconReady(app).then(() => { if (S.selected === app) renderDetail(); }, () => {});
  } else {
    big.classList.add('plain');
    big.textContent = initialsOf(app.name);
    big.style.background = app.color || '#3d3a52';
    card.appendChild(big);
  }
  card.appendChild(el('h2', '', app.name));
  const sub = el('div', 'sub');
  sub.appendChild(el('span', '', (app.publisher || t('Unknown publisher')) + ' · '));
  // The date is its own element so its day, month and year cannot be reordered around each
  // other: a month name is a right-to-left word sitting between two numbers.
  sub.appendChild(el('span', 'when', fmtDate(app.installDate)));
  card.appendChild(sub);

  const stats = el('div', 'stats');
  const st = (v, l) => { const s = el('div', 'stat'); s.appendChild(el('b', '', v)); s.appendChild(el('span', '', l)); stats.appendChild(s); return s; };
  const st8 = planState(app);
  const known = knownTotals(app);
  const totals = st8.plan && st8.plan.totals;
  // What the list already knows, on the click. The plan walks the folders and takes as long as
  // that takes, so the panel does not wait for it: it shows the recorded numbers now and the
  // plan replaces them when it lands. A number he can see beats a word that means "wait".
  const bytes = totals ? totals.bytes : known.bytes;
  const disk = st(totals ? fmtBytes(bytes) : '≈ ' + fmtSize(bytes), t('on disk'));
  const folders = st(String(totals ? totals.paths : known.paths), t('folders'));
  const keys = st(String(totals ? totals.keys : known.keys), t('keys'));
  stats.dataset.source = totals ? 'plan' : 'estimate';
  if (st8.why) [disk, folders, keys].forEach((n) => { n.title = st8.why; n.dataset.why = st8.why; });
  card.appendChild(stats);
  if (!totals) {
    // The number above is from the program's own records; say so while it stands, and say what
    // will replace it, so it is never mistaken for the plan's own count.
    card.appendChild(el('div', 'stats-note', t('counted from what Windows records; the removal plan confirms it')));
  }

  const review = el('button', 'btn primary');
  review.appendChild(icon('i-spark'));
  review.appendChild(el('span', '', t('Review removal')));
  review.onclick = () => openReview([app]);
  card.appendChild(review);

  if (app.installLocation) {
    const open = el('button', 'btn');
    open.appendChild(icon('i-folder'));
    open.appendChild(el('span', '', t('Open install folder')));
    open.onclick = () => api.tools.openPath(app.installLocation);
    card.appendChild(open);
  }

  const kv = (k, v) => { const r = el('div', 'kv'); r.appendChild(el('span', '', k)); r.appendChild(el('span', '', v)); card.appendChild(r); return r; };
  kv(t('Scope'), app.scope === 'machine' ? t('All users') : app.scope === 'user' ? t('This user') : t('Store package'));
  // Architecture is x64, arm64 or nothing: a package's architecture is a fact its manifest
  // carries, and answering the question with the word "package" answered nothing.
  kv(t('Architecture'), app.arch && app.arch !== 'store' ? app.arch : t('not recorded'));
  // Where a program lives is either evidence or a guess, and the panel says which. A folder the
  // program itself points at (its icon, its uninstaller, its install source) is evidence and a
  // removal may act on it; a folder found by matching the name is a guess and nothing is ever
  // removed from it. A program that recorded nothing says that in words, in the language on
  // screen: the old English literal was the one untranslated line in the Arabic panel.
  const locFrom = {
    icon: t('found from its icon'),
    uninstaller: t('found from its uninstaller'),
    source: t('found from its install source')
  }[app.locationFrom] || '';
  const locPath = app.installLocation || app.locationGuess || '';
  const locKind = app.installLocation ? (locFrom ? 'derived' : 'recorded') : (app.locationGuess ? 'guess' : 'none');
  const locNote = app.installLocation
    ? locFrom
    : app.locationGuess ? t('found by its name') + ' · ' + t('nothing is removed from it') : '';
  const locRow = kv(t('Location'), '');
  const locVal = locRow.lastChild;
  // Which kind of location this is, on the element itself: a check can tell a recorded path from
  // a guess from "none recorded" without reading either language's words. The path sits in its
  // own element so the note beside it cannot turn the path's own order into a failure.
  locVal.dataset.loc = locKind;
  if (locPath) {
    const p = el('span', 'locpath', locPath);
    p.dataset.loc = locKind;
    locVal.appendChild(p);
  }
  // The note is its own line. Beside a Latin path in a right-to-left row the two ran together
  // and the path broke around it; one under the other reads in either language.
  if (locNote) locVal.appendChild(el('span', 'locnote', locNote));
  if (!locPath) locVal.appendChild(el('span', 'locnone', t('This program did not record where it lives.')));
  d.appendChild(card);

  const notes = el('div', 'card notes');
  notes.appendChild(el('h5', '', t('What happens')));
  [['1', t('A restore point is created before anything is touched.')],
   ['2', t('Files move to quarantine, not to nothing. You can put them back.')],
   ['3', t('Locked files are released; a restart is the last resort, not the first.')]]
    .forEach(([n, txt]) => {
      const line = el('div', 'note');
      line.appendChild(el('i', '', n));
      line.appendChild(el('span', '', txt));
      notes.appendChild(line);
    });
  d.appendChild(notes);
}

function renderSideInfo(d) {
  const card = el('div', 'card');
  card.appendChild(el('h2', '', t('Safety')));
  const p = el('div', 'sub', t('Everything POOF does is written down first: the restore point, the .reg backups, and a report you can reopen.'));
  card.appendChild(p);
  const notes = el('div', 'notes');
  notes.appendChild(el('h5', '', t('Defaults')));
  [['i.', t('Restore point before every removal')],
   ['ii.', t('Registry keys exported before deletion')],
   ['iii.', t('Files quarantined for 7 days')]].forEach(([n, txt]) => {
    const line = el('div', 'note');
    line.appendChild(el('i', '', n));
    line.appendChild(el('span', '', txt));
    notes.appendChild(line);
  });
  card.appendChild(notes);
  d.appendChild(card);
}

/* ---------------- pending reboot ---------------- */
function renderPending(main) {
  const items = S.tools.pending || [];
  const actions = [];

  const refresh = el('button', 'btn');
  refresh.appendChild(icon('i-refresh'));
  refresh.appendChild(el('span', '', t('Refresh')));
  refresh.onclick = () => loadTool('tool:pending');
  actions.push(refresh);

  const own = items.filter((i) => i.own);
  const stillOnDisk = items.filter((i) => i.onDisk !== false).length;
  const goneAlready = (S.tools.pendingGone || []).length;

  main.appendChild(head(
    t('Pending reboot'),
    items.length
      ? items.length + (items.length === 1 ? ' entry Windows will act on' : ' entries Windows will act on') + ' at the next restart. '
        + (own.length ? own.length + ' of them were queued by POOF.' : t('None of them were queued by POOF, so POOF leaves them alone by default.'))
      : t('Windows holds these until the next restart. Nothing here is guesswork: this is the real queue.'),
    actions
  ));

  const rows = el('div', 'tool-rows');
  if (S.tools.pendingError) {
    rows.appendChild(el('div', 'empty', S.tools.pendingError));
    main.appendChild(rows);
    return;
  }
  if (!items.length) {
    rows.appendChild(el('div', 'empty', t('Nothing is waiting for a restart. When POOF has to leave a file for Windows to delete, it shows up here.')));
    main.appendChild(rows);
    return;
  }

  // Two lists, not one: what POOF queued and can take back, and what Windows or another program
  // put there, which POOF only shows. Mixing them is what made the old screen's clear button
  // look safe when it was not.
  const ownRows = items.filter((it) => it.own);
  const otherRows = items.filter((it) => !it.own);
  const section = (title, note, list, canClear) => {
    const h = el('h4', '', title + ' · ' + list.length);
    h.dataset.rows = String(list.length);
    rows.appendChild(h);
    if (note) rows.appendChild(el('div', 'hint', note));
    list.forEach((it) => {
      const r = el('div', 'trow');
      const txt = el('div', 'txt');
      txt.appendChild(el('b', '', it.path));
      txt.appendChild(el('small', '', (it.source === 'run-once'
        ? t('POOF runs this once, at the next sign-in')
        : canClear ? t('queued by POOF') : t('queued by another program, not by POOF'))
        + (it.onDisk === false ? ' · ' + t('no longer on the disk') : ' · ' + t('still on the disk now'))));
      r.appendChild(txt);
      r.appendChild(el('div', 'state ' + (canClear ? 'warn' : 'off'), canClear ? t('queued by POOF') : t('not POOF\'s')));
      withCopyPath(r, it.path || '');
      rows.appendChild(r);
    });
  };
  section(t('Queued by POOF'), ownRows.length ? t('These POOF queued itself, and only these it can take back.') : t('POOF has nothing queued right now.'), ownRows, true);
  if (otherRows.length) {
    section(t('Queued by Windows or another program'), t('Read-only. Clearing these would throw away work Windows or a driver is waiting to do, so POOF does not offer it.'), otherRows, false);
  }
  main.appendChild(rows);

  // The two clears, kept apart and named for what they do. POOF's own entries are the
  // default; the machine-wide queue is a separate decision, because other software uses it.
  const foot = el('div', 'trow');
  const txt = el('div', 'txt');
  txt.appendChild(el('b', '', t('Clearing the queue does not delete anything')));
  txt.appendChild(el('small', '', t('Files stay where they are; a queued replacement never happens.')));
  foot.appendChild(txt);
  if (own.length) {
    const clearOwn = el('button', 'btn');
    clearOwn.appendChild(icon('i-trash'));
    clearOwn.appendChild(el('span', '', "Clear POOF's entries"));
    clearOwn.onclick = () => confirmClearPending(own, 'own');
    foot.appendChild(clearOwn);
  }
  // No machine-wide clear. PendingFileRenameOperations also carries servicing work that Windows
  // and drivers queued; emptying it is not a decision this app makes for the machine.
  main.appendChild(foot);
}

function confirmClearPending(items, scope) {
  const all = scope === 'all';
  openModal(
    all ? t('Clear the whole queue?') : t('Clear the entries POOF queued?'),
    all
      ? t('This empties the machine-wide queue. Entries other software put there go too, including replacements it was going to make at the next restart. Nothing on disk is deleted by clearing the queue.')
      : t('Only the entries POOF queued are removed. Entries other software put there stay. Nothing on disk is deleted by clearing the queue.')
  );
  const body = $('#mBody');
  const list = el('div', 'verify');
  items.forEach((it) => {
    const row = el('div', 'item');
    row.appendChild(el('span', 'state ' + (it.own ? 'warn' : 'off'), t(it.operation || 'queued')));
    row.appendChild(el('div', 'txt', it.path));
    withCopyPath(row, it.path || '');
    list.appendChild(row);
  });
  body.appendChild(list);
  body.appendChild(el('div', 'note', all
    ? 'A file waiting to be deleted stays where it is. A replacement that was queued never happens.'
    : 'A file waiting to be deleted stays where it is. Nothing else in the queue is touched.'));

  const f = $('#mFoot');
  f.innerHTML = '';
  const cancel = el('button', 'btn', t('Leave it'));
  cancel.onclick = closeModal;
  const go = el('button', 'btn danger', all ? t('Clear everything') : 'Clear POOF\'s entries');
  go.onclick = async () => {
    go.disabled = true;
    go.textContent = t('Clearing…');
    const r = await api.tools.pendingClear({ scope: all ? 'all' : 'own' });
    if (!r || !r.ok) {
      go.disabled = false;
      go.textContent = all ? t('Clear everything') : 'Clear POOF\'s entries';
      toast((r && r.error) || 'Could not clear the queue');
      return;
    }
    toast('Cleared {n} entries', { n: r.removed || 0 });
    closeModal();
    S.tools.pending = null;
    loadTool('tool:pending');
  };
  f.appendChild(el('div', 'safe', ''));
  f.appendChild(cancel);
  f.appendChild(go);
}

/* ---------------- tools ---------------- */
async function loadTool(id) {
  const kind = id.split(':')[1];
  // The Startup page reads Windows every time it opens. A cached list is how a switch ends up
  // showing a state the machine does not have, which is exactly what he filmed.
  if (kind === 'startup') { S.tools.startup = await api.tools.startup(); renderMain(); }
  if (kind === 'services' && !S.tools.services) { S.tools.services = await api.tools.services(); renderMain(); }
  if (kind === 'tasks' && !S.tools.tasks) { S.tools.tasks = await api.tools.tasks(); renderMain(); }
  if (kind === 'pending') {
    const r = await api.tools.pending();
    S.tools.pending = (r && r.items) || [];
    S.tools.pendingGone = (r && r.alreadyGone) || [];
    S.tools.pendingError = (r && r.error) || '';
    renderMain();
    renderRail();
  }
  if (id === 'quarantine') { S.tools.quarantine = await api.quarantine.list(); renderMain(); renderRail(); }
}

function renderTool(main, kind) {
  if (kind === 'pending') return renderPending(main);
  const map = {
    startup: { title: t('Startup'), sub: t('Turn an entry off without deleting it — it can always be turned back on.'), data: S.tools.startup },
    services: { title: t('Services'), sub: t('Background services registered on this machine.'), data: S.tools.services },
    tasks: { title: t('Scheduled tasks'), sub: t('Tasks Windows runs on a schedule.'), data: S.tools.tasks },
    leftovers: { title: t('Leftovers'), sub: t('Pick a program, then scan what it left behind.'), data: null }
  };
  const cfg = map[kind];
  main.appendChild(head(cfg.title, cfg.sub));
  if (kind === 'startup') {
    // What a row is, and what the switch does to it. "Startup" alone is a word people guess at:
    // the honest answer is that nothing is deleted and the switch goes back.
    const ex = el('div', 'tool-explain');
    ex.id = 'startupExplainer';
    ex.appendChild(el('b', '', t('What this page lists')));
    ex.appendChild(el('div', '', t('Every row is something Windows starts on its own when you sign in: a program, an updater, a helper a game installed.')));
    ex.appendChild(el('b', '', t('What the switch does')));
    ex.appendChild(el('div', '', t('Turning a row off stops it starting with Windows. Nothing is deleted and nothing is uninstalled: the entry stays in the list, and the switch puts it back the way it was.')));
    main.appendChild(ex);
  }
  const rows = el('div', 'tool-rows');

  if (kind === 'leftovers') {
    const p = el('div', 'empty', 'Choose a program in the library and press Review removal. The scan lists every folder, key, service, task and shortcut before anything is removed.');
    rows.appendChild(p);
    main.appendChild(rows);
    return;
  }
  const data = cfg.data;
  if (!data) { rows.appendChild(el('div', 'empty', t('Loading…'))); main.appendChild(rows); return; }
  if (!data.length) { rows.appendChild(el('div', 'empty', t('Nothing here.'))); main.appendChild(rows); return; }

  data.slice(0, 200).forEach((item) => {
    const r = el('div', 'trow');
    withCopyPath(r, item.path || item.command || '');
    const txt = el('div', 'txt');
    txt.appendChild(el('b', '', item.name || item.display || ''));
    txt.appendChild(el('small', '', kind === 'startup' ? (item.command || '') : kind === 'services' ? (item.path || '') : (item.actions || '')));
    r.appendChild(txt);
    const startupOn = item.state !== 'off';
    const state = el('div', 'state ' + (kind === 'startup' ? (startupOn ? 'on' : 'off') : (item.state === t('Running') ? 'on' : 'off')), item.state || '');
    r.appendChild(state);
    if (kind === 'startup') {
      const sw = el('button', 'switch' + (startupOn ? ' on' : ''));
      sw.dataset.state = startupOn ? 'on' : 'off';
      sw.dataset.name = item.name || '';
      sw.onclick = async () => {
        const want = !(sw.dataset.state === 'on');
        sw.disabled = true;
        let res = null;
        try { res = await api.tools.setStartup(item, want); } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
        // Windows is the one that decides. The switch moves only when it agreed, and then the
        // page is rebuilt from what Windows now says - never from what we hoped.
        if (res && res.ok) {
          toast(want ? 'Enabled {name}' : 'Disabled {name} — reversible', { name: item.name });
          S.tools.startup = await api.tools.startup();
          renderMain();
        } else {
          sw.disabled = false;
          toast((res && (res.error || res.message)) || t('Windows did not change it'));
        }
      };
      r.appendChild(sw);
    }
    rows.appendChild(r);
  });
  main.appendChild(rows);
}

function renderQuarantine(main) {
  main.appendChild(head(t('Quarantine'), t('Files POOF removed are kept here until you delete them for good.')));
  const rows = el('div', 'tool-rows');
  const list = S.tools.quarantine || [];
  if (!list.length) rows.appendChild(el('div', 'empty', t('Nothing in quarantine.')));
  list.forEach((b) => {
    const r = el('div', 'trow');
    const txt = el('div', 'txt');
    txt.appendChild(el('b', '', b.label || b.id));
    txt.appendChild(el('small', '', b.id + ' · ' + b.items.length + ' items'));
    r.appendChild(txt);
    const restore = el('button', 'btn');
    restore.appendChild(icon('i-back'));
    restore.appendChild(el('span', '', t('Restore')));
    restore.onclick = async () => { await api.quarantine.restore(b.id); S.tools.quarantine = await api.quarantine.list(); renderMain(); toast('Restored'); };
    const purge = el('button', 'btn danger');
    purge.appendChild(icon('i-trash'));
    purge.appendChild(el('span', '', t('Delete forever')));
    purge.onclick = async () => { await api.quarantine.purge(b.id); S.tools.quarantine = await api.quarantine.list(); renderMain(); toast('Deleted'); };
    r.appendChild(restore); r.appendChild(purge);
    rows.appendChild(r);
  });
  main.appendChild(rows);
}

function renderReports(main) {
  main.appendChild(head(t('Reports'), t('One file per removal: what was removed, what was kept, and why.')));
  const rows = el('div', 'tool-rows');
  main.appendChild(rows);
  // The page used to say "reports open from the summary" and nothing else, which is no answer
  // at all when somebody goes to Reports looking for a report. It lists what is on disk.
  if (S.reports === null) {
    S.reports = [];
    if (api && api.reports) {
      api.reports.list().then((l) => {
        S.reports = Array.isArray(l) ? l : [];
        if (S.view === 'reports') renderMain();
      }).catch(() => {});
    }
  }
  const list = S.reports || [];
  if (!list.length) {
    rows.appendChild(el('div', 'empty', t('No reports yet. One is written at the end of every removal, and it stays here.')));
    return;
  }
  for (const r of list) {
    const row = el('div', 'trow');
    const box = el('div', 'txt');
    box.appendChild(el('b', '', (r.app || t('Removal')) + (r.version ? ' ' + r.version : '')));
    const bits = [];
    if (r.at) bits.push(new Date(r.at).toLocaleString());
    if (r.bytesFreed) bits.push(fmtBytes(r.bytesFreed) + ' ' + t('reclaimed'));
    if (r.counts) bits.push(String((r.counts.deleted || 0) + (r.counts.quarantined || 0)) + ' ' + t('removed'));
    if (r.counts && (r.counts.failed || r.counts.refused)) bits.push(String((r.counts.failed || 0) + (r.counts.refused || 0)) + ' ' + t('left behind'));
    box.appendChild(el('small', '', bits.join(' · ')));
    row.appendChild(box);
    const open = el('button', 'btn');
    open.appendChild(icon('i-doc'));
    open.appendChild(el('span', '', t('Open report')));
    open.onclick = () => api.tools.report(r.html);
    row.appendChild(open);
    rows.appendChild(row);
  }
}

/* ---------------- settings ---------------- */
/* ---------------- update ---------------- */
/* A failed app update comes back as a note on the next launch: POOF is the old build, and
 * it says so instead of pretending the update happened. */
function showUpdateFailure(payload) {
  openModal(t('The update did not install'), t('POOF is still the version it was. Nothing was changed.'));
  const b = $('#mBody');
  b.appendChild(el('div', 'plog r', (payload && payload.error) || ''));
  const f = $('#mFoot');
  f.innerHTML = '';
  const ok = el('button', 'btn primary', t('I understand'));
  ok.onclick = closeModal;
  f.appendChild(el('div', 'safe', ''));
  f.appendChild(ok);
}

async function initUpdate() {
  if (!api || !api.update) return;
  if (api.info) { try { const i = await api.info(); S.version = i.version || ''; } catch (_) {} }
  if (api.on) {
    api.on('update:event', (e) => {
      if (!e) return;
      if (e.type === 'checking') { S.update.checking = true; }
      if (e.type === 'state') {
        S.update.checking = false;
        S.update.dot = e.dot || 'none';
        S.update.state = e.state || S.update.state;
        S.update.kind = (e.result && e.result.kind) || (e.state && e.state.kind) || S.update.kind || '';
        renderRail();
        if (S.view === 'settings') renderMain();
      }
      if (e.type === 'progress') {
        S.update.progress = { received: e.received || 0, total: e.total || 0 };
        paintDownload();
      }
      if (e.type === 'downloaded') {
        // A failure belongs to whoever asked for the download. The manual path may be about to
        // offer the full installer in this same window, and closing it here is exactly what took
        // that offer away: the person saw a toast and a window vanish. Only a download nobody is
        // watching - the live one - reports here.
        if (e.result && !e.result.ok && !S.update.refs) toast(e.result.error || t('The download failed: '));
      }
      if (e.type === 'failed') showUpdateFailure(e);
      if (e.type === 'live') {
        // A live tick is one HEAD request. It is kept in state so the Settings row can say when
        // it last happened and what it found, instead of the app claiming it is up to date.
        S.update.live = e.probe || null;
        if (S.view === 'settings') renderMain();
      }
      if (e.type === 'live-ready') {
        // The installer is already on disk: the chip installs it without another download.
        showLiveChip(e.latest, e.stored);
        toast('POOF {v} is ready', { v: e.latest });
        renderRail();
        if (S.view === 'settings') renderMain();
      }
    });
  }
  try {
    const st = await api.update.state();
    S.update.dot = st.dot || 'none';
    S.update.state = st.state || null;
    S.update.kind = st.kind || (st.state && st.state.kind) || '';
    S.version = st.version || S.version;
    renderRail();
  } catch (_) {}
}

async function checkUpdates() {
  if (!api || !api.update) return;
  S.update.checking = true;
  if (S.view === 'settings') renderMain();
  try {
    const r = await api.update.check();
    S.update.checking = false;
    S.update.dot = r.dot || 'none';
    S.update.state = Object.assign({}, S.update.state || {}, r, { lastCheckedAt: new Date().toISOString(), latestVersion: r.latest, assetSize: r.asset ? r.asset.size : 0 });
    if (!r.ok) toast(r.error || 'could not reach the release page');
    else if (!r.newer) toast('You are on the latest version');
    else if (r.error) toast(r.error);
    renderRail();
    if (S.view === 'settings') renderMain();
  } catch (e) {
    S.update.checking = false;
    toast('The check failed: {why}', { why: (e && e.message) || e });
    if (S.view === 'settings') renderMain();
  }
}

/* The window that opens when an update comes down. It says which download is actually running:
 * the small one - the files that changed, checked against the published list - or the installer,
 * which opens its own window afterwards. Saying the installer while the payload is what runs was
 * the one place left in the app that described a download that was not happening. */
function downloadWindow(kind) {
  const small = kind === 'app';
  const w = el('div', 'dl-win');
  w.id = 'dlWin';
  const h = el('header');
  const img = el('img');
  img.src = 'icon.png';
  h.appendChild(img);
  const box = el('div');
  box.appendChild(el('b', '', t('Updating POOF')));
  box.appendChild(el('span', '', (S.version || '') + ' → ' + ((S.update.state && S.update.state.latestVersion) || '')));
  h.appendChild(box);
  w.appendChild(h);
  const bd = el('div', 'bd');
  const line = el('div', 'line', small
    ? t('Downloading only what changed, not the installer. Every file is checked against the published list before it is used.')
    : t('Downloading the installer. Then its own window opens: Next, Update, Finish, and it starts the new version.'));
  bd.appendChild(line);
  const pb = el('div', 'pb');
  const fill = el('i');
  pb.appendChild(fill);
  bd.appendChild(pb);
  const meta = el('div', 'meta');
  const left = el('span', '', '0 B');
  const right = el('span', '', '0%');
  meta.appendChild(left);
  meta.appendChild(right);
  bd.appendChild(meta);
  w.appendChild(bd);
  const ft = el('div', 'ft');
  const cancel = el('button', 'btn', t('Cancel'));
  cancel.onclick = async () => { if (api && api.update) await api.update.cancel(); closeDownload(); };
  const go = el('button', 'btn primary', t(small ? 'Install and restart' : 'Install'));
  go.disabled = true;
  go.onclick = async () => {
    go.disabled = true;
    const r = await api.update.install();
    if (!r || !r.ok) { toast((r && r.error) || (small ? 'the update did not start' : 'the installer did not start')); go.disabled = false; }
  };
  ft.appendChild(cancel);
  ft.appendChild(go);
  w.appendChild(ft);
  document.body.appendChild(w);
  S.update.refs = { fill, left, right, go, cancel, line, pb, meta, ft, small };
  return w;
}

function paintDownload() {
  const r = S.update.refs;
  if (!r) return;
  const { received, total } = S.update.progress;
  const pct = total ? Math.min(100, Math.round((received / total) * 100)) : 0;
  r.fill.style.width = pct + '%';
  r.left.textContent = fmtBytes(received) + (total ? ' of ' + fmtBytes(total) : '');
  r.right.textContent = pct + '%';
  if (total && received >= total) { r.go.disabled = false; r.right.textContent = 'verifying…'; }
}

function closeDownload() {
  const w = $('#dlWin');
  if (w) w.remove();
  S.update.refs = null;
}

/* Install a version that is already on disk. No download and no progress window. */
async function installStored() {
  if (!api || !api.update) return;
  try {
    const r = await api.update.install();
    if (!r || !r.ok) {
      // An install from before the launcher layout cannot be updated from inside: the update
      // would have to move the files it is running from. Say what to do instead of failing
      // silently, because the alternative is a person pressing Install and nothing happening.
      if (r && r.code === 'needs-installer') {
        toast('This install is older than the new updater, so the update has to come from the Setup file once. Download it from the POOF page, install it over this one, and every update after that happens inside the app.');
        return;
      }
      toast((r && r.error) || 'the installer did not start');
      return;
    }
    // The small update puts the new version beside the running one and points the launcher at
    // it; no installer window opens, so the toast must not promise one.
    toast(r.kind === 'app'
      ? 'Installing. POOF closes and comes back on the new version.'
      : 'The installer window is opening. POOF closes so it can replace its files.');
  } catch (e) {
    toast('The update failed: {why}', { why: (e && e.message) || e });
  }
}

/* What this update will download, decided where the download decides it. */
function updateKind() {
  const state = S.update.state || {};
  return S.update.kind || state.kind || (state.appAssetUrl && state.manifestUrl ? 'app' : 'installer');
}

async function updateInstall() {
  if (!api || !api.update) return;
  const known = S.update.state || {};
  if (known.downloaded && String(known.downloaded.version) === String(known.latestVersion)) return installStored();
  const kind = updateKind();
  S.update.progress = { received: 0, total: 0 };
  downloadWindow(kind);
  // wasPatch: a small update that fails offers the full installer in this same window, because
  // the alternative is a person with an update that will not come down and no way to get it.
  await runDownload(false, kind === 'app');
}

/* A download that fails says why in the window that is already open, and offers the installer
 * again rather than closing on a toast. */
function offerInstaller(why) {
  const refs = S.update.refs;
  if (!refs) return;
  const state = S.update.state || {};
  const size = Number(state.assetSize || (state.asset && state.asset.size) || 0);
  refs.line.textContent = refs.small
    ? t('The small update did not download: {why}. The full installer is {size}: the complete download.', { why: why || '', size: size ? fmtDownload(size) : '' })
    : t('The installer did not download: {why}. It is {size}.', { why: why || '', size: size ? fmtDownload(size) : '' });
  refs.pb.style.display = 'none';
  refs.meta.style.display = 'none';
  refs.go.textContent = refs.small ? t('Download the full installer') : t('Try the download again');
  refs.go.disabled = false;
  refs.go.onclick = async () => {
    refs.go.disabled = true;
    closeDownload();
    S.update.progress = { received: 0, total: 0 };
    downloadWindow('installer');
    await runDownload(true, false);
  };
}

async function runDownload(forceInstaller, wasPatch) {
  try {
    const r = await api.update.download({ installer: !!forceInstaller });
    if (!r || !r.ok) {
      if (wasPatch) { offerInstaller(r && r.error); return; }
      closeDownload();
      toast((r && r.error) || 'the download failed');
      return;
    }
    // It was already on disk, so nothing came down: say so instead of pretending to progress.
    if (r.reused) {
      closeDownload();
      toast('You already have this one — it is ready to install.');
      try {
        const st = await api.update.state();
        if (st && st.state) { S.update.state = st.state; S.update.dot = st.dot || S.update.dot; }
      } catch (_) {}
      if (S.view === 'settings') renderMain();
      return;
    }
    if (S.update.refs) {
      S.update.refs.go.disabled = false;
      // The download is on disk and its hash matched, so the window can say what pressing
      // Install does: for the small update there is no installer window at all.
      if (S.update.refs.small) {
        S.update.refs.line.textContent = t('Downloaded and checked against the published list. Install starts the new version beside this one: POOF closes and comes back on it.');
      }
    }
    paintDownload();
  } catch (e) {
    if (wasPatch) { offerInstaller((e && e.message) || ''); return; }
    closeDownload();
    toast('The download failed: {why}', { why: (e && e.message) || e });
  }
}

/* ---------------- sweep ---------------- */
const SWEEP_KINDS = [
  { kind: 'cache', icon: 'i-broom', label: t('Caches') },
  { kind: 'installer', icon: 'i-disk', label: t('Old installers') },
  { kind: 'empty-folder', icon: 'i-folder', label: t('Empty folders') },
  { kind: 'orphan', icon: 'i-trash', label: t('Orphaned files') },
  { kind: 'registry', icon: 'i-shield', label: t('Dead registry') },
  { kind: 'unused-app', icon: 'i-clock', label: t('Unused apps') },
  { kind: 'startup', icon: 'i-bolt', label: t('Dead startup entries') },
  { kind: 'service', icon: 'i-shield', label: t('Dead services') },
  { kind: 'task', icon: 'i-clock', label: t('Dead scheduled tasks') }
];
const SWEEP_PHASE_PCT = { caches: 12, installers: 20, empty: 30, orphans: 40, 'vendor-keys': 48, services: 56, tasks: 62, drivers: 70, providers: 76, packages: 82, registry: 90, unused: 95, finished: 100 };
const RING_C = 364.42;

/* What is ticked AND visible. With a filter on, the button must not claim bytes that are
 * not in the list in front of him. */
function sweepSelected() {
  const visible = S.sweep.filter ? new Set(S.sweep.items.filter((i) => i.kind === S.sweep.filter).map((i) => i.id)) : null;
  const all = S.sweep.items.filter((i) => S.sweep.sel.has(i.id));
  return visible ? all.filter((i) => visible.has(i.id)) : all;
}

function sweepHiddenTicked() {
  if (!S.sweep.filter) return 0;
  return S.sweep.items.filter((i) => S.sweep.sel.has(i.id) && i.kind !== S.sweep.filter).length;
}

function sweepSelectedAll() {
  const st = S.sweep;
  return (st.items || []).filter((i) => st.sel.has(i.id));
}
function sumBytes(list) { return list.reduce((a, i) => a + (i.bytes || 0), 0); }

function ringBox() {
  const w = el('div', 'ring');
  w.innerHTML = '<svg width="140" height="140" viewBox="0 0 140 140"><defs><linearGradient id="sweepGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffc4ad"/><stop offset="1" stop-color="#f0967f"/></linearGradient></defs><circle class="track" cx="70" cy="70" r="58" fill="none" stroke-width="9"/><circle class="bar" cx="70" cy="70" r="58" fill="none" stroke-width="9" stroke-dasharray="' + RING_C + '" stroke-dashoffset="' + RING_C + '"/></svg>';
  const mid = el('div', 'mid');
  const big = el('b', '', '0%');
  const small = el('span', '', t('scanned'));
  mid.appendChild(big);
  mid.appendChild(small);
  w.appendChild(mid);
  return { box: w, bar: w.querySelector('.bar'), big, small };
}

function renderSweep(main) {
  const st = S.sweep;
  const wrap = el('div', 'sweep-wrap');
  const ring = ringBox();

  const hero = el('div', 'hero');
  hero.appendChild(ring.box);
  const txt = el('div');
  const title = el('h2', '', st.state === 'scanning' ? t('Sweeping this PC') : st.state === 'done' ? t('Sweep finished') : t('Sweep this PC'));
  const sub = el('p', '', st.state === 'scanning'
    ? t('Reading the whole machine, one place at a time. Everything found is listed as it appears.')
    : st.state === 'done'
      ? t('Nothing has been removed. Tick what you want gone, then press the button.')
      : t('Looks through caches, old installers, empty folders, orphaned files, dead registry entries and apps you stopped using.'));
  const live = el('div', 'live');
  const pathEl = el('span', 'path', st.progress.current || '');
  const pulse = el('div', 'pulse');
  const pulseBar = el('i');
  if (st.state === 'scanning') {
    live.appendChild(el('span', 'dot'));
    live.appendChild(pathEl);
    pulse.appendChild(pulseBar);
    txt.appendChild(title);
    txt.appendChild(sub);
    txt.appendChild(live);
    txt.appendChild(pulse);
  } else if (st.state === 'done' || st.state === 'stopped') {
    const tick = icon('i-check');
    tick.style.stroke = 'var(--ok)';
    live.appendChild(tick);
    const secs = Math.max(1, Math.round((st.progress.elapsed || 0) / 1000));
    live.appendChild(el('span', '', (st.state === 'stopped' ? t('Stopped after ') : t('Finished in ')) + Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0') + ' · ' + (st.progress.files || 0).toLocaleString() + ' ' + t('files read')));
    txt.appendChild(title);
    txt.appendChild(sub);
    txt.appendChild(live);
    const notes = [];
    const res = st.result || null;
    if (res && res.drivesWhy) notes.push(t('Only {drives} could be swept: {why}', { drives: (res.drives || []).join(', '), why: res.drivesWhy }));
    if (res && (res.cloudSkipped || []).length) notes.push(t('{n} folder(s) were not measured because their files may live in the cloud.', { n: res.cloudSkipped.length }));
    for (const n of notes) txt.appendChild(el('p', 'note', n));
  } else {
    txt.appendChild(title);
    txt.appendChild(sub);
    txt.appendChild(live);
    txt.appendChild(pulse);
  }
  hero.appendChild(txt);

  const act = el('div');
  act.style.cssText = 'position:absolute;right:20px;top:18px;display:flex;gap:8px';
  if (st.state === 'scanning') {
    const stop = el('button', 'btn');
    stop.appendChild(el('span', '', t('Stop')));
    stop.onclick = stopSweep;
    act.appendChild(stop);
  } else {
    const go = el('button', 'btn primary');
    go.appendChild(icon('i-broom'));
    go.appendChild(el('span', '', st.state === 'done' ? t('Sweep again') : t('Start the sweep')));
    go.onclick = startSweep;
    act.appendChild(go);
  }
  hero.appendChild(act);

  // The standing card that used to sit here is gone, and so is the dialog that replaced it: he
  // asked for the restore point to be made without asking him and without telling him, so POOF
  // takes it quietly before a removal and carries on if Windows will not give it one.
  wrap.appendChild(hero);

  const tiles = el('div', 'tiles');
  const tileRefs = {};
  const byKind = (st.result && st.result.totals && st.result.totals.byKind) || {};
  const maxKind = Math.max(1, ...Object.values(byKind).map((k) => k.bytes || 0));
  for (const k of SWEEP_KINDS.slice(0, 6)) {
    const tileEl = el('button', 'tile' + (st.filter === k.kind ? ' on' : '') + (st.state === 'scanning' ? ' scanning' : ''));
    tileEl.type = 'button';
    tileEl.title = k.label;
    tileEl.onclick = () => {
      // Click the tile to see only that kind; click it again to see everything. The list moves
      // into view and back to its top, so the change happens where he is looking.
      st.filter = st.filter === k.kind ? '' : k.kind;
      renderMain();
      const l = document.querySelector('.sweep-list');
      if (l) l.scrollTop = 0;
    };
    const top = el('div', 'top');
    top.appendChild(icon(k.icon));
    top.appendChild(el('b', '', t(k.label)));
    const found = byKind[k.kind] || { items: 0, bytes: 0, files: 0 };
    // The count lives on the element as a number: a check must not have to read a translated
    // sentence to know what this tile promises.
    tileEl.dataset.kind = k.kind;
    tileEl.dataset.found = String(found.items || 0);
    const em = el('em', '', found.bytes ? fmtBytes(found.bytes) : '');
    top.appendChild(em);
    tileEl.appendChild(top);
    const line = el('div', 'sub', found.items ? found.items.toLocaleString() + ' ' + t('found') : t('nothing found yet'));
    tileEl.appendChild(line);
    const bar = el('div', 'bar');
    const fill = el('i');
    fill.style.width = Math.round(((found.bytes || 0) / maxKind) * 100) + '%';
    bar.appendChild(fill);
    tileEl.appendChild(bar);
    tileRefs[k.kind] = { em, line, fill };
    tiles.appendChild(tileEl);
  }
  wrap.appendChild(tiles);

  const headRow = el('div', 'sw-sect');
  const visible = st.filter ? st.items.filter((i) => i.kind === st.filter) : st.items;
  // Tick the whole list in one press: cleaning nine rows should not be nine clicks.
  const all = el('div', 'box sw-all' + (visible.length && visible.every((i) => st.sel.has(i.id)) ? ' on' : ''));
  all.id = 'sweepAll';
  all.dataset.state = visible.length && visible.every((i) => st.sel.has(i.id)) ? 'all' : 'some';
  all.onclick = () => {
    const every = visible.length && visible.every((i) => st.sel.has(i.id));
    for (const i of visible) { if (every) st.sel.delete(i.id); else st.sel.add(i.id); }
    renderMain();
    renderDetail();
  };
  headRow.appendChild(all);
  const headTxt = el('span', '', st.state === 'done' ? t('Everything found') : t('Found so far'));
  headRow.appendChild(headTxt);
  if (st.filter) {
    const only = el('button', 'chip on', t((SWEEP_KINDS.find((k) => k.kind === st.filter) || {}).label || st.filter));
    only.onclick = () => { st.filter = ''; renderMain(); };
    headRow.appendChild(only);
  }
  const sel = visible.filter((i) => st.sel.has(i.id));
  const listCount = el('span', 'sw-picked', sel.length
    ? t('{n} ticked', { n: sel.length.toLocaleString() }) + ' · ' + fmtBytes(sumBytes(sel))
    : '');
  // What the list says it holds, as a number, for the same reason.
  listCount.dataset.count = String(visible.length);
  listCount.dataset.picked = String(sel.length);
  listCount.dataset.pickedBytes = String(sumBytes(sel));
  headRow.appendChild(listCount);
  const total0 = el('span', 'sw-totalcount', visible.length ? count(visible.length, 'items') : '');
  headRow.appendChild(total0);
  wrap.appendChild(headRow);

  const list = el('div', 'sweep-list');
  wrap.appendChild(list);
  main.appendChild(wrap);

  list.onscroll = () => paintSweepList();
  S.sweep.refs = { ring, pathEl, pulseBar, tileRefs, title, sub, list };
  paintSweepList();
  paintSweep();
}

/* One DOM row per visible item, never per item found: a sweep that turns up thousands of
 * items must not build thousands of nodes, and it must not rebuild the page on every tick. */
const SWEEP_ROW_H = 54;
function paintSweepList() {
  const st = S.sweep;
  const list = st.refs && st.refs.list;
  if (!list) return;
  if (!st.items.length) {
    list.innerHTML = '';
    // A finished sweep that found nothing is a result, not an empty page: it must not tell him
    // the sweep never ran.
    list.appendChild(el('div', 'empty',
      st.state === 'scanning' ? t('Reading the machine. The first results appear here.')
        : st.state === 'done' ? t('The sweep finished and found nothing to offer.')
          : st.state === 'stopped' ? t('Stopped before anything was found.')
            : t('Nothing yet. Press Start the sweep.')));
    return;
  }
  const rows = (st.filter ? st.items.filter((i) => i.kind === st.filter) : st.items.slice())
    // Sorted by the program they belong to, so a program's leftovers sit together under one
    // heading instead of appearing in whatever order the scan walked the disk.
    .sort((a, b) => {
      const ao = a.owner || '';
      const bo = b.owner || '';
      if (!ao && bo) return 1;      // a leftover that belongs to no program goes last
      if (ao && !bo) return -1;
      return ao < bo ? -1 : ao > bo ? 1 : 0;
    });
  // The list is grouped by what the leftover is - unused programs, old installers, dead registry
  // keys - because that is how he reads it: what am I looking at, and how much of it is there.
  const layout = [];
  let lastKind = null;
  for (const it of rows) {
    if (!st.filter && it.kind !== lastKind) {
      const label = (SWEEP_KINDS.find((k) => k.kind === it.kind) || {}).label || it.kind;
      const group = rows.filter((r) => r.kind === it.kind);
      layout.push({ head: t(label), kind: it.kind, count: group.length, bytes: sumBytes(group), h: 30 });
      lastKind = it.kind;
    }
    layout.push({ it, h: SWEEP_ROW_H });
  }
  let acc = 0;
  for (const e of layout) { e.top = acc; acc += e.h; }
  const total = acc;

  let spacer = list.querySelector('.sw-spacer');
  if (!spacer) {
    list.innerHTML = '';
    spacer = el('div', 'sw-spacer');
    spacer.style.position = 'relative';
    list.appendChild(spacer);
  }
  spacer.style.height = total + 'px';
  const top = list.scrollTop;
  const height = list.clientHeight || 520;
  spacer.innerHTML = '';
  for (const e of layout) {
    if (e.top + e.h < top - 3 * SWEEP_ROW_H) continue;
    if (e.top > top + height + 3 * SWEEP_ROW_H) break;
    if (e.head) {
      const band = el('div', 'sw-group');
      band.dataset.kind = e.kind || '';
      band.style.position = 'absolute';
      band.style.left = '0';
      band.style.right = '0';
      band.style.top = e.top + 'px';
      band.style.height = (e.h - 4) + 'px';
      band.appendChild(el('span', 'g-name', e.head));
      band.appendChild(el('span', 'g-meta', count(e.count, 'items') + ' · ' + fmtBytes(e.bytes)));
      spacer.appendChild(band);
      continue;
    }
    const row = sweepRow(e.it);
    row.style.position = 'absolute';
    row.style.left = '0';
    row.style.right = '0';
    row.style.top = e.top + 'px';
    row.style.height = (e.h - 2) + 'px';
    spacer.appendChild(row);
  }
}

/* The phrase a row carries: the headline fact, short enough to scan down a column. The full
 * sentence is still there, in the row's tooltip and in the review dialog - a list of nine items
 * cannot be nine sentences wide. */
function shortReason(it) {
  const r = it.i18n;
  if (!r) return String(it.reason || '').split(' · ')[0];
  switch (r.k) {
    case 'cache': return t('cache') + ' · ' + count(r.files, 'files');
    case 'installer': return t('installer') + ' · ' + ago(r.ms);
    case 'empty': return t('empty folder') + ' · ' + ago(r.ms);
    case 'orphan': return t('no program owns it') + ' · ' + ago(r.ms);
    case 'registry': return t('points at a path that is gone');
    case 'vendor-orphan': return t('no uninstall entry, folder gone');
    case 'vendor-husk': return t('empty key, no folder');
    case 'driver-orphan': return t('no installed driver uses it');
    case 'provider-orphan': return t('names a file that is gone');
    case 'package-orphan': return t('folder is not on the disk');
    case 'startup': return t('starts a file that is gone');
    case 'service-orphan': return t('runs a file that is gone');
    case 'task-orphan': return t('runs a file that is gone');
    default: return String(it.reason || '').split(' · ')[0];
  }
}

/* The reason a person reads, in the language they picked. The scanner hands over the
 * pieces (kind, age, file count) and the sentence is built here, never in the scanner. */
function ago(ms) {
  const d = Math.max(0, Math.round((Date.now() - (ms || 0)) / 86400000));
  if (d === 0) return t('today');
  if (d === 1) return t('yesterday');
  if (d < 31) return d + ' ' + t('days ago');
  if (d < 365) return Math.round(d / 30) + ' ' + t('months ago');
  return (d / 365).toFixed(1) + ' ' + t('years ago');
}

function sweepReason(it, short) {
  const r = it.i18n;
  if (!r) return it.reason || '';
  switch (r.k) {
    case 'cache':
      return t(r.label) + ' · ' + count(r.files, 'files') + ' · ' + t(r.why)
        + (r.unread ? ' · ' + t('{n} of them could not be read', { n: Number(r.unread).toLocaleString() }) : '');
    case 'installer':
      return t('installer · last changed ') + ago(r.ms)
        + (r.matched ? ' · ' + t('a program with this name is installed') : ' · ' + t('no installed program matches its name'));
    case 'empty':
      return t('empty folder · ') + t('nothing written since ') + ago(r.ms);
    case 'orphan':
      return t('no installed program matches this folder') + ' · ' + t('nothing written since ') + ago(r.ms);
    case 'registry':
      return t('the uninstall entry points at ') + r.target + t(', which does not exist');
    case 'vendor-orphan':
      return t('no uninstall entry, and the folder this vendor key names is gone');
    case 'vendor-husk':
      return t('no uninstall entry, no folder, and this key holds nothing at all');
    case 'driver-orphan':
      return t('the driver package ') + r.pkg + t(' is in the store and no installed driver points at it');
    case 'provider-orphan':
      return t('the event-log provider ') + r.provider + t(' names ') + r.file + t(', which does not exist');
    case 'package-orphan':
      return t('the store package ') + r.pkg + t(' is registered and its folder is not on the disk');
    case 'startup':
      return t('it starts ') + r.file + t(', which does not exist');
    case 'service-orphan':
      return t('the service ') + r.service + t(' runs ') + r.exe + t(', which does not exist');
    case 'task-orphan':
      return t('the task ') + r.task + t(' runs ') + r.exe + t(', which does not exist');
    case 'unused':
      // The second clause is what makes this row long, so it is the first thing to go when the
      // row cannot hold it: a sentence that ends beats a sentence that is cut.
      return t('nothing written inside this program since ') + ago(r.ms)
        + (short ? '' : ' · ' + t('removing it is a full uninstall, clearing its cache is not'));
    case 'dead':
      return t('the program is gone: ') + r.loc + t(' does not exist');
    default:
      return it.reason || '';
  }
}

/* The guard's own words, in the language he picked. safety.js sends a code and the
 * values, never a finished sentence. */
const RISK_TEXT = {
  nothing: t('nothing to remove'),
  wildcard: t('wildcards are not a path'),
  device: t('device paths are not accepted'),
  notabsolute: t('not an absolute path'),
  drive: t('This is an entire drive. Everything on it goes.'),
  network: t('This is a whole network share.'),
  bootfile: t('Windows needs this file to start.'),
  rootlabel: t('This is {label}. Windows lives there.'),
  insideroot: t('Removing this would remove {label} as well.'),
  windows: t('This is inside the Windows folder. Windows may stop starting.'),
  poof: t('This is where POOF itself is installed.'),
  quarantine: "This is POOF's quarantine folder. Anything in it is your only copy.",
  toplevel: t('This is a top-level folder on the drive.'),
  regonly: t('only HKLM, HKCU and HKCR keys can be removed'),
  regroot: t('This is {label}.'),
  regcontains: t('This key contains {label}.'),
  regtop: t('This is a top-level registry key.')
};

function riskText(it) {
  if (it.risk === 'ok' || !it.risk) return '';
  // Only a row with a named risk gets a marker; an item that is merely a caution says why in
  // its own reason and does not need to repeat it. The full sentence belongs in the review
  // dialog, where there is room: on the row it ran past the width and stopped mid-sentence,
  // which reads as a bug even when the number beside it is right.
  if (!it.riskCode && !it.riskReason) return '';
  return ' · ' + t(it.risk === 'danger' ? 'needs a confirmation' : 'check this one');
}

/* The identity of a sweep item, for the clean's per-row state. A registry key and a startup
 * value have no path, and keying them by path left two of the four action types stuck at
 * "queued" for the whole run. */
function cleanKey(it) {
  if (!it) return '';
  if (it.path) return 'p:' + it.path;
  if (it.key) return 'k:' + it.key + '|' + (it.valueName || it.name || '');
  return 'i:' + (it.id || it.name || '');
}

/* He asked for no mouse selection, and the copy buttons only cover the report. A path he
 * wants to paste somewhere is taken with a right-click on the row itself. */
async function copyPath(text) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(String(text));
    toast('Path copied');
  } catch (_) {
    toast('Could not copy');
  }
}

function withCopyPath(node, getText) {
  node.addEventListener('contextmenu', (ev) => {
    const text = typeof getText === 'function' ? getText() : getText;
    if (!text) return;
    ev.preventDefault();
    copyPath(text);
  });
  return node;
}

function sweepRow(it) {
  const st = S.sweep;
  const row = el('div', 'sw-row');
  const box = el('div', 'box' + (st.sel.has(it.id) ? ' on' : '') + (it.risk === 'danger' ? ' danger' : ''));
  box.onclick = () => {
    if (st.sel.has(it.id)) st.sel.delete(it.id); else st.sel.add(it.id);
    box.classList.toggle('on', st.sel.has(it.id));
    paintSweep();
    // Ticking changes what the Clean button would remove, so the button and the counts have
    // to move with it. They live in the side panel, which paintSweep does not touch.
    renderDetail();
  };
  row.appendChild(box);

  // Column one: what it is. The name, and under it the program it belongs to.
  const title = el('div', 't', it.name || it.path || it.key || '');
  if (it.owner) {
    const owner = el('small', '', it.owner);
    owner.dataset.owner = it.owner;
    title.appendChild(owner);
  }
  row.appendChild(title);

  // Column two: why it is on the list, as a phrase. The sentence behind it is the tooltip and
  // the review dialog, never the row.
  const conf = it.confidence;
  const confText = conf && conf.level ? t('confidence.' + conf.level) : '';
  const full = (confText ? confText + ' - ' : '') + sweepReason(it) + riskText(it);
  const why = el('div', 'sw-why', (confText ? confText + ' · ' : '') + shortReason(it));
  why.title = full;
  if (conf && conf.level) {
    row.dataset.confidence = conf.level;
    why.dataset.confidence = conf.level;
    const codes = (conf.codes || []).map((c) => t('conf.' + c)).filter(Boolean);
    if (codes.length) row.title = t('why this is on the list: ') + codes.join(' - ');
  }
  row.appendChild(why);

  // Column three: where it is. Column four: how big. Both at the same x on every row.
  const p = el('div', 'sw-path', it.path || it.key || '');
  p.title = it.path || it.key || '';
  row.appendChild(p);
  row.appendChild(el('div', 'v', it.path ? fmtSize(it.bytes) : (it.bytes ? fmtBytes(it.bytes) : '—')));

  // Column five: the one action a row can offer.
  const act = el('div', 'sw-act');
  if (it.action === 'uninstall') {
    const open = el('button', 'btn');
    open.appendChild(el('span', '', t('Open')));
    open.onclick = () => {
      const app = S.apps.find((a) => a.name === it.name) || null;
      if (app) { S.selected = app; S.view = 'library:all'; setView('library:all'); }
      else toast('Open it from the library list');
    };
    act.appendChild(open);
  }
  row.appendChild(act);

  withCopyPath(row, it.path || it.key || '');
  const state = st.clean[cleanKey(it)];
  if (state) {
    // The class is the raw code; only the text is translated.
    row.classList.add('doing', 'is-' + state);
    row.appendChild(el('span', 'sw-state ' + state, t(state)));
  }
  return row;
}

function renderSweepSide(d) {
  const st = S.sweep;
  if (!S.restoreStatus && api && api.restore && api.restore.status) {
    api.restore.status().then((r) => { S.restoreStatus = r || { protectionEnabled: false }; if (S.view === 'sweep') renderDetail(); }).catch(() => {});
  }
  const sel = sweepSelected();
  const card = el('div', 'sw-total');
  card.appendChild(el('div', 'k', t('Found')));
  const found = el('div', 'v', fmtBytes(st.progress.bytes || sumBytes(st.items)));
  card.appendChild(found);
  card.appendChild(el('div', 'u', count(st.items.length || 0, 'items') + ' · ' + (sel.length ? sel.length.toLocaleString() + ' ' + t('ticked') : t('nothing ticked'))));
  d.appendChild(card);

  const list = el('div');
  const kinds = {};
  for (const it of st.items) kinds[it.kind] = (kinds[it.kind] || 0) + (it.bytes || 0);
  for (const k of SWEEP_KINDS) {
    if (!kinds[k.kind]) continue;
    const row = el('div', 'kv');
    row.appendChild(el('span', '', t(k.label)));
    row.appendChild(el('b', '', fmtBytes(kinds[k.kind])));
    list.appendChild(row);
  }
  d.appendChild(list);

  const clean = el('button', 'btn primary');
  clean.style.width = '100%';
  clean.appendChild(icon('i-trash'));
  const hidden = sweepHiddenTicked();
  // With nothing ticked the button used to read "Clean 0 B" and sit greyed out, which tells
  // him nothing. Say what to do instead.
  clean.appendChild(el('span', '', sel.length
    ? t('Clean ') + fmtSize(sumBytes(sel)) + (hidden ? ' · ' + hidden + ' ' + t('hidden by the filter') : '')
    : t('Clean')));
  clean.disabled = !sel.length || st.state === 'scanning';
  clean.onclick = cleanSweep;
  d.appendChild(clean);

  if (!sel.length) {
    d.appendChild(el('div', 'safe', t('Tick what you want gone, then press Clean')));
  }

  if (st.state === 'scanning') {
    const stop = el('button', 'btn');
    stop.style.width = '100%';
    stop.appendChild(el('span', '', t('Stop the sweep')));
    stop.onclick = stopSweep;
    d.appendChild(stop);
  }
  d.appendChild(el('div', 'safe', S.settings.deleteMode === 'delete'
    ? t('Permanent: these files are deleted, not quarantined')
    : t('Moves to Quarantine for ') + (S.settings.deleteMode === 'quarantine30' ? '30' : '7') + ' ' + t('days')));
  // No line about System Protection and no offer to turn it on: he asked for the restore point
  // to be POOF's own business, made without asking him and without telling him.

  const counters = el('div');
  counters.style.cssText = 'margin-top:auto;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:13px;padding:12px 13px';
  counters.appendChild(el('div', 'k', st.state === 'scanning' ? t('Live') : t('This sweep')));
  const kv = (label, value) => {
    const r = el('div', 'kv');
    r.style.border = '0';
    r.style.padding = '4px 0';
    r.appendChild(el('span', '', label));
    const b = el('b', '', value);
    r.appendChild(b);
    counters.appendChild(r);
    return b;
  };
  kv(t('Files read'), (st.progress.files || 0).toLocaleString());
  kv(t('Items found'), (st.progress.items || 0).toLocaleString());
  // "0s" is English: the unit goes through the same table as everything else.
  kv(t('Elapsed'), t('{n}s', { n: Math.floor((st.progress.elapsed || 0) / 1000) }));
  d.appendChild(counters);
}

function paintSweep() {
  const st = S.sweep;
  const refs = st.refs;
  if (!refs) return;
  const pct = Math.max(0, Math.min(100, st.progress.pct || 0));
  refs.ring.bar.setAttribute('stroke-dashoffset', String(RING_C * (1 - pct / 100)));
  if (st.state === 'done') {
    refs.ring.big.textContent = fmtBytes(st.progress.bytes || sumBytes(st.items));
    refs.ring.small.textContent = t('found');
  } else {
    refs.ring.big.textContent = Math.round(pct) + '%';
    refs.ring.small.textContent = st.state === 'scanning' ? t('scanned') : t('ready');
  }
  refs.pulseBar.style.width = pct + '%';
  // Which stage, of how many, and what it is reading right now: a long sweep has to look alive.
  const stage = st.progress.stage;
  if (st.state === 'scanning' && stage) {
    refs.pathEl.textContent = t('Stage {n} of {total}', { n: stage.index, total: stage.count })
      + ' · ' + t(stage.label)
      + (st.progress.current ? ' · ' + st.progress.current : '');
  } else if (st.state === 'scanning' && st.progress.drive) {
    refs.pathEl.textContent = t('Reading drive') + ' ' + st.progress.drive + (st.progress.current ? ' · ' + st.progress.current : '');
  } else if (st.progress.current) refs.pathEl.textContent = st.progress.current;
  // Counted from the items that are still here, not from the scan's own totals: after a removal
  // the old numbers would keep promising bytes that are already gone.
  const byKind = {};
  for (const it of st.items) {
    const k = byKind[it.kind] || (byKind[it.kind] = { items: 0, bytes: 0, files: 0 });
    k.items += 1;
    k.bytes += it.bytes || 0;
    k.files += it.files || 0;
  }
  for (const k of SWEEP_KINDS) {
    const r = refs.tileRefs[k.kind];
    if (!r) continue;
    const f = byKind[k.kind] || { items: 0, bytes: 0 };
    r.em.textContent = f.bytes ? fmtBytes(f.bytes) : '';
    r.line.textContent = f.items
      ? f.items.toLocaleString() + ' ' + t(st.state === 'scanning' ? 'found' : 'left')
      : t(st.state === 'scanning' ? 'nothing found yet' : 'nothing left');
  }
}

async function startSweep() {
  const st = S.sweep;
  if (st.state === 'scanning') return;
  st.state = 'scanning';
  st.items = [];
  st.sel = new Set();
  st.result = null;
  st.progress = { pct: 0, phase: '', items: 0, bytes: 0, files: 0, current: '', elapsed: 0 };
  renderMain();
  renderDetail();
  if (!api || !api.sweep) { toast('The scanner is not available'); st.state = 'idle'; renderMain(); return; }
  let queued = [];
  let frame = 0;
  const flush = () => {
    frame = 0;
    if (!queued.length) return;
    for (const it of queued) {
      st.items.push(it);
      if (it.selected) st.sel.add(it.id);
    }
    queued = [];
    if (S.view === 'sweep') { paintSweepList(); paintSweep(); }
  };
  const off = api.on ? api.on('plan:event', (e) => {
    if (e.kind !== 'sweep-progress') return;
    if (e.item) {
      // Items arrive one at a time; they are added and drawn once per frame, not per item.
      queued.push(e.item);
      if (!frame) frame = requestAnimationFrame(flush);
      return;
    }
    st.progress.pct = Math.max(st.progress.pct, SWEEP_PHASE_PCT[e.phase] || st.progress.pct);
    st.progress.items = e.items || st.progress.items;
    st.progress.bytes = e.bytes || st.progress.bytes;
    st.progress.files = e.files || st.progress.files;
    st.progress.current = e.current || st.progress.current;
    st.progress.elapsed = e.elapsed || st.progress.elapsed;
    st.progress.drive = e.drive || st.progress.drive;
    if (e.stage) st.progress.stage = e.stage;
    if (S.view === 'sweep') {
      paintSweep();
      // The live counters live in the side panel, which paintSweep does not touch: without this
      // they read 0 / 0 / 0s for the whole run, which is exactly what a hang looks like.
      const now2 = Date.now();
      if (!startSweep._lastSide || now2 - startSweep._lastSide > 500) {
        startSweep._lastSide = now2;
        renderDetail();
      }
    }
  }) : () => {};
  try {
    const res = await api.sweep.start({});
    st.result = res || null;
    st.items = (res && res.items) || [];
    st.sel = new Set(st.items.filter((i) => i.selected).map((i) => i.id));
    st.progress.bytes = (res && res.totals && res.totals.bytes) || sumBytes(st.items);
    st.progress.items = st.items.length;
    st.progress.pct = 100;
    st.state = res && res.state === 'stopped' ? 'stopped' : 'done';
    if (st.state === 'done' && window.sfx) sfx.done();
    if (res && res.errors && res.errors.length) toast(res.errors[0]);
  } catch (e) {
    st.state = 'idle';
    toast('The sweep failed: {why}', { why: (e && e.message) || e });
  }
  off();
  if (frame) cancelAnimationFrame(frame);
  queued = [];
  if (S.view === 'sweep') { renderMain(); renderDetail(); }
  // A sweep that only lists is not a sweep: the run removes what it found and can act on, with
  // the same quarantine and the same restore point as any other removal. Nothing above "ok"
  // risk is ever ticked by itself, so what is left is only what he ticked.
  if (st.state === 'done' && S.settings.sweepClean !== false) {
    // Only what the evidence puts at Good or above, and only what the scan ticked.
    const strong = st.items.filter((i) => i.selected && i.confidence && !i.confidence.displayOnly
      && (i.confidence.level === 'good' || i.confidence.level === 'veryGood'));
    if (strong.length) await cleanSweep({ auto: true });
    else if (st.items.length) toast('{n} items found, none strong enough to remove on their own', { n: st.items.length });
  }
}

async function stopSweep() {
  if (api && api.sweep) await api.sweep.cancel();
}

async function cleanSweep(opts = {}) {
  const st = S.sweep;
  const auto = !!opts.auto;
  // One clean at a time. A second one started over the first would post a second job to the
  // worker, and the stop would then be sent to the wrong one.
  if (S.cleaning) return;
  const ticked = sweepSelected();
  if (!ticked.length) return toast('Nothing is ticked');
  // Unused apps are a full uninstall, not a folder delete: they are not cleaned from here.
  const appItems = ticked.filter((i) => i.action === 'uninstall');
  const items = ticked.filter((i) => i.action !== 'uninstall');
  if (appItems.length) {
    toast('{n} unused app(s) are removed from the library, not here', { n: appItems.length });
  }
  if (!items.length) return;
  // An automatic run acts only on Good and above. Below that the run reports the item and leaves
  // it alone: a sweep that takes a guess is the thing he would never forgive.
  if (auto) {
    const strong = items.filter((i) => i.confidence && (i.confidence.level === 'good' || i.confidence.level === 'veryGood'));
    if (!strong.length) return;
    items.length = 0;
    items.push(...strong);
  }
  const danger = items.filter((i) => i.risk === 'danger');
  let confirmedDanger = false;
  if (danger.length && auto) {
    // An automatic run never takes a dangerous item: it was not ticked, and it will not be
    // confirmed by a dialog nobody opened.
    const safe = items.filter((i) => i.risk !== 'danger');
    items.length = 0;
    items.push(...safe);
    if (!items.length) return;
  } else if (danger.length) {
    const ok = await askDanger(danger);
    if (!ok) return;
    confirmedDanger = true;
  }
  S.cleaning = true;
  const endClean = () => { S.cleaning = false; const m = $('#modal'); if (m) m.dataset.run = 'done'; };
  openModal(t('Cleaning…'), count(items.length, 'items') + ' · ' + fmtBytes(sumBytes(items)));
  // The dialog says which state it is in on the element itself, so a check never has to read a
  // translated title to know whether the work is still going.
  $('#modal').dataset.run = 'cleaning';

  // Every row starts queued, and each one moves as the executor reports it. The bar and
  // the counter follow the same events, so what he watches is the real work, not a timer.
  st.clean = {};
  st.cleanDone = 0;
  st.cleanCurrent = '';
  for (const it of items) st.clean[cleanKey(it)] = 'queued';
  // The total is the number of rows that can actually move: a registry key and a startup
  // value are rows too, and counting only paths left the bar short and the counter stuck.
  st.cleanTotal = Object.keys(st.clean).length;

  const body = $('#mBody');
  const top = el('div', 'clean-top');
  const bar = el('div', 'bar');
  const fill = el('i');
  bar.appendChild(fill);
  // A pair of digits joined by a slash has no strong character to take its direction from, so
  // in a right-to-left paragraph the numbers swap places. It is told: left to right, isolated.
  const countEl = el('div', 'clean-count', '0 / ' + items.length);
  countEl.dir = 'ltr';
  countEl.dataset.done = '0';
  countEl.dataset.total = String(items.length);
  const totalBytes = sumBytes(items);
  const bytesEl = el('div', 'clean-bytes', fmtSize(0) + ' / ' + fmtSize(totalBytes));
  const now = el('div', 'clean-now', t('queued'));
  top.appendChild(bar);
  top.appendChild(countEl);
  top.appendChild(bytesEl);
  top.appendChild(now);
  body.appendChild(top);
  let doneBytes = 0;
  const counted = new Set();

  // A run he cannot stop is not a run he controls. The executor stops between items and says
  // what it had already done, so the stop lands somewhere honest.
  const foot = $('#mFoot');
  foot.innerHTML = '';
  // A stop he pressed is remembered here too: if the run ends badly on its way out, the screen
  // still has to say he stopped it rather than closing on him as if nothing happened.
  let stopPressed = false;
  const stopBtn = el('button', 'btn', t('Stop'));
  stopBtn.onclick = async () => {
    stopPressed = true;
    stopBtn.disabled = true;
    stopBtn.textContent = t('Stopping…');
    try { await api.sweep.cancel(); } catch (_) {}
  };
  foot.appendChild(el('div', 'safe', t('What is already removed stays removed')));
  foot.appendChild(stopBtn);

  const log = el('div', 'plog clean-log');
  const rowRefs = new Map();
  for (const it of items) {
    const row = el('div', 'l');
    const tag = el('span', 'st queued', t('queued'));
    row.appendChild(tag);
    row.appendChild(el('span', 'nm', it.name || it.path || it.key || ''));
    log.appendChild(row);
    rowRefs.set(cleanKey(it), { row, tag });
  }
  body.appendChild(log);

  // The code is stored and only the text is translated: keeping the translated word here is
  // what left the counter and the row classes stuck at zero in Arabic.
  const setState = (key, code) => {
    if (!key || !st.clean.hasOwnProperty(key)) return;
    st.clean[key] = code;
    const ref = rowRefs.get(key);
    if (ref) {
      ref.tag.className = 'st ' + code;
      ref.tag.textContent = t(code);
    }
    if ((code === 'gone' || code === 'failed') && !counted.has(key)) {
      counted.add(key);
      if (code === 'gone') {
        const it = items.find((i) => cleanKey(i) === key);
        doneBytes += (it && it.bytes) || 0;
      }
      bytesEl.textContent = fmtSize(doneBytes) + ' / ' + fmtSize(totalBytes);
    }
    if (code === 'gone' || code === 'failed') {
      st.cleanDone = Object.values(st.clean).filter((v) => v === 'gone' || v === 'failed').length;
      countEl.textContent = st.cleanDone + ' / ' + st.cleanTotal;
      countEl.dataset.done = String(st.cleanDone);
      countEl.dataset.total = String(st.cleanTotal);
      fill.style.width = Math.round((st.cleanDone / Math.max(1, st.cleanTotal)) * 100) + '%';
    }
    if (S.view === 'sweep') paintSweepList();
  };

  const off = api.on ? api.on('plan:event', (e) => {
    if (e.kind === 'file-start') {
      st.cleanCurrent = e.path || '';
      now.textContent = e.path || '';
      setState('p:' + e.path, 'working');
      return;
    }
    if (e.kind === 'file-done') { setState('p:' + e.path, e.status === 'deleted' || e.status === 'quarantined' ? 'gone' : 'failed'); return; }
    if (e.kind === 'phase') { now.textContent = t('phase.' + String(e.phase)); return; }
    if (e.kind === 'step') {
      const s0 = e.entry || {};
      // Registry keys and startup values report a key, not a path. They are rows too.
      const key = s0.path ? 'p:' + s0.path
        : s0.key ? 'k:' + s0.key + '|' + (s0.name || s0.valueName || '')
        : '';
      if (key && st.clean.hasOwnProperty(key)) {
        const good = s0.ok === true || ['deleted', 'quarantined', 'removed'].includes(s0.status);
        setState(key, good || s0.status === 'missing' ? 'gone' : 'failed');
      }
    }
  }) : () => {};
  try {
    const r = await api.sweep.clean(items, {
      // A sweep run always takes a restore point and always quarantines, whatever his settings
      // say: it deletes on one press, so the net is not optional.
      restorePoint: (opts.skipRestorePoint || S.skipRestorePoint) ? false : (auto ? true : S.settings.restorePoint),
      quarantine: auto ? true : S.settings.deleteMode !== 'delete',
      confirmedDanger
    }, S.apps);
    off();

    // A blocked run is not a cleaned run. Say the real cause and keep every item.
    if (r && r.blocked) {
      endClean();
      closeModal();
      if (r.blocked === 'restore-point') {
        // He asked for restore points to be made freely, without asking him and without telling
        // him. POOF turns System Protection on itself if Windows allows it and tries once more;
        // if it still cannot, it runs with the net that is actually there. Nothing is shown: the
        // fact belongs in the report of the run, not on his screen.
        const rp = r.restorePoint || {};
        if (!opts.restoreTried) {
          let enabled = false;
          if (rp.needsEnable) { try { const res = await api.restore.enable(); enabled = !!(res && res.ok); } catch (_) {} }
          return cleanSweep(Object.assign({}, opts, {
            skipRestorePoint: !enabled, restoreTried: true, restoreNote: rp,
            net: enabled ? opts.net : 'quarantine'
          }));
        }
        return cleanSweep(Object.assign({}, opts, { skipRestorePoint: true, restoreTried: true, restoreNote: rp, net: 'quarantine' }));
      }
      openModal(t('Nothing was removed'), r.reason || t('POOF stopped before touching anything.'));
      const b = $('#mBody');
      const f = $('#mFoot');
      f.innerHTML = '';
      const ok = el('button', 'btn primary', t('I understand'));
      ok.onclick = closeModal;
      f.appendChild(el('div', 'safe', t('The list is untouched')));
      f.appendChild(ok);
      return;
    }

    // Only what the executor says it removed leaves the list.
    const gone = new Set();
    const waiting = [];
    for (const step of ((r && r.steps) || [])) {
      if (!step) continue;
      // Waiting for a restart is not gone: the path is still on the disk, so the row stays and
      // says what it is waiting for. Dropping it from the list is how POOF once told him a file
      // was removed while it sat on his desktop.
      if (step.status === 'pending-reboot') {
        waiting.push(step);
        if (step.path) {
          const it = st.items.find((i) => i.path && String(i.path).toLowerCase() === String(step.path).toLowerCase());
          if (it) { it.waitsForRestart = true; it.reason = step.reason || t('Windows will remove it at the next restart'); }
        }
        continue;
      }
      if (['deleted', 'quarantined'].indexOf(step.status) === -1) continue;
      if (step.path) gone.add('p:' + String(step.path).toLowerCase());
      if (step.key) gone.add('k:' + String(step.key).toLowerCase());
    }
    st.items = st.items.filter((i) => {
      if (gone.size) {
        const key = i.path ? 'p:' + String(i.path).toLowerCase() : i.key ? 'k:' + String(i.key).toLowerCase() : '';
        if (key && !gone.has(key)) return true;
        if (key && gone.has(key)) { st.sel.delete(i.id); return false; }
      }
      // No step list at all: keep the item, because nothing proves it went.
      return true;
    });
    st.sel = new Set([...st.sel].filter((id) => st.items.some((i) => i.id === id)));
    if (st.result) st.result.totals.bytes = sumBytes(st.items);

    const counts = (r && r.counts) || {};
    const removed = (counts.deleted || 0) + (counts.quarantined || 0);
    const stopped = !!(r && r.aborted);
    endClean();
    // A stopped run reads as a sentence a person would say: what was removed, what was left,
    // and that he stopped it. A list of counts with a verb jammed into it is not that.
    const leftItems = Math.max(0, items.length - removed);
    openModal(stopped ? t('Stopped') : (removed ? t('Cleaned') : t('Nothing was removed')),
      stopped
        ? t('Removed {removed}, {left} left. You stopped it.', { removed: count(removed, 'items'), left: count(leftItems, 'items') })
        : removed
          ? count(removed, 'items') + ' · ' + (counts.failed ? count(counts.failed, 'items') + ' ' + t('Left behind') : t('Nothing left behind'))
          : t('Nothing deleted'));
    const b = $('#mBody');
    b.appendChild(el('div', 'plog', (r && r.bytesFreed ? fmtBytes(r.bytesFreed) + ' ' + t('Reclaimed') : t('Nothing could be measured'))));
    // Nothing is called removed that is still on the disk, and what waits is named with the
    // reason it waits.
    if (waiting.length) {
      const box = el('div', 'plog r');
      box.appendChild(el('b', '', count(waiting.length, 'items') + ' ' + t('wait for the next restart, and are still on the disk until then')));
      waiting.slice(0, 8).forEach((w) => box.appendChild(el('div', '', (w.path || '') + (w.reason ? ' · ' + w.reason : ''))));
      b.appendChild(box);
    }
    // A sweep run says where what it took went, on the screen, without him having to know the
    // settings page: the net is only a net if he can find it.
    // Which net was in force is not announced any more: it belongs in the report of the run.
    if (auto && counts.quarantined) {
      b.appendChild(el('div', 'plog', t('{n} items are in Quarantine for 7 days. The Quarantine page puts them back where they were.', { n: count(counts.quarantined, 'items') })));
    }
    // The same rows, with what happened to each one: the record of the work, not a claim.
    const sum = el('div', 'plog clean-log');
    for (const it of items) {
      let state = st.clean[cleanKey(it)] || 'queued';
      // Rows the stopped run never reached are not waiting for their turn: they were never
      // reached, and saying "queued" promises something that will not happen.
      if (stopped && state === 'queued') state = 'not reached';
      const row = el('div', 'l');
      const tag = el('span', 'st ' + state, t(state));
      row.appendChild(tag);
      row.appendChild(el('span', 'nm', it.name || it.path || it.key || ''));
      sum.appendChild(row);
    }
    b.appendChild(sum);
    appendSweepLeftovers(b, r);
    const f = $('#mFoot');
    f.innerHTML = '';
    const ok = el('button', 'btn primary', t('Done'));
    ok.onclick = () => { closeModal(); renderMain(); renderDetail(); };
    f.appendChild(el('div', 'safe', ''));
    f.appendChild(ok);
  } catch (e) {
    off();
    endClean();
    if (stopPressed) {
      // He pressed Stop and the run ended on an error instead of a result. The honest screen is
      // the stopped one, with the reason, not a closed dialog and a toast he may not have seen.
      openModal(t('Stopped'), t('You stopped it. This is what had already been removed.'));
      const b2 = $('#mBody');
      b2.appendChild(el('div', 'plog r', t('The run ended early: ') + ((e && e.message) || e)));
      const f2 = $('#mFoot');
      f2.innerHTML = '';
      const ok2 = el('button', 'btn primary', t('Done'));
      ok2.onclick = () => { closeModal(); renderMain(); renderDetail(); };
      f2.appendChild(el('div', 'safe', ''));
      f2.appendChild(ok2);
      return;
    }
    closeModal();
    toast('Cleaning failed: {why}', { why: (e && e.message) || e });
  }
}

/* An app row in the Sweep is not a leftover to delete: it is a program to remove, which is a
 * different screen with a different job. It is named here, with the way to it, never dropped. */
function appendSweepLeftovers(body, r) {
  const appsLeft = (r && r.appsToRemove) || [];
  if (appsLeft.length) {
    // The subtitle is the first line he reads: it cannot say nothing was left while the body
    // names a program that is still there.
    const one = appsLeft.length === 1;
    const sub = $('#mSub');
    if (sub) sub.textContent = one
      ? t('One program is left, not a leftover.')
      : t('{n} programs are left, not leftovers.', { n: appsLeft.length });
    const line = el('div', 'plog');
    line.dataset.apps = String(appsLeft.length);
    line.appendChild(el('div', '', one
      ? t('One program is in this list, not leftovers. POOF does not remove programs from here: the button opens it in All programs, where POOF runs its uninstaller and checks what it left behind.')
      : t('{n} of these are programs, not leftovers. Removing a program is done from All programs, where POOF runs its uninstaller and checks what it left behind.', { n: appsLeft.length })));
    const go = el('button', 'btn');
    go.appendChild(el('span', '', t(one ? 'Remove it in All programs' : 'Remove them in All programs')));
    go.onclick = async () => {
      closeModal();
      setView('library');
      const ids = new Set(appsLeft.map((a) => String(a.id)));
      const records = (S.apps || []).filter((a) => ids.has(String(a.id)));
      if (records.length) openReview(records);
      else { toast(t('Those programs are not in the list any more; rescan and try again.')); loadApps(true); }
    };
    line.appendChild(go);
    body.appendChild(line);
  }
  if (r && r.guardHeld && r.guardHeld.length) {
    body.appendChild(el('div', 'plog r', t('{n} items belong to Riot, and the game is open, so POOF left them alone.', { n: r.guardHeld.length })));
  }
}

/* The rig photographs a real removal through the app's own dialog: it hands over real paths and
 * the clean runs exactly as it does for a person. Only present when the app was started by the
 * rig (api.rig), so a normal copy has no such door. */
/* The count helper, reachable by the rig so the forms it produces can be read back and checked
 * on the machine. Demo pages and rig runs only. */
if ((api && api.rig) || (typeof location !== 'undefined' && String(location.search).indexOf('demo=') !== -1)) {
  window.__rigCount = (n, noun) => count(n, noun);
}

if ((api && api.rig) || (typeof location !== 'undefined' && String(location.search).indexOf('demo=') !== -1)) {
  window.__rigClean = (items) => {
    S.sweep.items = (items || []).map((i, n) => Object.assign({ id: 'rig-' + n, risk: 'ok', selected: true, bytes: 0, files: 0 }, i));
    S.sweep.sel = new Set(S.sweep.items.map((i) => i.id));
    S.sweep.filter = '';
    S.sweep.state = 'done';
    S.sweep.result = S.sweep.result || { totals: { byKind: {} } };
    // No restore point: the rig removes a temp tree on a machine it does not own.
    S.settings.restorePoint = false;
    setView('sweep');
    cleanSweep();
    return S.sweep.items.length;
  };
  // The same run, but through the automatic path a real sweep takes when it finishes: the door
  // exists so the removal itself can be photographed and checked, not just the dialog.
  window.__rigCleanAuto = (items) => {
    S.sweep.items = (items || []).map((i, n) => Object.assign({ id: 'rig-' + n, risk: 'ok', selected: true, bytes: 0, files: 0 }, i));
    S.sweep.sel = new Set(S.sweep.items.map((i) => i.id));
    S.sweep.filter = '';
    S.sweep.state = 'done';
    S.sweep.result = S.sweep.result || { totals: { byKind: {} } };
    S.settings.restorePoint = false;
    setView('sweep');
    // True when the automatic run ran, whatever it left behind: the number of items is not the
    // answer, because a successful removal leaves none.
    return cleanSweep({ auto: true }).then(() => true);
  };
}

/* The rig photographs the screen that answers for an entry with nothing to act on. Same door as
 * the clean hook: only present when the app was started by the rig or on a demo page. */
if ((api && api.rig) || (typeof location !== 'undefined' && String(location.search).indexOf('demo=') !== -1)) {
  // The automatic run on the list the scan actually produced, with nothing swapped in: the frame
  // that proves a refused run keeps his numbers has to be looking at his numbers.
  window.__rigCleanAutoReal = () => {
    S.sweep.sel = new Set((S.sweep.items || []).map((i) => i.id));
    S.settings.restorePoint = false;
    return cleanSweep({ auto: true }).then(() => true);
  };
  // The delete dialog, opened on real paths, so a run can prove the awkward files go.
  window.__rigDeleteForever = (paths) => deleteForever(paths);
  // What the app itself thinks of a path: the same measure the dialog uses, so a rig step can
  // show what the app saw instead of inferring it from the words on the screen.
  window.__rigMeasure = (paths) => api.files.measure(Array.isArray(paths) ? paths : [paths]);
  window.__rigPending = (n) => {
    S.restartCount = Math.max(1, Number(n) || 1);
    renderBanner();
    return S.restartCount;
  };
  window.__rigNoTarget = (name) => {
    setView('library');
    // The screen fills a dialog that is already open, the way the review does; without this the
    // door would paint the window and leave the screen hidden.
    openModal('', '');
    renderNothingToActOn([{ app: { name: String(name || '184968SteamPipe_Screenbox.exe') }, nothingToDo: true, steps: [] }]);
    return true;
  };
}

/* Rig doors for two states a clean runner cannot produce on demand: the anti-cheat banner, and a
 * sweep result that kept its app rows. Present only for the rig or a demo page. */
if ((api && api.rig) || (typeof location !== 'undefined' && String(location.search).indexOf('demo=') !== -1)) {
  window.__rigClose = () => {
    closeModal();
    return !document.querySelector('#scrim.on');
  };
  window.__rigSweepAuto = (on) => { S.settings.sweepClean = !!on; return S.settings.sweepClean; };
  window.__rigSweepList = (items) => {
    const st = S.sweep;
    st.state = 'done';
    st.filter = '';
    st.items = (items || []).map((i, n) => Object.assign({
      id: 'sw-' + (n + 1), risk: 'ok', selected: true, bytes: 0, files: 0, kind: 'cache'
    }, i));
    st.sel = new Set(st.items.map((i) => i.id));
    st.result = { totals: { byKind: {} } };
    setView('sweep');
    renderMain();
    renderDetail();
    return st.items.length;
  };
  window.__rigSweepApps = (names) => {
    openModal(t('Cleaned'), t('Nothing left behind'));
    const b = $('#mBody');
    b.innerHTML = '';
    appendSweepLeftovers(b, { appsToRemove: (names || []).map((n, i) => ({ id: 'rig-app-' + i, name: n })) });
    const f = $('#mFoot');
    f.innerHTML = '';
    const ok = el('button', 'btn primary', t('Done'));
    ok.onclick = closeModal;
    f.appendChild(ok);
    return true;
  };
}

function askDanger(items) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (answer) => {
      if (settled) return;
      settled = true;
      closeModal();
      resolve(answer);
    };
    openModal(t('This one is dangerous'), items.length + ' items are marked dangerous. Every one of them is listed here.');
    const b = $('#mBody');
    const list = el('div', 'plog r');
    // All of them, not the first twelve: agreeing to a list you cannot see is not agreeing.
    items.forEach((i) => list.appendChild(line('r', (i.path || i.key || i.name) + ' — ' + (i.riskReason || ''))));
    b.appendChild(list);
    const f = $('#mFoot');
    f.innerHTML = '';
    const cancel = el('button', 'btn', t('Cancel'));
    cancel.onclick = () => finish(false);
    const go = el('button', 'btn danger', t('I know what this does'));
    go.onclick = () => finish(true);
    f.appendChild(el('div', 'safe', ''));
    f.appendChild(cancel);
    f.appendChild(go);
    // Closing with the X or the scrim must answer too, or the clean waits forever.
    const x = $('#mClose');
    if (x) x.onclick = () => finish(false);
    const scrim = $('#scrim');
    if (scrim) scrim.onclick = (ev) => { if (ev.target === scrim) finish(false); };
  });
}

function renderSettings(main) {
  main.appendChild(head(t('Settings'), t('These change how POOF behaves, not how it looks.')));
  const wrap = el('div', 'settings');

  const section = (title, rows) => {
    wrap.appendChild(el('h3', '', title));
    const card = el('div', 'set-card');
    rows.forEach((r) => card.appendChild(r));
    wrap.appendChild(card);
  };
  const row = (label, sub, control) => {
    const r = el('div', 'set-row');
    const l = el('div', 'label');
    l.appendChild(el('b', '', label));
    if (sub) l.appendChild(el('span', '', sub));
    r.appendChild(l);
    if (control) r.appendChild(control);
    return r;
  };
  const sw = (key, onChange) => {
    const b = el('button', 'switch' + (S.settings[key] ? ' on' : ''));
    b.onclick = () => {
      S.settings[key] = !S.settings[key];
      b.classList.toggle('on');
      saveSettings();
      if (onChange) onChange(S.settings[key]);
    };
    return b;
  };
  const seg = (key, opts) => {
    const s = el('div', 'seg');
    opts.forEach(([v, label]) => {
      const b = el('button', S.settings[key] === v ? 'on' : '', label);
      b.onclick = () => {
        S.settings[key] = v;
        $$('button', s).forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        if (key === 'language') setLanguage(v);
        else saveSettings();
      };
      s.appendChild(b);
    });
    return s;
  };

  // Downloads: what POOF has already fetched and is keeping, loaded once per visit.
  if (S.downloads === null) {
    S.downloads = [];
    if (api && api.downloads) {
      api.downloads.list().then((l) => {
        S.downloads = Array.isArray(l) ? l : [];
        if (S.view === 'settings') renderMain();
      }).catch(() => {});
    }
  }

  // Updates: the dot, the row, the small window.
  const upd = S.update.state || {};
  const dot = S.update.dot || 'none';
  const hasUpdate = dot === 'green' || dot === 'red';
  const updTitle = el('h3', '', t('Updates'));
  if (hasUpdate) updTitle.appendChild(el('span', 'upd-dot ' + dot));
  wrap.appendChild(updTitle);
  const updCard = el('div', 'set-card' + (hasUpdate ? ' upd-row' : ''));
  const checkBtn = el('button', 'btn');
  checkBtn.appendChild(icon('i-refresh'));
  checkBtn.appendChild(el('span', '', S.update.checking ? 'Checking…' : t('Check for updates')));
  checkBtn.disabled = !!S.update.checking;
  checkBtn.onclick = checkUpdates;
  if (hasUpdate) {
    // Already on disk and still matching its published hash: the button installs, it does not
    // download again.
    const stored = upd.downloaded && String(upd.downloaded.version) === String(upd.latestVersion) ? upd.downloaded : null;
    const install = el('button', 'btn primary');
    install.appendChild(icon(stored ? 'i-check' : 'i-download'));
    install.appendChild(el('span', '', t('Install')));
    install.onclick = updateInstall;
    // What the button will actually download, named and measured. An update that carries only
    // the app is called an update and shows its own size - a few hundred kilobytes - instead of
    // being called the installer and making him expect 82 MB.
    // The size has to be the size of the file that will actually come down: the payload's few
    // hundred kilobytes for a small update, the installer's 82 MB when that is what it fetches.
    // It was reading the installer's size whichever one the card named.
    const size = stored ? stored.size : (upd.kind === 'app'
      ? (upd.appAssetSize || upd.size || 0)
      : (upd.assetSize || upd.size || 0));
    const what = upd.kind === 'app' ? t('small update') : t('installer');
    updCard.appendChild(row(t('POOF ') + (upd.latestVersion || '') + ' ' + t('is available'),
      t('you have ') + (S.version || '') + ' · ' + what + (size ? ' · ' + (stored ? t('already downloaded') : t('downloads ') + fmtDownload(size)) : ''), install));
  } else {
    updCard.appendChild(row(t('You are on the latest version'), upd.lastCheckedAt ? t('last checked ') + new Date(upd.lastCheckedAt).toLocaleTimeString() : t('not checked yet'), checkBtn));
  }
  /* Two lines on this page describe when POOF goes to the network: the footnote under the update
   * row and the Live update block below it. They used to disagree - the footnote said it checked
   * once at open and only on request, while the block below said every two minutes - so both are
   * read off the same switch now and neither can describe the other's state. */
  const liveOn = !!(S.settings && S.settings.liveUpdate);
  const every = S.settings.liveMinutes || 2;
  const checksLine = liveOn
    ? t('POOF checks every {n} minutes while it is open, and never while it is closed.', { n: every })
    : t('POOF checks only when you press Check for updates.');
  const updLine = el('div', 'upd-line');
  updLine.appendChild(icon(hasUpdate ? 'i-download' : 'i-check'));
  updLine.appendChild(el('span', '', (hasUpdate && dot === 'red')
    ? t('This has been waiting more than a week.') + ' ' + checksLine
    : checksLine));
  updCard.appendChild(updLine);
  wrap.appendChild(updCard);

  /* Live update: the one switch that lets POOF touch the network on its own. With it off, the
   * app makes no request at all until he presses the button above. */
  const live = S.update.live || null;
  const liveSub = (liveOn
    ? t('On. POOF reads the release page every {n} minutes while the window is open, and the installer downloads itself the moment one is out. Nothing runs while the window is closed.', { n: every })
    : t('Off. POOF makes no request at all until you press Check for updates.'))
    + (live && live.at ? ' · ' + t('last checked ') + new Date(live.at).toLocaleTimeString() : '');
  section(t('Live update'), [
    // The line beside this switch says whether it is on, so the page has to be rebuilt when it
    // moves: without that the block keeps describing the state the switch was in when it opened.
    row(t('Live update'), liveSub, sw('liveUpdate', () => { if (S.view === 'settings') renderMain(); })),
    row(t('Check every'), t('How often the live check runs while POOF is open.'),
      seg('liveMinutes', [[1, '1'], [2, '2'], [5, '5'], [15, '15']]))
  ]);

  /* The Explorer entry: written under his own account, so no administrator rights are needed
   * and turning it off removes it cleanly. */
  section(t('Explorer'), [
    row(t('Delete forever with POOF'),
      t('In the right-click menu of any file or folder. It runs as you, so Windows asks for nothing.'),
      sw('shellMenu', () => { if (api && api.shellmenu) api.shellmenu.apply().catch(() => {}); }))
  ]);

  // What is on disk, how big it is, and one way to clear it.
  const kept = S.downloads || [];
  const clearBtn = el('button', 'btn');
  clearBtn.appendChild(icon('i-trash'));
  clearBtn.appendChild(el('span', '', t('Clear')));
  clearBtn.disabled = !kept.length;
  clearBtn.onclick = async () => {
    if (!api || !api.downloads) return;
    try {
      await api.downloads.clear();
      S.downloads = [];
      toast('Cleared');
      if (S.view === 'settings') renderMain();
    } catch (e) {
      toast('Could not clear the downloads: {why}', { why: (e && e.message) || e });
    }
  };
  const dlRows = kept.length
    ? kept.map((d) => row(t('POOF ') + d.version, fmtBytes(d.size) + (d.at ? ' · ' + new Date(d.at).toLocaleString() : ''), null))
    : [row(t('Nothing downloaded'), t('A downloaded update is kept here, so the same version is never fetched twice.'), null)];
  dlRows.push(row(t('Clear the downloads'), t('Deletes the update files POOF has already downloaded.'), clearBtn));
  section(t('Downloads'), dlRows);

  // What the app has asked the network for. He asked a direct question and this is the number.
  if (S.net === null) {
    S.net = { requests: 0, bytes: 0, hosts: [] };
    if (api && api.net) {
      api.net.summary().then((n) => {
        S.net = n || { requests: 0, bytes: 0, hosts: [] };
        if (S.view === 'settings') renderMain();
      }).catch(() => {});
    }
  }
  const net = S.net || { requests: 0, bytes: 0, hosts: [] };
  const netClear = el('button', 'btn');
  netClear.appendChild(icon('i-trash'));
  netClear.appendChild(el('span', '', t('Clear')));
  netClear.disabled = !net.requests;
  netClear.onclick = async () => {
    if (!api || !api.net) return;
    try {
      await api.net.clear();
      S.net = { requests: 0, bytes: 0, hosts: [] };
      toast('Cleared');
      if (S.view === 'settings') renderMain();
    } catch (e) {
      toast('Could not clear the count: {why}', { why: (e && e.message) || e });
    }
  };
  const hostLine = (net.hosts || []).map((h) => h.host + ' · ' + h.requests + ' × ' + fmtBytes(h.bytes)).join('   ');
  section(t('Network'), [
    row(t('Requests'), t('Every outbound request POOF has made: the update check and its download, nothing else.'),
      el('span', 'pill', String(net.requests || 0))),
    row(t('Data'), (net.lastAt ? t('last request ') + new Date(net.lastAt).toLocaleString() : t('none yet')) + (hostLine ? ' · ' + hostLine : ''),
      el('span', 'pill', fmtBytes(net.bytes || 0))),
    row(t('Clear the count'), t('Starts the number again. It does not change anything else.'), netClear)
  ]);

  section(t('Behaviour'), [
    row(t('Language'), t('Interface language'), seg('language', [['en', 'English'], ['ar', 'العربية']])),
    row(t('Animations'), t('Motion on lists, panels and progress'), sw('animations', (on) => document.body.classList.toggle('no-anim', !on))),
    row(t('Sound'), t('A quiet click on a press, two notes on a switch, and a chime when a scan or a clean finishes'),
      sw('sound', (on) => { if (window.sfx) sfx.setEnabled(on); })),
    row(t('Start with Windows'), t('Open POOF minimised to the tray'), sw('startWithWindows')),
    row(t('Tray icon'), t('Keep running in the notification area'), sw('tray'))
  ]);

  section(t('On delete'), [
    row(t('What happens to removed files'), t('Quarantine keeps a copy you can restore'), seg('deleteMode', [['quarantine7', t('Quarantine 7 days')], ['quarantine30', t('30 days')], ['delete', t('Delete now')]])),
    // No "restore point first" switch: it is not a choice he makes any more. POOF takes the
    // checkpoint before a removal on its own, and says nothing about it.
    row(t('Registry backup'), t('Export every key to a .reg file before deleting it'), sw('registryBackup')),
    row(t('Warn before dangerous items'), t('Always on — POOF asks, it does not refuse'), sw('confirmRisky'))
  ]);

  const path = el('div', 'pathbox', S.settings.quarantineDir || '%LOCALAPPDATA%\\POOF\\Quarantine');
  const openBtn = el('button', 'btn');
  openBtn.appendChild(icon('i-folder'));
  openBtn.appendChild(el('span', '', t('Open')));
  openBtn.onclick = () => api.tools.openPath(S.settings.quarantineDir);
  const pathWrap = el('div');
  pathWrap.style.display = 'flex';
  pathWrap.style.gap = '8px';
  pathWrap.style.alignItems = 'center';
  pathWrap.appendChild(path);
  pathWrap.appendChild(openBtn);

  section(t('Where things live'), [row(t('Quarantine folder'), t('Where removed files wait for you'), pathWrap)]);

  const manage = el('button', 'btn');
  manage.appendChild(icon('i-shield'));
  manage.appendChild(el('span', '', t('Manage')));
  manage.onclick = openRestorePoints;
  section(t('Restore points'), [
    row(t('Points POOF made'), t('Only the ones POOF created, never yours'), manage)
  ]);

  main.appendChild(wrap);
}

/* The points POOF made, listed from Windows, deleted one at a time. */
async function openRestorePoints() {
  openModal(t('Restore points POOF made'), t('Deleting one only frees space. Windows keeps making its own.'));
  const body = $('#mBody');
  body.appendChild(el('div', 'plog', t('reading the list from Windows…')));
  const r = await api.restore.points();
  body.innerHTML = '';
  const list = el('div', 'verify');

  if (!r || !r.points || !r.points.length) {
    body.appendChild(el('div', 'empty', (r && r.error) || t('POOF has not made any restore points yet.')));
  } else {
    r.points.forEach((pt) => {
      const row = el('div', 'trow');
      const txt = el('div', 'txt');
      txt.appendChild(el('b', '', pt.description || t('POOF')));
      txt.appendChild(el('small', '', t('made ') + String(pt.created || '').slice(0, 19).replace('T', ' ')));
      row.appendChild(txt);
      const del = el('button', 'btn small', t('Delete'));
      del.onclick = async () => {
        del.disabled = true;
        del.textContent = t('Deleting…');
        const out = await api.restore.remove(pt.sequence);
        if (out && out.ok) { toast('Deleted'); row.remove(); }
        else { del.disabled = false; del.textContent = t('Delete'); toast((out && out.error) || 'Could not delete it'); }
      };
      row.appendChild(del);
      list.appendChild(row);
    });
    body.appendChild(list);
  }

  const f = $('#mFoot');
  f.innerHTML = '';
  if (r && r.points && r.points.length > 1) {
    const all = el('button', 'btn danger', t('Delete all'));
    all.onclick = async () => {
      all.disabled = true;
      all.textContent = t('Deleting…');
      const out = await api.restore.removeAll();
      toast(out && out.deleted ? 'Deleted {n}' : 'Nothing deleted', { n: out && out.deleted });
      closeModal();
    };
    f.appendChild(el('div', 'safe', ''));
    f.appendChild(all);
  } else {
    f.appendChild(el('div', 'safe', ''));
  }
  const done = el('button', 'btn primary', t('Done'));
  done.onclick = closeModal;
  f.appendChild(done);
}

async function saveSettings() {
  document.body.classList.toggle('no-anim', !S.settings.animations);
  applyDirection();
  if (api.settings) await api.settings.set(S.settings);
}

/* The language switch re-renders what is on screen, in the new language, without a reload. */
async function setLanguage(lang) {
  S.settings.language = lang;
  applyDirection();
  await saveSettings();
  renderRail();
  renderMain();
  renderDetail();
}

/* ---------------- review / run ---------------- */
async function openReview(apps) {
  if (!apps.length) return;
  openModal(t('Preparing removal'), t('Scanning for leftovers…'));
  $('#mBody').innerHTML = '';
  const log = el('div', 'plog');
  log.appendChild(el('div', 'l', t('scanning folders, registry, services, tasks, shortcuts…')));
  $('#mBody').appendChild(log);

  let plans = [];
  try {
    for (const app of apps) {
      // The same build the panel reads, so the two can never disagree about the same program.
      const p = await buildPlanFor(app);
      if (!p) throw new Error('the plan came back empty');
      plans.push(p);
    }
  } catch (e) {
    $('#mBody').innerHTML = '';
    $('#mBody').appendChild(el('div', 'plog r', t('Could not build the plan: ') + e.message));
    return;
  }
  // A row the list showed must not end at a button that removes nothing. When the record gives
  // the planner nothing to act on, say what the entry is and what the person can do instead.
  const actionable = plans.filter((p) => !p.nothingToDo);
  if (!actionable.length) {
    renderNothingToActOn(plans);
    return;
  }
  if (actionable.length !== plans.length) {
    const skipped = plans.filter((p) => p.nothingToDo).map((p) => p.app && p.app.name).filter(Boolean);
    if (skipped.length) toast(t('{n} entries have no folder and no uninstaller to act on', { n: skipped.length }));
    plans = actionable;
  }
  S.plan = plans[0];
  S.plans = plans;
  S.confirmRisky = false;
  renderReview(plans);
}

/* The entry is in the list and there is nothing on this machine to remove it by. That is not a
 * failed run and it is not "nothing was removed" with no reason: it is a fact about the entry,
 * said in the language he picked, with the way forward. */
function renderNothingToActOn(plans) {
  const names = plans.map((p) => (p.app && p.app.name) || '').filter(Boolean);
  $('#mTitle').textContent = names.length === 1 ? names[0] : count(names.length, 'programs');
  const why = plans.map((p) => p.noTargetReason).filter(Boolean)[0] || 'no-uninstaller';
  const WHY = {
    'no-uninstaller': t('This entry has no uninstaller, so there is no way to remove it the way its installer would.'),
    'no-folder': t('This entry has an uninstaller but records no folder, and nothing of it is on the disk.'),
    'ghost': t('The folder this entry records is not on the disk any more: what is left is its registry record.')
  };
  $('#mSub').textContent = WHY[why] || t('This entry has no folder and no uninstaller on this machine.');
  // The reason on the element itself, so a check can tell which of the three it is without
  // reading either language's words.
  $('#mSub').dataset.why = why;
  const body = $('#mBody');
  body.innerHTML = '';
  const box = el('div', 'plog');
  box.appendChild(el('div', '', t('Windows still lists it, so POOF can show it, but there is nothing here to remove: its folder is not on the disk and it registered no uninstaller.')));
  body.appendChild(box);
  const sec = el('div', 'sec');
  const h = el('h4');
  h.appendChild(el('span', '', t('What you can do instead')));
  sec.appendChild(h);
  const tip1 = el('div', 'item');
  tip1.appendChild(el('div', 'txt', t('If you know the file or folder, drop it on the window or use Browse, and POOF deletes it with the same checks.')));
  sec.appendChild(tip1);
  const keyPath = (plans[0] && plans[0].app && plans[0].app.keyPath) || '';
  if (keyPath) {
    const tip3 = el('div', 'item');
    const txt3 = el('div', 'txt', t('Or remove just its registry entry, so Windows stops listing a program that is not there.'));
    const open = el('button', 'btn');
    open.appendChild(el('span', '', t('Remove the entry only')));
    open.onclick = async () => {
      open.disabled = true;
      const r = await api.plan.removeEntry({ name: (plans[0].app && plans[0].app.name) || '', keyPath });
      if (r && r.ok === false && r.empty) toast(t('Nothing was changed'));
      else { toast(t('Entry removed')); closeModal(); loadApps(true); }
    };
    txt3.appendChild(open);
    tip3.appendChild(txt3);
    sec.appendChild(tip3);
  }
  const tip2 = el('div', 'item');
  tip2.appendChild(el('div', 'txt', t('If the program really is installed, install it once more so it records its folder, then remove it here.')));
  sec.appendChild(tip2);
  body.appendChild(sec);
  const f = $('#mFoot');
  f.innerHTML = '';
  f.appendChild(el('div', 'safe', t('Nothing was touched')));
  const browse = el('button', 'btn primary');
  browse.appendChild(el('span', '', t('Browse for it')));
  browse.onclick = () => { closeModal(); browseFiles(); };
  const close = el('button', 'btn', t('Close'));
  close.onclick = closeModal;
  f.appendChild(close);
  f.appendChild(browse);
}

function renderReview(plans) {
  const plan = plans[0];
  const batch = plans.length > 1;
  const title = $('#mTitle');
  title.textContent = '';
  if (batch) title.appendChild(el('span', '', t('Remove ') + count(plans.length, 'programs')));
  else {
    title.appendChild(el('span', '', t('Remove ')));
    // The program's own name, isolated: a Latin name in a right-to-left title reads backwards
    // and gets cut at its front without it.
    title.appendChild(el('span', 'name', plan.app.name));
  }
  $('#mSub').textContent = t('This is everything POOF will touch. Uncheck anything you want to keep.');
  const body = $('#mBody');
  body.innerHTML = '';

  const totalBytes = plans.reduce((a, p) => a + p.totals.bytes, 0);
  const totalKeys = plans.reduce((a, p) => a + p.totals.keys, 0);
  const totalPaths = plans.reduce((a, p) => a + p.totals.paths, 0);
  const risky = plans.reduce((a, p) => a + p.steps.reduce((b, s) => b + (s.items || []).filter((i) => i.risk === 'danger').length, 0), 0);

  const tot = el('div', 'tot');
  [['tot', fmtBytes(totalBytes), t('reclaimed')], ['tot', String(totalPaths), t('folders')], ['tot', String(totalKeys), t('keys')], ['tot', String(risky), t('dangerous')]].forEach(([, v, l]) => {
    const d = el('div');
    d.appendChild(el('b', '', v));
    d.appendChild(el('span', '', l));
    tot.appendChild(d);
  });
  body.appendChild(tot);

  plans.forEach((p) => {
    if (batch) {
      const h = el('div', 'sec');
      h.appendChild(el('h4', '', p.app.name));
      body.appendChild(h);
    }
    p.steps.forEach((step) => {
      let items = step.items || (step.kind === 'run-uninstaller' ? [{ path: step.detail }] : []);
      // A Store removal has no items, and it used to be skipped here entirely: the package
      // was removed without ever appearing on the screen that says what will be touched.
      if (!items.length && step.kind === 'remove-appx') {
        items = [{ path: t('Store package  ') + step.detail, selected: step.selected !== false, risk: 'ok', step }];
      }
      if (!items.length) return;
      const sec = el('div', 'sec');
      const h = el('h4');
      h.appendChild(el('span', '', t(step.label)));
      h.appendChild(el('span', '', items.length + ''));
      sec.appendChild(h);
      items.forEach((it) => {
        const row = el('div', 'item' + (it.risk === 'danger' ? ' risk' : ''));
        const box = el('div', 'box' + (it.selected !== false ? ' on' : '') + (it.risk === 'danger' ? ' danger' : ''));
        box.onclick = () => {
          if (it.step) {
            it.step.selected = !(it.step.selected !== false);
            it.selected = it.step.selected;
          } else {
            it.selected = !(it.selected !== false);
          }
          box.classList.toggle('on', it.selected);
        };
        row.appendChild(box);
        const txt = el('div', 'txt', it.path || it.key || it.name || step.detail);
        if (it.riskReason && it.risk !== 'ok') txt.appendChild(el('span', 'why', ' ' + t(it.riskReason)));
        row.appendChild(txt);
        row.appendChild(el('div', 'tag', it.bytes ? fmtBytes(it.bytes) : (it.risk === 'danger' ? 'danger' : '')));
        sec.appendChild(row);
      });
      body.appendChild(sec);
    });
  });

  const opts = el('div', 'opts');
  const opt = (key, label, on) => {
    const b = el('div', 'opt' + (on ? '' : ' off'), label);
    b.dataset.key = key;
    b.dataset.on = on ? '1' : '0';
    b.onclick = () => {
      const now = b.dataset.on !== '1';
      b.dataset.on = now ? '1' : '0';
      b.classList.toggle('off', !now);
    };
    opts.appendChild(b);
  };
  opt('quarantine', t('Quarantine, not delete'), S.settings.deleteMode !== 'delete');
  opt('registryBackup', 'Registry backup .reg', S.settings.registryBackup);
  opt('dryRun', t('Dry run — change nothing'), false);
  body.appendChild(opts);

  if (risky > 0) {
    const sec = el('div', 'sec');
    const h = el('h4');
    h.appendChild(el('span', '', t('Warning')));
    h.appendChild(el('span', '', risky + ' ' + t('dangerous')));
    sec.appendChild(h);
    const row = el('div', 'item risk');
    const box = el('div', 'box danger');
    box.onclick = () => {
      box.classList.toggle('on');
      S.confirmRisky = box.classList.contains('on');
      const go = $('#mGo');
      if (go) go.disabled = !S.confirmRisky;
    };
    row.appendChild(box);
    row.appendChild(el('div', 'txt', t('I know what this does. Remove it anyway.')));
    sec.appendChild(row);
    body.appendChild(sec);
  }

  const foot = $('#mFoot');
  foot.innerHTML = '';
  foot.appendChild(el('div', 'safe', t('Nothing is removed until you press the button')));
  const cancel = el('button', 'btn', t('Cancel'));
  cancel.onclick = closeModal;
  const go = el('button', 'btn primary');
  go.id = 'mGo';
  go.appendChild(icon('i-trash'));
  go.appendChild(el('span', '', t('Remove ') + fmtBytes(totalBytes)));
  go.disabled = risky > 0;
  go.onclick = () => runPlans(plans, opts);
  foot.appendChild(cancel);
  foot.appendChild(go);
}

function readOpts(container) {
  const o = {};
  $$('.opt', container).forEach((b) => {
    o[b.dataset.key] = b.dataset.on === '1';
  });
  return o;
}

async function runPlans(plans, optsEl, skipRestorePoint) {
  const opts = readOpts(optsEl);
  opts.confirmRisky = S.confirmRisky === true;
  if (skipRestorePoint) opts.skipRestorePoint = true;
  S.running = true;
  const modalEl = $('#modal');
  if (modalEl) modalEl.dataset.run = 'cleaning';
  $('#mTitle').textContent = t('Removing…');
  $('#mSub').textContent = opts.dryRun ? t('Dry run — nothing is being changed.') : t('Closing the app, then releasing its files.');
  const body = $('#mBody');
  body.innerHTML = '';
  const prog = el('div', 'progress');
  const bar = el('i');
  prog.appendChild(bar);
  body.appendChild(prog);

  // What is happening right now: which item, how many of how many, and the bytes done so far.
  // A removal that jumps from a click to a finished dialog leaves him nothing to watch.
  let totalItems = 0;
  let totalBytes = 0;
  const bytesByPath = new Map();
  for (const p of plans) {
    totalBytes += (p.totals && p.totals.bytes) || 0;
    for (const stp of p.steps || []) {
      for (const it of stp.items || []) {
        totalItems += 1;
        if (it.path) bytesByPath.set(String(it.path).toLowerCase(), it.bytes || 0);
      }
    }
  }
  const live = el('div', 'clean-top');
  const countEl = el('div', 'clean-count', '0 / ' + totalItems);
  countEl.dir = 'ltr';
  countEl.dataset.done = '0';
  countEl.dataset.total = String(totalItems);
  const bytesEl = el('div', 'clean-bytes', fmtSize(0) + ' / ' + fmtSize(totalBytes));
  const now = el('div', 'clean-now', t('starting'));
  live.appendChild(countEl);
  live.appendChild(bytesEl);
  live.appendChild(now);
  body.appendChild(live);
  let doneItems = 0;
  let doneBytes = 0;
  const seen = new Set();
  const tick = (path) => {
    const key = String(path || '').toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    doneItems += 1;
    doneBytes += bytesByPath.get(key) || 0;
    countEl.textContent = doneItems + ' / ' + totalItems;
    countEl.dataset.done = String(doneItems);
    countEl.dataset.total = String(totalItems);
    bytesEl.textContent = fmtSize(doneBytes) + ' / ' + fmtSize(totalBytes);
    bar.style.width = Math.round((doneItems / Math.max(1, totalItems)) * 100) + '%';
  };

  const log = el('div', 'plog');
  body.appendChild(log);

  const foot = $('#mFoot');
  foot.innerHTML = '';
  foot.appendChild(el('div', 'safe', t('You can stop at any point')));
  let userStopped = false;
  const stop = el('button', 'btn', t('Stop'));
  stop.onclick = () => { userStopped = true; stop.disabled = true; stop.textContent = t('Stopping…'); api.plan.abort(); };
  foot.appendChild(stop);

  const off = api.on ? api.on('plan:event', (e) => {
    // The phase name is a word on screen like any other: it goes through the table, and the
    // raw code is only the fallback when the table has no line for it.
    if (e.kind === 'phase') {
      const key = 'phase.' + String(e.phase);
      const word = t(key);
      log.appendChild(line('', '— ' + (word === key ? String(e.phase).replace(/-/g, ' ') : word)));
    }
    else if (e.kind === 'file-start') { now.textContent = e.path || ''; }
    else if (e.kind === 'file-done') { tick(e.path); }
    else if (e.kind === 'step') {
      const s = e.entry;
      const bad = s.ok === false || [t('failed'), 'denied', 'locked', 'still-present'].includes(s.status);
      const good = s.ok === true || ['deleted', 'quarantined', 'removed'].includes(s.status);
      log.appendChild(line(bad ? 'r' : good ? 'g' : '', (s.status || s.kind) + '  ' + (s.path || s.key || s.name || s.message || '')));
      if (s.path) { now.textContent = s.path; tick(s.path); }
    } else if (e.kind === 'process-stop') log.appendChild(line('y', 'closed ' + e.name + ' ' + (e.stopped ? '' : '(' + e.reason + ')')));
    log.scrollTop = log.scrollHeight;
  }) : () => {};

  const results = [];
  try {
    for (let i = 0; i < plans.length; i++) {
      let r = await api.plan.execute(plans[i], Object.assign({}, opts), S.apps);
      if (r && r.blocked === 'restore-point') {
        // The restore point is made quietly or not at all: no dialog, no toast, and the removal
        // goes ahead with the net that is there. See the note in cleanSweep.
        const rp = r.restorePoint || {};
        let next = null;
        let enabled = false;
        if (rp.needsEnable) { try { const res = await api.restore.enable(); enabled = !!(res && res.ok); } catch (_) {} }
        if (enabled) {
          next = await api.plan.execute(plans[i], Object.assign({}, opts), S.apps);
          if (next && next.blocked === 'restore-point') next = null;
        }
        if (!next) {
          next = await api.plan.execute(plans[i], Object.assign({}, opts, { skipRestorePoint: true }), S.apps);
          if (next) next.restoreNote = rp.error || rp.why || 'no restore point';
        }
        if (next) r = next;
      }
      if (r && r.blocked) {
        off();
        S.running = false;
        const stopped = userStopped || r.aborted === true;
        openModal(
          stopped ? t('Stopped')
            : r.blocked === 'uninstaller' ? t('The uninstaller failed')
            : r.blocked === 'signature' ? t('Stopped: that uninstaller cannot be trusted')
            : t('Paused: Vanguard is running'),
          r.blockedReason || r.reason || ''
        );
        const f = $('#mFoot');
        f.innerHTML = '';
        const ok = el('button', 'btn primary', t('I understand'));
        // Closing this used to leave the window on a dead modal, with the report POOF had
        // just written unreachable. The partial result is shown instead.
        ok.onclick = () => { closeModal(); results.push(r); renderResult(results, opts); };
        f.appendChild(el('div', 'safe', ''));
        f.appendChild(ok);
        return;
      }
      results.push(r);
    }
  } catch (e) {
    log.appendChild(line('r', t('Failed: ') + e.message));
  }
  bar.style.width = '100%';
  off();
  S.running = false;
  const modalEl2 = $('#modal');
  if (modalEl2) modalEl2.dataset.run = 'done';
  renderResult(results, opts);
}

function line(cls, text) {
  const d = el('div', 'l' + (cls ? ' ' + cls : ''));
  const time = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  d.appendChild(el('span', 't', time));
  d.appendChild(el('span', '', text));
  return d;
}

/* The four numbers at the top of the finished screen and the rows under them are the same
 * evidence: the verification list, one line per item POOF checked. The number under "removed"
 * used to add only files and folders, so a run that removed four folders, three registry keys
 * and a startup entry said 4 over a list of eight - on the screen a person reads to decide
 * whether to trust the app. Counted from the list itself now. */
function removedTotals(results) {
  const all = Array.isArray(results) ? results : [];
  const list = all.reduce((a, r) => a.concat((r && r.verification) || []), []);
  const byState = (s) => list.filter((v) => v && v.state === s).length;
  if (list.length) {
    return { removed: byState('removed'), pending: byState('after restart'), left: byState('still present'), rows: list.length };
  }
  // Nothing was verified, so there is no list to agree with: fall back to what the executor
  // counted, which is what the report and the run log already use.
  const sum = (k) => all.reduce((a, r) => a + (((r && r.counts) || {})[k] || 0), 0);
  return { removed: sum('deleted') + sum('quarantined'), pending: sum('pending'), left: sum('failed') + sum('refused'), rows: 0 };
}

function renderResult(results, opts) {
  if (window.sfx && !(opts && opts.dryRun)) sfx.done();
  // A stopped run is not a finished one. The executor says so, and the screen has to say it too:
  // "Finished, every item checked" over a run he stopped is a lie about what happened.
  const stopped = results.some((r) => r && r.aborted === true);
  $('#mTitle').textContent = stopped ? t('Stopped') : (opts.dryRun ? t('Dry run finished') : t('Finished'));
  $('#mSub').textContent = stopped
    ? t('You stopped it. This is what had already been removed.')
    : (opts.dryRun ? t('Nothing was changed. This is what would have happened.') : t('Every item checked, then reported.'));
  const body = $('#mBody');
  body.innerHTML = '';

  const bytes = results.reduce((a, r) => a + (r.bytesFreed || 0), 0);
  const totals = removedTotals(results);
  const removed = totals.removed;
  const pending = totals.pending;
  if (pending) { S.restartCount = pending; renderBanner(); }
  const left = totals.left;

  const tot = el('div', 'tot');
  [[fmtBytes(bytes), 'reclaimed'], [String(removed), 'removed'], [String(pending), 'after restart'], [String(left), 'left behind']].forEach(([v, l]) => {
    const d = el('div');
    d.appendChild(el('b', '', v));
    d.appendChild(el('span', '', l));
    tot.appendChild(d);
  });
  body.appendChild(tot);

  const notes = results.map((r) => r.pendingNote).filter(Boolean);
  if (notes.length) {
    const n = el('div', 'sec');
    const nh = el('h4');
    nh.appendChild(el('span', '', t('Could not queue everything')));
    n.appendChild(nh);
    notes.forEach((t) => {
      const row = el('div', 'item');
      row.appendChild(el('div', 'txt', t));
      n.appendChild(row);
    });
    body.appendChild(n);
  }

  const sec = el('div', 'sec');
  const h = el('h4');
  h.appendChild(el('span', '', t('Verification')));
  h.appendChild(el('span', '', t('checked after removal')));
  sec.appendChild(h);
  results.forEach((r) => {
    (r.verification || []).slice(0, 60).forEach((v) => {
      const row = el('div', 'item');
      const cls = v.state === 'removed' ? 'state on' : v.state === 'after restart' ? 'state warn' : 'state off';
      row.appendChild(el('span', cls, v.state));
      row.appendChild(el('div', 'txt', v.target));
      sec.appendChild(row);
    });
  });
  body.appendChild(sec);

  const foot = $('#mFoot');
  foot.innerHTML = '';
  const open = el('button', 'btn');
  open.appendChild(icon('i-doc'));
  open.appendChild(el('span', '', t('Open report')));
  open.onclick = () => { const r = results[0] && results[0].report; if (r) api.tools.report(r.html); };
  const csv = el('button', 'btn');
  csv.appendChild(icon('i-download'));
  csv.appendChild(el('span', '', t('Export CSV')));
  csv.onclick = async () => {
    const r = results[0];
    if (!r) return;
    const out = await api.tools.exportCsv(r, S.lastPlan || null);
    if (out && out.ok) toast('Saved to {path}', { path: out.path });
    else toast((out && out.error) || t('Could not export'));
  };
  const done = el('button', 'btn primary', t('Done'));
  done.onclick = () => { closeModal(); loadApps(true); };
  foot.appendChild(el('div', 'safe', ''));
  foot.appendChild(csv);
  foot.appendChild(open);
  foot.appendChild(done);
}

/* ---------------- modal ---------------- */
/* One dialog, and one request that owns it. Two delete flows used to share the dialog: when the
 * older one finished late, it painted its result over the newer one - a dropped file's question
 * was replaced by "Deleted" for something else, and the file he dropped was never removed. */
let deleteFlow = 0;

function openModal(title, sub) {
  $('#mTitle').textContent = title;
  $('#mSub').textContent = sub || '';
  $('#mBody').innerHTML = '';
  $('#mFoot').innerHTML = '';
  $('#scrim').classList.add('on');
}
/* Nothing the user is asked to judge is cut in silence. A dense list has to keep one line per row,
 * so the name in it is elided with an ellipsis, and every elided string carries its whole text as
 * its tooltip. The two places where he acts on the item - the detail panel and the delete dialog -
 * wrap the full name and the full path instead of cutting either. */
function titleize() {
  const sel = '.row b, .row small, .del-row .nmx b, .del-row .nmx small, .sw-path, .sw-row .t, ' +
    '.sw-row .t small, .br-name, .br-path, .clean-log .nm, .item .txt, .live .path, .admin span, ' +
    '.live-chip span, .clean-top .clean-now, .trow small';
  const list = document.querySelectorAll(sel);
  for (let i = 0; i < list.length; i++) {
    const full = String(list[i].textContent || '').trim();
    if (full && list[i].title !== full) list[i].title = full;
  }
}
let titleizeQueued = false;
function queueTitleize() {
  if (titleizeQueued) return;
  titleizeQueued = true;
  requestAnimationFrame(() => { titleizeQueued = false; titleize(); });
}
function watchTitles() {
  try { new MutationObserver(queueTitleize).observe(document.body, { childList: true, subtree: true }); } catch (_) {}
  titleize();
}
if (document.body) watchTitles(); else window.addEventListener('DOMContentLoaded', watchTitles);

function closeModal() {
  if (S.running) return;
  deleteFlow++;   // whatever was in flight no longer owns the dialog
  $('#scrim').classList.remove('on');
}

/* ---------------- 4.6: the window's own buttons, files he brings, live update ---------------- */

/* The three buttons in the title bar. Windows used to draw them in a rectangle of its own
 * colour, which is the black box in his screenshot: the app draws them now, in the app's
 * material, and they call the window's real controls. */
function wireWindowControls() {
  const min = $('#wMin');
  const max = $('#wMax');
  const close = $('#wClose');
  const bar = $('#wctl');
  if (!api || !api.win) { if (bar) bar.style.display = 'none'; return; }
  if (min) min.onclick = () => api.win.minimize();
  if (max) max.onclick = () => api.win.toggleMax();
  if (close) close.onclick = () => api.win.close();
  const paint = (s) => { if (max) max.classList.toggle('max', !!(s && s.maximized)); };
  if (api.on) api.on('win:state', paint);
  api.win.state().then(paint).catch(() => {});
}

/* Anything dropped anywhere on the window is a delete request. The overlay says so before the
 * mouse is released, so a drop is never a surprise: he sees "drop to delete forever" while he
 * is still holding the file. */
function wireDrop() {
  const zone = $('#dropzone');
  if (!zone) return;
  let depth = 0;
  const hasFiles = (e) => {
    const dt = e && e.dataTransfer;
    if (!dt) return false;
    const types = Array.from(dt.types || []);
    return types.indexOf('Files') !== -1;
  };
  const show = (on) => { zone.hidden = !on; };
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    show(true);
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) show(false);
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    depth = 0;
    show(false);
    const files = Array.from(e.dataTransfer.files || []);
    // The bridge knows the real path of a file dragged from Explorer. A file that arrives any
    // other way carries its own path, and that is used rather than dropped on the floor.
    const paths = files.map((f) => ((api && api.pathForFile ? api.pathForFile(f) : '') || f.path || '')).filter(Boolean);
    if (!paths.length) { toast('That was not a file POOF can reach on the disk'); return; }
    deleteForever(paths);
  });
}

/* The one dialog every path goes through: a drop, the Browse button, and the Files page. */
async function deleteForever(paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
  if (!list.length) return;
  if (!api || !api.files) { toast('This build cannot delete files'); return; }
  const mine = ++deleteFlow;   // this request owns the dialog from here on
  let items = [];
  try { items = await api.files.measure(list); } catch (_) { items = list.map((p) => ({ path: p, name: p, bytes: 0, exists: true })); }
  // A newer request took the dialog while the files were being measured: this one stays out of it.
  if (mine !== deleteFlow) return;
  const total = items.reduce((a, i) => a + (i.bytes || 0), 0);
  openModal(t('Delete forever?'), t('This removes it from the disk. There is no Recycle Bin and nothing is left behind.'));
  const body = $('#mBody');
  items.forEach((it) => {
    const r = el('div', 'del-row');
    const nm = el('div', 'nmx');
    nm.appendChild(el('b', '', it.name || it.path));
    nm.appendChild(el('small', '', it.path));
    r.appendChild(nm);
    // A size that could not be read is not a size of zero, and a look that was refused is not a
    // file that has gone: both are said plainly instead of being guessed at.
    const sizeLine = !it.exists
      ? t('It is not there any more')
      : (it.lookedRefused ? t('Its size could not be read') : fmtBytes(it.bytes) + (it.truncated ? '+' : ''));
    r.appendChild(el('div', 'sz', sizeLine));
    body.appendChild(r);
  });
  if (items.length > 1) body.appendChild(el('div', 'hint', t('{n} items · {size} in total', { n: items.length, size: fmtBytes(total) })));
  const foot = $('#mFoot');
  foot.innerHTML = '';
  foot.appendChild(el('div', 'safe', ''));
  const cancel = el('button', 'btn', t('Cancel'));
  cancel.onclick = closeModal;
  const go = el('button', 'btn primary');
  go.appendChild(icon('i-trash'));
  go.appendChild(el('span', '', t('Delete forever')));
  go.onclick = async () => {
    go.disabled = true;
    cancel.disabled = true;
    const label = go.querySelector('span');
    if (label) label.textContent = t('Deleting…');
    let res;
    try { res = await api.files.remove(list); } catch (e) { res = { ok: false, items: [], error: String((e && e.message) || e) }; }
    // The removal happened, so it is recorded whatever the dialog is doing now; the dialog is
    // only painted by the request that still owns it.
    S.files.last = { at: new Date().toISOString(), items, result: res };
    if (mine !== deleteFlow) return;
    deleteResult(res);
  };
  foot.appendChild(cancel);
  foot.appendChild(go);
}

/* How a removal is summed up. A file whose size could not be read is still removed, and the line
 * says that much instead of printing a dash where a size should be: "1 removed · — freed" reads
 * like a glitch, not like an answer. */
function removedLine(n, freed) {
  return freed > 0 ? t('{n} removed · {size} freed', { n, size: fmtBytes(freed) }) : t('{n} removed', { n });
}

/* What happened, item by item, in the same dialog: nothing is claimed that did not happen. */
function deleteResult(res) {
  const body = $('#mBody');
  body.innerHTML = '';
  const rows = (res && res.items) || [];
  const gone = rows.filter((i) => i.status === 'deleted');
  const kept = rows.filter((i) => i.status !== 'deleted');
  const freed = (res && res.bytesFreed) || 0;
  // The dialog stops asking a question it has already been answered: after the run it is a
  // report, so the title and the line under it say what happened, not what is about to.
  const title = kept.length ? t('{n} could not be removed', { n: kept.length }) : t('Deleted');
  $('#mTitle').textContent = title;
  $('#mSub').textContent = gone.length
    ? removedLine(gone.length, freed)
    : ((res && res.error) || '');
  // The title already says what happened, so the box under it carries the numbers and not the
  // same sentence a second time.
  const box = el('div', 'del-result');
  box.appendChild(el('b', '', gone.length ? removedLine(gone.length, freed) : (res && res.error) || ''));

  body.appendChild(box);
  rows.forEach((it) => {
    const okRow = it.status === 'deleted';
    const r = el('div', 'del-row' + (okRow ? '' : ' refused'));
    const nm = el('div', 'nmx');
    nm.appendChild(el('b', '', it.name || it.path));
    nm.appendChild(el('small', '', it.path));
    r.appendChild(nm);
    const why = okRow ? t('Deleted') : (it.status === 'missing' ? t('It is not there any more') : (it.reason || it.status));
    r.appendChild(el('div', 'sz', why));
    body.appendChild(r);
  });
  const foot = $('#mFoot');
  foot.innerHTML = '';
  foot.appendChild(el('div', 'safe', ''));
  const done = el('button', 'btn primary', t('Close'));
  done.onclick = closeModal;
  foot.appendChild(done);
  if (kept.length) toast('{n} could not be removed', { n: kept.length });
  else if (freed > 0) toast('{size} freed', { size: fmtBytes(freed) });
  else toast('{n} removed', { n: gone.length });
  if (S.view === 'files') renderMain();
}

/* Bringing a file in is done in POOF's own browser, never in Windows' open dialog. That dialog
 * cannot name a file whose name it truncates - it fills its field with part of the name and then
 * says "File not found. Check the file name and try again" before POOF is given a path at all,
 * which is exactly what he photographed. The browser on the Files page lists the disk itself and
 * hands over the full path of whatever is ticked. */
async function browseFiles() {
  // Browse opens Windows' own picker, on the first press. It used to scroll to the card above it
  // and flash it, which is exactly what he described: the press was taken and nothing opened.
  if (!api || !api.files || !api.files.pick) { toast('This build cannot choose files'); return; }
  closeModal();
  let r = null;
  try { r = await api.files.pick(); } catch (e) { toast(String((e && e.message) || e)); return; }
  const paths = (r && r.paths) || [];
  if (!paths.length) return;
  // The picker chose; the app's own dialog lists it with the whole name and path before anything
  // is removed. Nothing is deleted by the picker.
  await deleteForever(paths);
}

/* The Files page: the drop area, the Browse button, the Explorer entry, and the last thing that
 * was deleted so the page is not empty the moment it opens. */
/* The browser inside the delete tool. Windows' own dialog refused a file he could see, because it
 * was handed a truncated name; this lists the disk itself and carries the full path of whatever is
 * ticked, so the delete never guesses a name. */
function renderFileBrowser(main) {
  const card = el('div', 'set-card browser');
  const bar = el('div', 'br-bar');
  const up = el('button', 'btn');
  up.appendChild(icon('i-back'));
  up.appendChild(el('span', '', t('Up')));
  up.dataset.act = 'up';
  bar.appendChild(up);
  const where = el('div', 'br-path', '');
  where.dir = 'ltr';
  bar.appendChild(where);
  const countEl = el('span', 'br-count', '');
  bar.appendChild(countEl);
  card.appendChild(bar);
  const list = el('div', 'br-list');
  card.appendChild(list);
  const foot = el('div', 'br-foot');
  const del = el('button', 'btn primary');
  del.disabled = true;
  del.dataset.act = 'delete';
  del.appendChild(el('span', '', t('Delete these forever')));
  foot.appendChild(del);
  card.appendChild(foot);
  main.appendChild(card);

  const picked = new Set();
  let dir = '';
  const paint = () => {
    where.textContent = dir || t('This PC');
    del.disabled = !picked.size;
    del.querySelector('span').textContent = picked.size ? t('Delete these forever') + ' · ' + count(picked.size, 'items') : t('Delete these forever');
  };
  const open = async (d) => {
    const r = await api.files.browse(d || '');
    dir = (r && r.dir) || '';
    picked.clear();
    list.innerHTML = '';
    if (r && r.error) {
      list.appendChild(el('div', 'empty', t('Windows would not open this folder: ') + r.error));
    }
    const rows = (r && r.entries) || [];
    if (!r || !r.dir) {
      for (const d2 of (r && r.drives) || []) {
        const row = el('div', 'br-row');
        row.appendChild(el('div', 'br-name', d2));
        row.dataset.path = d2;
        row.onclick = () => open(d2);
        list.appendChild(row);
      }
    } else {
      for (const e of rows) {
        const row = el('div', 'br-row' + (e.isDir ? ' dir' : ''));
        const box = el('div', 'box');
        box.dataset.name = e.name;
        if (!e.isDir) {
          box.onclick = (ev) => {
            ev.stopPropagation();
            if (picked.has(e.path)) picked.delete(e.path); else picked.add(e.path);
            box.classList.toggle('on', picked.has(e.path));
            paint();
          };
          row.appendChild(box);
        } else {
          const spacer = el('div', 'box-spacer');
          row.appendChild(spacer);
        }
        const nm = el('div', 'br-name', e.name);
        nm.title = e.path;
        row.appendChild(nm);
        row.appendChild(el('div', 'br-meta', e.isDir ? t('folder') : fmtBytes(e.bytes)));
        row.dataset.path = e.path;
        if (e.isDir) row.onclick = () => open(e.path);
        list.appendChild(row);
      }
      if (!rows.length) list.appendChild(el('div', 'empty', t('This folder is empty.')));
    }
    countEl.textContent = r && r.dir ? count2(rows.length) : '';
    paint();
  };
  const count2 = (n) => count(n, 'items');
  up.onclick = async () => {
    const r = await api.files.browse(dir || '');
    await open((r && r.parent) || '');
  };
  del.onclick = async () => {
    const paths = [...picked];
    if (!paths.length) return;
    await deleteForever(paths);
    await open(dir);
  };
  open('');
}

function renderFiles(main) {
  main.appendChild(head(t('Files'), t('Anything you bring here is deleted for good: no Recycle Bin, no leftovers.')));

  // The card that used to sit here - Up, This PC, the drives and a removal button - is gone. He
  // said the drop-and-Browse card is the one that works and that it belongs at the top, so the
  // page opens on it.

  const panel = el('div', 'drop-panel');
  panel.appendChild(icon('i-trash'));
  panel.appendChild(el('b', '', t('Drag files or folders onto this window')));
  panel.appendChild(el('span', '', t('They are removed from the disk the moment you confirm. Anything Windows needs is refused, not touched.')));
  const row2 = el('div', 'row2');
  const b2 = el('button', 'btn');
  b2.appendChild(icon('i-folder'));
  b2.appendChild(el('span', '', t('Browse…')));
  b2.onclick = browseFiles;
  row2.appendChild(b2);
  panel.appendChild(row2);
  main.appendChild(panel);

  // The Explorer entry, and the switch that owns it, in the place he is already looking.
  const card = el('div', 'set-card');
  const r = el('div', 'set-row');
  const l = el('div', 'label');
  l.appendChild(el('b', '', t('Delete forever with POOF')));
  l.appendChild(el('span', '', t('In the right-click menu of any file or folder. It runs as you, so Windows asks for nothing.')));
  r.appendChild(l);
  // The switch belongs to the registry key, not to a preference: it is drawn from what the key
  // actually says, and it moves only after Windows took the change. A switch that shows a state
  // the machine does not have is the defect he found on the Startup page.
  const sw = el('button', 'switch' + (S.settings.shellMenu ? ' on' : ''));
  const paint = (on) => { sw.classList.toggle('on', !!on); sw.dataset.state = on ? 'on' : 'off'; };
  paint(S.settings.shellMenu);
  if (api && api.shellmenu && api.shellmenu.state) {
    api.shellmenu.state().then((st) => {
      if (!st || !st.keys) return;
      const on = !!(st && st.ok);
      S.settings.shellMenu = on;
      paint(on);
    }).catch(() => {});
  }
  sw.onclick = async () => {
    const want = !(sw.dataset.state === 'on');
    sw.disabled = true;
    S.settings.shellMenu = want;
    await saveSettings();
    let res = null;
    try { res = await api.shellmenu.apply(); } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
    let now = null;
    try { now = await api.shellmenu.state(); } catch (_) {}
    sw.disabled = false;
    if (now && now.keys) {
      paint(!!now.ok);
      S.settings.shellMenu = !!now.ok;
      await saveSettings();
      if (!!now.ok !== want) toast(t('Windows did not change it'));
    } else {
      paint(want);
      if (res && res.ok === false) toast((res && res.error) || t('Windows did not change it'));
    }
  };
  r.appendChild(sw);
  card.appendChild(r);
  main.appendChild(card);

  const last = S.files.last;
  if (last) {
    const rows = (last.result && last.result.items) || [];
    const gone = rows.filter((i) => i.status === 'deleted');
    const h = el('div', 'main-head');
    h.appendChild(el('h1', '', t('Last time')));
    h.appendChild(el('p', '', t('{n} removed · {size} freed', { n: gone.length, size: fmtBytes((last.result && last.result.bytesFreed) || 0) })));
    main.appendChild(h);
    rows.forEach((it) => {
      const okRow = it.status === 'deleted';
      const rr = el('div', 'del-row' + (okRow ? '' : ' refused'));
      const nm = el('div', 'nmx');
      nm.appendChild(el('b', '', it.name || it.path));
      nm.appendChild(el('small', '', it.path));
      rr.appendChild(nm);
      rr.appendChild(el('div', 'sz', okRow ? t('Deleted') : (it.reason || it.status)));
      main.appendChild(rr);
    });
  }
}

/* The chip in the title bar: a live update has arrived and is already on disk. */
function showLiveChip(latest, stored) {
  let chip = $('#liveChip');
  if (!chip) {
    chip = el('button', 'live-chip');
    chip.id = 'liveChip';
    const bar = $('.titlebar');
    const pill = $('#adminPill');
    if (bar) bar.insertBefore(chip, pill || null);
  }
  chip.innerHTML = '';
  chip.appendChild(icon('i-download'));
  chip.appendChild(el('span', '', t('POOF {v} is ready', { v: latest || '' })));
  chip.title = stored ? t('Already downloaded. Install it from Settings.') : t('Downloaded. Install it from Settings.');
  chip.onclick = () => setView('settings');
  chip.hidden = false;
}

// The rig drives the same dialog a drop opens, with a real path on the runner.
window.deleteForever = deleteForever;
window.POOF_TOTALS = removedTotals;

/* The rig measures the list twice: once as the app finds icons now, and once with only the two
 * sources it used before, so the before and after are the same list on the same machine. Rig and
 * demo only, like the other doors. */
if ((api && api.rig) || (typeof location !== 'undefined' && String(location.search).indexOf('demo=') !== -1)) {
  // The finished screen with a result shaped like the one in his ad: folders, registry keys and
  // a startup entry in one run. The screen is the real one; only the data is handed in, so the
  // number over the rows can be read without removing anything from the machine.
  window.__rigResultScreen = (results) => { renderResult(results || [], { dryRun: false }); return true; };
}

if ((api && api.rig) || (typeof location !== 'undefined' && String(location.search).indexOf('demo=') !== -1)) {
  window.__rigIconsLegacy = (on) => {
    S.rigIconsLegacy = !!on;
    ICON_JOBS.clear();
    (S.apps || []).forEach((a) => { a.iconTried = false; a.iconUrl = null; a.iconDone = false; });
    renderMain();
    return true;
  };

  // For every row that still has no icon: the candidates that were tried, which of them exist on
  // this machine, and what the shell made of each. Rig only.
  window.__rigIconWhy = async () => {
    const out = [];
    for (const a of (S.apps || [])) {
      if (a.iconUrl) continue;
      const ask = {
        path: a.icon || '', location: a.installLocation || '', name: a.name || '',
        uninstall: a.uninstallString || '', quiet: a.quietUninstallString || '',
        source: a.installSource || '', legacy: false
      };
      let d = null;
      try { d = await api.apps.iconDebug(ask); } catch (e) { d = { error: String((e && e.message) || e) }; }
      out.push({ name: a.name, displayIcon: a.icon || '', location: a.installLocation || '', uninstall: a.uninstallString || '', source: a.installSource || '', tried: d });
    }
    return out;
  };
}

/* The rig's door to a screen's motion: draw the screen, then hold every animation it started at
 * one moment, so the same transition can be photographed frame by frame. Rig and demo only. */
if ((api && api.rig) || (typeof location !== 'undefined' && String(location.search).indexOf('demo=') !== -1)) {
  window.__rigMotion = (view, t) => {
    const wasForced = rigForceMotion;
    const reduce = !!(MOTION_QUERY && MOTION_QUERY.matches);
    const setting = !!(S.settings && S.settings.animations);
    rigForceMotion = true;
    // The opening's own animations keep their effect after they finish, so they are still in the
    // list. They are finished off first, or the frame would show the app still arriving instead
    // of the screen changing.
    const all = () => (document.getAnimations ? document.getAnimations() : []);
    all().forEach((a) => { try { a.finish(); } catch (_) {} });
    const before = new Set(all());
    S.view = view;
    if (view.startsWith('library:')) S.cat = view.split(':')[1];
    renderRail();
    renderMain();
    renderDetail();
    const created = all().filter((a) => !before.has(a));
    created.forEach((a) => { try { a.pause(); a.currentTime = t; } catch (_) {} });
    return { view, animations: created.length, reduceMotion: reduce, animationsSetting: setting, wasForced };
  };
}

/* The rig's door to the update card: it writes the app's own state file and asks the card to
 * re-read it. A page reload would do the same and throw away the sweep results the later steps
 * photograph, which is how a reload here broke an unrelated check. Rig and demo only. */
if ((api && api.rig) || (typeof location !== 'undefined' && String(location.search).indexOf('demo=') !== -1)) {
  window.__rigUpdateRefresh = async () => { await initUpdate(); if (S.view === 'settings') renderMain(); return true; };
}

/* ---------------- boot ---------------- */
async function loadApps(force) {
  let res;
  SCANNING = true;
  try {
    res = await api.apps.scan({ includeStore: true });
  } catch (e) {
    SCANNING = false;
    S.apps = [];
    S.scanError = (e && e.message) || 'the scan failed';
    renderMain();
    renderDetail();
    toast('Could not read the program list: ' + S.scanError);
    return;
  }
  SCANNING = false;
  if (res && res.error && !(res.apps || []).length) {
    S.apps = [];
    S.scanError = res.error;
    renderMain();
    renderDetail();
    return;
  }
  S.scanError = '';
  // A new list means the old plans are about a machine that no longer exists: keeping them
  // would show a number for a program that has just been removed.
  PLAN_CACHE.clear();
  const wasIds = (S.apps || []).map((a) => a.id).join('|');
  S.apps = (res.apps || []).map((a, i) => Object.assign({}, a, { color: tile(i) }));
  // The same list coming back is an update, not an arrival: the rows stay where they are.
  S.listStable = !!wasIds && wasIds === S.apps.map((a) => a.id).join('|');
  S.checked.clear();
  if (!S.selected && S.apps.length) S.selected = S.apps[0];
  // Icons start resolving as soon as the list exists, in list order, so the rows at the top are
  // ready by the time they are drawn and the rest are done before he scrolls to them.
  iconsReady(S.apps).catch(() => {});
  renderRail();
  renderMain();
  renderDetail();
}

/* Anything that needs a full sentence gets a banner in the app's own content area, under
 * the title bar: full width of its column, wraps in both languages, never over the window
 * controls. The title bar only ever holds short labels. */
function renderBanner() {
  const box = document.getElementById('banner');
  if (!box) return;
  box.innerHTML = '';
  // A restart POOF is the reason for: files it had to leave for Windows to delete. The control
  // lives where the reason is, not two screens away on a page he would have to know about.
  const restartCount = Number(S.restartCount || 0);
  // Nothing about rights is said until Windows has answered: a warning that flickers away in the
  // first second is worse than a moment of silence.
  if (!S.adminKnown && !restartCount) { box.hidden = true; return; }
  if (S.admin && !restartCount) { box.hidden = true; return; }
  box.hidden = false;
  const icon0 = icon('i-warn');
  box.appendChild(icon0);
  const txt = el('div', 'txt');
  if (restartCount) {
    txt.appendChild(el('b', '', count(restartCount, 'items') + ' ' + t('are waiting for a restart: Windows deletes them when it starts again.')));
  }
  if (S.admin) {
    // Nothing to say: the box only exists for a restart that is waiting.
  } else {
    // One statement: what is true, and what it costs him. The pill says the rest.
    txt.appendChild(el('b', '', t('POOF is running without administrator rights, so nothing that needs them can be removed: no program, nothing under Program Files, no service or scheduled task, and the restart will not go through. Press the button and POOF comes back with the rights it needs.')));
  }
  box.appendChild(txt);
  if (restartCount) {
    const go = el('button', 'btn primary');
    go.id = 'restartNow';
    go.appendChild(icon('i-refresh'));
    go.appendChild(el('span', '', t('Restart now')));
    go.dataset.count = String(restartCount);
    go.onclick = async () => {
      go.disabled = true;
      go.querySelector('span').textContent = t('Restarting…');
      const r = await api.power.restart();
      if (!r || !r.started) {
        go.disabled = false;
        go.querySelector('span').textContent = t('Restart now');
        toast(t('Windows did not accept the restart: ') + ((r && (r.message || r.output)) || ''));
      }
    };
    box.appendChild(go);
  }
  if (!S.admin) {
    const go = el('button', 'btn');
    go.appendChild(el('span', '', t('Restart as administrator')));
    go.onclick = async () => {
      go.disabled = true;
      const r = await api.admin.relaunch();
      if (r && r.declined) { go.disabled = false; toast(t('Windows did not grant administrator rights')); }
    };
    box.appendChild(go);
  }
}

/* The anti-cheat state is not drawn as a standing strip any more: a permanent line about a game
 * he did not ask about reads as clutter. The fact still exists where it matters - an action that
 * cannot run while the game is open is refused by the engine with the guard's own sentence, and
 * that sentence is what the dialog for that action shows. */

function setAdmin(ok) {
  S.admin = ok;
  S.adminKnown = true;
  const p = $('#adminPill');
  p.className = 'admin' + (ok ? '' : ' limited');
  // The pill is in the title bar, so it says one short thing. The sentence that explains it
  // lives in the banner inside the window, where it has room and cannot reach the controls.
  // The pill carries the state as a colour, not as words: the banner inside the window is the
  // one place that says it, so it is not said twice on the same screen.
  $('span', p).textContent = '';
  p.title = ok ? t('Administrator') : t('Running without admin — click to restart');
  p.setAttribute('aria-label', ok ? t('Administrator') : t('No admin'));
  renderBanner();
  p.onclick = async () => {
    if (ok) return;
    const r = await api.admin.relaunch();
    if (r && r.declined) toast('Windows did not grant administrator rights');
  };
}

function showWhatsNew(version) {
  const box = document.getElementById('whatsnew');
  if (!box) return;
  box.innerHTML = '';
  box.dataset.version = version;
  box.hidden = false;
  const txt = el('div', 'txt');
  txt.appendChild(el('b', '', t('POOF {v}', { v: version })));
  txt.appendChild(el('span', '', t('The welcome screen plays every time POOF opens now, not only the first time. The line that used to sit in the window about Valorant or the Riot client is gone: if something you ask for cannot run while the game is open, POOF says so in that action\'s own window, at the moment you ask. The window opens to the size of your screen, never taller or wider than the desktop, and the rail scrolls so the bottom of it is always reachable on a small laptop.')));;
  box.appendChild(txt);
  const ok = el('button', 'btn primary');
  ok.id = 'whatsnewOk';
  ok.appendChild(el('span', '', t('Got it')));
  ok.onclick = () => { box.hidden = true; box.innerHTML = ''; };
  box.appendChild(ok);
}

async function boot() {
  // The window draws first. A settings read, the version, the administrator check and the queue
  // of pending restarts each used to sit in front of the first paint, so a slow or broken one
  // left him looking at an empty window - and the welcome screen, which he asked to see on every
  // launch, only appeared after all of them had answered.
  const safe = async (fn, fallback) => { try { return await fn(); } catch (_) { return fallback; } };
  const s = api.settings ? await safe(() => api.settings.get(), null) : null;
  if (s) S.settings = Object.assign(S.settings, s);
  document.body.classList.toggle('no-anim', !S.settings.animations);
  applyDirection();
  renderRail();
  renderMain();
  renderDetail();
  firstPaint = false;
  if (S.view === 'home') bootMotion();
  // The window is drawn and this is the real UI, not a stub: the launcher is told, so a version
  // that opens and then dies cannot pass for a version that works.
  try { if (api.uiReady) api.uiReady(); } catch (_) {}
  // From here on nothing can keep the window from being drawn: each step stands on its own.
  const info = api.info ? await safe(() => api.info(), { version: '4.3.0' }) : { version: '4.3.0' };
  {
    const seenVersion = String(S.settings.lastVersion || '');
    const nowVersion = String((info && info.version) || '');
    if (nowVersion && seenVersion !== nowVersion) {
      S.settings.lastVersion = nowVersion;
      if (api.settings) api.settings.set(S.settings).catch(() => {});
      try { showWhatsNew(nowVersion); } catch (_) {}
    }
  }
  const a = api.admin ? await safe(() => api.admin.check(true), { isAdmin: false, unknown: true }) : { isAdmin: true };
  if (!(a && a.unknown)) setAdmin(!!(a && a.isAdmin));
  if (api.tools && api.tools.pending) {
    api.tools.pending().then((r) => {
      const own = ((r && r.items) || []).filter((i) => i.own).length;
      if (own) { S.restartCount = own; renderBanner(); }
    }).catch(() => {});
  }
  try {
    $('#search').oninput = (e) => { S.q = e.target.value; if (S.view.startsWith('library:')) renderMain(); };
  } catch (_) {}
  try { initUpdate(); } catch (_) {}
  try { wireWindowControls(); } catch (_) {}
  try { wireDrop(); } catch (_) {}
  try { watchScrolling(); } catch (_) {}
  try {
    $('#mClose').onclick = closeModal;
    $('#scrim').onclick = (e) => { if (e.target.id === 'scrim') closeModal(); };
  } catch (_) {}
  if (window.sfx) {
    try {
      sfx.setEnabled(S.settings.sound !== false);
      document.addEventListener('pointerdown', (e) => {
        const hit = e.target && e.target.closest ? e.target.closest('button, .nav, .row, .chip, input[type=checkbox], input[type=radio], select') : null;
        if (hit && !hit.disabled) sfx.click();
      }, true);
    } catch (_) {}
  }
  await safe(() => loadApps(), null);
  if (window.__mock) {
    S.selected = S.apps[0];
    renderMain();
    renderDetail();
  }
}

boot();
