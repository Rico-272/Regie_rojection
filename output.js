/* Régie Projection — fenêtre de sortie (v2) : n'affiche QUE le direct, aucun cadre ni texte de préparation */
(function () {
  'use strict';
  const { CH, applyText, applyGeometry, arOf } = window.Common;
  const qs = new URLSearchParams(location.search);
  const OUT = qs.get('out') === 's2' ? 's2' : 's1';
  const $ = (id) => document.getElementById(id);
  const stage = $('stage'), liveLayer = $('live'), hint = $('hint'), soundBtn = $('soundbtn');
  const bc = new BroadcastChannel(CH);

  document.title = 'Sortie · ' + (OUT === 's1' ? 'Écran 1' : 'Écran 2');

  let mainId = null;
  let stateMsg = null;
  let metas = [];
  let scr = null;
  const sources = new Map();   // id -> meta + url
  const nodes = new Map();     // uid -> {el, media (element), video?, audio?, srcId, gain, analyser, wired}
  const shares = new Map();    // shareId -> {stream, pc, cands}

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
    dbGet(id).then((blob) => { s.loading = false; if (blob) { s.url = URL.createObjectURL(blob); scheduleRender(); } }).catch(() => { s.loading = false; });
  }

  /* ============ Audio ============ */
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
    if (!actx || !n.media || n.wired) return;
    try {
      const srcNode = actx.createMediaElementSource(n.media);
      const g = actx.createGain();
      const an = actx.createAnalyser();
      an.fftSize = 512; an.smoothingTimeConstant = 0.3;
      srcNode.connect(g); g.connect(an); g.connect(outGain);
      n.gain = g; n.analyser = an; n.buf = new Float32Array(an.fftSize); n.wired = true;
      applyVolumes();
    } catch (e) { n.wired = false; }
  }
  function running() { return !!actx && actx.state === 'running'; }
  function updateSoundBtn() { soundBtn.classList.toggle('hidden', !actx || running() || !stateMsg || !scr || scr.enabled === false); }
  function unlockAudio() {
    ensureGraph();
    if (actx && actx.state !== 'running') actx.resume().then(() => { applyVolumes(); updateSoundBtn(); }).catch(() => {});
  }
  function applyVolumes() {
    if (actx) {
      if (outGain) outGain.gain.value = scr ? (scr.muted ? 0 : scr.outVol) : 1;
      if (masterGain) masterGain.gain.value = (stateMsg && typeof stateMsg.master === 'number') ? stateMsg.master : 1;
    }
    const rn = running();
    if (!scr) return;
    scr.live.items.forEach((it) => {
      const n = nodes.get(it.uid);
      if (!n || !n.media) return;
      n.media.muted = !rn;
      if (n.gain) n.gain.gain.value = it.muted ? 0 : (it.vol == null ? 1 : it.vol);
    });
  }

  /* ============ Éléments ============ */
  function build(it, src) {
    const el = document.createElement('div');
    el.className = 'live-item';
    if (src.kind === 'text' || src.kind === 'clock') { el.classList.add('txt'); applyText(el, src); return { el, srcId: src.id, clock: src.kind === 'clock' }; }
    if (src.kind === 'video') {
      const v = document.createElement('video'); v.playsInline = true; v.preload = 'auto'; v.src = src.url; v.muted = true;
      el.appendChild(v); return { el, media: v, video: v, srcId: src.id };
    }
    if (src.kind === 'audio') {
      el.classList.add('audiolayer');
      const a = document.createElement('audio'); a.preload = 'auto'; a.src = src.url; a.muted = true;
      el.appendChild(a); return { el, media: a, audio: a, srcId: src.id };
    }
    if (src.kind === 'share' || src.kind === 'camera') {
      const v = document.createElement('video'); v.playsInline = true; v.autoplay = true; v.muted = true;
      v.srcObject = shares.get(src.id) ? shares.get(src.id).stream : null;
      el.classList.add('share'); el.appendChild(v);
      return { el, video: v, srcId: src.id, share: true };
    }
    const im = document.createElement('img'); im.src = src.url; im.alt = ''; el.appendChild(im);
    return { el, srcId: src.id };
  }
  function playSafe(m) {
    if (!m) return;
    const p = m.play();
    if (p && p.catch) p.catch(() => { if (!running()) { m.muted = true; const p2 = m.play(); if (p2 && p2.catch) p2.catch(() => {}); } });
  }
  function destroyNode(n) {
    if (n.video) { try { n.video.pause(); } catch (e) {} if (!n.share) { n.video.removeAttribute('src'); n.video.load(); } else { n.video.srcObject = null; } }
    if (n.audio) { try { n.audio.pause(); n.audio.removeAttribute('src'); n.audio.load(); } catch (e) {} }
    try { if (n.gain) n.gain.disconnect(); } catch (e) {}
    try { if (n.analyser) n.analyser.disconnect(); } catch (e) {}
    n.el.remove();
  }

  function clearLive() {
    [...nodes.keys()].forEach((k) => { destroyNode(nodes.get(k)); nodes.delete(k); });
  }

  function syncLive() {
    if (!scr) return;
    const items = scr.live.items.filter((it) => it.on && sources.get(it.srcId));
    const keep = new Set();
    let prevEl = null;
    items.forEach((it) => {
      const src = sources.get(it.srcId);
      if (src.kind === 'video' || src.kind === 'audio' || src.kind === 'image' || src.kind === 'gif') { if (!src.url) { loadUrl(src.id); return; } }
      if (src.kind === 'share' || src.kind === 'camera') { if (!shares.has(src.id)) return; }
      keep.add(it.uid);
      let n = nodes.get(it.uid);
      if (n && n.srcId !== it.srcId) { destroyNode(n); nodes.delete(it.uid); n = null; }
      if (!n) {
        n = build(it, src);
        nodes.set(it.uid, n);
        if (n.media) { ensureGraph(); wireAudio(n); }
      }
      const want = prevEl ? prevEl.nextSibling : liveLayer.firstChild;
      if (n.el !== want) liveLayer.insertBefore(n.el, want);
      prevEl = n.el;
      applyGeometry(n.el, it, src);
      n.el.style.opacity = it.op == null ? 1 : it.op;
      if (src.kind === 'text' || src.kind === 'clock') applyText(n.el, src);
      if (n.share && n.video && n.video.srcObject === null && shares.get(src.id)) { n.video.srcObject = shares.get(src.id).stream; playSafe(n.video); }
      if (n.video && !n.share) { if (it.paused) { try { n.video.pause(); } catch (e) {} } else if (n.video.paused && !n.video.ended) playSafe(n.video); }
      if (n.audio) { if (it.paused) { try { n.audio.pause(); } catch (e) {} } else if (n.audio.paused && !n.audio.ended) playSafe(n.audio); }
    });
    [...nodes.keys()].forEach((k) => { if (!keep.has(k)) { destroyNode(nodes.get(k)); nodes.delete(k); } });
    applyVolumes();
  }

  /* ============partage d'écran : réception WebRTC ============ */
  function shareBye(id) {
    const s = shares.get(id);
    if (s) { try { s.pc && s.pc.close(); } catch (e) {} shares.delete(id); scheduleRender(); }
  }
  function handleOffer(m) {
    const id = m.share;
    let sh = shares.get(id);
    if (sh) { try { sh.pc && sh.pc.close(); } catch (e) {} }
    sh = { stream: null, pc: null, cands: [] };
    shares.set(id, sh);
    try {
      const pc = new RTCPeerConnection({ iceServers: [] });
      sh.pc = pc;
      pc.onicecandidate = (e) => { if (e.candidate) bc.postMessage({ t: 'rtc-ice', from: OUT, to: m.from, share: id, cand: e.candidate }); };
      pc.ontrack = (e) => {
        if (e.streams && e.streams[0]) sh.stream = e.streams[0];
        else { if (!sh.stream) sh.stream = new MediaStream(); sh.stream.addTrack(e.track); }
        scheduleRender();
      };
      pc.setRemoteDescription(m.sdp).then(() => { (sh.cands || []).forEach((c) => pc.addIceCandidate(c).catch(() => {})); sh.cands = []; return pc.createAnswer(); })
        .then((a) => pc.setLocalDescription(a))
        .then(() => bc.postMessage({ t: 'rtc-answer', from: OUT, to: m.from, share: id, sdp: pc.localDescription }))
        .catch(() => {});
    } catch (e) {}
  }
  function handleIce(m) {
    const sh = shares.get(m.share);
    if (!sh || !sh.pc) return;
    if (sh.pc.remoteDescription) sh.pc.addIceCandidate(m.cand).catch(() => {});
    else sh.cands.push(m.cand);
  }

  /* horloges : le texte (heure, date, décompte) est recalculé en continu, sans bordure ni texte ajouté */
  setInterval(() => {
    nodes.forEach((n) => {
      if (!n.clock) return;
      const s = sources.get(n.srcId);
      if (s) applyText(n.el, s);
    });
  }, 250);

  let rafPending = false;
  function scheduleRender() { if (rafPending) return; rafPending = true; requestAnimationFrame(() => { rafPending = false; render(); }); }

  function fullStage() { stage.style.left = '0'; stage.style.top = '0'; stage.style.width = '100vw'; stage.style.height = '100vh'; stage.style.setProperty('--sw', '100vw'); stage.style.setProperty('--sh', '100vh'); }
  function fitStage(s) {
    const sa = arOf(s && s.aspect);
    const W = window.innerWidth, H = window.innerHeight;
    let w = W, h = W / sa;
    if (h > H) { h = H; w = H * sa; }
    stage.style.left = ((W - w) / 2) + 'px'; stage.style.top = ((H - h) / 2) + 'px';
    stage.style.width = w + 'px'; stage.style.height = h + 'px';
    stage.style.setProperty('--sw', w + 'px'); stage.style.setProperty('--sh', h + 'px');
  }

  function render() {
    if (!stateMsg || !scr) { fullStage(); hint.textContent = 'En attente de la régie… Ouvre la page principale et clique sur « Sortie ' + (OUT === 's1' ? '1' : '2') + ' ».'; hint.classList.remove('hidden'); stage.style.background = '#000'; clearLive(); return; }
    if (scr.enabled === false) { fullStage(); hint.textContent = 'Écran désactivé dans la régie'; hint.classList.remove('hidden'); stage.style.background = '#000'; clearLive(); updateSoundBtn(); return; }
    hint.classList.add('hidden');
    stage.style.background = scr.bg || '#000000';
    fitStage(scr);
    syncLive();
    applyVolumes();
    updateSoundBtn();
  }

  bc.onmessage = (e) => {
    const m = e.data || {};
    if (m.t === 'ping') { bc.postMessage({ t: 'pong', from: OUT, to: m.from }); return; }
    if (m.t === 'rtc-offer' && m.to === OUT) { handleOffer(m); return; }
    if (m.t === 'rtc-ice' && m.to === OUT) { handleIce(m); return; }
    if (m.t === 'state' && (m.to === 'outputs' || m.to === OUT)) {
      if (m.from === OUT) return;
      mainId = m.from;
      stateMsg = { screens: m.screens, master: m.master, view: m.view };
      metas = m.sources || [];
      metas.forEach((mt) => {
        if (!sources.has(mt.id)) sources.set(mt.id, Object.assign({}, mt, { url: null }));
        else Object.assign(sources.get(mt.id), { kind: mt.kind, name: mt.name, text: mt.text, style: mt.style, clock: mt.clock });
      });
      const metaIds = new Set(metas.map((x) => x.id));
      [...sources.keys()].forEach((k) => { if (!metaIds.has(k)) { const s = sources.get(k); if (s.url) URL.revokeObjectURL(s.url); sources.delete(k); } });
      [...shares.keys()].forEach((k) => { if (!metaIds.has(k)) shareBye(k); });
      scr = m.screens[OUT];
      if (typeof m.master === 'number') stateMsg.master = m.master;
      /* demander les partages d'écran pas encore reçus */
      metas.forEach((mt) => { if ((mt.kind === 'share' || mt.kind === 'camera') && !shares.has(mt.id)) bc.postMessage({ t: 'share-hello', from: OUT, to: mainId, share: mt.id }); });
      scheduleRender();
    }
  };

  bc.postMessage({ t: 'hello', from: OUT });
  setTimeout(() => { if (!stateMsg) bc.postMessage({ t: 'hello', from: OUT }); }, 400);
  setTimeout(() => { if (!stateMsg) bc.postMessage({ t: 'hello', from: OUT }); }, 1200);
  setTimeout(() => { if (!stateMsg) bc.postMessage({ t: 'hello', from: OUT }); }, 2500);

  setInterval(() => {
    if (!running() || !scr) return;
    const by = {};
    nodes.forEach((n) => {
      if (!n.analyser) return;
      n.analyser.getFloatTimeDomainData(n.buf);
      let sum = 0;
      for (let i = 0; i < n.buf.length; i++) sum += n.buf[i] * n.buf[i];
      by[n.srcId] = Math.sqrt(sum / n.buf.length);
    });
    bc.postMessage({ t: 'peaks', from: OUT, to: mainId, by });
  }, 80);

  soundBtn.addEventListener('click', (e) => { e.stopPropagation(); unlockAudio(); });
  document.addEventListener('pointerdown', () => { if (actx && actx.state !== 'running') unlockAudio(); }, true);
  document.addEventListener('keydown', () => { if (actx && actx.state !== 'running') unlockAudio(); }, true);

  window.addEventListener('resize', () => { if (scr && stateMsg) render(); });
  render();
})();
