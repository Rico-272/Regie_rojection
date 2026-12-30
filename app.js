/* Régie Projection — page principale (la régie) */
(function () {
  'use strict';
  const { CH, uid, esc, FONTS, applyText, applyGeometry, clamp } = window.Common;
  const $ = (id) => document.getElementById(id);
  const IDS = ['s1', 's2'];
  const STORE_KEY = 'regie-projection-v1';

  /* ============================================================
     ÉTAT
     ============================================================ */
  const state = {
    mainId: uid(),
    master: 1,
    screens: {
      s1: { id: 's1', title: 'Écran 1', bg: '#000000', outVol: 1, muted: false, live: { items: [] }, pending: null },
      s2: { id: 's2', title: 'Écran 2', bg: '#000000', outVol: 1, muted: false, live: { items: [] }, pending: null }
    }
  };
  const sources = new Map();   /* id -> {id, kind, name, text, style, sig, blobId, size, w, h, url} */
  let selected = null;
  const outputs = {};          /* 's1' | 's2' -> Window */
  const online = {};           /* id -> dernier pong (ms) */
  const peaks = {};            /* id -> { srcId: rms } */
  const pvNodes = { s1: new Map(), s2: new Map() };
  let mixerOpen = false;
  let mixerSig = '';
  let booted = false;

  /* ============================================================
     INDEXEDDB (les fichiers restent dans le navigateur, sur ce PC)
     ============================================================ */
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
  function dbPut(k, v) { return db().then((d) => new Promise((res, rej) => { const t = d.transaction('blobs', 'readwrite'); t.objectStore('blobs').put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); })); }
  function dbGet(k) { return db().then((d) => new Promise((res, rej) => { const t = d.transaction('blobs', 'readonly'); const rq = t.objectStore('blobs').get(k); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); })); }
  function dbDel(k) { return db().then((d) => new Promise((res) => { const t = d.transaction('blobs', 'readwrite'); t.objectStore('blobs').delete(k); t.oncomplete = () => res(); t.onerror = () => res(); })); }

  /* ============================================================
     SAUVEGARDE LOCALE (banque + fonds + volumes ; pas les objets en direct)
     ============================================================ */
  let saveTimer = null;
  function saveLocal() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        const data = {
          v: 1, mainId: state.mainId, master: state.master,
          bank: [...sources.values()].map((s) => ({ id: s.id, kind: s.kind, name: s.name, text: s.text, style: s.style, sig: s.sig, blobId: s.blobId, size: s.size, w: s.w, h: s.h })),
          screens: {}
        };
        IDS.forEach((id) => {
          const s = state.screens[id];
          data.screens[id] = { bg: s.bg, outVol: s.outVol, muted: s.muted };
        });
        localStorage.setItem(STORE_KEY, JSON.stringify(data));
      } catch (e) { /* stockage indisponible : on continue sans sauvegarde */ }
    }, 250);
  }

  async function loadLocal() {
    let data = null;
    try { data = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { data = null; }
    if (!data) return;
    if (data.mainId) state.mainId = data.mainId;
    if (typeof data.master === 'number') state.master = data.master;
    IDS.forEach((id) => {
      const s = data.screens && data.screens[id];
      if (s) { state.screens[id].bg = s.bg || '#000000'; state.screens[id].outVol = typeof s.outVol === 'number' ? s.outVol : 1; state.screens[id].muted = !!s.muted; }
    });
    const bank = Array.isArray(data.bank) ? data.bank : [];
    for (const s of bank) {
      const blob = await dbGet(s.blobId).catch(() => null);
      if (!blob) continue; /* fichier perdu : on ignore l'entrée */
      const src = Object.assign({}, s);
      src.url = URL.createObjectURL(blob);
      sources.set(src.id, src);
    }
  }

  /* ============================================================
     CANAL TEMPS RÉEL avec les fenêtres de sortie
     ============================================================ */
  const bc = ('BroadcastChannel' in window) ? new BroadcastChannel(CH) : null;

  function sourcesMeta() {
    return [...sources.values()].map((s) => ({ id: s.id, kind: s.kind, name: s.name, text: s.text, style: s.style }));
  }
  let bcTimer = null;
  function broadcast() {
    if (!bc) return;
    clearTimeout(bcTimer);
    bcTimer = setTimeout(() => {
      bc.postMessage({ t: 'state', from: state.mainId, to: 'outputs', screens: JSON.parse(JSON.stringify(state.screens)), sources: sourcesMeta(), master: state.master });
    }, 16);
  }
  function broadcastNow() { if (!bc) return; clearTimeout(bcTimer); bc.postMessage({ t: 'state', from: state.mainId, to: 'outputs', screens: JSON.parse(JSON.stringify(state.screens)), sources: sourcesMeta(), master: state.master }); }

  if (bc) {
    bc.onmessage = (e) => {
      const m = e.data || {};
      if (m.from === state.mainId) return;
      if (m.t === 'hello') { broadcastNow(); online[m.from] = Date.now(); }
      else if (m.t === 'pong') { online[m.from] = Date.now(); }
      else if (m.t === 'peaks') { peaks[m.from] = m.by || {}; online[m.from] = Date.now(); }
      else if (m.t === 'state' && m.to === state.mainId) adopt(m);
    };
  }

  /* L'état revient d'une fenêtre de sortie (recadrage, Entrée, Échap) */
  function adopt(m) {
    if (!m.screens) return;
    IDS.forEach((id) => {
      const s = m.screens[id];
      if (!s) return;
      state.screens[id].live = s.live || { items: [] };
      state.screens[id].pending = s.pending || null;
    });
    saveLocal();
    render();
  }

  /* ============================================================
     OUTILS UI
     ============================================================ */
  let toastTimer = null;
  function toast(msg) {
    let el = $('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function icon(kind) { return kind === 'video' ? '🎬' : kind === 'gif' ? '🌀' : kind === 'text' ? '🅣' : '🖼'; }
  function kindLabel(kind) { return kind === 'video' ? 'Vidéo' : kind === 'gif' ? 'GIF' : kind === 'text' ? 'Texte' : 'Image'; }
  function fmtSize(n) { if (!n) return ''; if (n > 1048576) return (n / 1048576).toFixed(1) + ' Mo'; if (n > 1024) return Math.round(n / 1024) + ' Ko'; return n + ' o'; }

  function defaultGeom(src) {
    if (src.kind === 'text') return { x: 0.15, y: 0.36, w: 0.7, h: 0.28 };
    const ar = (src.w && src.h) ? src.w / src.h : 16 / 9;
    const STAGE = 16 / 9;
    let w = 0.7, h = w * STAGE / ar;
    if (h > 0.8) { h = 0.8; w = h * ar / STAGE; }
    return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
  }

  /* ============================================================
     BANQUE DE MÉDIAS
     ============================================================ */
  async function addFiles(fileList) {
    const files = [...fileList];
    let added = 0, skipped = 0;
    for (const file of files) {
      const isVideo = file.type.startsWith('video/');
      const isImage = file.type.startsWith('image/');
      if (!isVideo && !isImage) { skipped++; continue; }
      const kind = isVideo ? 'video' : (file.type === 'image/gif' || /\.gif$/i.test(file.name) ? 'gif' : 'image');
      const sig = kind + '|' + file.name + '|' + file.size + '|' + (file.lastModified || 0);
      if ([...sources.values()].some((s) => s.sig === sig)) { skipped++; continue; }
      const id = uid();
      try { await dbPut(id, file); } catch (e) { toast('Stockage local impossible pour « ' + file.name + ' »'); continue; }
      const src = { id, kind, name: file.name, sig, blobId: id, size: file.size, w: 16, h: 9, url: URL.createObjectURL(file) };
      sources.set(id, src);
      added++;
      readDims(src);
    }
    saveLocal();
    renderBank();
    if (added) toast(added + ' média' + (added > 1 ? 's' : '') + ' ajouté' + (added > 1 ? 's' : '') + ' à la banque' + (skipped ? ' · ' + skipped + ' ignoré(s)' : ''));
    else if (skipped) toast('Fichier déjà dans la banque ou non reconnu');
  }

  function readDims(src) {
    if (src.kind === 'video') {
      const v = document.createElement('video');
      v.preload = 'metadata'; v.muted = true; v.src = src.url;
      v.onloadedmetadata = () => { src.w = v.videoWidth || 16; src.h = v.videoHeight || 9; v.removeAttribute('src'); v.load(); saveLocal(); };
      v.onerror = () => {};
    } else if (src.kind !== 'text') {
      const im = new Image();
      im.onload = () => { src.w = im.naturalWidth || 16; src.h = im.naturalHeight || 9; saveLocal(); };
      im.src = src.url;
    }
  }

  function dropSource(id) {
    const s = sources.get(id);
    if (!s) return;
    sources.delete(id);
    IDS.forEach((sid) => {
      const scr = state.screens[sid];
      scr.live.items = scr.live.items.filter((i) => i.srcId !== id);
      if (scr.pending && scr.pending.srcId === id) scr.pending = null;
    });
    if (s.blobId) dbDel(s.blobId);
    if (s.url && /^blob:/.test(s.url)) URL.revokeObjectURL(s.url);
    saveLocal();
    broadcast();
    render();
  }

  function renderBank() {
    const box = $('bankList');
    const list = [...sources.values()];
    if (!list.length) {
      box.innerHTML = '<div class="empty">Banque vide. Ajoute une vidéo, une image, un GIF ou un texte — puis envoie-le vers l\'écran 1 ou 2.</div>';
      return;
    }
    box.innerHTML = list.map((s) => {
      const th = (s.kind === 'image' || s.kind === 'gif') && s.url ? '<img src="' + esc(s.url) + '" alt="">' : icon(s.kind);
      return '<div class="bitem" draggable="true" data-src="' + s.id + '">' +
        '<div class="bth ' + s.kind + '">' + th + '</div>' +
        '<div class="bmeta"><div class="bn" title="' + esc(s.name) + '">' + esc(s.name) + '</div><div class="bs">' + kindLabel(s.kind) + (s.size ? ' · ' + fmtSize(s.size) : '') + '</div></div>' +
        '<div class="bacts">' +
          '<button class="go s1" data-act="to-s1" title="Charger sur l\'écran 1 (préparation)">→ Écran 1</button>' +
          '<button class="go s2" data-act="to-s2" title="Charger sur l\'écran 2 (préparation)">→ Écran 2</button>' +
          '<button class="x" data-act="del" title="Supprimer de la banque">✕</button>' +
        '</div></div>';
    }).join('');
  }

  function bindBank() {
    const box = $('bankList');
    box.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const srcId = btn.closest('.bitem').dataset.src;
      if (btn.dataset.act === 'to-s1') loadToScreen('s1', srcId, true);
      else if (btn.dataset.act === 'to-s2') loadToScreen('s2', srcId, true);
      else if (btn.dataset.act === 'del') { if (confirm('Supprimer ce média de la banque ?')) dropSource(srcId); }
    });
    box.addEventListener('dragstart', (e) => {
      const it = e.target.closest('.bitem'); if (!it) return;
      e.dataTransfer.setData('text/plain', 'src:' + it.dataset.src);
      e.dataTransfer.effectAllowed = 'copy';
    });
  }

  /* ============================================================
     ACTIONS SUR LES ÉCRANS
     ============================================================ */
  function loadToScreen(id, srcId, fromUserGesture) {
    const src = sources.get(srcId);
    if (!src) return;
    if (fromUserGesture) ensureOutput(id); /* ouvre la fenêtre de sortie tout de suite (autorisé car clic) */
    const g = defaultGeom(src);
    state.screens[id].pending = { uid: uid(), srcId, x: g.x, y: g.y, w: g.w, h: g.h, on: true, paused: false, vol: 1, muted: false };
    selected = null;
    saveLocal(); broadcast(); render();
    if (!fromUserGesture) toast('Chargé en préparation sur ' + state.screens[id].title + ' — Entrée pour diffuser');
  }

  function findItem(id, itemUid) {
    const scr = state.screens[id];
    if (scr.pending && scr.pending.uid === itemUid) return scr.pending;
    return scr.live.items.find((i) => i.uid === itemUid) || null;
  }

  function cancelPending(id) {
    const scr = state.screens[id];
    if (!scr.pending) return;
    scr.pending = null;
    saveLocal(); broadcast(); render();
  }

  function commit(id) {
    const scr = state.screens[id];
    if (!scr.pending) return false;
    const it = scr.pending;
    it.on = true;
    scr.live.items.push(it);
    scr.pending = null;
    saveLocal(); broadcastNow(); render();
    flash(id);
    return true;
  }

  function flash(id) {
    const p = $('panel-' + id);
    if (!p) return;
    p.classList.remove('flash'); void p.offsetWidth; p.classList.add('flash');
  }

  function toggleOn(id, itemUid) { const it = findItem(id, itemUid); if (!it) return; it.on = !it.on; saveLocal(); broadcast(); render(); }
  function togglePause(id, itemUid) { const it = findItem(id, itemUid); if (!it) return; it.paused = !it.paused; saveLocal(); broadcast(); render(); }
  function removeItem(id, itemUid) {
    const scr = state.screens[id];
    if (scr.pending && scr.pending.uid === itemUid) { scr.pending = null; }
    else scr.live.items = scr.live.items.filter((i) => i.uid !== itemUid);
    if (selected === itemUid) selected = null;
    saveLocal(); broadcast(); render();
  }
  function moveItem(id, itemUid, dir) {
    const arr = state.screens[id].live.items;
    const i = arr.findIndex((x) => x.uid === itemUid);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= arr.length) return;
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    saveLocal(); broadcast(); render();
  }

  /* ============================================================
     RENDU : panneaux écrans
     ============================================================ */
  const BG_PRESETS = ['#000000', '#0b0b12', '#0d1b2a', '#1a0b0b', '#0b1a10', '#1f1235'];

  function panelHTML(id) {
    const scr = state.screens[id];
    const items = scr.live.items;
    const vis = items.filter((i) => i.on).length;
    const p = scr.pending;
    let h = '<div class="sp-head"><h2>' + esc(scr.title) + '</h2>' +
      '<span class="badge ' + (p ? 'prep' : (vis ? 'live' : 'off')) + '">' + (p ? 'PRÉPA' : (vis ? '● EN DIRECT' : 'NOIR')) + '</span></div>';

    if (p) {
      const src = sources.get(p.srcId) || { kind: 'image', name: '?' };
      h += '<div class="prepbox" data-uid="' + p.uid + '">' +
        '<div class="prep-title">En préparation — pas encore diffusé</div>' +
        '<div class="prep-row"><span class="ic">' + icon(src.kind) + '</span><span class="nm">' + esc(src.name) + '</span>' +
        (src.kind === 'video' ? '<button class="mini ' + (p.paused ? '' : 'on') + '" data-act="pp" title="Pause / lecture">' + (p.paused ? '▶' : '⏸') + '</button>' : '') +
        '<button class="mini danger" data-act="del" title="Retirer">🗑</button></div>' +
        '<div class="prep-hint">Recadre dans la fenêtre <b>Sortie · ' + esc(scr.title) + '</b> puis <kbd>Entrée</kbd> pour diffuser. <kbd>Échap</kbd> annule.</div>' +
        '<div class="prep-actions"><button class="btn primary sm" data-act="commit">⏎ Diffuser</button><button class="btn ghost sm" data-act="cancel">Échap · Annuler</button></div>' +
        '</div>';
    }

    h += '<div class="livehead"><span>Objets diffusés</span><span class="cnt">' + items.length + '</span></div>';
    if (!items.length) {
      h += '<div class="empty small">Rien sur cet écran. Envoie un média depuis la banque (ou glisse-le ici).</div>';
    } else {
      h += '<ul class="ilist">' + items.map((it, idx) => {
        const src = sources.get(it.srcId) || { kind: 'image', name: '?' };
        return '<li class="irow ' + (it.on ? '' : 'isoff ') + (selected === it.uid ? 'sel' : '') + '" data-uid="' + it.uid + '">' +
          '<button class="sw ' + (it.on ? 'on' : '') + '" data-act="on" title="' + (it.on ? 'Désactiver (masquer) cet objet' : 'Activer cet objet') + '"></button>' +
          '<span class="ic">' + icon(src.kind) + '</span>' +
          '<span class="nm" title="' + esc(src.name) + '">' + esc(src.name) + '</span>' +
          '<span class="st">' + (it.on ? '' : 'désactivé') + '</span>' +
          (src.kind === 'video' ? '<button class="mini ' + (it.paused ? '' : 'on') + '" data-act="pp" title="' + (it.paused ? 'Reprendre la lecture' : 'Mettre en pause') + '">' + (it.paused ? '▶' : '⏸') + '</button>' : '') +
          '<button class="mini" data-act="up" title="Monter devant" ' + (idx === items.length - 1 ? 'disabled' : '') + '>▲</button>' +
          '<button class="mini" data-act="down" title="Descendre derrière" ' + (idx === 0 ? 'disabled' : '') + '>▼</button>' +
          '<button class="mini danger" data-act="del" title="Retirer de l\'écran">🗑</button>' +
          '</li>';
      }).join('') + '</ul>';
    }

    h += '<div class="bground"><span class="lbl">Fond d\'écran</span><input type="color" data-act="bg" value="' + esc(scr.bg) + '" title="Couleur de fond">' +
      BG_PRESETS.map((c) => '<button class="swatch' + (scr.bg.toLowerCase() === c ? ' on' : '') + '" data-act="bgset" data-color="' + c + '" style="background:' + c + '" title="' + c + '"></button>').join('') +
      '</div>';
    return h;
  }

  function renderScreens() {
    IDS.forEach((id) => {
      const el = $('panel-' + id);
      const html = panelHTML(id);
      if (el._html !== html) { el.innerHTML = html; el._html = html; }
    });
  }

  function bindPanel(id) {
    const el = $('panel-' + id);
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) {
        const row = e.target.closest('.irow');
        if (row) { selected = selected === row.dataset.uid ? null : row.dataset.uid; renderScreens(); }
        return;
      }
      const act = btn.dataset.act;
      if (act === 'commit') return commit(id);
      if (act === 'cancel') return cancelPending(id);
      if (act === 'bgset') { state.screens[id].bg = btn.dataset.color; saveLocal(); broadcast(); render(); return; }
      const holder = btn.closest('[data-uid]');
      const u = holder ? holder.dataset.uid : null;
      if (act === 'on') toggleOn(id, u);
      else if (act === 'pp') togglePause(id, u);
      else if (act === 'up') moveItem(id, u, 1);
      else if (act === 'down') moveItem(id, u, -1);
      else if (act === 'del') removeItem(id, u);
    });
    el.addEventListener('input', (e) => {
      if (e.target.matches('[data-act="bg"]')) { state.screens[id].bg = e.target.value; saveLocal(); broadcast(); renderPreview(id); }
    });
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('dragover'); });
    el.addEventListener('dragleave', () => el.classList.remove('dragover'));
    el.addEventListener('drop', (e) => {
      e.preventDefault(); el.classList.remove('dragover');
      const d = e.dataTransfer.getData('text/plain') || '';
      if (d.startsWith('src:')) loadToScreen(id, d.slice(4), true);
    });
  }

  /* ============================================================
     RENDU : aperçus à droite (ce qui est réellement diffusé)
     ============================================================ */
  function previewNode(it, src) {
    const el = document.createElement('div');
    el.className = 'pv-item';
    if (src.kind === 'text') { el.classList.add('txt'); applyText(el, src); return { el, srcId: src.id }; }
    if (src.kind === 'video') {
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = src.url;
      el.appendChild(v);
      return { el, video: v, srcId: src.id };
    }
    const im = document.createElement('img'); im.src = src.url; im.alt = '';
    el.appendChild(im);
    return { el, srcId: src.id };
  }

  function renderPreview(id) {
    const stage = $('prev-' + id);
    const scr = state.screens[id];
    const nodes = pvNodes[id];
    stage.style.background = scr.bg;
    const items = scr.live.items.filter((i) => i.on && sources.has(i.srcId));
    const keep = new Set();
    items.forEach((it, idx) => {
      const src = sources.get(it.srcId);
      keep.add(it.uid);
      let n = nodes.get(it.uid);
      if (n && n.srcId !== it.srcId) { n.el.remove(); nodes.delete(it.uid); n = null; }
      if (!n) { n = previewNode(it, src); nodes.set(it.uid, n); stage.appendChild(n.el); }
      if (stage.children[idx] !== n.el) stage.insertBefore(n.el, stage.children[idx] || null);
      applyGeometry(n.el, it, src);
      if (src.kind === 'text') applyText(n.el, src);
      if (n.video) {
        if (it.paused) { try { n.video.pause(); } catch (e) {} }
        else { const pr = n.video.play(); if (pr && pr.catch) pr.catch(() => {}); }
      }
    });
    [...nodes.keys()].forEach((k) => { if (!keep.has(k)) { nodes.get(k).el.remove(); nodes.delete(k); } });
    let vd = stage.querySelector('.pv-void');
    if (items.length) { if (vd) vd.remove(); }
    else if (!vd) { vd = document.createElement('span'); vd.className = 'pv-void'; vd.textContent = scr.pending ? 'PRÉPA en cours (pas encore diffusé)' : 'Écran noir'; stage.appendChild(vd); }
    else vd.textContent = scr.pending ? 'PRÉPA en cours (pas encore diffusé)' : 'Écran noir';
  }

  /* ============================================================
     RENDU : barre "prépa en cours" + états des sorties
     ============================================================ */
  function renderPendingBar() {
    const bar = $('pendingbar');
    const parts = [];
    IDS.forEach((id) => {
      const p = state.screens[id].pending;
      if (p) {
        const src = sources.get(p.srcId) || { name: '?' };
        parts.push('<span class="pb-item"><span class="pb-tag">PRÉPA ' + esc(state.screens[id].title) + '</span> ' + esc(src.name) + ' <span class="pb-k"><kbd>Entrée</kbd> diffuser</span> <span class="pb-k"><kbd>Échap</kbd> annuler</span></span>');
      }
    });
    bar.innerHTML = parts.join('');
    bar.classList.toggle('hidden', !parts.length);
  }

  let pprem = null;
  if ('beforeinstallprompt' in window) {
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pprem = e; $('btnInstall').hidden = false; });
    $('btnInstall').addEventListener('click', async () => { if (!pprem) return; pprem.prompt(); await pprem.userChoice.catch(() => {}); pprem = null; $('btnInstall').hidden = true; });
  }

  function checkOutputs() {
    IDS.forEach((id) => {
      const w = outputs[id];
      const isOpen = !!(w && !w.closed);
      if (!isOpen && outputs[id]) { delete outputs[id]; }
      const isOn = !!online[id] && (Date.now() - online[id] < 5500);
      const dot = $('dot-' + id); if (dot) dot.classList.toggle('on', isOn);
      const st = $('pv-state-' + id);
      if (st) {
        const scr = state.screens[id];
        const vis = scr.live.items.some((i) => i.on);
        st.textContent = isOn ? (vis ? 'EN DIRECT' : 'PRÊT · NOIR') : (isOpen ? 'CONNEXION…' : 'HORS LIGNE');
        st.className = 'pv-state ' + (isOn ? (vis ? 'live' : 'ready') : '');
      }
    });
  }

  /* ============================================================
     FENÊTRES DE SORTIE (pop-up plein écran sur les autres écrans)
     ============================================================ */
  function outputUrl(id) { return new URL('output.html?out=' + id, location.href).href; }

  function ensureOutput(id) {
    const w = outputs[id];
    if (w && !w.closed) { try { w.focus(); } catch (e) {} return w; }
    let nw = null;
    try {
      nw = window.open(outputUrl(id), 'regie_output_' + id, 'popup=yes,width=960,height=540');
    } catch (e) { nw = null; }
    if (!nw) { toast('Fenêtre bloquée : autorise les pop-ups pour ce site, puis réessaie.'); return null; }
    outputs[id] = nw;
    return nw;
  }

  function bindOutputButtons() {
    IDS.forEach((id) => {
      $('open-' + id).addEventListener('click', () => {
        const w = ensureOutput(id);
        if (w) toast('Fenêtre ' + state.screens[id].title + ' ouverte — mets-la en plein écran sur le bon écran (touche F11 ou bouton plein écran), puis ferme la petite fenêtre de régie');
      });
    });
  }

  /* Heartbeat : les sorties répondent pong ; on renvoie l'état si une sortie vient de s'ouvrir */
  setInterval(() => {
    if (!bc) return;
    bc.postMessage({ t: 'ping', from: state.mainId });
    checkOutputs();
  }, 2000);

  /* ============================================================
     MÉLANGEUR AUDIO (4 groupes : entrées écran 1, entrées écran 2, sorties, master)
     ============================================================ */
  function videoItems(id) {
    const scr = state.screens[id];
    const out = [];
    scr.live.items.forEach((it) => { const s = sources.get(it.srcId); if (s && s.kind === 'video') out.push({ it, src: s, pending: false }); });
    if (scr.pending) { const s = sources.get(scr.pending.srcId); if (s && s.kind === 'video') out.push({ it: scr.pending, src: s, pending: true }); }
    return out;
  }

  function calcMixerSig() {
    return IDS.map((id) => videoItems(id).map((v) => v.it.uid + ':' + v.it.srcId + ':' + (v.pending ? 'p' : 'l') + ':' + (v.it.on ? 1 : 0)).join(',')).join('|');
  }

  function stripInput(st) {
    const it = st.it, src = st.src;
    const sub = st.pending ? 'en prépa' : (it.on ? 'dans la sortie' : 'désactivé');
    return '<div class="strip" data-kind="in" data-scr="' + st.scr + '" data-uid="' + it.uid + '" data-src="' + src.id + '">' +
      '<div class="strip-title" title="' + esc(src.name) + '">' + esc(src.name) + '<small>' + sub + '</small></div>' +
      '<div class="meter"><div class="meter-fill"></div></div>' +
      '<input type="range" class="fader" min="0" max="150" value="' + Math.round((it.vol == null ? 1 : it.vol) * 100) + '" aria-label="Volume ' + esc(src.name) + '">' +
      '<div class="val">' + Math.round((it.vol == null ? 1 : it.vol) * 100) + ' %</div>' +
      '</div>';
  }

  function stripOut(id) {
    const scr = state.screens[id];
    return '<div class="strip out" data-kind="out" data-scr="' + id + '">' +
      '<div class="strip-title">' + esc(scr.title) + '<small>sortie audio</small></div>' +
      '<div class="meter"><div class="meter-fill"></div></div>' +
      '<input type="range" class="fader" min="0" max="150" value="' + Math.round(scr.outVol * 100) + '" aria-label="Volume sortie ' + esc(scr.title) + '">' +
      '<div class="val">' + Math.round(scr.outVol * 100) + ' %</div>' +
      '<button class="mini mute ' + (scr.muted ? 'muted' : '') + '" data-act="mute" title="Couper / rétablir cette sortie">' + (scr.muted ? '🔇' : '🔊') + '</button>' +
      '</div>';
  }

  function stripMaster() {
    return '<div class="strip master" data-kind="master">' +
      '<div class="strip-title">Master<small>général</small></div>' +
      '<div class="meter"><div class="meter-fill"></div></div>' +
      '<input type="range" class="fader" min="0" max="150" value="' + Math.round(state.master * 100) + '" aria-label="Volume master">' +
      '<div class="val">' + Math.round(state.master * 100) + ' %</div>' +
      '</div>';
  }

  function renderMixer() {
    if (!mixerOpen) return;
    const sig = calcMixerSig();
    if (sig !== mixerSig) {
      mixerSig = sig;
      IDS.forEach((id) => {
        const box = $('mix-in-' + id);
        const vids = videoItems(id);
        box.innerHTML = vids.length ? vids.map((v) => stripInput(Object.assign({ scr: id }, v))).join('') : '<div class="empty small">Aucune vidéo sur cet écran.<br>Les entrées apparaissent ici quand une vidéo est chargée (en prépa ou diffusée).</div>';
      });
      $('mix-out').innerHTML = IDS.map(stripOut).join('');
      $('mix-master').innerHTML = stripMaster();
    }
  }

  function applyFader(input) {
    const strip = input.closest('.strip');
    const v = parseInt(input.value, 10) / 100;
    const kind = strip.dataset.kind;
    strip.querySelector('.val').textContent = Math.round(v * 100) + ' %';
    if (kind === 'in') {
      const it = findItem(strip.dataset.scr, strip.dataset.uid); if (!it) return;
      it.vol = v;
    } else if (kind === 'out') {
      state.screens[strip.dataset.scr].outVol = v;
    } else if (kind === 'master') {
      state.master = v;
    }
    saveLocal(); broadcast();
  }

  function bindMixer() {
    const mx = $('mixer');
    mx.addEventListener('input', (e) => { if (e.target.classList.contains('fader')) applyFader(e.target); });
    mx.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act="mute"]');
      if (!b) return;
      const scr = state.screens[b.closest('.strip').dataset.scr];
      scr.muted = !scr.muted;
      saveLocal(); broadcast(); renderMixer();
    });
    $('closeMixer').addEventListener('click', () => toggleMixer(false));
  }

  function toggleMixer(force) {
    mixerOpen = (force === undefined) ? !mixerOpen : force;
    $('mixer').classList.toggle('hidden', !mixerOpen);
    $('btnMixer').classList.toggle('active', mixerOpen);
    if (mixerOpen) { mixerSig = ''; renderMixer(); }
  }

  function dbToMeter(level) {
    if (!level || level <= 0.0001) return 0;
    const db = 20 * Math.log10(level);
    return clamp((db + 60) / 60, 0, 1);
  }

  function updateMeters() {
    if (!mixerOpen) return;
    IDS.forEach((id) => {
      const scr = state.screens[id];
      let acc = 0;
      scr.live.items.forEach((it) => {
        const src = sources.get(it.srcId);
        const p = (peaks[id] && peaks[id][it.srcId]) || 0;
        const g = (it.on && !it.muted) ? (it.vol == null ? 1 : it.vol) : 0;
        acc += (p * g) * (p * g);
      });
      const outL = scr.muted ? 0 : Math.sqrt(acc) * scr.outVol;
      const masterL = outL * state.master;
      scr.live.items.forEach((it) => {
        const strip = document.querySelector('.strip[data-kind="in"][data-scr="' + id + '"][data-uid="' + it.uid + '"]');
        if (!strip) return;
        const p = (peaks[id] && peaks[id][it.srcId]) || 0;
        strip.querySelector('.meter-fill').style.width = (dbToMeter(p) * 100) + '%';
      });
      const so = document.querySelector('.strip[data-kind="out"][data-scr="' + id + '"] .meter-fill'); if (so) so.style.width = (dbToMeter(outL) * 100) + '%';
      if (id === 's1') { var mL = masterL; } else { mL = Math.max(mL || 0, masterL); }
      const sm = document.querySelector('.strip[data-kind="master"] .meter-fill'); if (sm) sm.style.width = (dbToMeter(mL || 0) * 100) + '%';
    });
  }
  setInterval(updateMeters, 60);

  /* ============================================================
     DIALOGUE TEXTE
     ============================================================ */
  let txStyle = { family: 'Arial', size: 8, color: '#ffffff', bold: false, italic: false, align: 'center', bg: '' };

  function readTx() {
    txStyle = {
      family: $('txFont').value, size: +$('txSize').value, color: $('txColor').value,
      bold: $('txBold').checked, italic: $('txItalic').checked, align: $('txAlign').value,
      bg: $('txBgOn').checked ? $('txBg').value : ''
    };
    $('txSizeOut').textContent = txStyle.size + ' %';
    applyText($('txPreview'), { text: $('txText').value || 'Aperçu du texte', style: txStyle });
  }
  function openTx() {
    $('textDlg').classList.remove('hidden');
    readTx();
    $('txText').focus();
  }
  function closeTx() { $('textDlg').classList.add('hidden'); }
  function bindTx() {
    $('txFont').innerHTML = FONTS.map((f) => '<option value="' + f + '">' + f + '</option>').join('');
    ['txText', 'txFont', 'txSize', 'txColor', 'txBold', 'txItalic', 'txAlign', 'txBgOn', 'txBg'].forEach((id) => { $(id).addEventListener('input', readTx); });
    $('btnText').addEventListener('click', openTx);
    $('txCancel').addEventListener('click', closeTx);
    $('textDlg').addEventListener('mousedown', (e) => { if (e.target === $('textDlg')) closeTx(); });
    $('txAdd').addEventListener('click', () => {
      const text = $('txText').value.trim();
      if (!text) { $('txText').focus(); return; }
      readTx();
      const id = uid();
      const src = { id, kind: 'text', name: text.replace(/\s+/g, ' ').slice(0, 26), sig: 'text|' + id, text, style: Object.assign({}, txStyle), w: 0, h: 0 };
      sources.set(id, src);
      closeTx(); $('txText').value = '';
      saveLocal(); renderBank();
      toast('Texte ajouté à la banque');
    });
  }

  /* ============================================================
     RENDU GLOBAL
     ============================================================ */
  function render() {
    if (!booted) return;
    renderBank();
    renderScreens();
    IDS.forEach(renderPreview);
    renderPendingBar();
    renderMixer();
  }

  /* Taille des scènes (pour les unités vw/vh des textes) */
  function observeStages() {
    const ro = new ResizeObserver((entries) => {
      entries.forEach((en) => {
        const el = en.target;
        el.style.setProperty('--sw', el.clientWidth + 'px');
        el.style.setProperty('--sh', el.clientHeight + 'px');
      });
    });
    IDS.forEach((id) => ro.observe($('prev-' + id)));
    $('txPreview').style.setProperty('--sh', '190px');
  }

  /* ============================================================
     CLAVIER
     ============================================================ */
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
    if (e.key === 'Escape' && !$('textDlg').classList.contains('hidden')) { closeTx(); return; }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter') {
      let did = false;
      IDS.forEach((id) => { if (state.screens[id].pending && commit(id)) did = true; });
      if (did) e.preventDefault();
    } else if (e.key === 'Escape') {
      IDS.forEach((id) => { if (state.screens[id].pending) cancelPending(id); });
    } else if (e.key === '1') { ensureOutput('s1'); }
    else if (e.key === '2') { ensureOutput('s2'); }
  });

  /* ============================================================
     DÉMARRAGE
     ============================================================ */
  async function boot() {
    bindBank(); bindPanel('s1'); bindPanel('s2'); bindOutputButtons(); bindMixer(); bindTx(); observeStages();

    await loadLocal();

    /* Au chargement, on repart d'écrans noirs : la banque et les fonds sont conservés */
    IDS.forEach((id) => { state.screens[id].live = { items: [] }; state.screens[id].pending = null; });
    booted = true;
    render();
    broadcastNow();
    saveLocal();

    $('fileVideo').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    $('fileImage').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    $('btnMixer').addEventListener('click', () => toggleMixer());

    window.addEventListener('beforeunload', () => { try { broadcastNow(); } catch (e) {} });

    if ('serviceWorker' in navigator && location.protocol !== 'file:') {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  boot();
})();
