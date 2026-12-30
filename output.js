/* Régie Projection — fenêtre de sortie (une par écran : output.html?out=s1 ou s2) */
(function () {
  'use strict';
  const { CH, uid, esc, applyText, applyGeometry, clamp } = window.Common;
  const qs = new URLSearchParams(location.search);
  const OUT = qs.get('out') === 's2' ? 's2' : 's1';
  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), liveLayer = $('live'), editLayer = $('edit'), hint = $('hint'), soundBtn = $('soundbtn');
  const bc = new BroadcastChannel(CH);

  document.title = 'Sortie · ' + (OUT === 's1' ? 'Écran 1' : 'Écran 2');

  let mainId = null;
  let stateMsg = null;           /* dernier message complet de la régie */
  let metas = [];                /* sources : id, kind, name, text, style */
  const sources = new Map();     /* id -> meta + url */
  let scr = null;                /* notre écran : {id,title,bg,outVol,muted,live:{items},pending} */
  const nodes = new Map();       /* uid -> {el, video, srcId, gain, analyser} */
  let editNode = null;
  let dragging = false;

  /* ============ IndexedDB : les fichiers sont dans le navigateur du PC ============ */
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
    dbGet(id).then((blob) => {
      s.loading = false;
      if (blob) { s.url = URL.createObjectURL(blob); scheduleRender(); }
    }).catch(() => { s.loading = false; });
  }

  /* ============ Audio : graphe Web Audio (par vidéo -> sortie -> master) ============ */
  let actx = null, outGain = null, masterGain = null;

  function ensureGraph() {
    if (actx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    actx = new AC();
    outGain = actx.createGain();
    masterGain = actx.createGain();
    outGain.connect(masterGain);
    masterGain.connect(actx.destination);
    actx.onstatechange = () => { applyVolumes(); updateSoundBtn(); };
    applyVolumes(); updateSoundBtn();
  }

  function wireAudio(n) {
    if (!actx || !n.video || n.wired) return;
    try {
      const srcNode = actx.createMediaElementSource(n.video);
      const g = actx.createGain();
      const an = actx.createAnalyser();
      an.fftSize = 512; an.smoothingTimeConstant = 0.3;
      srcNode.connect(g); g.connect(an); g.connect(outGain);
      n.gain = g; n.analyser = an; n.buf = new Float32Array(an.fftSize); n.wired = true;
      applyVolumes();
    } catch (e) { n.wired = false; }
  }

  function running() { return !!actx && actx.state === 'running'; }

  function updateSoundBtn() { soundBtn.classList.toggle('hidden', !actx || running() || !stateMsg); }

  function unlockAudio() {
    ensureGraph();
    if (actx && actx.state !== 'running') actx.resume().then(() => { applyVolumes(); updateSoundBtn(); }).catch(() => {});
  }

  function applyVolumes() {
    if (actx) {
      if (outGain) outGain.gain.value = scr ? (scr.muted ? 0 : scr.outVol) : 1;
      if (masterGain) masterGain.gain.value = stateMsg && typeof stateMsg.master === 'number' ? stateMsg.master : 1;
    }
    const rn = running();
    scr && scr.live.items.forEach((it) => {
      const n = nodes.get(it.uid);
      if (!n || !n.video) return;
      n.video.muted = !rn;
      if (n.gain) n.gain.gain.value = it.muted ? 0 : (it.vol == null ? 1 : it.vol);
    });
  }

  /* ============ Construction des éléments ============ */
  function buildMedia(it, src, editable) {
    const el = document.createElement('div');
    el.className = editable ? 'edit-item' : 'live-item';
    if (src.kind === 'text') { el.classList.add('txt'); applyText(el, src); return { el, srcId: src.id }; }
    if (src.kind === 'video') {
      const v = document.createElement('video');
      v.playsInline = true; v.preload = 'auto'; v.src = src.url; v.muted = true;
      el.appendChild(v);
      return { el, video: v, srcId: src.id };
    }
    const im = document.createElement('img');
    im.src = src.url; im.alt = ''; im.draggable = false;
    el.appendChild(im);
    return { el, srcId: src.id };
  }

  function playSafe(v) {
    const p = v.play();
    if (p && p.catch) p.catch(() => { if (!running()) { v.muted = true; const p2 = v.play(); if (p2 && p2.catch) p2.catch(() => {}); } });
  }

  function destroyNode(n) {
    if (n.video) { try { n.video.pause(); } catch (e) {} n.video.removeAttribute('src'); n.video.load(); }
    try { if (n.gain) n.gain.disconnect(); } catch (e) {}
    try { if (n.analyser) n.analyser.disconnect(); } catch (e) {}
    n.el.remove();
  }

  /* ============ Couche diffusée (EN DIRECT) ============ */
  function syncLive() {
    if (!scr) return;
    const items = scr.live.items.filter((it) => it.on && sources.get(it.srcId));
    const keep = new Set();
    items.forEach((it, idx) => {
      const src = sources.get(it.srcId);
      if (!src.url) { loadUrl(src.id); return; }
      keep.add(it.uid);
      let n = nodes.get(it.uid);
      if (n && n.srcId !== it.srcId) { destroyNode(n); nodes.delete(it.uid); n = null; }
      if (!n) {
        n = buildMedia(it, src, false);
        nodes.set(it.uid, n);
        liveLayer.appendChild(n.el);
        if (n.video) { ensureGraph(); wireAudio(n); }
      }
      if (liveLayer.children[idx] !== n.el) liveLayer.insertBefore(n.el, liveLayer.children[idx] || null);
      applyGeometry(n.el, it, src);
      if (src.kind === 'text') applyText(n.el, src);
      if (n.video) {
        if (it.paused) { try { n.video.pause(); } catch (e) {} }
        else if (n.video.paused && !n.video.ended) playSafe(n.video);
      }
    });
    [...nodes.keys()].forEach((k) => { if (!keep.has(k)) { destroyNode(nodes.get(k)); nodes.delete(k); } });
    applyVolumes();
  }

  /* ============ Couche préparation (recadrage, pas encore diffusée) ============ */
  const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

  function destroyEdit() {
    if (!editNode) return;
    if (editNode.video) { try { editNode.video.pause(); } catch (e) {} }
    editNode.el.remove();
    editNode = null;
  }

  function syncEdit() {
    const p = scr && scr.pending;
    document.body.classList.toggle('editing', !!p);
    if (!p) { destroyEdit(); editLayer.classList.add('hidden'); return; }
    const src = sources.get(p.srcId);
    if (!src) return;
    if (!src.url) { loadUrl(src.id); return; }
    if (editNode && (editNode.uid !== p.uid || editNode.srcId !== src.id)) destroyEdit();
    if (!editNode) {
      const n = buildMedia(p, src, true);
      n.uid = p.uid;
      n.isText = src.kind === 'text';
      if (!n.isText) HANDLES.forEach((h) => { const d = document.createElement('div'); d.className = 'handle h-' + h; d.dataset.h = h; n.el.appendChild(d); });
      else ['e', 'w'].forEach((h) => { const d = document.createElement('div'); d.className = 'handle h-' + h; d.dataset.h = h; n.el.appendChild(d); });
      editNode = n;
      editLayer.appendChild(n.el);
      editLayer.classList.remove('hidden');
      bindEdit(editNode);
    }
    applyGeometry(editNode.el, p, src);
    if (src.kind === 'text') applyText(editNode.el, src);
    if (editNode.video) { if (p.paused) editNode.video.pause(); else if (editNode.video.paused) editNode.video.play().catch(() => {}); }
    $('prepBadge').textContent = 'PRÉPA · ' + src.name;
    /* le texte de prepBadge est un nom de fichier : on le tronque visuellement par CSS */
  }

  function applyDrag(p, s, dx, dy, handle) {
    if (!handle) { p.x = clamp(s.x + dx, -s.w + 0.08, 0.92); p.y = clamp(s.y + dy, -s.h + 0.08, 0.92); return; }
    const left = handle.indexOf('w') >= 0, right = handle.indexOf('e') >= 0, top = handle.indexOf('n') >= 0, bottom = handle.indexOf('s') >= 0;
    const isText = (sources.get(p.srcId) || {}).kind === 'text';
    if (right) p.w = clamp(s.w + dx, 0.03, 4);
    if (left) { const nw = s.w - dx; if (nw >= 0.03) { p.w = Math.min(nw, 4); p.x = s.x + (s.w - p.w); } }
    if (!isText && bottom) p.h = clamp(s.h + dy, 0.03, 4);
    if (!isText && top) { const nh = s.h - dy; if (nh >= 0.03) { p.h = Math.min(nh, 4); p.y = s.y + (s.h - p.h); } }
  }

  let sendTimer = null;
  function scheduleSend() { if (!sendTimer) sendTimer = setTimeout(() => { sendTimer = null; sendState(); }, 50); }

  function bindEdit(n) {
    const el = n.el;

    el.addEventListener('pointerdown', (e) => {
      const p = scr.pending; if (!p) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      unlockAudio();
      const r = stage.getBoundingClientRect();
      const handle = (e.target.dataset && e.target.dataset.h) || null;
      const s = { px: e.clientX, py: e.clientY, x: p.x, y: p.y, w: p.w, h: p.h };
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
      const move = (ev) => {
        const dx = (ev.clientX - s.px) / r.width, dy = (ev.clientY - s.py) / r.height;
        applyDrag(p, s, dx, dy, handle);
        applyGeometry(el, p, sources.get(p.srcId));
        scheduleSend();
      };
      const up = (ev) => {
        el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        try { el.releasePointerCapture(ev.pointerId); } catch (err) {}
        dragging = false;
        sendState();
      };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    });

    el.addEventListener('wheel', (e) => {
      const p = scr.pending; if (!p) return;
      e.preventDefault();
      const f = e.deltaY < 0 ? 1.06 : 1 / 1.06;
      const cx = p.x + p.w / 2, cy = p.y + p.h / 2;
      const w = clamp(p.w * f, 0.03, 4);
      p.h = p.h * (w / p.w); p.w = w; p.x = cx - w / 2; p.y = cy - p.h / 2;
      applyGeometry(el, p, sources.get(p.srcId));
      scheduleSend();
    }, { passive: false });
  }

  /* ============ Actions : diffuser (Entrée) / annuler (Échap) ============ */
  function cloneScreens() { return JSON.parse(JSON.stringify(stateMsg.screens)); }

  function sendState() {
    if (!stateMsg || !mainId) return;
    bc.postMessage({ t: 'state', from: OUT, to: mainId, screens: cloneScreens(), sources: metas });
  }

  function commitPending() {
    if (!scr || !scr.pending) return;
    const p = scr.pending;
    p.on = true;
    scr.live.items.push(p);
    scr.pending = null;
    sendState();
    render();
  }

  function cancelPending() {
    if (!scr || !scr.pending) return;
    scr.pending = null;
    sendState();
    render();
  }

  function nudge(dx, dy) {
    const p = scr && scr.pending; if (!p) return;
    p.x = clamp(p.x + dx, -p.w + 0.05, 0.95); p.y = clamp(p.y + dy, -p.h + 0.05, 0.95);
    applyGeometry(editNode.el, p, sources.get(p.srcId));
    scheduleSend();
  }
  function size(dw, dh) {
    const p = scr && scr.pending; if (!p) return;
    p.w = clamp(p.w + dw, 0.03, 4); p.h = clamp(p.h + dh, 0.03, 4);
    applyGeometry(editNode.el, p, sources.get(p.srcId));
    scheduleSend();
  }
  function center() {
    const p = scr && scr.pending; if (!p) return;
    p.x = (1 - p.w) / 2; p.y = (1 - p.h) / 2;
    applyGeometry(editNode.el, p, sources.get(p.srcId));
    scheduleSend();
  }

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey) return;
    const p = scr && scr.pending;
    if (e.key === 'Enter') { if (p) { e.preventDefault(); commitPending(); } return; }
    if (e.key === 'Escape') { if (p) { e.preventDefault(); cancelPending(); } return; }
    if (!p) return;
    const st = e.shiftKey ? 0.05 : 0.01;
    if (e.key === 'ArrowLeft') { e.preventDefault(); nudge(-st, 0); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); nudge(st, 0); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); nudge(0, -st); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); nudge(0, st); }
    else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); center(); }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); size(0.02, 0.02 * p.h / p.w); }
    else if (e.key === '-') { e.preventDefault(); size(-0.02, -0.02 * p.h / p.w); }
  });

  $('prepGo').addEventListener('click', (e) => { e.stopPropagation(); commitPending(); });
  $('prepNo').addEventListener('click', (e) => { e.stopPropagation(); cancelPending(); });

  /* ============ Rendu ============ */
  let rafPending = false;
  function scheduleRender() { if (rafPending) return; rafPending = true; requestAnimationFrame(() => { rafPending = false; render(); }); }

  function render() {
    if (!stateMsg || !scr) { hint.textContent = 'En attente de la régie… Ouvre la page principale et clique sur « Sortie ' + (OUT === 's1' ? '1' : '2') + ' ».'; hint.classList.remove('hidden'); stage.style.background = '#000'; return; }
    hint.classList.add('hidden');
    stage.style.background = scr.bg || '#000000';
    syncLive();
    syncEdit();
    applyVolumes();
    updateSoundBtn();
  }

  /* ============ Messages de la régie ============ */
  bc.onmessage = (e) => {
    const m = e.data || {};
    if (m.t === 'ping') { bc.postMessage({ t: 'pong', from: OUT, to: m.from }); if (!stateMsg) hello(); return; }
    if (m.t === 'state' && (m.to === 'outputs' || m.to === OUT)) {
      if (m.from === OUT) return;
      if (dragging) return;
      mainId = m.from;
      stateMsg = { screens: m.screens, master: m.master, bank: m.bank };
      metas = m.sources || [];
      metas.forEach((mt) => {
        if (!sources.has(mt.id)) sources.set(mt.id, Object.assign({}, mt, { url: null }));
        else Object.assign(sources.get(mt.id), { kind: mt.kind, name: mt.name, text: mt.text, style: mt.style });
      });
      /* purge des sources disparues */
      [...sources.keys()].forEach((k) => { if (!metas.some((x) => x.id === k)) { const s = sources.get(k); if (s.url) URL.revokeObjectURL(s.url); sources.delete(k); } });
      scr = m.screens[OUT];
      /* l'état diffusé est porté par notre écran ; les autres champs globaux viennent de la régie */
      if (typeof m.master === 'number') stateMsg.master = m.master;
      scheduleRender();
      updateSoundBtn();
    }
  };

  let helloCount = 0;
  function hello() {
    if (stateMsg || helloCount > 40) return;
    helloCount++;
    bc.postMessage({ t: 'hello', from: OUT });
  }
  bc.postMessage({ t: 'hello', from: OUT });
  setTimeout(hello, 300); setTimeout(hello, 900); setTimeout(hello, 2000);

  /* ============ Vumètres vers la régie ============ */
  setInterval(() => {
    if (!running() || !scr) return;
    const by = {};
    nodes.forEach((n, k) => {
      if (!n.analyser) return;
      n.analyser.getFloatTimeDomainData(n.buf);
      let sum = 0;
      for (let i = 0; i < n.buf.length; i++) sum += n.buf[i] * n.buf[i];
      by[n.srcId] = Math.sqrt(sum / n.buf.length);
    });
    bc.postMessage({ t: 'peaks', from: OUT, to: mainId, by });
  }, 80);

  /* ============ Déverrouillage du son (le navigateur exige un clic) ============ */
  soundBtn.addEventListener('click', (e) => { e.stopPropagation(); unlockAudio(); });
  document.addEventListener('pointerdown', () => { if (actx && actx.state !== 'running') unlockAudio(); }, true);
  document.addEventListener('keydown', () => { if (actx && actx.state !== 'running') unlockAudio(); }, true);

  render();
})();
