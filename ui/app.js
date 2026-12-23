'use strict';

const api = window.poof || window.__mock || null;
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
  view: 'library:all',
  cat: 'all',
  q: '',
  selected: null,
  checked: new Set(),
  plan: null,
  running: false,
  admin: false,
  settings: { language: 'en', animations: true, deleteMode: 'quarantine7', restorePoint: true, registryBackup: true, confirmRisky: true, startWithWindows: false, tray: true, quarantineDir: '' },
  tools: { startup: null, services: null, tasks: null, quarantine: null }
};

const L = {
  en: {
    programs: 'Programs', tools: 'Tools', safety: 'Safety',
    all: 'All programs', apps: 'Your apps', windows: 'Windows', store: 'Store',
    leftovers: 'Leftovers', startup: 'Startup', services: 'Services', tasks: 'Scheduled tasks',
    quarantine: 'Quarantine', reports: 'Reports', settings: 'Settings',
    search: 'Search installed programs', remove: 'Remove', review: 'Review removal',
    admin: 'Administrator', limited: 'Running without admin — click to restart'
  },
  ar: {
    programs: 'البرامج', tools: 'الأدوات', safety: 'الأمان',
    all: 'كل البرامج', apps: 'برامجك', windows: 'ويندوز', store: 'المتجر',
    leftovers: 'البقايا', startup: 'بدء التشغيل', services: 'الخدمات', tasks: 'المهام المجدولة',
    quarantine: 'الحجر', reports: 'التقارير', settings: 'الإعدادات',
    search: 'ابحث في البرامج المثبتة', remove: 'إزالة', review: 'مراجعة الإزالة',
    admin: 'مسؤول', limited: 'بدون صلاحيات — اضغط لإعادة التشغيل'
  }
};
const t = (k) => (L[S.settings.language] && L[S.settings.language][k]) || L.en[k] || k;

function fmtBytes(n) {
  const v = Number(n) || 0;
  if (!v) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, x = v;
  while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
  return (i === 0 ? x : x.toFixed(x < 10 ? 1 : 0)) + ' ' + u[i];
}
function fmtDate(s) {
  const v = String(s || '');
  if (/^\d{8}$/.test(v)) return v.slice(6, 8) + ' ' + ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+v.slice(4, 6)] + ' ' + v.slice(0, 4);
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

