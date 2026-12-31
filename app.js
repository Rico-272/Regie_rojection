/* Régie Projection — page principale (la régie) — v2
   - les fenêtres de sortie ne montrent QUE le direct (aucun cadre, aucun texte de préparation)
   - la préparation se recadre dans les aperçus de la régie
   - écrans activables/désactivables, écran régie (multiview), audio, partage d'écran */
(function () {
  'use strict';
  const { CH, uid, esc, FONTS, applyText, applyGeometry, clamp, arOf } = window.Common;
  const $ = (id) => document.getElementById(id);
  const IDS = ['s1', 's2'];
  const STORE_KEY = 'regie-projection-v1';

  /* ============================================================
     ÉTAT
     ============================================================ */
  const state = {
    mainId: uid(),
    master: 1,
    view: { show1: true, show2: true, pending: true, labels: true, input: '' },
    screens: {
      s1: { id: 's1', title: 'Écran 1', enabled: true, aspect: '16:9', bg: '#000000', outVol: 1, muted: false, live: { items: [] }, pending: null },
      s2: { id: 's2', title: 'Écran 2', enabled: true, aspect: '16:9', bg: '#000000', outVol: 1, muted: false, live: { items: [] }, pending: null }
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
  const isLiveSrc = (src) => src && (src.kind === 'share' || src.kind === 'camera');
  const isVisual = (src) => src && (src.kind === 'video' || src.kind === 'image' || src.kind === 'gif' || src.kind === 'share' || src.kind === 'camera' || src.kind === 'text' || src.kind === 'clock');
  const isTextLike = (src) => src && (src.kind === 'text' || src.kind === 'clock');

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
          bank: [...sources.values()].filter((s) => s.blobId || s.kind === 'clock').map((s) => ({ id: s.id, kind: s.kind, name: s.name, text: s.text, style: s.style, sig: s.sig, blobId: s.blobId, size: s.size, w: s.w, h: s.h, clock: s.clock })),
          screens: {}
        };
        IDS.forEach((id) => { const s = state.screens[id]; data.screens[id] = { bg: s.bg, outVol: s.outVol, muted: s.muted, enabled: s.enabled !== false, aspect: s.aspect || '16:9' }; });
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
    if (data.view) state.view = Object.assign({ show1: true, show2: true, pending: true, labels: true, input: '' }, data.view);
    IDS.forEach((id) => {
      const s = data.screens && data.screens[id];
      if (s) { state.screens[id].bg = s.bg || '#000000'; state.screens[id].outVol = typeof s.outVol === 'number' ? s.outVol : 1; state.screens[id].muted = !!s.muted; state.screens[id].enabled = s.enabled !== false; state.screens[id].aspect = s.aspect || '16:9'; }
    });
    const bank = Array.isArray(data.bank) ? data.bank : [];
    for (const s of bank) {
      if (s.kind === 'clock') { sources.set(s.id, Object.assign({}, s)); continue; }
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
    return [...sources.values()].map((s) => ({ id: s.id, kind: s.kind, name: s.name, text: s.text, style: s.style, w: s.w, h: s.h, clock: s.clock }));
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
      else if (m.t === 'viewset' && m.to === state.mainId) { if (m.key === 'input') { state.view.input = m.value || ''; saveLocal(); broadcastNow(); } }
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
  function icon(kind) { return kind === 'video' ? '🎬' : kind === 'gif' ? '🌀' : kind === 'text' ? '🅣' : kind === 'clock' ? '🕒' : kind === 'audio' ? '🎵' : kind === 'share' ? '🖥' : kind === 'camera' ? '📷' : '🖼'; }
  function kindLabel(kind) { return kind === 'video' ? 'Vidéo' : kind === 'gif' ? 'GIF' : kind === 'text' ? 'Texte' : kind === 'clock' ? 'Horloge' : kind === 'audio' ? 'Musique' : kind === 'share' ? 'Partage d\'écran' : kind === 'camera' ? 'Caméra' : 'Image'; }
  function fmtSize(n) { if (!n) return ''; if (n > 1048576) return (n / 1048576).toFixed(1) + ' Mo'; if (n > 1024) return Math.round(n / 1024) + ' Ko'; return n + ' o'; }

  function defaultGeom(src, screenId) {
    const sa = screenId ? arOf(state.screens[screenId].aspect) : 16 / 9;
    if (isTextLike(src)) return { x: 0.15, y: 0.36, w: 0.7, h: 0.28 };
    if (src.kind === 'audio') return { x: 0.1, y: 0.45, w: 0.8, h: 0.1 };
    const ar = (src.w && src.h) ? src.w / src.h : 16 / 9;
    const full = (src.kind === 'share' || src.kind === 'camera');
    let w = full ? 1 : 0.7;
    let h = w * sa / ar;
    const maxH = full ? 1 : 0.8;
    if (h > maxH) { h = maxH; w = h * ar / sa; }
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

  /* --- Partage d'une fenêtre / de l'écran complet + caméra --- */
  function trackDims(track) {
    try { const s = track.getSettings ? track.getSettings() : {}; if (s.width && s.height) return { w: s.width, h: s.height }; } catch (e) {}
    return { w: 16, h: 9 };
  }

  async function addShare() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) { toast("Le partage d'écran n'est pas disponible ici (il faut HTTPS et un navigateur récent)"); return; }
    let stream = null;
    try { stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }); }
    catch (e) { return; }
    const track = stream.getVideoTracks()[0];
    if (!track) { stream.getTracks().forEach((t) => t.stop()); return; }
    const id = uid();
    const nm = (track.label || '').trim();
    const d = trackDims(track);
    const src = { id, kind: 'share', name: nm ? ('Partage · ' + nm) : "Partage d'écran", sig: 'share|' + id, stream, w: d.w, h: d.h, live: true };
    sources.set(id, src);
    track.onended = () => stopLiveSource(id);
    saveLocal(); broadcastNow(); render();
    toast('Partage ajouté à la banque (pas encore diffusé) → envoie-le sur un écran, puis Entrée');
  }

  async function addCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { toast('Aucune caméra disponible dans ce navigateur'); return; }
    let stream = null;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }); }
    catch (e) { toast('Caméra refusée ou introuvable'); return; }
    const track = stream.getVideoTracks()[0];
    if (!track) { stream.getTracks().forEach((t) => t.stop()); return; }
    const id = uid();
    const nm = (track.label || '').trim();
    const d = trackDims(track);
    const src = { id, kind: 'camera', name: nm ? ('Caméra · ' + nm) : 'Caméra', sig: 'cam|' + id, stream, w: d.w, h: d.h, live: true };
    sources.set(id, src);
    track.onended = () => stopLiveSource(id);
    saveLocal(); broadcastNow(); render();
    toast('Caméra ajoutée à la banque (pas encore diffusée) → envoie-la sur un écran, puis Entrée');
  }

  function stopLiveSource(id) {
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
    toast(src.kind === 'camera' ? 'Caméra arrêtée' : 'Partage arrêté');
  }

  function dropSource(id) {
    const s = sources.get(id);
    if (!s) return;
    if (isLiveSrc(s)) { stopLiveSource(id); return; }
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
    if (!src || !isLiveSrc(src) || !src.stream) return;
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
      const extra = isLiveSrc(s) ? '<button class="x stop" data-act="stopshare" title="Arrêter">⏹</button>' : '<button class="x" data-act="del" title="Supprimer de la banque">✕</button>';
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
      else if (act === 'stopshare') stopLiveSource(srcId);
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
    const g = defaultGeom(src, id);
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
        if (row) { selected = selected === row.dataset.uid ? null : row.dataset.uid; render(); }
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
    if (isTextLike(src)) { el.classList.add('txt'); applyText(el, src); return { el, srcId: src.id }; }
    if (src.kind === 'video') {
      const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = src.url;
      el.appendChild(v); return { el, video: v, srcId: src.id };
    }
    if (src.kind === 'share' || src.kind === 'camera') {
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
    if (isTextLike(src)) { el.classList.add('txt'); applyText(el, src); }
    else if (src.kind === 'audio') { el.classList.add('pv-audioprep'); el.textContent = '🎵 ' + src.name + ' — en préparation (silencieux)'; }
    else if (src.kind === 'video') { const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = src.url; el.appendChild(v); inner = v; }
    else if (src.kind === 'share' || src.kind === 'camera') { const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.autoplay = true; if (src.stream) v.srcObject = src.stream; el.appendChild(v); inner = v; const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); }
    else { const im = document.createElement('img'); im.src = src.url; im.alt = ''; im.draggable = false; el.appendChild(im); }
    if (src.kind !== 'audio') {
      const hs = isTextLike(src) ? ['e', 'w'] : ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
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
    const fr = card.querySelector('.pv-frame');
    if (fr) fr.style.aspectRatio = String(arOf(scr.aspect));
    stage.style.background = scr.bg;
    const host = pvLive[id];

    const items = scr.live.items.filter((i) => i.on && sources.has(i.srcId));
    const keep = new Set();
    let prevEl = null;
    items.forEach((it) => {
      const src = sources.get(it.srcId);
      if (src.kind === 'audio') return;
      if (!isTextLike(src) && !isLiveSrc(src) && !src.url) return;
      keep.add(it.uid);
      let n = nodes.get(it.uid);
      if (n && n.srcId !== it.srcId) { n.el.remove(); nodes.delete(it.uid); n = null; }
      if (!n) { n = pvMediaNode(it, src); nodes.set(it.uid, n); }
      const want = prevEl ? prevEl.nextSibling : host.firstChild;
      if (n.el !== want) host.insertBefore(n.el, want);
      prevEl = n.el;
      applyGeometry(n.el, it, src);
      n.el.style.opacity = it.op == null ? 1 : it.op;
      if (isTextLike(src)) applyText(n.el, src);
      if (n.video && !n.share) {
        n.video.loop = !!it.loop;
        if (it.paused) { try { n.video.pause(); } catch (e) {} }
        else { const pr = n.video.play(); if (pr && pr.catch) pr.catch(() => {}); }
      }
    });
    items.forEach((it) => {
      const src = sources.get(it.srcId);
      if (src.kind !== 'audio') return;
      keep.add(it.uid);
      let n = nodes.get(it.uid);
      if (!n) { n = pvMediaNode(it, src); nodes.set(it.uid, n); host.appendChild(n.el); }
    });
    [...nodes.keys()].forEach((k) => { if (!keep.has(k)) { nodes.get(k).el.remove(); nodes.delete(k); } });

    /* préparation ou objet masqué sélectionné (fantôme éditable) */
    const tgt = editTarget(id);
    const prepHost = pvPrep[id];
    let en = pvEdit[id];
    if (!tgt) { if (en) { en.remove(); pvEdit[id] = null; } }
    else {
      const p = tgt.item;
      const src = sources.get(p.srcId);
      const ready = src && (isTextLike(src) || isLiveSrc(src) || src.kind === 'audio' || !!src.url);
      if (ready) {
        if (en && (en._uid !== p.uid || en._mode !== tgt.mode)) { en.remove(); en = null; pvEdit[id] = null; }
        if (!en) {
          en = pvEditBuild(p, src);
          if (tgt.mode === 'ghost') en.classList.add('pv-ghost');
          en._mode = tgt.mode;
          en._srcId = src.id;
          en.addEventListener('pointerdown', (e) => startPvDrag(id, e));
          en.addEventListener('wheel', (e) => pvWheel(id, e), { passive: false });
          prepHost.appendChild(en);
          pvEdit[id] = en;
        }
        if (src.kind !== 'audio') {
          applyGeometry(en, p, src);
          if (tgt.mode !== 'ghost') en.style.opacity = p.op == null ? 1 : p.op;
        }
        if (isTextLike(src)) {
          const hs = [...en.querySelectorAll('.h')];
          applyText(en, src);
          hs.forEach((h) => en.appendChild(h));
        }
        if (en._video && src.kind === 'video') {
          en._video.loop = !!p.loop;
          if (p.paused) { try { en._video.pause(); } catch (e) {} }
          else { const pr = en._video.play(); if (pr && pr.catch) pr.catch(() => {}); }
        }
      }
    }
    let vd = stage.querySelector('.pv-void');
    const hasVis = items.some((it) => { const s = sources.get(it.srcId); return s && isVisual(s); });
    if (hasVis || (tgt && en)) { if (vd) vd.remove(); }
    else if (!vd) { vd = document.createElement('span'); vd.className = 'pv-void'; vd.textContent = tgt ? 'PRÉPA (pas encore diffusé)' : 'Écran noir'; stage.appendChild(vd); }
    else vd.textContent = tgt ? 'PRÉPA (pas encore diffusé)' : 'Écran noir';
  }

  /* --- Recadrage dans l'aperçu (préparation ou objet masqué sélectionné) --- */
  function editTarget(id) {
    const scr = state.screens[id];
    if (scr.pending) return { item: scr.pending, mode: 'pending' };
    if (selected) {
      const it = scr.live.items.find((i) => i.uid === selected && !i.on);
      if (it) return { item: it, mode: 'ghost' };
    }
    return null;
  }

  function applyDragGeom(p, s, dx, dy, handle, stageAR) {
    if (!handle) { p.x = clamp(s.x + dx, -s.w + 0.08, 0.92); p.y = clamp(s.y + dy, -s.h + 0.08, 0.92); return; }
    const left = handle.indexOf('w') >= 0, right = handle.indexOf('e') >= 0, top = handle.indexOf('n') >= 0, bottom = handle.indexOf('s') >= 0;
    const src = sources.get(p.srcId) || {};
    if (isTextLike(src)) {
      if (right) p.w = clamp(s.w + dx, 0.03, 4);
      if (left) { const nw = s.w - dx; if (nw >= 0.03) { p.w = Math.min(nw, 4); p.x = s.x + (s.w - p.w); } }
      return;
    }
    /* média : proportions d'origine verrouillées (aucune déformation) */
    const ar = (src.w && src.h) ? src.w / src.h : 16 / 9;
    const sa = stageAR || 16 / 9;
    let nw = s.w, nh = s.h;
    if (right) nw = s.w + dx;
    if (left) nw = s.w - dx;
    if (top) nh = s.h - dy;
    if (bottom) nh = s.h + dy;
    let w;
    if (handle === 'e' || handle === 'w') w = nw;
    else if (handle === 'n' || handle === 's') w = nh * ar / sa;
    else { const c1 = nw, c2 = nh * ar / sa; w = Math.abs(c1 - s.w) >= Math.abs(c2 - s.w) ? c1 : c2; }
    w = clamp(w, 0.03, 4);
    const h = w * sa / ar;
    let x = s.x, y = s.y;
    if (left) x = s.x + (s.w - w); else if (!right) x = s.x + (s.w - w) / 2;
    if (top) y = s.y + (s.h - h); else if (!bottom) y = s.y + (s.h - h) / 2;
    p.w = w; p.h = h; p.x = x; p.y = y;
  }

  function startPvDrag(id, e) {
    const tgt = editTarget(id);
    if (!tgt) return;
    const p = tgt.item;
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
      applyDragGeom(p, s, dx, dy, handle, r.width / r.height);
      applyGeometry(el, p, src);
      broadcast();
    };
    const up = (ev) => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      try { el.releasePointerCapture(ev.pointerId); } catch (err) {}
      broadcastNow(); renderProps();
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  }

  function pvWheel(id, e) {
    const tgt = editTarget(id);
    if (!tgt) return;
    const p = tgt.item;
    const src = sources.get(p.srcId);
    if (!src || src.kind === 'audio') return;
    e.preventDefault();
    const f = e.deltaY < 0 ? 1.06 : 1 / 1.06;
    const cx = p.x + p.w / 2, cy = p.y + p.h / 2;
    const w = clamp(p.w * f, 0.03, 4);
    if (isTextLike(src)) { p.h = p.h * (w / p.w); p.w = w; }
    else { const r = $('prev-' + id).getBoundingClientRect(); const ar = (src.w && src.h) ? src.w / src.h : 16 / 9; p.w = w; p.h = w * (r.width / r.height) / ar; }
    p.x = cx - p.w / 2; p.y = cy - p.h / 2;
    const el = pvEdit[id]; if (el) applyGeometry(el, p, src);
    broadcast(); renderProps();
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
     DIALOGUE HORLOGE (heure en temps réel, date, compte à rebours)
     ============================================================ */
  let ckStyle = { family: 'Arial', size: 8, color: '#ffffff', bold: true, italic: false, align: 'center', bg: '' };

  function ckPad(n) { return (n < 10 ? '0' : '') + n; }

  /* Minuit qui vient (par défaut pour un compte à rebours) */
  function defaultTargetValue() {
    const n = new Date();
    const d = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 0);
    return d.getFullYear() + '-' + ckPad(d.getMonth() + 1) + '-' + ckPad(d.getDate()) + 'T' + ckPad(d.getHours()) + ':' + ckPad(d.getMinutes());
  }

  function clockName(src) {
    const c = src.clock || {};
    if (c.mode === 'date') return 'Date';
    if (c.mode === 'countdown') { const l = (c.label || '').trim(); return l ? ('Décompte · ' + l.slice(0, 22)) : 'Compte à rebours'; }
    return 'Horloge';
  }

  function clockCfgFromDlg() {
    return {
      mode: $('ckMode').value,
      sec: $('ckSec').checked,
      h12: $('ckH12').checked,
      dateFmt: $('ckFmt').value,
      target: $('ckTarget').value || defaultTargetValue(),
      label: $('ckLabel').value.trim(),
      done: $('ckDone').value.trim()
    };
  }

  function readCk() {
    ckStyle = {
      family: $('ckFont').value, size: +$('ckSize').value, color: $('ckColor').value,
      bold: $('ckBold').checked, italic: $('ckItalic').checked, align: $('ckAlign').value,
      bg: $('ckBgOn').checked ? $('ckBg').value : ''
    };
    $('ckSizeOut').textContent = ckStyle.size + ' %';
    const mode = $('ckMode').value;
    $('ckSecRow').classList.toggle('hidden', mode !== 'time');
    $('ckH12Row').classList.toggle('hidden', mode !== 'time');
    $('ckFmtRow').classList.toggle('hidden', mode !== 'date');
    ['ckTargetRow', 'ckLabelRow', 'ckDoneRow'].forEach((id) => $(id).classList.toggle('hidden', mode !== 'countdown'));
    if (mode === 'countdown' && !$('ckTarget').value) $('ckTarget').value = defaultTargetValue();
    applyText($('ckPreview'), { kind: 'clock', clock: clockCfgFromDlg(), style: ckStyle });
  }
  function openClock() { $('clockDlg').classList.remove('hidden'); readCk(); }
  function closeClock() { $('clockDlg').classList.add('hidden'); }

  function bindClock() {
    $('ckFont').innerHTML = FONTS.map((f) => '<option value="' + f + '">' + f + '</option>').join('');
    if (!$('ckTarget').value) $('ckTarget').value = defaultTargetValue();
    ['ckMode', 'ckSec', 'ckH12', 'ckFmt', 'ckTarget', 'ckLabel', 'ckDone', 'ckFont', 'ckSize', 'ckColor', 'ckBold', 'ckItalic', 'ckAlign', 'ckBgOn', 'ckBg'].forEach((id) => $(id).addEventListener('input', readCk));
    $('ckMode').addEventListener('change', readCk);
    $('btnClock').addEventListener('click', openClock);
    $('ckCancel').addEventListener('click', closeClock);
    $('clockDlg').addEventListener('mousedown', (e) => { if (e.target === $('clockDlg')) closeClock(); });
    $('ckAdd').addEventListener('click', () => {
      readCk();
      const id = uid();
      const src = { id, kind: 'clock', name: '', sig: 'clock|' + id, clock: clockCfgFromDlg(), style: Object.assign({}, ckStyle), w: 0, h: 0 };
      src.name = clockName(src);
      sources.set(id, src);
      closeClock();
      saveLocal(); broadcastNow(); renderBank();
      toast('Horloge « ' + src.name + ' » ajoutée à la banque (pas encore diffusée) → envoie-la sur un écran, puis Entrée');
    });
  }

  /* ============================================================
     RÉGLAGES (écrans actifs + écran régie)
     ============================================================ */
  const FORMATS = [['16:9', '16:9 · standard'], ['16:10', '16:10'], ['4:3', '4:3'], ['5:4', '5:4'], ['1:1', '1:1 · carré'], ['21:9', '21:9 · ultra-large'], ['9:16', '9:16 · vertical'], ['2:1', '2:1'], ['5:3', '5:3']];

  function buildFormatSelects() {
    const opts = FORMATS.map((f) => '<option value="' + f[0] + '">' + f[1] + '</option>').join('');
    $('fs1').innerHTML = opts; $('fs2').innerHTML = opts;
  }

  function buildInputOptions() {
    const sel = $('cfgInput');
    const cur = state.view.input || '';
    let h = '<option value="">Aucune</option><option value="prep:s1">Préparation · Écran 1</option><option value="prep:s2">Préparation · Écran 2</option>';
    sources.forEach((s) => { if (!isLiveSrc(s)) h += '<option value="' + s.id + '">' + esc(s.name) + '</option>'; });
    sel.innerHTML = h;
    sel.value = cur;
    if (sel.value !== cur) sel.value = '';
  }

  function syncCfgUI() {
    $('cfgS1').checked = isEnabled('s1');
    $('cfgS2').checked = isEnabled('s2');
    $('fs1').value = FORMATS.some((f) => f[0] === state.screens.s1.aspect) ? state.screens.s1.aspect : '16:9';
    $('fs2').value = FORMATS.some((f) => f[0] === state.screens.s2.aspect) ? state.screens.s2.aspect : '16:9';
    $('cfgShow1').checked = state.view.show1 !== false;
    $('cfgShow2').checked = state.view.show2 !== false;
    $('cfgPending').checked = state.view.pending !== false;
    $('cfgLabels').checked = state.view.labels !== false;
    buildInputOptions();
  }

  function setScreenEnabled(id, on) {
    state.screens[id].enabled = !!on;
    if (!on && state.screens[id].pending) state.screens[id].pending = null;
    saveLocal(); broadcastNow(); render();
    toast(state.screens[id].title + (on ? ' activé' : ' désactivé — ses outils sont masqués'));
  }

  function bindCfg() {
    buildFormatSelects();
    $('btnCfg').addEventListener('click', () => { syncCfgUI(); $('cfgDlg').classList.remove('hidden'); });
    $('cfgClose').addEventListener('click', () => $('cfgDlg').classList.add('hidden'));
    $('cfgDlg').addEventListener('mousedown', (e) => { if (e.target === $('cfgDlg')) $('cfgDlg').classList.add('hidden'); });
    $('cfgS1').addEventListener('change', (e) => setScreenEnabled('s1', e.target.checked));
    $('cfgS2').addEventListener('change', (e) => setScreenEnabled('s2', e.target.checked));
    ['fs1:s1', 'fs2:s2'].forEach((pair) => { const p = pair.split(':'); $(p[0]).addEventListener('change', (e) => { state.screens[p[1]].aspect = e.target.value; saveLocal(); broadcastNow(); render(); }); });
    const map = { cfgShow1: 'show1', cfgShow2: 'show2', cfgPending: 'pending', cfgLabels: 'labels' };
    Object.keys(map).forEach((elId) => $(elId).addEventListener('change', (e) => { state.view[map[elId]] = e.target.checked; saveLocal(); broadcastNow(); }));
    $('cfgInput').addEventListener('change', (e) => { state.view.input = e.target.value; saveLocal(); broadcastNow(); render(); });
    $('cfgOpenView').addEventListener('click', () => ensureRegieView());
    $('btnRegie').addEventListener('click', () => ensureRegieView());
  }

  /* ============================================================
     PANNEAU PROPRIÉTÉS
     ============================================================ */
  function selectedRef() {
    for (const id of IDS) {
      const scr = state.screens[id];
      if (scr.pending && scr.pending.uid === selected) return { id, item: scr.pending, pending: true };
      const it = scr.live.items.find((i) => i.uid === selected);
      if (it) return { id, item: it, pending: false };
    }
    return null;
  }

  function updatePropValues(box, it) {
    box.querySelectorAll('[data-prop]').forEach((el) => {
      if (document.activeElement === el) return;
      const k = el.dataset.prop;
      if (k === 'on' || k === 'paused' || k === 'loop') { el.checked = !!it[k]; return; }
      let v = 0;
      if (k === 'x' || k === 'y' || k === 'w' || k === 'h') v = Math.round(it[k] * 100);
      else if (k === 'op') v = Math.round((it.op == null ? 1 : it.op) * 100);
      else if (k === 'vol') v = Math.round((it.vol == null ? 1 : it.vol) * 100);
      el.value = v;
    });
    const csrc = sources.get(it.srcId) || {};
    box.querySelectorAll('[data-cprop]').forEach((el) => {
      if (document.activeElement === el) return;
      const k = el.dataset.cprop; const c = csrc.clock || {};
      if (k === 'sec') el.checked = c.sec !== false;
      else if (k === 'h12') el.checked = !!c.h12;
      else if (k === 'mode') el.value = c.mode || 'time';
      else if (k === 'dateFmt') el.value = c.dateFmt || 'full';
      else el.value = c[k] || '';
    });
  }

  function renderProps() {
    const box = $('propPanel');
    if (!box) return;
    if (box.contains(document.activeElement)) return; /* on ne reconstruit pas pendant la saisie */
    const ref = selectedRef();
    if (!ref) { if (box._sig !== 'none') { box._sig = 'none'; box.innerHTML = '<div class="prophead"><span>Propriétés</span></div><div class="empty small">Sélectionne un objet (une ligne de la liste, un fantôme dans l\'aperçu ou une préparation) pour régler ses propriétés.</div>'; } return; }
    const it = ref.item; const src = sources.get(it.srcId) || { kind: 'image', name: '?' };
    const sig = it.uid + '|' + src.kind + '|' + (isTextLike(src) ? JSON.stringify(src.style || {}) + (src.text || '') + JSON.stringify(src.clock || {}) : '') + '|' + (it.on ? 1 : 0) + '|' + (it.paused ? 1 : 0) + '|' + (it.loop ? 1 : 0) + '|' + (ref.pending ? 'p' : 'l');
    if (box._sig === sig) { updatePropValues(box, it); return; }
    box._sig = sig;
    const pct = (v) => Math.round(v * 100);
    let h = '<div class="prophead"><span>Propriétés</span><span class="propname">' + icon(src.kind) + ' ' + esc(src.name) + '</span></div>';
    h += '<div class="prop-tags"><span class="ptag ' + (ref.pending ? 'prep' : 'diff') + '">' + (ref.pending ? 'En préparation' : 'Diffusé') + '</span><span class="ptag">' + kindLabel(src.kind) + '</span>' + (it.on ? '' : '<span class="ptag warn">Masqué</span>') + '</div>';
    h += '<div class="prop-grid">' +
      '<label>X <input type="number" data-prop="x" min="-100" max="200" step="1" value="' + pct(it.x) + '"> %</label>' +
      '<label>Y <input type="number" data-prop="y" min="-100" max="200" step="1" value="' + pct(it.y) + '"> %</label>' +
      '<label>Largeur <input type="number" data-prop="w" min="1" max="400" step="1" value="' + pct(it.w) + '"> %</label>' +
      '<label>Hauteur <input type="number" data-prop="h" min="1" max="400" step="1" value="' + pct(it.h) + '"> %</label>' +
      '<label>Opacité <input type="number" data-prop="op" min="0" max="100" step="5" value="' + Math.round((it.op == null ? 1 : it.op) * 100) + '"> %</label>' +
      (hasPlay(src) ? '<label>Volume <input type="number" data-prop="vol" min="0" max="150" step="5" value="' + Math.round((it.vol == null ? 1 : it.vol) * 100) + '"> %</label>' : '') +
      '</div>';
    h += '<div class="prop-checks"><label class="chk"><input type="checkbox" data-prop="on"' + (it.on ? ' checked' : '') + '> Visible à l\'écran</label>' +
      (hasPlay(src) ? '<label class="chk"><input type="checkbox" data-prop="paused"' + (it.paused ? ' checked' : '') + '> En pause</label><label class="chk"><input type="checkbox" data-prop="loop"' + (it.loop ? ' checked' : '') + '> Lire en boucle</label>' : '') + '</div>';
    h += '<div class="prop-btns"><button class="btn sm" data-pact="center">Centrer</button><button class="btn sm" data-pact="fit">Ajuster</button><button class="btn sm" data-pact="fill">Plein écran</button></div>';
    if (isTextLike(src)) {
      const st = src.style || {};
      h += '<div class="prop-sec">' + (src.kind === 'clock' ? 'Style du texte' : 'Texte') + '</div>' +
        (src.kind === 'text' ? '<textarea data-tprop="text" rows="2">' + esc(src.text || '') + '</textarea>' : '') +
        '<div class="prop-grid">' +
        '<label>Taille <input type="number" data-tprop="size" min="1" max="60" step="1" value="' + (st.size || 8) + '"> %</label>' +
        '<label>Couleur <input type="color" data-tprop="color" value="' + esc(st.color || '#ffffff') + '"></label>' +
        '<label>Police<select data-tprop="family">' + FONTS.map((f) => '<option' + (f === (st.family || 'Arial') ? ' selected' : '') + '>' + f + '</option>').join('') + '</select></label>' +
        '<label>Alignement<select data-tprop="align"><option value="left"' + (st.align === 'left' ? ' selected' : '') + '>Gauche</option><option value="center"' + (st.align !== 'left' && st.align !== 'right' ? ' selected' : '') + '>Centré</option><option value="right"' + (st.align === 'right' ? ' selected' : '') + '>Droite</option></select></label>' +
        '</div>' +
        '<div class="prop-checks"><label class="chk"><input type="checkbox" data-tprop="bold"' + (st.bold ? ' checked' : '') + '> Gras</label><label class="chk"><input type="checkbox" data-tprop="italic"' + (st.italic ? ' checked' : '') + '> Italique</label><label class="chk"><input type="checkbox" data-tprop="bgOn"' + (st.bg ? ' checked' : '') + '> Fond</label><label>Couleur du fond <input type="color" data-tprop="bg" value="' + esc(st.bg || '#000000') + '"></label></div>';
    }
    if (src.kind === 'clock') {
      const c = src.clock || {};
      const mode = c.mode === 'date' ? 'date' : (c.mode === 'countdown' ? 'countdown' : 'time');
      h += '<div class="prop-sec">Horloge</div>' +
        '<div class="prop-grid">' +
        '<label>Affichage<select data-cprop="mode"><option value="time"' + (mode === 'time' ? ' selected' : '') + '>Heure en temps réel</option><option value="date"' + (mode === 'date' ? ' selected' : '') + '>Date</option><option value="countdown"' + (mode === 'countdown' ? ' selected' : '') + '>Compte à rebours</option></select></label>' +
        (mode === 'date' ? '<label>Format<select data-cprop="dateFmt"><option value="full"' + ((c.dateFmt || 'full') === 'full' ? ' selected' : '') + '>Complète (jeudi 31 décembre 2026)</option><option value="long"' + (c.dateFmt === 'long' ? ' selected' : '') + '>Sans le jour (31 décembre 2026)</option><option value="short"' + (c.dateFmt === 'short' ? ' selected' : '') + '>Numérique (31/12/2026)</option></select></label>' : '') +
        (mode === 'countdown' ? '<label>Échéance (date et heure)<input type="datetime-local" data-cprop="target" value="' + esc(c.target || '') + '"></label>' : '') +
        '</div>' +
        (mode === 'time' ? '<div class="prop-checks"><label class="chk"><input type="checkbox" data-cprop="sec"' + (c.sec !== false ? ' checked' : '') + '> Secondes</label><label class="chk"><input type="checkbox" data-cprop="h12"' + (c.h12 ? ' checked' : '') + '> Format 12 h (AM/PM)</label></div>' : '') +
        (mode === 'countdown' ? '<div class="prop-grid"><label>Texte avant (facultatif)<input type="text" data-cprop="label" maxlength="40" value="' + esc(c.label || '') + '"></label><label>Texte à l’échéance<input type="text" data-cprop="done" maxlength="40" value="' + esc(c.done || '') + '"></label></div><p class="prop-note">Une fois l’échéance passée, le texte « à l’échéance » remplace le compte ; laisse-le vide pour rester à 00:00:00.</p>' : '');
    }
    box.innerHTML = h;
  }

  function bindProps() {
    const box = $('propPanel');
    const onChange = (e) => {
      const el = e.target;
      if (!el.dataset || (!el.dataset.prop && !el.dataset.tprop && !el.dataset.cprop)) return;
      const ref = selectedRef(); if (!ref) return;
      const it = ref.item; const src = sources.get(it.srcId); if (!src) return;
      if (el.dataset.prop) {
        const k = el.dataset.prop;
        if (k === 'on' || k === 'paused' || k === 'loop') it[k] = el.checked;
        else {
          const v = parseFloat(el.value); if (isNaN(v)) return;
          if (k === 'x') it.x = v / 100; else if (k === 'y') it.y = v / 100;
          else if (k === 'w') it.w = clamp(v / 100, 0.02, 4); else if (k === 'h') it.h = clamp(v / 100, 0.02, 4);
          else if (k === 'op') it.op = clamp(v / 100, 0, 1);
          else if (k === 'vol') it.vol = clamp(v / 100, 0, 1.5);
        }
        saveLocal(); broadcast(); renderPreview(ref.id); renderScreens();
        return;
      }
      if (el.dataset.tprop) {
        const k = el.dataset.tprop;
        src.style = src.style || {};
        if (k === 'text') { src.text = el.value; src.name = (el.value.replace(/\s+/g, ' ').slice(0, 26) || src.name); }
        else if (k === 'size') src.style.size = clamp(parseFloat(el.value) || 8, 1, 60);
        else if (k === 'color') src.style.color = el.value;
        else if (k === 'family') src.style.family = el.value;
        else if (k === 'align') src.style.align = el.value;
        else if (k === 'bold') src.style.bold = el.checked;
        else if (k === 'italic') src.style.italic = el.checked;
        else if (k === 'bgOn') src.style.bg = el.checked ? (src.style.bg || '#000000') : '';
        else if (k === 'bg') { src.style.bg = el.value; }
        saveLocal(); broadcast(); renderPreview(ref.id); renderScreens(); renderBank();
        return;
      }
      if (el.dataset.cprop) {
        const k = el.dataset.cprop;
        src.clock = src.clock || {};
        if (k === 'mode') src.clock.mode = el.value;
        else if (k === 'dateFmt') src.clock.dateFmt = el.value;
        else if (k === 'sec') src.clock.sec = el.checked;
        else if (k === 'h12') src.clock.h12 = el.checked;
        else if (k === 'target') src.clock.target = el.value || defaultTargetValue();
        else if (k === 'label' || k === 'done') src.clock[k] = el.value;
        src.name = clockName(src);
        saveLocal(); broadcast(); renderPreview(ref.id); renderScreens(); renderBank();
        if (el.tagName === 'SELECT') el.blur();
        box._sig = ''; renderProps();
        return;
      }
    };
    box.addEventListener('input', onChange);
    box.addEventListener('change', onChange);
    box.addEventListener('focusout', () => { setTimeout(() => { if (!box.contains(document.activeElement)) { box._sig = ''; renderProps(); } }, 0); });
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pact]'); if (!b) return;
      const ref = selectedRef(); if (!ref) return;
      const it = ref.item; const src = sources.get(it.srcId) || {};
      const sa = arOf(state.screens[ref.id].aspect);
      const act = b.dataset.pact;
      if (act === 'center') { it.x = (1 - it.w) / 2; it.y = (1 - it.h) / 2; }
      else if (act === 'fill') { it.x = 0; it.y = 0; it.w = 1; it.h = 1; }
      else if (act === 'fit') {
        if (src.kind === 'audio') return;
        if (isTextLike(src)) { it.w = 0.9; it.x = 0.05; }
        else { const ar = (src.w && src.h) ? src.w / src.h : 16 / 9; let w = 1, h = w * sa / ar; if (h > 1) { h = 1; w = h * ar / sa; } it.w = w; it.h = h; it.x = (1 - w) / 2; it.y = (1 - h) / 2; }
      }
      saveLocal(); broadcast(); renderPreview(ref.id); renderProps(); box._sig = '';
      renderProps();
    });
  }

  /* horloges : heure, date et décompte recalculés en continu dans les aperçus */
  setInterval(() => {
    if (!booted) return;
    IDS.forEach((id) => {
      if (!isEnabled(id)) return;
      pvNodes[id].forEach((n) => {
        const s = sources.get(n.srcId);
        if (s && s.kind === 'clock') applyText(n.el, s);
      });
      const en = pvEdit[id];
      if (en) { const s = sources.get(en._srcId); if (s && s.kind === 'clock') applyText(en, s); }
    });
  }, 250);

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
    renderProps();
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
    $('ckPreview').style.setProperty('--sh', '190px');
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
      if (!$('clockDlg').classList.contains('hidden')) { closeClock(); return; }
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
    bindBank(); bindPanel('s1'); bindPanel('s2'); bindOutputButtons(); bindMixer(); bindTx(); bindClock(); bindCfg(); bindProps(); observeStages();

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
    $('btnCam').addEventListener('click', () => { addCamera(); });
    $('btnMixer').addEventListener('click', () => toggleMixer());

    window.addEventListener('beforeunload', () => { try { broadcastNow(); } catch (e) {} });

    if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  boot();
})();
