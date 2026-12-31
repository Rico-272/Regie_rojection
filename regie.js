/* Régie Projection — Écran régie v3 : 4 cases — Sortie 1, Sortie 2, régie (réglages + horloge), entrée choisie */
(function () {
  'use strict';
  const { CH, esc, applyText, applyGeometry, arOf } = window.Common;
  const $ = (id) => document.getElementById(id);
  const root = $('mv'), mvhint = $('mvhint');
  const bc = new BroadcastChannel(CH);

  let stateMsg = null;
  let metas = [];
  let view = { show1: true, show2: true, pending: true, labels: true, input: '' };
  const sources = new Map();   // id -> meta + url
  const cells = {};            // s1, s2 (sorties) · info (régie) · input (entrée choisie)

  /* ---- IndexedDB (mêmes fichiers que la régie) ---- */
  let dbp = null;
  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open('regie-projection', 1);
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('blobs')) r.result.createObjectStore('blobs'); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  function dbGet(k) { return db().then((d) => new Promise((res, rej) => { const t = d.transaction('blobs', 'readonly'); const rq = t.objectStore('blobs').get(k); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); })); }
  function loadUrl(id) {
    const s = sources.get(id);
    if (!s || s.url || s.loading) return;
    s.loading = true;
    dbGet(id).then((blob) => { s.loading = false; if (blob) { s.url = URL.createObjectURL(blob); scheduleRender(); } }).catch(() => { s.loading = false; });
  }

  function observeCanvas(canvas) {
    try { new ResizeObserver(() => { canvas.style.setProperty('--sw', canvas.clientWidth + 'px'); canvas.style.setProperty('--sh', canvas.clientHeight + 'px'); }).observe(canvas); } catch (e) {}
  }

  function fitCanvas(canvas, stage, aspect) {
    const sa = arOf(aspect);
    const W = stage.clientWidth, H = stage.clientHeight;
    if (!W || !H) return;
    let w = W, h = W / sa;
    if (h > H) { h = H; w = H * sa; }
    canvas.style.left = ((W - w) / 2) + 'px'; canvas.style.top = ((H - h) / 2) + 'px';
    canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    canvas.style.right = 'auto'; canvas.style.bottom = 'auto';
    canvas.style.setProperty('--sw', w + 'px'); canvas.style.setProperty('--sh', h + 'px');
  }

  /* ---- Cases sortie ---- */
  function makeOutCell() {
    const wrap = document.createElement('div'); wrap.className = 'mvcell mv-out';
    const head = document.createElement('div'); head.className = 'mvhead';
    const name = document.createElement('span'); name.className = 'mvname';
    const st = document.createElement('span'); st.className = 'mvstatus off';
    head.appendChild(name); head.appendChild(st);
    const stage = document.createElement('div'); stage.className = 'mvstage';
    const canvas = document.createElement('div'); canvas.className = 'mvcanvas';
    const live = document.createElement('div'); live.className = 'mv-layer mv-live';
    const prep = document.createElement('div'); prep.className = 'mv-layer mv-prep';
    canvas.appendChild(live); canvas.appendChild(prep); stage.appendChild(canvas); wrap.appendChild(head); wrap.appendChild(stage);
    observeCanvas(canvas);
    return { wrap, head, name, st, stage, canvas, live, prep, nodes: new Map(), pnode: null, puid: null };
  }

  function buildNode(it, src, pending) {
    const el = document.createElement('div');
    el.className = 'mv-item' + (pending ? ' mv-edit' : '');
    if (src.kind === 'text' || src.kind === 'clock') { el.classList.add('txt'); applyText(el, src); return { el, srcId: src.id }; }
    if (src.kind === 'video') {
      const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto';
      if (src.url) v.src = src.url;
      el.appendChild(v); return { el, video: v, srcId: src.id };
    }
    if (src.kind === 'audio') { el.classList.add('mvchip'); el.textContent = '🎵 ' + src.name + (pending ? ' (prépa)' : ''); return { el, srcId: src.id, chip: true }; }
    if (src.kind === 'share') { el.classList.add('mvchip'); el.textContent = '🖥 ' + src.name + (pending ? ' (prépa)' : ''); return { el, srcId: src.id, chip: true }; }
    if (src.kind === 'camera') { el.classList.add('mvchip'); el.textContent = '📷 ' + src.name + (pending ? ' (prépa)' : ''); return { el, srcId: src.id, chip: true }; }
    const im = document.createElement('img'); im.src = src.url; im.alt = ''; el.appendChild(im);
    return { el, srcId: src.id };
  }

  function renderCell(id, cell) {
    const scr = stateMsg.screens[id];
    cell.name.textContent = (scr.title || id).toUpperCase() + ' · ' + (scr.aspect || '16:9');
    const vis = scr.live.items.some((i) => i.on && sources.has(i.srcId));
    cell.st.textContent = scr.pending ? 'PRÉPA' : (vis ? '● EN DIRECT' : 'NOIR');
    cell.st.className = 'mvstatus ' + (scr.pending ? 'prep' : (vis ? 'live' : 'off'));
    cell.head.style.display = view.labels === false ? 'none' : '';
    cell.stage.style.background = scr.bg || '#000';
    /* format de l'écran : la case garde le format choisi dans les réglages */
    fitCanvas(cell.canvas, cell.stage, scr.aspect || '16:9');

    const items = scr.live.items.filter((i) => i.on && sources.has(i.srcId));
    const keep = new Set();
    let prevEl = null;
    items.forEach((it) => {
      const src = sources.get(it.srcId);
      if ((src.kind === 'video' || src.kind === 'image' || src.kind === 'gif') && !src.url) { loadUrl(src.id); return; }
      keep.add(it.uid);
      let n = cell.nodes.get(it.uid);
      if (n && n.srcId !== it.srcId) { n.el.remove(); cell.nodes.delete(it.uid); n = null; }
      if (!n) { n = buildNode(it, src, false); cell.nodes.set(it.uid, n); }
      if (n.chip) { if (!n.el.parentNode) cell.live.appendChild(n.el); return; }
      const want = prevEl ? prevEl.nextSibling : cell.live.firstChild;
      if (n.el !== want) cell.live.insertBefore(n.el, want);
      prevEl = n.el;
      applyGeometry(n.el, it, src);
      n.el.style.opacity = it.op == null ? 1 : it.op;
      if (src.kind === 'text' || src.kind === 'clock') applyText(n.el, src);
      if (n.video) { if (it.paused) { try { n.video.pause(); } catch (e) {} } else if (n.video.paused) { const pr = n.video.play(); if (pr && pr.catch) pr.catch(() => {}); } }
    });
    [...cell.nodes.keys()].forEach((k) => { if (!keep.has(k)) { cell.nodes.get(k).el.remove(); cell.nodes.delete(k); } });

    /* préparation (pointillés) */
    const p = view.pending !== false ? scr.pending : null;
    const psrc = p ? sources.get(p.srcId) : null;
    if (!p || !psrc) { if (cell.pnode) { cell.pnode.remove(); cell.pnode = null; cell.puid = null; cell.psrc = null; } return; }
    if ((psrc.kind === 'video' || psrc.kind === 'image' || psrc.kind === 'gif') && !psrc.url) { loadUrl(psrc.id); return; }
    if (cell.puid !== p.uid) {
      if (cell.pnode) cell.pnode.remove();
      cell.pnode = buildNode(p, psrc, true).el;
      cell.prep.appendChild(cell.pnode);
      cell.puid = p.uid;
    }
    cell.psrc = psrc;
    if (cell.pnode) cell.pnode.style.opacity = p.op == null ? 1 : p.op;
    if (psrc.kind !== 'audio' && psrc.kind !== 'share' && psrc.kind !== 'camera') {
      applyGeometry(cell.pnode, p, psrc);
      if (psrc.kind === 'text' || psrc.kind === 'clock') applyText(cell.pnode, psrc);
      const v = cell.pnode.querySelector('video');
      if (v) { if (p.paused) { try { v.pause(); } catch (e) {} } else { const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); } }
    }
  }

  /* ---- Case régie : horloge + état des réglages ---- */
  function makeInfoCell() {
    const wrap = document.createElement('div'); wrap.className = 'mvcell mv-info';
    const head = document.createElement('div'); head.className = 'mvhead';
    const name = document.createElement('span'); name.className = 'mvname'; name.textContent = 'RÉGIE';
    const st = document.createElement('span'); st.className = 'mvstatus live'; st.textContent = 'CONTRÔLE';
    head.appendChild(name); head.appendChild(st);
    const stage = document.createElement('div'); stage.className = 'mvstage mvinfo';
    const clock = document.createElement('div'); clock.className = 'mvclock'; clock.textContent = '--:--:--';
    const date = document.createElement('div'); date.className = 'mvdate'; date.textContent = '';
    const body = document.createElement('div'); body.className = 'mvinfobody';
    stage.appendChild(clock); stage.appendChild(date); stage.appendChild(body);
    wrap.appendChild(head); wrap.appendChild(stage);
    return { wrap, head, st, clock, date, body };
  }
  function tickClock() {
    const c = cells.info; if (!c) return;
    const d = new Date();
    const p2 = (n) => (n < 10 ? '0' : '') + n;
    c.clock.textContent = p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
    try { c.date.textContent = d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }); } catch (e) {}
  }
  setInterval(tickClock, 500);

  function renderInfo(cell) {
    cell.head.style.display = view.labels === false ? 'none' : '';
    let h = '';
    ['s1', 's2'].forEach((id) => {
      const s = stateMsg.screens[id]; if (!s) return;
      if (s.enabled === false) { h += '<div class="mvline off"><b>' + esc(s.title) + '</b><span>désactivé</span></div>'; return; }
      const vis = s.live.items.filter((i) => i.on && sources.has(i.srcId));
      const stt = s.pending ? 'prépa' : (vis.length ? 'en direct' : 'noir');
      h += '<div class="mvline ' + (s.pending ? 'prep' : (vis.length ? 'live' : '')) + '"><b>' + esc(s.title) + '</b><span>' + stt + ' · ' + esc(s.aspect || '16:9') + '</span></div>';
    });
    const mv = (stateMsg.master == null) ? 1 : stateMsg.master;
    h += '<div class="mvline"><b>Master</b><span>' + Math.round(mv * 100) + ' %</span></div>';
    h += '<div class="mvline"><b>4e case</b><span>' + esc(inputLabel()) + '</span></div>';
    h += '<div class="mvfoot">Entrée = diffuser · Échap = annuler</div>';
    cell.body.innerHTML = h;
  }

  /* ---- Case entrée : préparation ou média de la banque choisi dans les réglages ---- */
  function makeInCell() {
    const wrap = document.createElement('div'); wrap.className = 'mvcell mv-in';
    const head = document.createElement('div'); head.className = 'mvhead';
    const name = document.createElement('span'); name.className = 'mvname'; name.textContent = 'ENTRÉE';
    const st = document.createElement('span'); st.className = 'mvstatus off';
    head.appendChild(name); head.appendChild(st);
    const stage = document.createElement('div'); stage.className = 'mvstage';
    const canvas = document.createElement('div'); canvas.className = 'mvcanvas';
    const live = document.createElement('div'); live.className = 'mv-layer mv-live';
    const ph = document.createElement('div'); ph.className = 'mvph'; ph.textContent = 'Aucune entrée choisie — Réglages › 4e case';
    canvas.appendChild(live); stage.appendChild(canvas); stage.appendChild(ph); wrap.appendChild(head); wrap.appendChild(stage);
    observeCanvas(canvas);
    return { wrap, head, name, st, stage, canvas, live, ph, node: null, uid: null };
  }

  function inputLabel() {
    const inp = view.input || '';
    if (!inp) return 'aucune';
    if (inp === 'prep:s1' || inp === 'prep:s2') { const s = stateMsg.screens[inp.slice(5)]; return 'prépa ' + ((s && s.title) || inp.slice(5)); }
    const src = sources.get(inp);
    return src ? src.name : '?';
  }

  function renderInput(cell) {
    cell.head.style.display = view.labels === false ? 'none' : '';
    let item = null, src = null, stTxt = 'AUCUNE', stCls = 'off';
    const inp = view.input || '';
    if (inp === 'prep:s1' || inp === 'prep:s2') {
      const id = inp.slice(5); const scr = stateMsg.screens[id];
      if (scr && scr.enabled !== false && scr.pending) { item = scr.pending; src = sources.get(item.srcId); stTxt = 'PRÉPA · ÉCRAN ' + id.slice(1); stCls = 'prep'; }
    } else if (inp) {
      src = sources.get(inp) || null;
      if (src) {
        if (src.kind === 'text' || src.kind === 'clock') item = { uid: 'in|' + src.id, srcId: src.id, x: 0.05, y: 0.1, w: 0.9, h: 0.8, on: true, paused: false, loop: true, op: 1 };
        else item = { uid: 'in|' + src.id, srcId: src.id, x: 0, y: 0, w: 1, h: 1, on: true, paused: false, loop: true, op: 1 };
        stTxt = 'BANQUE'; stCls = 'live';
      }
    }
    cell.st.textContent = stTxt; cell.st.className = 'mvstatus ' + stCls;
    cell.ph.classList.toggle('hidden', !!src);
    cell.canvas.style.background = '#000';
    if (!src || !item) { if (cell.node) { cell.node.el.remove(); cell.node = null; cell.uid = null; } return; }
    if ((src.kind === 'video' || src.kind === 'image' || src.kind === 'gif') && !src.url) loadUrl(src.id);
    const key = item.uid + '|' + src.kind + '|' + (src.url ? 'u' : 'n');
    if (cell.node && cell.uid !== key) { cell.node.el.remove(); cell.node = null; cell.uid = null; }
    if (!cell.node) {
      const el = document.createElement('div'); el.className = 'mv-item';
      const node = { el, srcId: src.id };
      if (src.kind === 'text' || src.kind === 'clock') { el.classList.add('txt'); applyText(el, src); }
      else if (src.kind === 'video') {
        if (src.url) { const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.loop = true; v.src = src.url; el.appendChild(v); node.video = v; }
        else { el.classList.add('mvchip'); el.textContent = '🎬 ' + src.name; }
      }
      else if (src.kind === 'audio') { el.classList.add('mvchip'); el.textContent = '🎵 ' + src.name + ' (musique)'; }
      else if (src.kind === 'camera') { el.classList.add('mvchip'); el.textContent = '📷 ' + src.name + ' (direct)'; }
      else if (src.kind === 'share') { el.classList.add('mvchip'); el.textContent = '🖥 ' + src.name + ' (direct)'; }
      else if (src.url) { const im = document.createElement('img'); im.src = src.url; im.alt = ''; el.appendChild(im); }
      else { el.classList.add('mvchip'); el.textContent = '⏳ ' + src.name; }
      cell.node = node; cell.uid = key; cell.live.appendChild(el);
    }
    if (cell.node.video) { const v = cell.node.video; if (v.paused) { const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); } }
    if (!cell.node.el.classList.contains('mvchip')) applyGeometry(cell.node.el, item, src);
  }

  let rafPending = false;
  function scheduleRender() { if (rafPending) return; rafPending = true; requestAnimationFrame(() => { rafPending = false; render(); }); }

  function render() {
    if (!stateMsg) { mvhint.classList.remove('hidden'); root.innerHTML = ''; for (const k in cells) delete cells[k]; return; }
    mvhint.classList.add('hidden');
    view = Object.assign({}, view, stateMsg.view || {});
    const ids = ['s1', 's2'].filter((id) => stateMsg.screens[id] && stateMsg.screens[id].enabled !== false && (id === 's1' ? view.show1 !== false : view.show2 !== false));
    const want = ids.concat(['info', 'input']);
    root.className = 'mv layout-quad n' + want.length;
    Object.keys(cells).forEach((k) => { if (want.indexOf(k) < 0) { cells[k].wrap.remove(); delete cells[k]; } });
    want.forEach((k) => {
      if (!cells[k]) { cells[k] = k === 'info' ? makeInfoCell() : k === 'input' ? makeInCell() : makeOutCell(); }
      root.appendChild(cells[k].wrap);
    });
    ids.forEach((id) => renderCell(id, cells[id]));
    renderInfo(cells.info);
    renderInput(cells.input);
    tickClock();
  }

  bc.onmessage = (e) => {
    const m = e.data || {};
    if (m.t !== 'state' || m.to !== 'outputs') return;
    stateMsg = { screens: m.screens, view: m.view, master: m.master };
    metas = m.sources || [];
    metas.forEach((mt) => {
      if (!sources.has(mt.id)) sources.set(mt.id, Object.assign({}, mt, { url: null }));
      else Object.assign(sources.get(mt.id), { kind: mt.kind, name: mt.name, text: mt.text, style: mt.style, w: mt.w, h: mt.h, clock: mt.clock });
    });
    const ids = new Set(metas.map((x) => x.id));
    [...sources.keys()].forEach((k) => { if (!ids.has(k)) { const s = sources.get(k); if (s.url) URL.revokeObjectURL(s.url); sources.delete(k); } });
    scheduleRender();
  };

  function hello() { bc.postMessage({ t: 'hello', from: 'mv' }); }
  hello();
  setTimeout(() => { if (!stateMsg) hello(); }, 400);
  setTimeout(() => { if (!stateMsg) hello(); }, 1200);
  setTimeout(() => { if (!stateMsg) hello(); }, 2500);
  setInterval(() => { if (!stateMsg) hello(); }, 5000);

  /* horloges des cases : texte recalculé en continu */
  setInterval(() => {
    if (!stateMsg) return;
    ['s1', 's2'].forEach((id) => {
      const c = cells[id]; if (!c) return;
      c.nodes.forEach((n) => { const s = sources.get(n.srcId); if (s && s.kind === 'clock') applyText(n.el, s); });
      if (c.pnode && c.psrc && c.psrc.kind === 'clock') applyText(c.pnode, c.psrc);
    });
    const ci = cells.input;
    if (ci && ci.node) { const s = sources.get(ci.node.srcId); if (s && s.kind === 'clock') applyText(ci.node.el, s); }
  }, 250);

  window.addEventListener('resize', scheduleRender);
})();