function toast(msg) {
  const n = $('#toast');
  n.textContent = msg;
  n.classList.add('on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => n.classList.remove('on'), 2400);
}

/* ---------------- rail ---------------- */
const RAIL = [
  { group: 'programs', items: [
    { id: 'library:all', icon: 'i-grid', key: 'all' },
    { id: 'library:apps', icon: 'i-app', key: 'apps' },
    { id: 'library:system', icon: 'i-win', key: 'windows' },
    { id: 'library:store', icon: 'i-store', key: 'store' }
  ] },
  { group: 'tools', items: [
    { id: 'tool:startup', icon: 'i-bolt', key: 'startup' },
    { id: 'tool:services', icon: 'i-wrench', key: 'services' },
    { id: 'tool:tasks', icon: 'i-clock', key: 'tasks' },
    { id: 'tool:leftovers', icon: 'i-spark', key: 'leftovers' }
  ] },
  { group: 'safety', items: [
    { id: 'quarantine', icon: 'i-shield', key: 'quarantine' },
    { id: 'reports', icon: 'i-doc', key: 'reports' }
  ] }
];

function renderRail() {
  const rail = $('#rail');
  rail.innerHTML = '';
  for (const g of RAIL) {
    rail.appendChild(el('h6', '', t(g.group)));
    for (const it of g.items) {
      const b = el('button', 'nav');
      b.appendChild(icon(it.icon));
      b.appendChild(el('span', '', t(it.key)));
      const count = countFor(it.id);
      if (count != null) b.appendChild(el('em', '', String(count)));
      if (S.view === it.id) b.classList.add('on');
      b.onclick = () => setView(it.id);
      rail.appendChild(b);
    }
  }
  rail.appendChild(el('div', 'spacer'));
  const st = el('button', 'nav');
  st.appendChild(icon('i-gear'));
  st.appendChild(el('span', '', t('settings')));
  if (S.view === 'settings') st.classList.add('on');
  st.onclick = () => setView('settings');
  rail.appendChild(st);
  rail.appendChild(el('div', 'version', 'POOF 4.1 · by VYRON'));
}

function countFor(id) {
  if (id.startsWith('library:')) {
    const cat = id.split(':')[1];
    if (cat === 'all') return S.apps.length;
    return S.apps.filter((a) => a.category === cat).length;
  }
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
  if (id === 'tool:startup' || id === 'tool:services' || id === 'tool:tasks' || id === 'quarantine') loadTool(id);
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

function renderMain() {
  const main = $('#main');
  main.innerHTML = '';
  if (S.view.startsWith('library:')) return renderLibrary(main);
  if (S.view.startsWith('tool:')) return renderTool(main, S.view.split(':')[1]);
  if (S.view === 'quarantine') return renderQuarantine(main);
  if (S.view === 'reports') return renderReports(main);
  if (S.view === 'settings') return renderSettings(main);
}

function filtered() {
  const q = S.q.trim().toLowerCase();
  return S.apps.filter((a) => {
    if (S.cat !== 'all' && a.category !== S.cat) return false;
    if (!q) return true;
    return (a.name + ' ' + a.publisher).toLowerCase().includes(q);
  });
}

function renderLibrary(main) {
  const items = filtered();
  const actions = [];
  if (S.checked.size) {
    const b = el('button', 'btn primary');
    b.appendChild(icon('i-trash'));
    b.appendChild(el('span', '', 'Remove ' + S.checked.size + (S.checked.size === 1 ? ' app' : ' apps')));
    b.onclick = () => openReview(Array.from(S.checked).map((id) => S.apps.find((a) => a.id === id)).filter(Boolean));
    actions.push(b);
  }
  const rescan = el('button', 'btn');
  rescan.appendChild(icon('i-refresh'));
  rescan.appendChild(el('span', '', 'Rescan'));
  rescan.onclick = () => loadApps(true);
  actions.push(rescan);

  main.appendChild(head(t('all'), items.length + ' programs on this machine', actions));

  const chips = el('div', 'filters');
  [['all', 'All'], ['apps', 'Your apps'], ['system', 'Windows'], ['store', 'Store']].forEach(([k, label]) => {
    const c = el('button', 'chip' + (S.cat === k ? ' on' : ''), label);
    c.onclick = () => { S.cat = k; setView('library:' + k); };
    chips.appendChild(c);
  });
  main.appendChild(chips);

  const th = el('div', 'thead');
  th.appendChild(el('span', '', 'Program'));
  th.appendChild(el('span', '', 'Size'));
  th.appendChild(el('span', '', 'Installed'));
  main.appendChild(th);

  const rows = el('div', 'rows');
  if (!items.length) {
    rows.appendChild(el('div', 'empty', S.scanError
      ? 'Could not read the program list: ' + S.scanError
      : (S.apps.length ? 'Nothing matches that search.' : 'Reading the program list…')));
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
  const paint = () => {
    const top = rows.scrollTop;
    const height = rows.clientHeight || 600;
    const start = Math.max(0, Math.floor(top / ROW_H) - 4);
    const end = Math.min(items.length, Math.ceil((top + height) / ROW_H) + 4);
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
    if (rows._raf) return;
    rows._raf = requestAnimationFrame(() => { rows._raf = null; paint(); });
  };
  paint();
}

function appRow(app, i) {
  const row = el('div', 'row');
  if (S.selected && S.selected.id === app.id) row.classList.add('sel');
  if (S.checked.has(app.id)) row.classList.add('checked');
  row.style.animationDelay = Math.min(i * 12, 240) + 'ms';

  const pick = el('div', 'pick');
  pick.onclick = (e) => {
    e.stopPropagation();
    if (S.checked.has(app.id)) S.checked.delete(app.id); else S.checked.add(app.id);
    renderMain();
  };
  const nm = el('div', 'nm');
  nm.appendChild(pick);
  const ic = el('div', 'ico');
  ic.style.background = tile(i);
  ic.textContent = initials(app.name);
  if (app.iconUrl) {
    ic.textContent = '';
    const img = el('img');
    img.src = app.iconUrl;
    ic.appendChild(img);
  } else if (!app.iconTried && app.icon) {
    app.iconTried = true;
    api.apps.icon(app.icon).then((url) => {
      if (!url) return;
      app.iconUrl = url;
      ic.textContent = '';
      const img = el('img');
      img.src = url;
      ic.appendChild(img);
    });
  }
  nm.appendChild(ic);
  const txt = el('div');
  txt.appendChild(el('b', '', app.name));
  txt.appendChild(el('small', '', (app.publisher || 'Unknown publisher') + (app.version ? ' · ' + app.version : '')));
  nm.appendChild(txt);

  row.appendChild(nm);
  row.appendChild(el('div', 'c', fmtBytes(app.sizeBytes)));
  row.appendChild(el('div', 'c', fmtDate(app.installDate)));
  row.onclick = () => { S.selected = app; renderMain(); renderDetail(); };
  row.ondblclick = () => openReview([app]);
  return row;
}

function renderDetail() {
  const d = $('#detail');
  d.innerHTML = '';
  if (S.view !== 'library:all' && !S.view.startsWith('library:')) return renderSideInfo(d);
  const app = S.selected;
  if (!app) {
    d.appendChild(el('div', 'empty', 'Select a program to see what it leaves behind.'));
    return;
  }
  const card = el('div', 'card');
  const big = el('div', 'big');
  big.style.background = tile(0);
  big.textContent = initials(app.name);
  if (app.iconUrl) { big.textContent = ''; const img = el('img'); img.src = app.iconUrl; big.appendChild(img); }
  card.appendChild(big);
  card.appendChild(el('h2', '', app.name));
  card.appendChild(el('div', 'sub', (app.publisher || 'Unknown publisher') + ' · ' + fmtDate(app.installDate)));

  const stats = el('div', 'stats');
  const st = (v, l) => { const s = el('div', 'stat'); s.appendChild(el('b', '', v)); s.appendChild(el('span', '', l)); stats.appendChild(s); };
  st(fmtBytes(app.sizeBytes), 'on disk');
  st(String(app.folderCount || 0), 'folders');
  st(String(app.keyCount || 0), 'keys');
  card.appendChild(stats);

  const review = el('button', 'btn primary');
  review.appendChild(icon('i-spark'));
  review.appendChild(el('span', '', t('review')));
  review.onclick = () => openReview([app]);
  card.appendChild(review);

  if (app.installLocation) {
    const open = el('button', 'btn');
    open.appendChild(icon('i-folder'));
    open.appendChild(el('span', '', 'Open install folder'));
    open.onclick = () => api.tools.openPath(app.installLocation);
    card.appendChild(open);
  }

  const kv = (k, v) => { const r = el('div', 'kv'); r.appendChild(el('span', '', k)); r.appendChild(el('span', '', v)); card.appendChild(r); };
  kv('Scope', app.scope === 'machine' ? 'All users' : app.scope === 'user' ? 'This user' : 'Store package');
  kv('Architecture', app.arch === 'store' ? 'Store package' : app.arch);
  kv('Location', app.installLocation || 'not recorded');
  d.appendChild(card);

  const notes = el('div', 'card notes');
  notes.appendChild(el('h5', '', 'What happens'));
  [['1', 'A restore point is created before anything is touched.'],
   ['2', 'Files move to quarantine, not to nothing. You can put them back.'],
   ['3', 'Locked files are released; a restart is the last resort, not the first.']]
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
  card.appendChild(el('h2', '', 'Safety'));
  const p = el('div', 'sub', 'Everything POOF does is written down first: the restore point, the .reg backups, and a report you can reopen.');
  card.appendChild(p);
  const notes = el('div', 'notes');
  notes.appendChild(el('h5', '', 'Defaults'));
  [['i.', 'Restore point before every removal'],
   ['ii.', 'Registry keys exported before deletion'],
   ['iii.', 'Files quarantined for 7 days']].forEach(([n, txt]) => {
    const line = el('div', 'note');
    line.appendChild(el('i', '', n));
    line.appendChild(el('span', '', txt));
    notes.appendChild(line);
  });
  card.appendChild(notes);
  d.appendChild(card);
}

/* ---------------- tools ---------------- */
async function loadTool(id) {
  const kind = id.split(':')[1];
  if (kind === 'startup' && !S.tools.startup) { S.tools.startup = await api.tools.startup(); renderMain(); }
  if (kind === 'services' && !S.tools.services) { S.tools.services = await api.tools.services(); renderMain(); }
  if (kind === 'tasks' && !S.tools.tasks) { S.tools.tasks = await api.tools.tasks(); renderMain(); }
  if (id === 'quarantine') { S.tools.quarantine = await api.quarantine.list(); renderMain(); renderRail(); }
}

function renderTool(main, kind) {
  const map = {
    startup: { title: 'Startup', sub: 'Turn an entry off without deleting it — it can always be turned back on.', data: S.tools.startup },
    services: { title: 'Services', sub: 'Background services registered on this machine.', data: S.tools.services },
    tasks: { title: 'Scheduled tasks', sub: 'Tasks Windows runs on a schedule.', data: S.tools.tasks },
    leftovers: { title: 'Leftovers', sub: 'Pick a program, then scan what it left behind.', data: null }
  };
  const cfg = map[kind];
  main.appendChild(head(cfg.title, cfg.sub));
  const rows = el('div', 'tool-rows');

  if (kind === 'leftovers') {
    const p = el('div', 'empty', 'Choose a program in the library and press Review removal. The scan lists every folder, key, service, task and shortcut before anything is removed.');
    rows.appendChild(p);
    main.appendChild(rows);
    return;
  }
  const data = cfg.data;
  if (!data) { rows.appendChild(el('div', 'empty', 'Loading…')); main.appendChild(rows); return; }
  if (!data.length) { rows.appendChild(el('div', 'empty', 'Nothing here.')); main.appendChild(rows); return; }

  data.slice(0, 200).forEach((item) => {
    const r = el('div', 'trow');
    const txt = el('div', 'txt');
    txt.appendChild(el('b', '', item.name || item.display || ''));
    txt.appendChild(el('small', '', kind === 'startup' ? (item.command || '') : kind === 'services' ? (item.path || '') : (item.actions || '')));
    r.appendChild(txt);
    const state = el('div', 'state ' + (item.state === 'Running' ? 'on' : kind === 'startup' ? 'on' : 'off'), item.state || (kind === 'startup' ? 'on' : ''));
    r.appendChild(state);
    if (kind === 'startup') {
      const sw = el('button', 'switch on');
      sw.onclick = () => {
        sw.classList.toggle('on');
        const on = sw.classList.contains('on');
        toast(on ? 'Enabled ' + item.name : 'Disabled ' + item.name + ' — reversible');
        api.tools.setStartup(item, on);
      };
      r.appendChild(sw);
    }
    rows.appendChild(r);
  });
  main.appendChild(rows);
}

function renderQuarantine(main) {
  main.appendChild(head('Quarantine', 'Files POOF removed are kept here until you delete them for good.'));
  const rows = el('div', 'tool-rows');
  const list = S.tools.quarantine || [];
  if (!list.length) rows.appendChild(el('div', 'empty', 'Nothing in quarantine.'));
  list.forEach((b) => {
    const r = el('div', 'trow');
    const txt = el('div', 'txt');
    txt.appendChild(el('b', '', b.label || b.id));
    txt.appendChild(el('small', '', b.id + ' · ' + b.items.length + ' items'));
    r.appendChild(txt);
    const restore = el('button', 'btn');
    restore.appendChild(icon('i-back'));
    restore.appendChild(el('span', '', 'Restore'));
    restore.onclick = async () => { await api.quarantine.restore(b.id); S.tools.quarantine = await api.quarantine.list(); renderMain(); toast('Restored'); };
    const purge = el('button', 'btn danger');
    purge.appendChild(icon('i-trash'));
    purge.appendChild(el('span', '', 'Delete forever'));
    purge.onclick = async () => { await api.quarantine.purge(b.id); S.tools.quarantine = await api.quarantine.list(); renderMain(); toast('Deleted'); };
    r.appendChild(restore); r.appendChild(purge);
    rows.appendChild(r);
  });
  main.appendChild(rows);
}

function renderReports(main) {
  main.appendChild(head('Reports', 'One file per removal: what was removed, what was kept, and why.'));
  const rows = el('div', 'tool-rows');
  rows.appendChild(el('div', 'empty', 'Reports open from the summary at the end of every removal.'));
  main.appendChild(rows);
}

/* ---------------- settings ---------------- */
function renderSettings(main) {
  main.appendChild(head(t('settings'), 'These change how POOF behaves, not how it looks.'));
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
        saveSettings();
      };
      s.appendChild(b);
    });
    return s;
  };

  section('Behaviour', [
    row('Language', 'Interface language', seg('language', [['en', 'English'], ['ar', 'العربية']])),
    row('Animations', 'Motion on lists, panels and progress', sw('animations', (on) => document.body.classList.toggle('no-anim', !on))),
    row('Start with Windows', 'Open POOF minimised to the tray', sw('startWithWindows')),
    row('Tray icon', 'Keep running in the notification area', sw('tray'))
  ]);

  section('On delete', [
    row('What happens to removed files', 'Quarantine keeps a copy you can restore', seg('deleteMode', [['quarantine7', 'Quarantine 7 days'], ['quarantine30', '30 days'], ['delete', 'Delete now']])),
    row('Restore point first', 'Windows checkpoint before a removal', sw('restorePoint')),
    row('Registry backup', 'Export every key to a .reg file before deleting it', sw('registryBackup')),
    row('Warn before dangerous items', 'Always on — POOF asks, it does not refuse', sw('confirmRisky'))
  ]);

  const path = el('div', 'pathbox', S.settings.quarantineDir || '%LOCALAPPDATA%\\POOF\\Quarantine');
  const openBtn = el('button', 'btn');
  openBtn.appendChild(icon('i-folder'));
  openBtn.appendChild(el('span', '', 'Open'));
  openBtn.onclick = () => api.tools.openPath(S.settings.quarantineDir);
  const pathWrap = el('div');
  pathWrap.style.display = 'flex';
  pathWrap.style.gap = '8px';
  pathWrap.style.alignItems = 'center';
  pathWrap.appendChild(path);
  pathWrap.appendChild(openBtn);

  section('Where things live', [row('Quarantine folder', 'Where removed files wait for you', pathWrap)]);

  main.appendChild(wrap);
}

