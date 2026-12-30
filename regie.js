/* Régie Projection — Écran régie (multiview) : montre en direct la sortie de chaque écran actif */
(function () {
  'use strict';
  const { CH, applyText, applyGeometry } = window.Common;
  const $ = (id) => document.getElementById(id);
  const root = $('mv'), mvhint = $('mvhint');
  const bc = new BroadcastChannel(CH);

  let stateMsg = null;
  let metas = [];
  let view = { show1: true, show2: true, pending: true, labels: true, layout: 'cols' };
  const sources = new Map();   // id -> meta + url
  const cells = {};            // s1 / s2 -> cell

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

  /* ---- Cells ---- */
  function createCell() {
    const wrap = document.createElement('div'); wrap.className = 'mvcell';
    const head = document.createElement('div'); head.className = 'mvhead';
    const name = document.createElement('span'); name.className = 'mvname';
    const st = document.createElement('span'); st.className = 'mvstatus off';
    head.appendChild(name); head.appendChild(st);
    const stage = document.createElement('div'); stage.className = 'mvstage';
    const canvas = document.createElement('div'); canvas.className = 'mvcanvas';
    const live = document.createElement('div'); live.className = 'mv-layer mv-live';
    const prep = document.createElement('div'); prep.className = 'mv-layer mv-prep';
    canvas.appendChild(live); canvas.appendChild(prep); stage.appendChild(canvas); wrap.appendChild(head); wrap.appendChild(stage);
    try { new ResizeObserver(() => { canvas.style.setProperty('--sw', canvas.clientWidth + 'px'); canvas.style.setProperty('--sh', canvas.clientHeight + 'px'); }).observe(canvas); } catch (e) {}
    return { wrap, head, name, st, stage, canvas, live, prep, nodes: new Map(), pnode: null, puid: null };
  }

  function buildNode(it, src, pending) {
    const el = document.createElement('div');
    el.className = 'mv-item' + (pending ? ' mv-edit' : '');
    if (src.kind === 'text') { el.classList.add('txt'); applyText(el, src); return { el, srcId: src.id }; }
    if (src.kind === 'video') {
      const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto';
      if (src.url) v.src = src.url;
      el.appendChild(v); return { el, video: v, srcId: src.id };
    }
    if (src.kind === 'audio') { el.classList.add('mvchip'); el.textContent = '🎵 ' + src.name + (pending ? ' (prépa)' : ''); return { el, srcId: src.id, chip: true }; }
    if (src.kind === 'share') { el.classList.add('mvchip'); el.textContent = '🖥 ' + src.name + (pending ? ' (prépa)' : ''); return { el, srcId: src.id, chip: true }; }
    const im = document.createElement('img'); im.src = src.url; im.alt = ''; el.appendChild(im);
    return { el, srcId: src.id };
  }

  function renderCell(id, cell) {
    const scr = stateMsg.screens[id];
    cell.name.textContent = (scr.title || id).toUpperCase();
    const vis = scr.live.items.some((i) => i.on && sources.has(i.srcId));
    cell.st.textContent = scr.pending ? 'PRÉPA' : (vis ? '● EN DIRECT' : 'NOIR');
    cell.st.className = 'mvstatus ' + (scr.pending ? 'prep' : (vis ? 'live' : 'off'));
    cell.head.style.display = view.labels === false ? 'none' : '';
    cell.stage.style.background = scr.bg || '#000';

    const items = scr.live.items.filter((i) => i.on && sources.has(i.srcId));
    const keep = new Set();
    let prevEl = null;
    items.forEach((it) => {
      const src = sources.get(it.srcId);
      if (src.kind === 'video' && !src.url) { loadUrl(src.id); return; }
      keep.add(it.uid);
      let n = cell.nodes.get(it.uid);
      if (n && n.srcId !== it.srcId) { n.el.remove(); cell.nodes.delete(it.uid); n = null; }
      if (!n) { n = buildNode(it, src, false); cell.nodes.set(it.uid, n); }
      if (n.chip) { if (!n.el.parentNode) cell.live.appendChild(n.el); return; }
      const want = prevEl ? prevEl.nextSibling : cell.live.firstChild;
      if (n.el !== want) cell.live.insertBefore(n.el, want);
      prevEl = n.el;
      applyGeometry(n.el, it, src);
      if (src.kind === 'text') applyText(n.el, src);
      if (n.video) { if (it.paused) { try { n.video.pause(); } catch (e) {} } else if (n.video.paused) { const pr = n.video.play(); if (pr && pr.catch) pr.catch(() => {}); } }
    });
    [...cell.nodes.keys()].forEach((k) => { if (!keep.has(k)) { cell.nodes.get(k).el.remove(); cell.nodes.delete(k); } });

    /* préparation (pointillés) */
    const p = view.pending !== false ? scr.pending : null;
    const psrc = p ? sources.get(p.srcId) : null;
    if (!p || !psrc) { if (cell.pnode) { cell.pnode.remove(); cell.pnode = null; cell.puid = null; } return; }
    if (psrc.kind === 'video' && !psrc.url) { loadUrl(psrc.id); return; }
    if (cell.puid !== p.uid) {
      if (cell.pnode) cell.pnode.remove();
      cell.pnode = buildNode(p, psrc, true).el;
      cell.prep.appendChild(cell.pnode);
      cell.puid = p.uid;
    }
    if (psrc.kind !== 'audio' && psrc.kind !== 'share') {
      applyGeometry(cell.pnode, p, psrc);
      if (psrc.kind === 'text') applyText(cell.pnode, psrc);
      const v = cell.pnode.querySelector('video');
      if (v) { if (p.paused) { try { v.pause(); } catch (e) {} } else { const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); } }
    }
  }

  let rafPending = false;
  function scheduleRender() { if (rafPending) return; rafPending = true; requestAnimationFrame(() => { rafPending = false; render(); }); }

  function render() {
    if (!stateMsg) { mvhint.classList.remove('hidden'); root.innerHTML = ''; for (const k in cells) delete cells[k]; return; }
    mvhint.classList.add('hidden');
    view = Object.assign({}, view, stateMsg.view || {});
    const ids = ['s1', 's2'].filter((id) => stateMsg.screens[id] && stateMsg.screens[id].enabled !== false && (id === 's1' ? view.show1 !== false : view.show2 !== false));
    root.className = 'mv layout-' + (view.layout || 'cols') + (ids.length === 1 ? ' one' : '') + (ids.length === 0 ? ' empty' : '');
    ['s1', 's2'].forEach((id) => {
      const want = ids.indexOf(id) >= 0;
      if (want && !cells[id]) { cells[id] = createCell(); root.appendChild(cells[id].wrap); }
      if (!want && cells[id]) { cells[id].wrap.remove(); delete cells[id]; }
    });
    ids.forEach((id) => renderCell(id, cells[id]));
  }

  bc.onmessage = (e) => {
    const m = e.data || {};
    if (m.t !== 'state' || m.to !== 'outputs') return;
    stateMsg = { screens: m.screens, view: m.view, master: m.master };
    metas = m.sources || [];
    metas.forEach((mt) => {
      if (!sources.has(mt.id)) sources.set(mt.id, Object.assign({}, mt, { url: null }));
      else Object.assign(sources.get(mt.id), { kind: mt.kind, name: mt.name, text: mt.text, style: mt.style });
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

  window.addEventListener('resize', scheduleRender);
})();
