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
  tools: { startup: null, services: null, tasks: null, quarantine: null },
  sweep: {
    state: 'idle', items: [], sel: new Set(), result: null, refs: null, shown: { bytes: 0, items: 0 },
    progress: { pct: 0, phase: '', items: 0, bytes: 0, files: 0, current: '', elapsed: 0 }
  },
  update: { dot: 'none', state: null, checking: false, downloading: false, progress: { received: 0, total: 0 } }
};

const L = {
  en: {
    programs: 'Programs', tools: 'Tools', safety: 'Safety',
    all: 'All programs', apps: 'Your apps', windows: 'Windows', store: 'Store',
    leftovers: 'Leftovers', startup: 'Startup', services: 'Services', tasks: 'Scheduled tasks', sweep: 'Sweep',
    quarantine: 'Quarantine', reports: 'Reports', settings: 'Settings', pending: 'Pending reboot',
    search: 'Search installed programs', remove: 'Remove', review: 'Review removal',
    admin: 'Administrator', limited: 'Running without admin — click to restart'
  },
  ar: {
    programs: 'البرامج', tools: 'الأدوات', safety: 'الأمان',
    all: 'كل البرامج', apps: 'برامجك', windows: 'ويندوز', store: 'المتجر',
    leftovers: 'البقايا', startup: 'بدء التشغيل', services: 'الخدمات', tasks: 'المهام المجدولة', sweep: 'البواقي',
    quarantine: 'الحجر', reports: 'التقارير', settings: 'الإعدادات', pending: 'بانتظار إعادة التشغيل',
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
    { id: 'sweep', icon: 'i-broom', key: 'sweep' },
    { id: 'tool:startup', icon: 'i-bolt', key: 'startup' },
    { id: 'tool:services', icon: 'i-wrench', key: 'services' },
    { id: 'tool:tasks', icon: 'i-clock', key: 'tasks' },
    { id: 'tool:pending', icon: 'i-refresh', key: 'pending' },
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
  if (S.update.dot === 'green' || S.update.dot === 'red') st.appendChild(el('span', 'nd ' + S.update.dot));
  if (S.view === 'settings') st.classList.add('on');
  st.onclick = () => setView('settings');
  rail.appendChild(st);
  rail.appendChild(el('div', 'version', 'POOF ' + (S.version ? String(S.version).split('.').slice(0, 2).join('.') : '4.2') + ' · by VYRON'));
}

function countFor(id) {
  if (id.startsWith('library:')) {
    const cat = id.split(':')[1];
    if (cat === 'all') return S.apps.length;
    return S.apps.filter((a) => a.category === cat).length;
  }
  if (id === 'quarantine' && S.tools.quarantine) return S.tools.quarantine.length;
  if (id === 'tool:pending' && S.tools.pending) return S.tools.pending.length || null;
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

function renderMain() {
  const main = $('#main');
  main.innerHTML = '';
  if (S.view.startsWith('library:')) return renderLibrary(main);
  if (S.view.startsWith('tool:')) return renderTool(main, S.view.split(':')[1]);
  if (S.view === 'quarantine') return renderQuarantine(main);
  if (S.view === 'reports') return renderReports(main);
  if (S.view === 'sweep') return renderSweep(main);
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
  if (S.view === 'sweep') return renderSweepSide(d);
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

/* ---------------- pending reboot ---------------- */
function renderPending(main) {
  const items = S.tools.pending || [];
  const actions = [];

  const refresh = el('button', 'btn');
  refresh.appendChild(icon('i-refresh'));
  refresh.appendChild(el('span', '', 'Refresh'));
  refresh.onclick = () => loadTool('tool:pending');
  actions.push(refresh);

  const own = items.filter((i) => i.own);

  main.appendChild(head(
    'Pending reboot',
    items.length
      ? items.length + (items.length === 1 ? ' entry Windows will act on' : ' entries Windows will act on') + ' at the next restart. '
        + (own.length ? own.length + ' of them were queued by POOF.' : 'None of them were queued by POOF, so POOF leaves them alone by default.')
      : 'Windows holds these until the next restart. Nothing here is guesswork: this is the real queue.',
    actions
  ));

  const rows = el('div', 'tool-rows');
  if (S.tools.pendingError) {
    rows.appendChild(el('div', 'empty', S.tools.pendingError));
    main.appendChild(rows);
    return;
  }
  if (!items.length) {
    rows.appendChild(el('div', 'empty', 'Nothing is waiting for a restart. When POOF has to leave a file for Windows to delete, it shows up here.'));
    main.appendChild(rows);
    return;
  }

  items.forEach((it) => {
    const r = el('div', 'trow');
    const txt = el('div', 'txt');
    txt.appendChild(el('b', '', it.path));
    txt.appendChild(el('small', '', it.source === 'run-once'
      ? 'POOF runs this once, at the next sign-in'
      : it.own ? 'queued by POOF' : 'queued by another program, not by POOF'));
    r.appendChild(txt);
    r.appendChild(el('div', 'state ' + (it.own ? 'warn' : 'off'), it.operation || 'queued'));
    rows.appendChild(r);
  });
  main.appendChild(rows);

  // The two clears, kept apart and named for what they do. POOF's own entries are the
  // default; the machine-wide queue is a separate decision, because other software uses it.
  const foot = el('div', 'trow');
  const txt = el('div', 'txt');
  txt.appendChild(el('b', '', 'Clearing the queue does not delete anything'));
  txt.appendChild(el('small', '', 'Files stay where they are; a queued replacement never happens.'));
  foot.appendChild(txt);
  if (own.length) {
    const clearOwn = el('button', 'btn');
    clearOwn.appendChild(icon('i-trash'));
    clearOwn.appendChild(el('span', '', "Clear POOF's entries"));
    clearOwn.onclick = () => confirmClearPending(own, 'own');
    foot.appendChild(clearOwn);
  }
  const clearAll = el('button', 'btn danger');
  clearAll.appendChild(icon('i-trash'));
  clearAll.appendChild(el('span', '', 'Clear the whole queue'));
  clearAll.onclick = () => confirmClearPending(items, 'all');
  foot.appendChild(clearAll);
  main.appendChild(foot);
}

function confirmClearPending(items, scope) {
  const all = scope === 'all';
  openModal(
    all ? 'Clear the whole queue?' : 'Clear the entries POOF queued?',
    all
      ? 'This empties the machine-wide queue. Entries other software put there go too, including replacements it was going to make at the next restart. Nothing on disk is deleted by clearing the queue.'
      : 'Only the entries POOF queued are removed. Entries other software put there stay. Nothing on disk is deleted by clearing the queue.'
  );
  const body = $('#mBody');
  const list = el('div', 'verify');
  items.forEach((it) => {
    const row = el('div', 'item');
    row.appendChild(el('span', 'state ' + (it.own ? 'warn' : 'off'), it.operation || 'queued'));
    row.appendChild(el('div', 'txt', it.path));
    list.appendChild(row);
  });
  body.appendChild(list);
  body.appendChild(el('div', 'note', all
    ? 'A file waiting to be deleted stays where it is. A replacement that was queued never happens.'
    : 'A file waiting to be deleted stays where it is. Nothing else in the queue is touched.'));

  const f = $('#mFoot');
  f.innerHTML = '';
  const cancel = el('button', 'btn', 'Leave it');
  cancel.onclick = closeModal;
  const go = el('button', 'btn danger', all ? 'Clear everything' : 'Clear POOF\'s entries');
  go.onclick = async () => {
    go.disabled = true;
    go.textContent = 'Clearing…';
    const r = await api.tools.pendingClear({ scope: all ? 'all' : 'own' });
    if (!r || !r.ok) {
      go.disabled = false;
      go.textContent = all ? 'Clear everything' : 'Clear POOF\'s entries';
      toast((r && r.error) || 'Could not clear the queue');
      return;
    }
    toast('Cleared ' + (r.removed || 0) + (r.removed === 1 ? ' entry' : ' entries'));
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
  if (kind === 'startup' && !S.tools.startup) { S.tools.startup = await api.tools.startup(); renderMain(); }
  if (kind === 'services' && !S.tools.services) { S.tools.services = await api.tools.services(); renderMain(); }
  if (kind === 'tasks' && !S.tools.tasks) { S.tools.tasks = await api.tools.tasks(); renderMain(); }
  if (kind === 'pending') {
    const r = await api.tools.pending();
    S.tools.pending = (r && r.items) || [];
    S.tools.pendingError = (r && r.error) || '';
    renderMain();
    renderRail();
  }
  if (id === 'quarantine') { S.tools.quarantine = await api.quarantine.list(); renderMain(); renderRail(); }
}

function renderTool(main, kind) {
  if (kind === 'pending') return renderPending(main);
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
/* ---------------- update ---------------- */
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
        renderRail();
        if (S.view === 'settings') renderMain();
      }
      if (e.type === 'progress') {
        S.update.progress = { received: e.received || 0, total: e.total || 0 };
        paintDownload();
      }
      if (e.type === 'downloaded') {
        if (e.result && !e.result.ok) { toast(e.result.error || 'the download failed'); closeDownload(); }
      }
    });
  }
  try {
    const st = await api.update.state();
    S.update.dot = st.dot || 'none';
    S.update.state = st.state || null;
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
    toast('The check failed: ' + ((e && e.message) || e));
    if (S.view === 'settings') renderMain();
  }
}

