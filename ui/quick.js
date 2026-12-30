'use strict';
/**
 * The small delete window.
 *
 * One job: show what is about to go, take one answer, and say what happened. It never opens the
 * main window and never reads the program list, so a right-click in Explorer costs one small
 * window and a force delete - nothing else runs.
 */
(function () {
  const AR = {
    'Delete forever': 'امسح نهائي',
    'Cancel': 'إلغاء',
    'Delete this?': 'تمسح ده؟',
    'Delete these?': 'تمسح دول؟',
    'This removes it from the disk. There is no Recycle Bin and nothing is left behind.':
      'ده بيمسحه من الهارد نهائي. مفيش سلة محذوفات ومش بيسيب أي حاجة وراه.',
    'Deleting…': 'بيتمسح…',
    'Deleted': 'اتمسح',
    'Gone. {size} back on the disk.': 'خلص. اتحرر {size} على الهارد.',
    'Gone.': 'خلص.',
    'Deleted, but {n} could not go': 'اتمسح، بس {n} مش قادرين يروحوا',
    'Nothing was deleted': 'مفيش حاجة اتمسحت',
    'Windows kept {n} back. Restart as administrator and try again.':
      'ويندوز مسك {n}. شغّله كمسؤول وجرب تاني.',
    'Restart as administrator': 'أعد التشغيل كمسؤول',
    'Running without administrator rights: a file Windows protects may not go.':
      'شغال بدون صلاحيات المسؤول: ممكن ملف محمي في ويندوز ميروحش.',
    'POOF will not remove this: {reason}': 'POOF مش هيمسح ده: {reason}',
    'It is not there any more': 'مش موجود خلاص',
    'Its size could not be read': 'حجمه مش مقروء',
    'Close': 'اقفل',
    '{n} items': '{n} عناصر',
    'It is already gone.': 'مش موجود خلاص.',
    'The delete did not start': 'المسح مبدأش'
  };

  const $ = (s) => document.querySelector(s);
  let lang = 'en';
  let items = [];
  let admin = true;

  function t(s, vars) {
    let out = (lang === 'ar' && AR[s]) ? AR[s] : s;
    if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
    return out;
  }

  function fmt(n) {
    const v = Number(n) || 0;
    if (!v) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let x = v;
    while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; }
    return (i === 0 ? x : x.toFixed(x < 10 ? 1 : 0)) + ' ' + u[i];
  }

  function warnIcon() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', 'M12 3 2.5 20h19zM12 9v5M12 17.2v.1');
    svg.appendChild(p);
    return svg;
  }

  function initials(name) {
    const base = String(name || '?').replace(/\.[^.]+$/, '').trim();
    return (base[0] || '?').toUpperCase();
  }

  function paint() {
    const main = $('#main');
    main.innerHTML = '';
    const head = document.createElement('div');
    head.className = 'head';
    const h1 = document.createElement('h1');
    h1.textContent = items.length > 1 ? t('Delete these?') : t('Delete this?');
    const p = document.createElement('p');
    p.textContent = t('This removes it from the disk. There is no Recycle Bin and nothing is left behind.');
    head.appendChild(h1);
    head.appendChild(p);
    main.appendChild(head);

    const box = document.createElement('div');
    box.className = 'items';
    items.forEach((it) => {
      const row = document.createElement('div');
      row.className = 'item';
      const ico = document.createElement('div');
      ico.className = 'ico';
      if (it.icon) {
        const img = document.createElement('img');
        img.src = it.icon;
        img.alt = '';
        ico.appendChild(img);
      } else {
        ico.textContent = it.dir ? t('Folder') : initials(it.name);
      }
      const txt = document.createElement('div');
      txt.className = 'txt';
      const b = document.createElement('b');
      b.textContent = it.name;
      const small = document.createElement('small');
      small.textContent = it.path;
      txt.appendChild(b);
      txt.appendChild(small);
      const size = document.createElement('div');
      size.className = 'size';
      size.textContent = !it.exists
        ? t('It is not there any more')
        : (it.lookedRefused ? t('Its size could not be read') : fmt(it.bytes) + (it.truncated ? '+' : ''));
      row.appendChild(ico);
      row.appendChild(txt);
      row.appendChild(size);
      box.appendChild(row);
    });
    main.appendChild(box);

    if (!admin) {
      const note = document.createElement('div');
      note.className = 'note soft';
      note.appendChild(warnIcon());
      const span = document.createElement('span');
      span.textContent = t('Running without administrator rights: a file Windows protects may not go.');
      note.appendChild(span);
      const btn = document.createElement('button');
      btn.className = 'btn';
      btn.style.marginLeft = 'auto';
      btn.textContent = t('Restart as administrator');
      btn.onclick = async () => { btn.disabled = true; await window.quick.elevate(); };
      note.appendChild(btn);
      main.appendChild(note);
    }

    $('#go').textContent = t('Delete forever');
    $('#cancel').textContent = t('Cancel');
    $('#go').disabled = !items.length;
  }

  function paintResult(res) {
    const main = $('#main');
    main.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'done';
    const h1 = document.createElement('h1');
    const p = document.createElement('p');
    const gone = (res.items || []).filter((i) => i.status === 'deleted');
    const kept = (res.items || []).filter((i) => i.status !== 'deleted' && i.status !== 'missing');
    if (!kept.length) {
      h1.textContent = t('Deleted');
      // A size that could not be read is not a dash: the file is gone, and that is what it says.
      p.textContent = res.bytesFreed > 0
        ? t('Gone. {size} back on the disk.', { size: fmt(res.bytesFreed) })
        : t('Gone.');
    } else {
      h1.textContent = t('Deleted, but {n} could not go', { n: kept.length });
      kept.forEach((k) => {
        const line = document.createElement('div');
        line.textContent = k.name + ' — ' + (k.status === 'refused' ? t('POOF will not remove this: {reason}', { reason: k.reason }) : (k.reason || k.status));
        p.appendChild(line);
      });
    }
    box.appendChild(h1);
    box.appendChild(p);
    main.appendChild(box);
    $('#go').hidden = true;
    $('#cancel').textContent = t('Close');
    $('#cancel').onclick = () => window.quick.close();
    if (!kept.length) setTimeout(() => window.quick.close(), 1500);
  }

  async function load() {
    const r = await window.quick.targets();
    items = (r && r.items) || [];
    admin = !!(r && r.admin);
    lang = (r && r.lang) === 'ar' ? 'ar' : 'en';
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    paint();
  }

  $('#close').onclick = () => window.quick.close();
  $('#cancel').onclick = () => window.quick.close();
  $('#go').onclick = async () => {
    $('#go').disabled = true;
    $('#cancel').disabled = true;
    $('#go').textContent = t('Deleting…');
    try {
      const res = await window.quick.remove();
      if (res && res.blocked) {
        paintResult({ items: [{ status: 'failed', name: '', reason: res.reason || '' }], bytesFreed: 0 });
        return;
      }
      paintResult(res || { items: [], bytesFreed: 0 });
    } catch (e) {
      paintResult({ items: [{ status: 'failed', name: '', reason: String((e && e.message) || e) }], bytesFreed: 0 });
    } finally {
      $('#cancel').disabled = false;
    }
  };

  if (window.quick && window.quick.onTargets) {
    window.quick.onTargets(async () => { await load(); });
  }
  load();
})();
