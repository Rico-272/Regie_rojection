/* Régie Projection — page principale (la régie) — v2
   - les fenêtres de sortie ne montrent QUE le direct (aucun cadre, aucun texte de préparation)
   - la préparation se recadre dans les aperçus de la régie
   - écrans activables/désactivables, écran régie (multiview), audio, partage d'écran */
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
    view: { show1: true, show2: true, pending: true, labels: true, layout: 'cols' },
    screens: {
      s1: { id: 's1', title: 'Écran 1', enabled: true, bg: '#000000', outVol: 1, muted: false, live: { items: [] }, pending: null },
      s2: { id: 's2', title: 'Écran 2', enabled: true, bg: '#000000', outVol: 1, muted: false, live: { items: [] }, pending: null }
    }
  };
  const sources = new Map();   /* id -> {id, kind, name, text, style, sig, blobId, size, w, h, url, stream?, rtc?} */
  let selected = null;
  const outputs = {};          /* 's1' | 's2' -> Window */
  const online = {};           /* id -> dernier signe de vie (ms) */
  const peaks = {};            /* id -> { srcId: rms } */
  const pvNodes = { s1: new Map(), s2: new Map() };  /* éléments du direct dans les aperçus */
  const pvEdit = { s1: null, s2: null };             /* nœud de préparation éditable */
  const pvLive = {}; const pvPrep = {};
  let mixerOpen = false;
  let mixerSig = '';
  let booted = false;

  const isEnabled = (id) => state.screens[id].enabled !== false;
  const enabledIds = () => IDS.filter(isEnabled);
  const hasPlay = (src) => src && (src.kind === 'video' || src.kind === 'audio');
  const isVisual = (src) => src && (src.kind === 'video' || src.kind === 'image' || src.kind === 'gif' || src.kind === 'share' || src.kind === 'text');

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
     SAUVEGARDE LOCALE
     ============================================================ */
  let saveTimer = null;
  function saveLocal() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        const data = {
          v: 2, mainId: state.mainId, master: state.master, view: state.view,
          bank: [...sources.values()].filter((s) => s.blobId).map((s) => ({ id: s.id, kind: s.kind, name: s.name, text: s.text, style: s.style, sig: s.sig, blobId: s.blobId, size: s.size, w: s.w, h: s.h })),
          screens: {}
        };
        IDS.forEach((id) => { const s = state.screens[id]; data.screens[id] = { bg: s.bg, outVol: s.outVol, muted: s.muted, enabled: s.enabled !== false }; });
        localStorage.setItem(STORE_KEY, JSON.stringify(data));
      } catch (e) { /* stockage indisponible */ }
    }, 250);
  }

  async function loadLocal() {
    let data = null;
    try { data = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { data = null; }
    if (!data) return;
    if (data.mainId) state.mainId = data.mainId;
    if (typeof data.master === 'number') state.master = data.master;
    if (data.view) state.view = Object.assign({ show1: true, show2: true, pending: true, labels: true, layout: 'cols' }, data.view);
    IDS.forEach((id) => {
      const s = data.screens && data.screens[id];
      if (s) { state.screens[id].bg = s.bg || '#000000'; state.screens[id].outVol = typeof s.outVol === 'number' ? s.outVol : 1; state.screens[id].muted = !!s.muted; state.screens[id].enabled = s.enabled !== false; }
    });
    const bank = Array.isArray(data.bank) ? data.bank : [];
    for (const s of bank) {
      const blob = await dbGet(s.blobId).catch(() => null);
      if (!blob) continue;
      const src = Object.assign({}, s);
      src.url = URL.createObjectURL(blob);
      sources.set(src.id, src);
    }
  }

  /* ============================================================
     CANAL TEMPS RÉEL
     ============================================================ */
  const bc = ('BroadcastChannel' in window) ? new BroadcastChannel(CH) : null;

  function sourcesMeta() {
    return [...sources.values()].map((s) => ({ id: s.id, kind: s.kind, name: s.name, text: s.text, style: s.style }));
  }
  function payload() {
    return { t: 'state', from: state.mainId, to: 'outputs', screens: JSON.parse(JSON.stringify(state.screens)), sources: sourcesMeta(), master: state.master, view: state.view };
  }
  let bcTimer = null;
  function broadcast() { if (!bc) return; clearTimeout(bcTimer); bcTimer = setTimeout(() => bc.postMessage(payload()), 16); }
  function broadcastNow() { if (!bc) return; clearTimeout(bcTimer); bc.postMessage(payload()); }

  if (bc) {
    bc.onmessage = (e) => {
      const m = e.data || {};
      if (m.from === state.mainId) return;
      if (m.t === 'hello') { broadcastNow(); online[m.from] = Date.now(); }
      else if (m.t === 'pong') { online[m.from] = Date.now(); }
      else if (m.t === 'peaks') { peaks[m.from] = m.by || {}; online[m.from] = Date.now(); }
      else if (m.t === 'state' && m.to === state.mainId) adopt(m);
      else if (m.t === 'share-hello') { online[m.from] = Date.now(); rtcConnect(m.from, m.share); }
      else if (m.t === 'rtc-answer') rtcSignal(m.from, m.share, 'answer', m.sdp);
      else if (m.t === 'rtc-ice') rtcSignal(m.from, m.share, 'ice', m.cand);
    };
  }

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
    toastTimer = setTimeout(() => el.classList.remove('show'), 3400);
  }
  function icon(kind) { return kind === 'video' ? '🎬' : kind === 'gif' ? '🌀' : kind === 'text' ? '🅣' : kind === 'audio' ? '🎵' : kind === 'share' ? '🖥' : '🖼'; }
  function kindLabel(kind) { return kind === 'video' ? 'Vidéo' : kind === 'gif' ? 'GIF' : kind === 'text' ? 'Texte' : kind === 'audio' ? 'Musique' : kind === 'share' ? 'Partage d\'écran' : 'Image'; }
  function fmtSize(n) { if (!n) return ''; if (n > 1048576) return (n / 1048576).toFixed(1) + ' Mo'; if (n > 1024) return Math.round(n / 1024) + ' Ko'; return n + ' o'; }

  function defaultGeom(src) {
    if (src.kind === 'text') return { x: 0.15, y: 0.36, w: 0.7, h: 0.28 };
    if (src.kind === 'audio') return { x: 0.1, y: 0.45, w: 0.8, h: 0.1 };
    if (src.kind === 'share') return { x: 0, y: 0, w: 1, h: 1 };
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
      const isAudio = file.type.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i.test(file.name);
      if (!isVideo && !isImage && !isAudio) { skipped++; continue; }
      const kind = isVideo ? 'video' : isAudio ? 'audio' : (file.type === 'image/gif' || /\.gif$/i.test(file.name) ? 'gif' : 'image');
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
    } else if (src.kind === 'image' || src.kind === 'gif') {
      const im = new Image();
      im.onload = () => { src.w = im.naturalWidth || 16; src.h = im.naturalHeight || 9; saveLocal(); };
      im.src = src.url;
    }
  }

  /* --- Partage d'une fenêtre ou de l'écran complet --- */
  async function addShare() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) { toast('Le partage d\'écran n\'est pas disponible ici (il faut HTTPS et un navigateur récent)'); return; }
    let stream = null;
    try { stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }); }
    catch (e) { return; }
    const track = stream.getVideoTracks()[0];
    if (!track) { stream.getTracks().forEach((t) => t.stop()); return; }
    const id = uid();
    const nm = (track.label || '').trim();
    const src = { id, kind: 'share', name: nm ? ('Partage · ' + nm) : 'Partage d\'écran', sig: 'share|' + id, stream, w: 16, h: 9, live: true };
    sources.set(id, src);
    track.onended = () => stopShare(id);
    saveLocal(); broadcastNow(); render();
    toast('Partage ajouté à la banque (pas encore diffusé) → envoie-le sur un écran, puis Entrée');
  }

  function stopShare(id) {
    const src = sources.get(id);
    if (!src) return;
    try { if (src.stream) src.stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    if (src.rtc) { Object.values(src.rtc.pcs).forEach((pc) => { try { pc.close(); } catch (e) {} }); }
    sources.delete(id);
    IDS.forEach((sid) => {
      const scr = state.screens[sid];
      scr.live.items = scr.live.items.filter((i) => i.srcId !== id);
      if (scr.pending && scr.pending.srcId === id) scr.pending = null;
    });
    saveLocal(); broadcastNow(); render();
    toast('Partage arrêté');
  }

  function dropSource(id) {
    const s = sources.get(id);
    if (!s) return;
    if (s.kind === 'share') { stopShare(id); return; }
    sources.delete(id);
    IDS.forEach((sid) => {
      const scr = state.screens[sid];
      scr.live.items = scr.live.items.filter((i) => i.srcId !== id);
      if (scr.pending && scr.pending.srcId === id) scr.pending = null;
    });
    if (s.blobId) dbDel(s.blobId);
    if (s.url && /^blob:/.test(s.url)) URL.revokeObjectURL(s.url);
    saveLocal(); broadcast(); render();
  }

  /* --- WebRTC : envoi du partage d'écran vers les fenêtres de sortie --- */
  function rtcConnect(outId, shareId) {
    if (outId !== 's1' && outId !== 's2') return;
    const src = sources.get(shareId);
    if (!src || src.kind !== 'share' || !src.stream) return;
    if (!src.rtc) src.rtc = { pcs: {} };
    if (src.rtc.pcs[outId]) return;
    let pc;
    try { pc = new RTCPeerConnection({ iceServers: [] }); } catch (e) { return; }
    pc._q = [];
    src.rtc.pcs[outId] = pc;
    pc.onicecandidate = (e) => { if (e.candidate && bc) bc.postMessage({ t: 'rtc-ice', from: state.mainId, to: outId, share: shareId, cand: e.candidate }); };
    src.stream.getTracks().forEach((t) => { try { pc.addTrack(t, src.stream); } catch (e) {} });
    pc.createOffer().then((o) => pc.setLocalDescription(o)).then(() => { if (bc) bc.postMessage({ t: 'rtc-offer', from: state.mainId, to: outId, share: shareId, sdp: pc.localDescription }); }).catch(() => {});
  }
  function rtcSignal(outId, shareId, kind, data) {
    const src = sources.get(shareId);
    if (!src || !src.rtc) return;
    const pc = src.rtc.pcs[outId];
    if (!pc) return;
    if (kind === 'answer') {
      pc.setRemoteDescription(data).then(() => { (pc._q || []).forEach((c) => pc.addIceCandidate(c).catch(() => {})); pc._q = []; }).catch(() => {});
    } else if (kind === 'ice') {
      if (pc.remoteDescription) pc.addIceCandidate(data).catch(() => {});
      else pc._q.push(data);
    }
  }

  function renderBank() {
    const box = $('bankList');
    const list = [...sources.values()];
    if (!list.length) {
      box.innerHTML = '<div class="empty">Banque vide. Ajoute une vidéo, une image, un GIF, une musique ou un texte, ou partage un écran — puis envoie-le vers un écran.</div>';
      return;
    }
    const act = enabledIds();
    box.innerHTML = list.map((s) => {
      const th = (s.kind === 'image' || s.kind === 'gif') && s.url ? '<img src="' + esc(s.url) + '" alt="">' : icon(s.kind);
      const btns = act.map((id) => '<button class="go ' + id + '" data-act="to-' + id + '" title="Charger sur l\'écran ' + (id === 's1' ? '1' : '2') + ' (préparation, pas encore diffusé)">→ Écran ' + (id === 's1' ? '1' : '2') + '</button>').join('');
      const extra = s.kind === 'share' ? '<button class="x stop" data-act="stopshare" title="Arrêter le partage">⏹</button>' : '<button class="x" data-act="del" title="Supprimer de la banque">✕</button>';
      return '<div class="bitem" draggable="true" data-src="' + s.id + '">' +
        '<div class="bth ' + s.kind + '">' + th + '</div>' +
        '<div class="bmeta"><div class="bn" title="' + esc(s.name) + '">' + esc(s.name) + '</div><div class="bs">' + kindLabel(s.kind) + (s.size ? ' · ' + fmtSize(s.size) : '') + '</div></div>' +
        '<div class="bacts">' + btns + extra + '</div></div>';
    }).join('');
  }

  function bindBank() {
    const box = $('bankList');
    box.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const srcId = btn.closest('.bitem').dataset.src;
      const act = btn.dataset.act;
      if (act === 'to-s1') loadToScreen('s1', srcId, true);
      else if (act === 'to-s2') loadToScreen('s2', srcId, true);
      else if (act === 'stopshare') stopShare(srcId);
      else if (act === 'del') { if (confirm('Supprimer ce média de la banque ?')) dropSource(srcId); }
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
    if (!isEnabled(id)) return;
    const src = sources.get(srcId);
    if (!src) return;
    if (fromUserGesture) ensureOutput(id);
    const g = defaultGeom(src);
    state.screens[id].pending = { uid: uid(), srcId, x: g.x, y: g.y, w: g.w, h: g.h, on: true, paused: false, vol: 1, muted: false };
    selected = null;
    saveLocal(); broadcast(); render();
    if (!fromUserGesture) toast('Chargé en préparation sur ' + state.screens[id].title);
  }

  function findItem(id, itemUid) {
    const scr = state.screens[id];
    if (scr.pending && scr.pending.uid === itemUid) return scr.pending;
    return scr.live.items.find((i) => i.uid === itemUid) || null;
  }
  function cancelPending(id) { const scr = state.screens[id]; if (!scr.pending) return; scr.pending = null; saveLocal(); broadcast(); render(); }
  function commit(id) {
    const scr = state.screens[id];
    if (!scr.pending || !isEnabled(id)) return false;
    const it = scr.pending;
    it.on = true;
    scr.live.items.push(it);
    scr.pending = null;
    saveLocal(); broadcastNow(); render(); flash(id);
    return true;
  }
  function flash(id) { const p = $('panel-' + id); if (!p) return; p.classList.remove('flash'); void p.offsetWidth; p.classList.add('flash'); }
  function toggleOn(id, itemUid) { const it = findItem(id, itemUid); if (!it) return; it.on = !it.on; saveLocal(); broadcast(); render(); }
  function togglePause(id, itemUid) { const it = findItem(id, itemUid); if (!it) return; it.paused = !it.paused; saveLocal(); broadcast(); render(); }
  function removeItem(id, itemUid) {
    const scr = state.screens[id];
    if (scr.pending && scr.pending.uid === itemUid) scr.pending = null;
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
        (hasPlay(src) ? '<button class="mini ' + (p.paused ? '' : 'on') + '" data-act="pp" title="Pause / lecture">' + (p.paused ? '▶' : '⏸') + '</button>' : '') +
        '<button class="mini danger" data-act="del" title="Retirer">🗑</button></div>' +
        '<div class="prep-hint">' + (src.kind === 'audio' ? 'La musique est silencieuse tant que tu n\'as pas diffusé. ' : 'Recadre dans l\'aperçu à droite (glisse, poignées, molette). ') + '<kbd>Entrée</kbd> diffuse · <kbd>Échap</kbd> annule.</div>' +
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
          (hasPlay(src) ? '<button class="mini ' + (it.paused ? '' : 'on') + '" data-act="pp" title="' + (it.paused ? 'Reprendre la lecture' : 'Mettre en pause') + '">' + (it.paused ? '▶' : '⏸') + '</button>' : '') +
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
      if (!isEnabled(id)) { el.classList.add('hidden'); return; }
      el.classList.remove('hidden');
      const html = panelHTML(id);
      if (el._html !== html) { el.innerHTML = html; el._html = html; }
    });
    const n = enabledIds().length;
    $('screens').classList.toggle('single', n === 1);
    $('screens').classList.toggle('none', n === 0);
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
     APERÇUS (direct + préparation éditable)
     ============================================================ */
  function initPreviewLayers() {
    IDS.forEach((id) => {
      const stage = $('prev-' + id);
      const l = document.createElement('div'); l.className = 'pv-layer pv-live'; stage.appendChild(l); pvLive[id] = l;
      const p = document.createElement('div'); p.className = 'pv-layer pv-prep'; stage.appendChild(p); pvPrep[id] = p;
    });
  }

  function pvMediaNode(it, src) {
    const el = document.createElement('div');
    el.className = 'pv-item';
    if (src.kind === 'text') { el.classList.add('txt'); applyText(el, src); return { el, srcId: src.id }; }
    if (src.kind === 'video') {
      const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = src.url;
      el.appendChild(v); return { el, video: v, srcId: src.id };
    }
    if (src.kind === 'share') {
      const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.autoplay = true;
      el.classList.add('share');
      if (src.stream) v.srcObject = src.stream;
      el.appendChild(v);
      const pr = v.play(); if (pr && pr.catch) pr.catch(() => {});
      return { el, video: v, share: true, srcId: src.id };
    }
    if (src.kind === 'audio') { el.classList.add('pv-chip'); el.textContent = '🎵 ' + src.name; return { el, srcId: src.id, chip: true }; }
    const im = document.createElement('img'); im.src = src.url; im.alt = ''; el.appendChild(im);
    return { el, srcId: src.id };
  }

  function pvEditBuild(p, src) {
    const el = document.createElement('div');
    el.className = 'pv-item pv-edit';
    let inner = null;
    if (src.kind === 'text') { el.classList.add('txt'); applyText(el, src); }
    else if (src.kind === 'audio') { el.classList.add('pv-audioprep'); el.textContent = '🎵 ' + src.name + ' — en préparation (silencieux)'; }
    else if (src.kind === 'video') { const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = src.url; el.appendChild(v); inner = v; }
    else if (src.kind === 'share') { const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.autoplay = true; if (src.stream) v.srcObject = src.stream; el.appendChild(v); inner = v; const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); }
    else { const im = document.createElement('img'); im.src = src.url; im.alt = ''; im.draggable = false; el.appendChild(im); }
    if (src.kind !== 'audio') {
      const hs = src.kind === 'text' ? ['e', 'w'] : ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
      hs.forEach((h) => { const d = document.createElement('div'); d.className = 'h h-' + h; d.dataset.h = h; el.appendChild(d); });
    }
    el._uid = p.uid; el._video = inner;
    return el;
  }

  function renderPreview(id) {
    const card = $('pvcard-' + id);
    const stage = $('prev-' + id);
    const scr = state.screens[id];
    const nodes = pvNodes[id];
    if (!isEnabled(id)) { card.classList.add('hidden'); return; }
    card.classList.remove('hidden');
    stage.style.background = scr.bg;
    const host = pvLive[id];

    const items = scr.live.items.filter((i) => i.on && sources.has(i.srcId));
    const keep = new Set();
    let prevEl = null;
    items.forEach((it) => {
      const src = sources.get(it.srcId);
      if (src.kind === 'audio') return;
      if (src.kind !== 'text' && src.kind !== 'share' && !src.url) return;
      keep.add(it.uid);
      let n = nodes.get(it.uid);
      if (n && n.srcId !== it.srcId) { n.el.remove(); nodes.delete(it.uid); n = null; }
      if (!n) { n = pvMediaNode(it, src); }
      const want = prevEl ? prevEl.nextSibling : host.firstChild;
      if (n.el !== want) host.insertBefore(n.el, want);
      prevEl = n.el;
      applyGeometry(n.el, it, src);
      if (src.kind === 'text') applyText(n.el, src);
      if (n.video && !n.share) {
        if (it.paused) { try { n.video.pause(); } catch (e) {} }
        else { const pr = n.video.play(); if (pr && pr.catch) pr.catch(() => {}); }
      }
    });
    items.forEach((it) => {
      const src = sources.get(it.srcId);
      if (src.kind !== 'audio') return;
      keep.add(it.uid);
      let n = nodes.get(it.uid);
      if (!n) { n = pvMediaNode(it, src); host.appendChild(n.el); }
    });
    [...nodes.keys()].forEach((k) => { if (!keep.has(k)) { nodes.get(k).el.remove(); nodes.delete(k); } });

    /* préparation */
    const p = scr.pending;
    const prepHost = pvPrep[id];
    let en = pvEdit[id];
    if (!p) { if (en) { en.remove(); pvEdit[id] = null; } }
    else {
      const src = sources.get(p.srcId);
      if (src) {
        const ready = src.kind === 'text' || src.kind === 'share' || src.kind === 'audio' || !!src.url;
        if (ready) {
          if (en && en._uid !== p.uid) { en.remove(); en = null; pvEdit[id] = null; }
          if (!en) {
            en = pvEditBuild(p, src);
            en.addEventListener('pointerdown', (e) => startPvDrag(id, e));
            en.addEventListener('wheel', (e) => pvWheel(id, e), { passive: false });
            prepHost.appendChild(en);
            pvEdit[id] = en;
          }
          if (src.kind !== 'audio') { applyGeometry(en, p, src); /* le texte de prépa garde ses poignées : applyText n'est fait qu'à la création */ }
          if (en._video && src.kind === 'video') {
            if (p.paused) { try { en._video.pause(); } catch (e) {} }
            else { const pr = en._video.play(); if (pr && pr.catch) pr.catch(() => {}); }
          }
        }
      }
    }
    /* libellé "écran noir / prépa" */
    let vd = stage.querySelector('.pv-void');
    const hasVis = items.some((it) => { const s = sources.get(it.srcId); return s && isVisual(s); });
    if (hasVis) { if (vd) vd.remove(); }
    else if (!vd) { vd = document.createElement('span'); vd.className = 'pv-void'; vd.textContent = p ? 'PRÉPA (pas encore diffusé)' : 'Écran noir'; stage.appendChild(vd); }
    else vd.textContent = p ? 'PRÉPA (pas encore diffusé)' : 'Écran noir';
  }

  /* --- Recadrage dans l'aperçu --- */
  function applyDragGeom(p, s, dx, dy, handle) {
    if (!handle) { p.x = clamp(s.x + dx, -s.w + 0.08, 0.92); p.y = clamp(s.y + dy, -s.h + 0.08, 0.92); return; }
    const left = handle.indexOf('w') >= 0, right = handle.indexOf('e') >= 0, top = handle.indexOf('n') >= 0, bottom = handle.indexOf('s') >= 0;
    const isText = (sources.get(p.srcId) || {}).kind === 'text';
    if (right) p.w = clamp(s.w + dx, 0.03, 4);
    if (left) { const nw = s.w - dx; if (nw >= 0.03) { p.w = Math.min(nw, 4); p.x = s.x + (s.w - p.w); } }
    if (!isText && bottom) p.h = clamp(s.h + dy, 0.03, 4);
    if (!isText && top) { const nh = s.h - dy; if (nh >= 0.03) { p.h = Math.min(nh, 4); p.y = s.y + (s.h - p.h); } }
  }

  function startPvDrag(id, e) {
    const p = state.screens[id].pending;
    if (!p) return;
    const src = sources.get(p.srcId);
    if (!src || src.kind === 'audio') return;
    if (e.button !== undefined && e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const stage = $('prev-' + id);
    const r = stage.getBoundingClientRect();
    const handle = (e.target.dataset && e.target.dataset.h) || null;
    const el = pvEdit[id];
    if (!el) return;
    const s = { px: e.clientX, py: e.clientY, x: p.x, y: p.y, w: p.w, h: p.h };
    try { el.setPointerCapture(e.pointerId); } catch (err) {}
    const move = (ev) => {
      const dx = (ev.clientX - s.px) / r.width, dy = (ev.clientY - s.py) / r.height;
      applyDragGeom(p, s, dx, dy, handle);
      applyGeometry(el, p, src);
      broadcast();
    };
    const up = (ev) => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      try { el.releasePointerCapture(ev.pointerId); } catch (err) {}
      broadcastNow();
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  }

  function pvWheel(id, e) {
    const p = state.screens[id].pending;
    if (!p) return;
    const src = sources.get(p.srcId);
    if (!src || src.kind === 'audio') return;
    e.preventDefault();
    const f = e.deltaY < 0 ? 1.06 : 1 / 1.06;
    const cx = p.x + p.w / 2, cy = p.y + p.h / 2;
    const w = clamp(p.w * f, 0.03, 4);
    p.h = p.h * (w / p.w); p.w = w; p.x = cx - w / 2; p.y = cy - p.h / 2;
    const el = pvEdit[id]; if (el) applyGeometry(el, p, src);
    broadcast();
  }

  /* ============================================================
     BARRE PRÉPA + ÉTATS DES SORTIES
     ============================================================ */
  function renderPendingBar() {
    const bar = $('pendingbar');
    const parts = [];
    IDS.forEach((id) => {
      if (!isEnabled(id)) return;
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
      if (!isOpen && outputs[id]) delete outputs[id];
      const isOn = !!online[id] && (Date.now() - online[id] < 5500);
      const dot = $('dot-' + id); if (dot) dot.classList.toggle('on', isOn);
      const st = $('pv-state-' + id);
      if (st) {
        const scr = state.screens[id];
        const vis = scr.live.items.some((i) => i.on);
        st.textContent = !isEnabled(id) ? 'DÉSACTIVÉ' : (isOn ? (vis ? 'EN DIRECT' : 'PRÊT · NOIR') : (isOpen ? 'CONNEXION…' : 'HORS LIGNE'));
        st.className = 'pv-state ' + (isEnabled(id) && isOn ? (vis ? 'live' : 'ready') : '');
      }
    });
  }

  /* ============================================================
     FENÊTRES DE SORTIE + ÉCRAN RÉGIE
     ============================================================ */
  function outputUrl(id) { return new URL('output.html?out=' + id, location.href).href; }
  function ensureOutput(id) {
    if (!isEnabled(id)) { toast(state.screens[id].title + ' est désactivé (Réglages → Écrans).'); return null; }
    const w = outputs[id];
    if (w && !w.closed) { try { w.focus(); } catch (e) {} return w; }
    let nw = null;
    try { nw = window.open(outputUrl(id), 'regie_output_' + id, 'popup=yes,width=960,height=540'); } catch (e) { nw = null; }
    if (!nw) { toast('Fenêtre bloquée : autorise les pop-ups pour ce site, puis réessaie.'); return null; }
    outputs[id] = nw;
    return nw;
  }
  function ensureRegieView() {
    const url = new URL('regie.html', location.href).href;
    let w = null;
    try { w = window.open(url, 'regie_view', 'popup=yes,width=1280,height=720'); } catch (e) { w = null; }
    if (!w) { toast('Fenêtre bloquée : autorise les pop-ups pour ce site.'); return; }
    try { w.focus(); } catch (e) {}
  }
  function bindOutputButtons() {
    IDS.forEach((id) => {
      $('open-' + id).addEventListener('click', () => {
        const w = ensureOutput(id);
        if (w) toast('Fenêtre ' + state.screens[id].title + ' ouverte — mets-la en plein écran sur le bon écran, puis reviens à la régie.');
      });
    });
  }

  setInterval(() => { if (!bc) return; bc.postMessage({ t: 'ping', from: state.mainId }); checkOutputs(); }, 2000);

  /* ============================================================
     MÉLANGEUR AUDIO (entrées écran 1 / entrées écran 2 / sorties / master)
     ============================================================ */
  function mixItems(id) {
    const scr = state.screens[id];
    const out = [];
    scr.live.items.forEach((it) => { const s = sources.get(it.srcId); if (hasPlay(s)) out.push({ it, src: s, pending: false }); });
    if (scr.pending) { const s = sources.get(scr.pending.srcId); if (hasPlay(s)) out.push({ it: scr.pending, src: s, pending: true }); }
    return out;
  }

  function calcMixerSig() {
    return IDS.map((id) => (isEnabled(id) ? '1' : '0') + ':' + mixItems(id).map((v) => v.it.uid + ':' + v.it.srcId + ':' + (v.pending ? 'p' : 'l') + ':' + (v.it.on ? 1 : 0)).join(',')).join('|');
  }

  function stripInput(st) {
    const it = st.it, src = st.src;
    const sub = st.pending ? 'en prépa' : (it.on ? 'dans la sortie' : 'désactivé');
    const vol = it.vol == null ? 1 : it.vol;
    return '<div class="strip" data-kind="in" data-scr="' + st.scr + '" data-uid="' + it.uid + '" data-src="' + src.id + '">' +
      '<div class="strip-title" title="' + esc(src.name) + '">' + esc(src.name) + '<small>' + sub + '</small></div>' +
      '<div class="meter"><div class="meter-fill"></div></div>' +
      '<input type="range" class="fader" min="0" max="150" value="' + Math.round(vol * 100) + '" aria-label="Volume ' + esc(src.name) + '">' +
      '<div class="val">' + Math.round(vol * 100) + ' %</div>' +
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
    if (sig === mixerSig) return;
    mixerSig = sig;
    IDS.forEach((id) => {
      const grp = $('mixgrp-in-' + id);
      grp.classList.toggle('hidden', !isEnabled(id));
      const box = $('mix-in-' + id);
      const vids = isEnabled(id) ? mixItems(id) : [];
      box.innerHTML = vids.length ? vids.map((v) => stripInput(Object.assign({ scr: id }, v))).join('') : '<div class="empty small">Aucune musique ni vidéo sur cet écran.<br>Les entrées apparaissent ici quand une vidéo ou une musique est chargée (en prépa ou diffusée).</div>';
    });
    const outs = enabledIds();
    $('mixgrp-out').classList.toggle('hidden', !outs.length);
    $('mix-out').innerHTML = outs.map(stripOut).join('');
    $('mix-master').innerHTML = stripMaster();
  }

  function applyFader(input) {
    const strip = input.closest('.strip');
    const v = parseInt(input.value, 10) / 100;
    const kind = strip.dataset.kind;
    strip.querySelector('.val').textContent = Math.round(v * 100) + ' %';
    if (kind === 'in') { const it = findItem(strip.dataset.scr, strip.dataset.uid); if (!it) return; it.vol = v; }
    else if (kind === 'out') state.screens[strip.dataset.scr].outVol = v;
    else if (kind === 'master') state.master = v;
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
      saveLocal(); broadcast(); mixerSig = ''; renderMixer();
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
    let mIdx = 0;
    IDS.forEach((id) => {
      if (!isEnabled(id)) return;
      const scr = state.screens[id];
      let acc = 0;
      scr.live.items.forEach((it) => {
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
      if (id === 's1') mIdx = masterL; else mIdx = Math.max(mIdx, masterL);
    });
    const sm = document.querySelector('.strip[data-kind="master"] .meter-fill'); if (sm) sm.style.width = (dbToMeter(mIdx) * 100) + '%';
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
  function openTx() { $('textDlg').classList.remove('hidden'); readTx(); $('txText').focus(); }
  function closeTx() { $('textDlg').classList.add('hidden'); }
  function bindTx() {
    $('txFont').innerHTML = FONTS.map((f) => '<option value="' + f + '">' + f + '</option>').join('');
    ['txText', 'txFont', 'txSize', 'txColor', 'txBold', 'txItalic', 'txAlign', 'txBgOn', 'txBg'].forEach((id) => $(id).addEventListener('input', readTx));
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
     RÉGLAGES (écrans actifs + écran régie)
     ============================================================ */
  function syncCfgUI() {
    $('cfgS1').checked = isEnabled('s1');
    $('cfgS2').checked = isEnabled('s2');
    $('cfgShow1').checked = state.view.show1 !== false;
    $('cfgShow2').checked = state.view.show2 !== false;
    $('cfgPending').checked = state.view.pending !== false;
    $('cfgLabels').checked = state.view.labels !== false;
    $('cfgLayout').value = state.view.layout || 'cols';
  }

  function setScreenEnabled(id, on) {
    state.screens[id].enabled = !!on;
    if (!on && state.screens[id].pending) state.screens[id].pending = null;
    saveLocal(); broadcastNow(); render();
    toast(state.screens[id].title + (on ? ' activé' : ' désactivé — ses outils sont masqués'));
  }

  function bindCfg() {
    $('btnCfg').addEventListener('click', () => { syncCfgUI(); $('cfgDlg').classList.remove('hidden'); });
    $('cfgClose').addEventListener('click', () => $('cfgDlg').classList.add('hidden'));
    $('cfgDlg').addEventListener('mousedown', (e) => { if (e.target === $('cfgDlg')) $('cfgDlg').classList.add('hidden'); });
    $('cfgS1').addEventListener('change', (e) => setScreenEnabled('s1', e.target.checked));
    $('cfgS2').addEventListener('change', (e) => setScreenEnabled('s2', e.target.checked));
    const map = { cfgShow1: 'show1', cfgShow2: 'show2', cfgPending: 'pending', cfgLabels: 'labels' };
    Object.keys(map).forEach((elId) => $(elId).addEventListener('change', (e) => { state.view[map[elId]] = e.target.checked; saveLocal(); broadcastNow(); }));
    $('cfgLayout').addEventListener('change', (e) => { state.view.layout = e.target.value; saveLocal(); broadcastNow(); });
    $('cfgOpenView').addEventListener('click', () => ensureRegieView());
    $('btnRegie').addEventListener('click', () => ensureRegieView());
  }

  /* ============================================================
     RENDU GLOBAL
     ============================================================ */
  function render() {
    if (!booted) return;
    IDS.forEach((id) => { const btn = $('open-' + id); if (btn) btn.classList.toggle('hidden', !isEnabled(id)); });
    renderBank();
    renderScreens();
    IDS.forEach(renderPreview);
    renderPendingBar();
    mixerSig = '';
    renderMixer();
    checkOutputs();
  }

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
  function eachPending(fn) { enabledIds().forEach((id) => { const p = state.screens[id].pending; if (p) fn(p, id); }); }
  function afterGeom() {
    eachPending((p, id) => { const el = pvEdit[id]; const src = sources.get(p.srcId); if (el && src && src.kind !== 'audio') applyGeometry(el, p, src); });
    broadcast();
  }
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
    if (e.key === 'Escape') {
      if (!$('textDlg').classList.contains('hidden')) { closeTx(); return; }
      if (!$('cfgDlg').classList.contains('hidden')) { $('cfgDlg').classList.add('hidden'); return; }
    }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter') {
      let did = false;
      enabledIds().forEach((id) => { if (state.screens[id].pending && commit(id)) did = true; });
      if (did) e.preventDefault();
      return;
    }
    if (e.key === 'Escape') { enabledIds().forEach((id) => { if (state.screens[id].pending) cancelPending(id); }); return; }
    if (e.key === '1') { ensureOutput('s1'); return; }
    if (e.key === '2') { ensureOutput('s2'); return; }
    if (!enabledIds().some((id) => state.screens[id].pending)) return;
    const st = e.shiftKey ? 0.05 : 0.01;
    if (e.key === 'ArrowLeft') { e.preventDefault(); eachPending((p) => { p.x = clamp(p.x - st, -p.w + 0.05, 0.95); }); afterGeom(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); eachPending((p) => { p.x = clamp(p.x + st, -p.w + 0.05, 0.95); }); afterGeom(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); eachPending((p) => { p.y = clamp(p.y - st, -p.h + 0.05, 0.95); }); afterGeom(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); eachPending((p) => { p.y = clamp(p.y + st, -p.h + 0.05, 0.95); }); afterGeom(); }
    else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); eachPending((p) => { p.x = (1 - p.w) / 2; p.y = (1 - p.h) / 2; }); afterGeom(); }
    else if (e.key === '+' || e.key === '=') { e.preventDefault(); eachPending((p) => { p.w = clamp(p.w * 1.05, 0.03, 4); p.h = clamp(p.h * 1.05, 0.03, 4); }); afterGeom(); }
    else if (e.key === '-') { e.preventDefault(); eachPending((p) => { p.w = clamp(p.w / 1.05, 0.03, 4); p.h = clamp(p.h / 1.05, 0.03, 4); }); afterGeom(); }
  });

  /* ============================================================
     DÉMARRAGE
     ============================================================ */
  async function boot() {
    initPreviewLayers();
    bindBank(); bindPanel('s1'); bindPanel('s2'); bindOutputButtons(); bindMixer(); bindTx(); bindCfg(); observeStages();

    await loadLocal();

    IDS.forEach((id) => { state.screens[id].live = { items: [] }; state.screens[id].pending = null; });
    booted = true;
    render();
    broadcastNow();
    saveLocal();

    $('fileVideo').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    $('fileImage').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    $('fileAudio').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    $('btnShare').addEventListener('click', () => { addShare(); });
    $('btnMixer').addEventListener('click', () => toggleMixer());

    window.addEventListener('beforeunload', () => { try { broadcastNow(); } catch (e) {} });

    if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  boot();
})();