function downloadWindow() {
  const w = el('div', 'dl-win');
  w.id = 'dlWin';
  const h = el('header');
  const img = el('img');
  img.src = 'icon.png';
  h.appendChild(img);
  const box = el('div');
  box.appendChild(el('b', '', 'Updating POOF'));
  box.appendChild(el('span', '', (S.version || '') + ' → ' + ((S.update.state && S.update.state.latestVersion) || '')));
  h.appendChild(box);
  w.appendChild(h);
  const bd = el('div', 'bd');
  bd.appendChild(el('div', 'line', 'Downloading the new version. POOF closes and comes back on its own.'));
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
  const cancel = el('button', 'btn', 'Cancel');
  cancel.onclick = async () => { if (api && api.update) await api.update.cancel(); closeDownload(); };
  const go = el('button', 'btn primary', 'Install and restart');
  go.disabled = true;
  go.onclick = async () => {
    go.disabled = true;
    const r = await api.update.install();
    if (!r || !r.ok) { toast((r && r.error) || 'the installer did not start'); go.disabled = false; }
  };
  ft.appendChild(cancel);
  ft.appendChild(go);
  w.appendChild(ft);
  document.body.appendChild(w);
  S.update.refs = { fill, left, right, go };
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

async function updateInstall() {
  if (!api || !api.update) return;
  S.update.progress = { received: 0, total: 0 };
  downloadWindow();
  try {
    const r = await api.update.download();
    if (!r || !r.ok) {
      closeDownload();
      toast((r && r.error) || 'the download failed');
      return;
    }
    if (S.update.refs) S.update.refs.go.disabled = false;
    paintDownload();
  } catch (e) {
    closeDownload();
    toast('The download failed: ' + ((e && e.message) || e));
  }
}

/* ---------------- sweep ---------------- */
const SWEEP_KINDS = [
  { kind: 'cache', icon: 'i-broom', label: 'Caches' },
  { kind: 'installer', icon: 'i-disk', label: 'Old installers' },
  { kind: 'empty-folder', icon: 'i-folder', label: 'Empty folders' },
  { kind: 'orphan', icon: 'i-trash', label: 'Orphaned files' },
  { kind: 'registry', icon: 'i-shield', label: 'Dead registry' },
  { kind: 'unused-app', icon: 'i-clock', label: 'Unused apps' },
  { kind: 'startup', icon: 'i-bolt', label: 'Dead startup entries' }
];
const SWEEP_PHASE_PCT = { caches: 14, installers: 28, empty: 46, orphans: 62, registry: 78, unused: 92, finished: 100 };
const RING_C = 364.42;

function sweepSelected() {
  const st = S.sweep;
  return (st.items || []).filter((i) => st.sel.has(i.id));
}
function sumBytes(list) { return list.reduce((a, i) => a + (i.bytes || 0), 0); }

function ringBox() {
  const w = el('div', 'ring');
  w.innerHTML = '<svg width="140" height="140" viewBox="0 0 140 140"><defs><linearGradient id="sweepGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffc4ad"/><stop offset="1" stop-color="#f0967f"/></linearGradient></defs><circle class="track" cx="70" cy="70" r="58" fill="none" stroke-width="9"/><circle class="bar" cx="70" cy="70" r="58" fill="none" stroke-width="9" stroke-dasharray="' + RING_C + '" stroke-dashoffset="' + RING_C + '"/></svg>';
  const mid = el('div', 'mid');
  const big = el('b', '', '0%');
  const small = el('span', '', 'scanned');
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
  const title = el('h2', '', st.state === 'scanning' ? 'Sweeping this PC' : st.state === 'done' ? 'Sweep finished' : 'Sweep this PC');
  const sub = el('p', '', st.state === 'scanning'
    ? 'Reading the whole machine, one place at a time. Everything found is listed as it appears.'
    : st.state === 'done'
      ? 'Nothing has been removed. Tick what you want gone, then press the button.'
      : 'Looks through caches, old installers, empty folders, orphaned files, dead registry entries and apps you stopped using.');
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
    live.appendChild(el('span', '', (st.state === 'stopped' ? 'Stopped after ' : 'Finished in ') + Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0') + ' · ' + (st.progress.files || 0).toLocaleString() + ' files read'));
    txt.appendChild(title);
    txt.appendChild(sub);
    txt.appendChild(live);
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
    stop.appendChild(el('span', '', 'Stop'));
    stop.onclick = stopSweep;
    act.appendChild(stop);
  } else {
    const go = el('button', 'btn primary');
    go.appendChild(icon('i-broom'));
    go.appendChild(el('span', '', st.state === 'done' ? 'Sweep again' : 'Start the sweep'));
    go.onclick = startSweep;
    act.appendChild(go);
  }
  hero.appendChild(act);
  wrap.appendChild(hero);

  const tiles = el('div', 'tiles');
  const tileRefs = {};
  const byKind = (st.result && st.result.totals && st.result.totals.byKind) || {};
  const maxKind = Math.max(1, ...Object.values(byKind).map((k) => k.bytes || 0));
  for (const k of SWEEP_KINDS.slice(0, 6)) {
    const t = el('div', 'tile');
    const top = el('div', 'top');
    top.appendChild(icon(k.icon));
    top.appendChild(el('b', '', k.label));
    const found = byKind[k.kind] || { items: 0, bytes: 0, files: 0 };
    const em = el('em', '', found.bytes ? fmtBytes(found.bytes) : '');
    top.appendChild(em);
    t.appendChild(top);
    const line = el('div', 'sub', found.items ? found.items.toLocaleString() + ' found' : 'nothing found yet');
    t.appendChild(line);
    const bar = el('div', 'bar');
    const fill = el('i');
    fill.style.width = Math.round(((found.bytes || 0) / maxKind) * 100) + '%';
    bar.appendChild(fill);
    t.appendChild(bar);
    tileRefs[k.kind] = { em, line, fill };
    tiles.appendChild(t);
  }
  wrap.appendChild(tiles);

  const headRow = el('div', 'sw-sect');
  headRow.appendChild(el('span', '', st.state === 'done' ? 'Everything found' : 'Found so far'));
  headRow.appendChild(el('span', '', (st.items.length ? st.items.length.toLocaleString() + ' items' : '')));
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
    list.appendChild(el('div', 'empty', st.state === 'scanning'
      ? 'Reading the machine. The first results appear here.'
      : 'Nothing yet. Press Start the sweep.'));
    return;
  }
  const rows = st.items;
  const total = rows.length * SWEEP_ROW_H;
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
  const start = Math.max(0, Math.floor(top / SWEEP_ROW_H) - 3);
  const end = Math.min(rows.length, Math.ceil((top + height) / SWEEP_ROW_H) + 3);
  spacer.innerHTML = '';
  for (let i = start; i < end; i++) {
    const it = rows[i];
    const row = sweepRow(it);
    row.style.position = 'absolute';
    row.style.left = '0';
    row.style.right = '0';
    row.style.top = (i * SWEEP_ROW_H) + 'px';
    row.style.height = (SWEEP_ROW_H - 2) + 'px';
    if (i === 0 || rows[i - 1].kind !== it.kind) {
      const label = (SWEEP_KINDS.find((k) => k.kind === it.kind) || {}).label || it.kind;
      const tag = el('span', 'sw-kind', label);
      row.insertBefore(tag, row.firstChild);
    }
    spacer.appendChild(row);
  }
}

function sweepRow(it) {
  const st = S.sweep;
  const row = el('div', 'sw-row');
  const box = el('div', 'box' + (st.sel.has(it.id) ? ' on' : '') + (it.risk === 'danger' ? ' danger' : ''));
  box.onclick = () => {
    if (st.sel.has(it.id)) st.sel.delete(it.id); else st.sel.add(it.id);
    box.classList.toggle('on', st.sel.has(it.id));
    paintSweep();
  };
  row.appendChild(box);
  const t = el('div', 't', it.name || it.path || it.key || '');
  // The reason he needs to weigh is on the row itself, on the same line as the evidence,
  // so a row never grows and the list stays one height.
  t.appendChild(el('small', '', (it.reason || '') + (it.risk !== 'ok' && it.riskReason ? ' · ' + it.riskReason : '')));
  row.appendChild(t);
  if (it.action === 'uninstall') {
    const open = el('button', 'btn');
    open.style.padding = '4px 9px';
    open.appendChild(el('span', '', 'Open'));
    open.onclick = () => {
      const app = S.apps.find((a) => a.name === it.name) || null;
      if (app) { S.selected = app; S.view = 'library:all'; setView('library:all'); }
      else toast('Open it from the library list');
    };
    row.appendChild(open);
  }
  row.appendChild(el('div', 'v', it.bytes ? fmtBytes(it.bytes) : '—'));
  return row;
}

function renderSweepSide(d) {
  const st = S.sweep;
  const sel = sweepSelected();
  const card = el('div', 'sw-total');
  card.appendChild(el('div', 'k', 'Found'));
  const found = el('div', 'v', fmtBytes(st.progress.bytes || sumBytes(st.items)));
  card.appendChild(found);
  card.appendChild(el('div', 'u', (st.items.length || 0).toLocaleString() + ' items · ' + (sel.length ? sel.length.toLocaleString() + ' ticked' : 'nothing ticked')));
  d.appendChild(card);

  const list = el('div');
  const kinds = {};
  for (const it of st.items) kinds[it.kind] = (kinds[it.kind] || 0) + (it.bytes || 0);
  for (const k of SWEEP_KINDS) {
    if (!kinds[k.kind]) continue;
    const row = el('div', 'kv');
    row.appendChild(el('span', '', k.label));
    row.appendChild(el('b', '', fmtBytes(kinds[k.kind])));
    list.appendChild(row);
  }
  d.appendChild(list);

  const clean = el('button', 'btn primary');
  clean.style.width = '100%';
  clean.appendChild(icon('i-trash'));
  clean.appendChild(el('span', '', 'Clean ' + (sel.length ? fmtBytes(sumBytes(sel)) : '0 B')));
  clean.disabled = !sel.length || st.state === 'scanning';
  clean.onclick = cleanSweep;
  d.appendChild(clean);

  if (st.state === 'scanning') {
    const stop = el('button', 'btn');
    stop.style.width = '100%';
    stop.appendChild(el('span', '', 'Stop the sweep'));
    stop.onclick = stopSweep;
    d.appendChild(stop);
  }
  d.appendChild(el('div', 'safe', S.settings.deleteMode === 'delete'
    ? 'Permanent: these files are deleted, not quarantined'
    : 'Moves to Quarantine for ' + (S.settings.deleteMode === 'quarantine30' ? '30' : '7') + ' days'));

  const counters = el('div');
  counters.style.cssText = 'margin-top:auto;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.06);border-radius:13px;padding:12px 13px';
  counters.appendChild(el('div', 'k', st.state === 'scanning' ? 'Live' : 'This sweep'));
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
  kv('Files read', (st.progress.files || 0).toLocaleString());
  kv('Items found', (st.progress.items || 0).toLocaleString());
  kv('Elapsed', Math.floor((st.progress.elapsed || 0) / 1000) + 's');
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
    refs.ring.small.textContent = 'found';
  } else {
    refs.ring.big.textContent = Math.round(pct) + '%';
    refs.ring.small.textContent = st.state === 'scanning' ? 'scanned' : 'ready';
  }
  refs.pulseBar.style.width = pct + '%';
  if (st.progress.current) refs.pathEl.textContent = st.progress.current;
  const byKind = (st.result && st.result.totals && st.result.totals.byKind) || {};
  for (const k of SWEEP_KINDS) {
    const r = refs.tileRefs[k.kind];
    if (!r) continue;
    const f = byKind[k.kind];
    if (!f) continue;
    r.em.textContent = f.bytes ? fmtBytes(f.bytes) : '';
    r.line.textContent = f.items.toLocaleString() + ' found';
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
    if (S.view === 'sweep') paintSweep();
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
    if (res && res.errors && res.errors.length) toast(res.errors[0]);
  } catch (e) {
    st.state = 'idle';
    toast('The sweep failed: ' + ((e && e.message) || e));
  }
  off();
  if (frame) cancelAnimationFrame(frame);
  queued = [];
  if (S.view === 'sweep') { renderMain(); renderDetail(); }
}