async function saveSettings() {
  document.body.classList.toggle('no-anim', !S.settings.animations);
  if (api.settings) await api.settings.set(S.settings);
}

/* ---------------- review / run ---------------- */
async function openReview(apps) {
  if (!apps.length) return;
  openModal('Preparing removal', 'Scanning for leftovers…');
  $('#mBody').innerHTML = '';
  const log = el('div', 'plog');
  log.appendChild(el('div', 'l', 'scanning folders, registry, services, tasks, shortcuts…'));
  $('#mBody').appendChild(log);

  let plans = [];
  try {
    for (const app of apps) {
      const p = await api.plan.build(app, {});
      plans.push(p);
    }
  } catch (e) {
    $('#mBody').innerHTML = '';
    $('#mBody').appendChild(el('div', 'plog r', 'Could not build the plan: ' + e.message));
    return;
  }
  S.plan = plans[0];
  S.plans = plans;
  S.confirmRisky = false;
  renderReview(plans);
}

function renderReview(plans) {
  const plan = plans[0];
  const batch = plans.length > 1;
  $('#mTitle').textContent = batch ? 'Remove ' + plans.length + ' programs' : 'Remove ' + plan.app.name;
  $('#mSub').textContent = 'This is everything POOF will touch. Uncheck anything you want to keep.';
  const body = $('#mBody');
  body.innerHTML = '';

  const totalBytes = plans.reduce((a, p) => a + p.totals.bytes, 0);
  const totalKeys = plans.reduce((a, p) => a + p.totals.keys, 0);
  const totalPaths = plans.reduce((a, p) => a + p.totals.paths, 0);
  const risky = plans.reduce((a, p) => a + p.steps.reduce((b, s) => b + (s.items || []).filter((i) => i.risk === 'danger').length, 0), 0);

  const tot = el('div', 'tot');
  [['tot', fmtBytes(totalBytes), 'reclaimed'], ['tot', String(totalPaths), 'folders'], ['tot', String(totalKeys), 'keys'], ['tot', String(risky), 'dangerous']].forEach(([, v, l]) => {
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
        items = [{ path: 'Store package  ' + step.detail, selected: step.selected !== false, risk: 'ok', step }];
      }
      if (!items.length) return;
      const sec = el('div', 'sec');
      const h = el('h4');
      h.appendChild(el('span', '', step.label));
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
        if (it.selected === false && it.riskReason) txt.appendChild(el('span', 'why', it.riskReason));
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
  opt('restorePoint', 'Restore point first', S.settings.restorePoint);
  opt('quarantine', 'Quarantine, not delete', S.settings.deleteMode !== 'delete');
  opt('registryBackup', 'Registry backup .reg', S.settings.registryBackup);
  opt('dryRun', 'Dry run — change nothing', false);
  body.appendChild(opts);

  if (risky > 0) {
    const sec = el('div', 'sec');
    const h = el('h4');
    h.appendChild(el('span', '', 'Warning'));
    h.appendChild(el('span', '', risky + ' dangerous'));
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
    row.appendChild(el('div', 'txt', 'I know what this does. Remove it anyway.'));
    sec.appendChild(row);
    body.appendChild(sec);
  }

  const foot = $('#mFoot');
  foot.innerHTML = '';
  foot.appendChild(el('div', 'safe', 'Nothing is removed until you press the button'));
  const cancel = el('button', 'btn', 'Cancel');
  cancel.onclick = closeModal;
  const go = el('button', 'btn primary');
  go.id = 'mGo';
  go.appendChild(icon('i-trash'));
  go.appendChild(el('span', '', 'Remove ' + fmtBytes(totalBytes)));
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
  $('#mTitle').textContent = 'Removing…';
  $('#mSub').textContent = opts.dryRun ? 'Dry run — nothing is being changed.' : 'Closing the app, then releasing its files.';
  const body = $('#mBody');
  body.innerHTML = '';
  const prog = el('div', 'progress');
  const bar = el('i');
  prog.appendChild(bar);
  body.appendChild(prog);
  const log = el('div', 'plog');
  body.appendChild(log);

  const foot = $('#mFoot');
  foot.innerHTML = '';
  foot.appendChild(el('div', 'safe', 'You can stop at any point'));
  let userStopped = false;
  const stop = el('button', 'btn', 'Stop');
  stop.onclick = () => { userStopped = true; stop.disabled = true; stop.textContent = 'Stopping…'; api.plan.abort(); };
  foot.appendChild(stop);

  const off = api.on ? api.on('plan:event', (e) => {
    if (e.kind === 'phase') log.appendChild(line('', '— ' + String(e.phase).replace(/-/g, ' ')));
    else if (e.kind === 'step') {
      const s = e.entry;
      const bad = s.ok === false || ['failed', 'denied', 'locked', 'still-present'].includes(s.status);
      const good = s.ok === true || ['deleted', 'quarantined', 'removed'].includes(s.status);
      log.appendChild(line(bad ? 'r' : good ? 'g' : '', (s.status || s.kind) + '  ' + (s.path || s.key || s.name || s.message || '')));
    } else if (e.kind === 'process-stop') log.appendChild(line('y', 'closed ' + e.name + ' ' + (e.stopped ? '' : '(' + e.reason + ')')));
    log.scrollTop = log.scrollHeight;
  }) : () => {};

  const results = [];
  try {
    for (let i = 0; i < plans.length; i++) {
      bar.style.width = Math.round((i / plans.length) * 100) + '%';
      const r = await api.plan.execute(plans[i], Object.assign({}, opts));
      if (r && r.blocked === 'restore-point') {
        off();
        S.running = false;
        const rp = r.restorePoint || {};
        openModal('No restore point', 'POOF stops here, before anything is deleted, because the safety net could not be made.');
        const b = $('#mBody');
        b.appendChild(el('div', 'plog r', rp.error || 'Windows did not create a restore point.'));
        const info = el('div', 'item');
        info.appendChild(el('div', 'txt', 'System Protection: ' + (rp.protectionEnabled ? 'on' : 'off') + (rp.serviceState ? ' · service ' + rp.serviceState : '') + (rp.disabledByPolicy ? ' · blocked by policy' : '')));
        b.appendChild(info);
        const f = $('#mFoot');
        f.innerHTML = '';
        const stop = el('button', 'btn', 'Stop');
        stop.onclick = closeModal;
        f.appendChild(el('div', 'safe', 'Nothing has been removed'));
        f.appendChild(stop);
        if (rp.needsEnable) {
          const on = el('button', 'btn', 'Turn on System Protection');
          on.onclick = async () => {
            on.disabled = true;
            const res = await api.restore.enable();
            if (res && res.ok) { closeModal(); toast('System Protection is on — press Remove again'); }
            else { on.disabled = false; toast(res.error || 'Windows refused'); }
          };
          f.appendChild(on);
        }
        const anyway = el('button', 'btn danger', 'Remove without it');
        anyway.onclick = () => { closeModal(); runPlans(plans, optsEl, true); };
        f.appendChild(anyway);
        return;
      }
      if (r && r.blocked) {
        off();
        S.running = false;
        const stopped = userStopped || r.aborted === true;
        openModal(
          stopped ? 'Stopped' : (r.blocked === 'uninstaller' ? 'The uninstaller failed' : 'Paused: Vanguard is running'),
          r.blockedReason || r.reason || ''
        );
        const f = $('#mFoot');
        f.innerHTML = '';
        const ok = el('button', 'btn primary', 'I understand');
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
    log.appendChild(line('r', 'Failed: ' + e.message));
  }
  bar.style.width = '100%';
  off();
  S.running = false;
  renderResult(results, opts);
}

function line(cls, text) {
  const d = el('div', 'l' + (cls ? ' ' + cls : ''));
  const time = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  d.appendChild(el('span', 't', time));
  d.appendChild(el('span', '', text));
  return d;
}

function renderResult(results, opts) {
  $('#mTitle').textContent = opts.dryRun ? 'Dry run finished' : 'Finished';
  $('#mSub').textContent = opts.dryRun ? 'Nothing was changed. This is what would have happened.' : 'Every item checked, then reported.';
  const body = $('#mBody');
  body.innerHTML = '';

  const bytes = results.reduce((a, r) => a + (r.bytesFreed || 0), 0);
  const removed = results.reduce((a, r) => a + r.counts.deleted + r.counts.quarantined, 0);
  const pending = results.reduce((a, r) => a + r.counts.pending, 0);
  const left = results.reduce((a, r) => a + r.counts.failed + r.counts.refused, 0);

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
    nh.appendChild(el('span', '', 'Could not queue everything'));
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
  h.appendChild(el('span', '', 'Verification'));
  h.appendChild(el('span', '', 'checked after removal'));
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
  open.appendChild(el('span', '', 'Open report'));
  open.onclick = () => { const r = results[0] && results[0].report; if (r) api.tools.report(r.html); };
  const done = el('button', 'btn primary', 'Done');
  done.onclick = () => { closeModal(); loadApps(true); };
  foot.appendChild(el('div', 'safe', ''));
  foot.appendChild(open);
  foot.appendChild(done);
}

/* ---------------- modal ---------------- */
function openModal(title, sub) {
  $('#mTitle').textContent = title;
  $('#mSub').textContent = sub || '';
  $('#mBody').innerHTML = '';
  $('#mFoot').innerHTML = '';
  $('#scrim').classList.add('on');
}
function closeModal() {
  if (S.running) return;
  $('#scrim').classList.remove('on');
}

/* ---------------- boot ---------------- */
async function loadApps(force) {
  let res;
  try {
    res = await api.apps.scan({ includeStore: true });
  } catch (e) {
    S.apps = [];
    S.scanError = (e && e.message) || 'the scan failed';
    renderMain();
    renderDetail();
    toast('Could not read the program list: ' + S.scanError);
    return;
  }
  if (res && res.error && !(res.apps || []).length) {
    S.apps = [];
    S.scanError = res.error;
    renderMain();
    renderDetail();
    return;
  }
  S.scanError = '';
  S.apps = (res.apps || []).map((a, i) => Object.assign({}, a, { color: tile(i) }));
  S.checked.clear();
  if (!S.selected && S.apps.length) S.selected = S.apps[0];
  renderRail();
  renderMain();
  renderDetail();
}

function setAdmin(ok) {
  S.admin = ok;
  const p = $('#adminPill');
  p.className = 'admin' + (ok ? '' : ' limited');
  $('span', p).textContent = ok ? t('admin') : t('limited');
  p.onclick = async () => {
    if (ok) return;
    const r = await api.admin.relaunch();
    if (r && r.declined) toast('Windows did not grant administrator rights');
  };
}

async function boot() {
  if (api.settings) {
    const s = await api.settings.get();
    if (s) S.settings = Object.assign(S.settings, s);
  }
  document.body.classList.toggle('no-anim', !S.settings.animations);
  const info = api.info ? await api.info() : { version: '4.1.0' };
  const a = api.admin ? await api.admin.check(true) : { isAdmin: true };
  setAdmin(!!a.isAdmin);
  $('#search').oninput = (e) => { S.q = e.target.value; if (S.view.startsWith('library:')) renderMain(); };
  $('#mClose').onclick = closeModal;
  $('#scrim').onclick = (e) => { if (e.target.id === 'scrim') closeModal(); };
  renderRail();
  renderMain();
  renderDetail();
  await loadApps();
  if (window.__mock) {
    S.selected = S.apps[0];
    renderMain();
    renderDetail();
  }
}

boot();