async function stopSweep() {
  if (api && api.sweep) await api.sweep.cancel();
}

async function cleanSweep() {
  const st = S.sweep;
  const ticked = sweepSelected();
  if (!ticked.length) return toast('Nothing is ticked');
  // Unused apps are a full uninstall, not a folder delete: they are not cleaned from here.
  const appItems = ticked.filter((i) => i.action === 'uninstall');
  const items = ticked.filter((i) => i.action !== 'uninstall');
  if (appItems.length) {
    toast(appItems.length + ' unused app(s) are removed from the library, not here');
  }
  if (!items.length) return;
  const danger = items.filter((i) => i.risk === 'danger');
  let confirmedDanger = false;
  if (danger.length) {
    const ok = await askDanger(danger);
    if (!ok) return;
    confirmedDanger = true;
  }
  openModal('Cleaning…', items.length + ' items, ' + fmtBytes(sumBytes(items)));
  const body = $('#mBody');
  const log = el('div', 'plog');
  body.appendChild(log);
  const off = api.on ? api.on('plan:event', (e) => {
    if (e.kind === 'phase') log.appendChild(line('', '— ' + String(e.phase).replace(/-/g, ' ')));
    else if (e.kind === 'step') {
      const s = e.entry;
      const bad = s.ok === false || ['failed', 'denied', 'locked', 'still-present'].includes(s.status);
      const good = s.ok === true || ['deleted', 'quarantined', 'removed'].includes(s.status);
      log.appendChild(line(bad ? 'r' : good ? 'g' : '', (s.status || s.kind) + '  ' + (s.path || s.key || s.name || s.message || '')));
    }
    log.scrollTop = log.scrollHeight;
  }) : () => {};
  try {
    const r = await api.sweep.clean(items, {
      restorePoint: S.settings.restorePoint,
      quarantine: S.settings.deleteMode !== 'delete',
      confirmedDanger
    }, S.apps);
    off();

    // A blocked run is not a cleaned run. Say the real cause and keep every item.
    if (r && r.blocked) {
      closeModal();
      if (r.blocked === 'restore-point') {
        const rp = r.restorePoint || {};
        openModal('Nothing was removed', 'POOF stops before deleting when it cannot make the restore point.');
        const b = $('#mBody');
        b.appendChild(el('div', 'plog r', rp.error || r.reason || 'Windows did not create a restore point.'));
        const f = $('#mFoot');
        f.innerHTML = '';
        const stop = el('button', 'btn', 'Close');
        stop.onclick = closeModal;
        f.appendChild(el('div', 'safe', 'The list is untouched'));
        f.appendChild(stop);
        if (rp.needsEnable) {
          const on = el('button', 'btn', 'Turn on System Protection');
          on.onclick = async () => {
            on.disabled = true;
            const res = await api.restore.enable();
            if (res && res.ok) { closeModal(); toast('System Protection is on — press Clean again'); }
            else { on.disabled = false; toast((res && res.error) || 'Windows refused'); }
          };
          f.appendChild(on);
        }
        return;
      }
      openModal('Nothing was removed', r.reason || 'POOF stopped before touching anything.');
      const b = $('#mBody');
      const f = $('#mFoot');
      f.innerHTML = '';
      const ok = el('button', 'btn primary', 'I understand');
      ok.onclick = closeModal;
      f.appendChild(el('div', 'safe', 'The list is untouched'));
      f.appendChild(ok);
      return;
    }

    // Only what the executor says it removed leaves the list.
    const gone = new Set();
    for (const step of ((r && r.steps) || [])) {
      if (!step) continue;
      if (['deleted', 'quarantined', 'pending-reboot'].indexOf(step.status) === -1) continue;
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
    const removed = (counts.deleted || 0) + (counts.quarantined || 0) + (counts.pending || 0);
    openModal(removed ? 'Cleaned' : 'Nothing was removed', removed + ' items removed' + (counts.failed ? ' · ' + counts.failed + ' left behind' : ''));
    const b = $('#mBody');
    b.appendChild(el('div', 'plog', (r && r.bytesFreed ? fmtBytes(r.bytesFreed) + ' freed' : 'Nothing could be measured')));
    if (r && r.skippedUninstall) b.appendChild(el('div', 'plog', r.skippedUninstall + ' unused app(s) were left for the library'));
    const f = $('#mFoot');
    f.innerHTML = '';
    const ok = el('button', 'btn primary', 'Done');
    ok.onclick = () => { closeModal(); renderMain(); renderDetail(); };
    f.appendChild(el('div', 'safe', ''));
    f.appendChild(ok);
  } catch (e) {
    off();
    closeModal();
    toast('Cleaning failed: ' + ((e && e.message) || e));
  }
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
    openModal('This one is dangerous', items.length + ' items are marked dangerous. Every one of them is listed here.');
    const b = $('#mBody');
    const list = el('div', 'plog r');
    // All of them, not the first twelve: agreeing to a list you cannot see is not agreeing.
    items.forEach((i) => list.appendChild(line('r', (i.path || i.key || i.name) + ' — ' + (i.riskReason || ''))));
    b.appendChild(list);
    const f = $('#mFoot');
    f.innerHTML = '';
    const cancel = el('button', 'btn', 'Cancel');
    cancel.onclick = () => finish(false);
    const go = el('button', 'btn danger', 'I know what this does');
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

  // Updates: the dot, the row, the small window.
  const upd = S.update.state || {};
  const dot = S.update.dot || 'none';
  const hasUpdate = dot === 'green' || dot === 'red';
  const updTitle = el('h3', '', 'Updates');
  if (hasUpdate) updTitle.appendChild(el('span', 'upd-dot ' + dot));
  wrap.appendChild(updTitle);
  const updCard = el('div', 'set-card' + (hasUpdate ? ' upd-row' : ''));
  const checkBtn = el('button', 'btn');
  checkBtn.appendChild(icon('i-refresh'));
  checkBtn.appendChild(el('span', '', S.update.checking ? 'Checking…' : 'Check for updates'));
  checkBtn.disabled = !!S.update.checking;
  checkBtn.onclick = checkUpdates;
  if (hasUpdate) {
    const install = el('button', 'btn primary');
    install.appendChild(icon('i-download'));
    install.appendChild(el('span', '', 'Install and restart'));
    install.onclick = updateInstall;
    updCard.appendChild(row('POOF ' + (upd.latestVersion || '') + ' is available', 'you have ' + (S.version || '') + (upd.assetSize ? ' · ' + fmtBytes(upd.assetSize) : ''), install));
  } else {
    updCard.appendChild(row('You are on the latest version', upd.lastCheckedAt ? 'last checked ' + new Date(upd.lastCheckedAt).toLocaleTimeString() : 'not checked yet', checkBtn));
  }
  const updLine = el('div', 'upd-line');
  updLine.appendChild(icon(hasUpdate ? 'i-download' : 'i-check'));
  updLine.appendChild(el('span', '', hasUpdate
    ? (dot === 'red' ? 'This has been waiting more than a week.' : 'POOF checks once when it opens, and only when you ask.')
    : 'POOF is offline. It reaches the network to check, and to download, and nothing else.'));
  updCard.appendChild(updLine);
  wrap.appendChild(updCard);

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

  const manage = el('button', 'btn');
  manage.appendChild(icon('i-shield'));
  manage.appendChild(el('span', '', 'Manage'));
  manage.onclick = openRestorePoints;
  section('Restore points', [
    row('Points POOF made', 'Only the ones POOF created, never yours', manage)
  ]);

  main.appendChild(wrap);
}

/* The points POOF made, listed from Windows, deleted one at a time. */
async function openRestorePoints() {
  openModal('Restore points POOF made', 'Deleting one only frees space. Windows keeps making its own.');
  const body = $('#mBody');
  body.appendChild(el('div', 'plog', 'reading the list from Windows…'));
  const r = await api.restore.points();
  body.innerHTML = '';
  const list = el('div', 'verify');

  if (!r || !r.points || !r.points.length) {
    body.appendChild(el('div', 'empty', (r && r.error) || 'POOF has not made any restore points yet.'));
  } else {
    r.points.forEach((pt) => {
      const row = el('div', 'trow');
      const txt = el('div', 'txt');
      txt.appendChild(el('b', '', pt.description || 'POOF'));
      txt.appendChild(el('small', '', 'made ' + String(pt.created || '').slice(0, 19).replace('T', ' ')));
      row.appendChild(txt);
      const del = el('button', 'btn small', 'Delete');
      del.onclick = async () => {
        del.disabled = true;
        del.textContent = 'Deleting…';
        const out = await api.restore.remove(pt.sequence);
        if (out && out.ok) { toast('Deleted'); row.remove(); }
        else { del.disabled = false; del.textContent = 'Delete'; toast((out && out.error) || 'Could not delete it'); }
      };
      row.appendChild(del);
      list.appendChild(row);
    });
    body.appendChild(list);
  }

  const f = $('#mFoot');
  f.innerHTML = '';
  if (r && r.points && r.points.length > 1) {
    const all = el('button', 'btn danger', 'Delete all');
    all.onclick = async () => {
      all.disabled = true;
      all.textContent = 'Deleting…';
      const out = await api.restore.removeAll();
      toast((out && out.deleted ? 'Deleted ' + out.deleted : 'Nothing deleted') + (out && out.error ? ' · ' + out.error : ''));
      closeModal();
    };
    f.appendChild(el('div', 'safe', ''));
    f.appendChild(all);
  } else {
    f.appendChild(el('div', 'safe', ''));
  }
  const done = el('button', 'btn primary', 'Done');
  done.onclick = closeModal;
  f.appendChild(done);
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
      const p = await api.plan.build(app, {}, S.apps);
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
        if (it.riskReason && it.risk !== 'ok') txt.appendChild(el('span', 'why', it.riskReason));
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
      const r = await api.plan.execute(plans[i], Object.assign({}, opts), S.apps);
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
          stopped ? 'Stopped'
            : r.blocked === 'uninstaller' ? 'The uninstaller failed'
            : r.blocked === 'signature' ? 'Stopped: that uninstaller cannot be trusted'
            : 'Paused: Vanguard is running',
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
  const csv = el('button', 'btn');
  csv.appendChild(icon('i-download'));
  csv.appendChild(el('span', '', 'Export CSV'));
  csv.onclick = async () => {
    const r = results[0];
    if (!r) return;
    const out = await api.tools.exportCsv(r, S.lastPlan || null);
    if (out && out.ok) toast('Saved to ' + out.path);
    else toast((out && out.error) || 'Could not export');
  };
  const done = el('button', 'btn primary', 'Done');
  done.onclick = () => { closeModal(); loadApps(true); };
  foot.appendChild(el('div', 'safe', ''));
  foot.appendChild(csv);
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
  initUpdate();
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
