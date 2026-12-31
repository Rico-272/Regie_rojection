/* Régie Projection — utilitaires communs (page régie + fenêtres de sortie) */
(function () {
  'use strict';

  const CH = 'regie-projection-v1';

  function uid() {
    return Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const FONTS = ['Arial', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Georgia', 'Times New Roman', 'Courier New', 'Impact', 'Comic Sans MS'];

  /* ============ Horloge : heure en temps réel, date, compte à rebours ============ */
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  function dateText(d, fmt) {
    const m = MOIS[d.getMonth()], y = d.getFullYear();
    if (fmt === 'short') return pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + y;
    if (fmt === 'long') return d.getDate() + ' ' + m + ' ' + y;
    return cap(JOURS[d.getDay()]) + ' ' + d.getDate() + ' ' + m + ' ' + y;
  }

  function timeText(d, c) {
    let h = d.getHours();
    const m = pad2(d.getMinutes()), s = pad2(d.getSeconds());
    const sec = c && c.sec !== false;
    if (c && c.h12) {
      const suf = h >= 12 ? ' PM' : ' AM';
      h = h % 12; if (h === 0) h = 12;
      return h + ':' + m + (sec ? ':' + s : '') + suf;
    }
    return pad2(h) + ':' + m + (sec ? ':' + s : '');
  }

  function countdownText(d, c) {
    const t = new Date(c.target).getTime();
    if (isNaN(t)) return '--:--:--';
    const diff = t - d.getTime();
    if (diff <= 0) return String(c.done == null ? '' : c.done).trim() || '00:00:00';
    let sec = Math.ceil(diff / 1000);
    const days = Math.floor(sec / 86400); sec -= days * 86400;
    const hh = Math.floor(sec / 3600); sec -= hh * 3600;
    const mm = Math.floor(sec / 60); sec -= mm * 60;
    const val = (days > 0 ? days + ' j ' : '') + pad2(hh) + ':' + pad2(mm) + ':' + pad2(sec);
    const lab = String(c.label == null ? '' : c.label).trim();
    return lab ? lab + ' ' + val : val;
  }

  /* Texte affiché à l'instant 'now' par une source de type clock */
  function clockText(src, now) {
    const c = (src && src.clock) || {};
    const d = (now instanceof Date) ? now : new Date();
    if (c.mode === 'date') return dateText(d, c.dateFmt || 'full');
    if (c.mode === 'countdown') return countdownText(d, c);
    return timeText(d, c);
  }

  function isTextLike(src) { return !!src && (src.kind === 'text' || src.kind === 'clock'); }

  /* Applique le style d'un texte (source de type text ou clock) sur un élément */
  function applyText(el, src) {
    const st = src.style || {};
    const text = src.kind === 'clock' ? clockText(src) : (src.text || '');
    if (el.textContent !== text) el.textContent = text;
    el.style.fontFamily = '"' + (st.family || 'Arial') + '", sans-serif';
    el.style.fontWeight = st.bold ? '800' : '400';
    el.style.fontStyle = st.italic ? 'italic' : 'normal';
    el.style.color = st.color || '#ffffff';
    el.style.textAlign = st.align || 'center';
    el.style.fontSize = 'calc(var(--sh, 100vh) * ' + ((st.size || 8) / 100) + ')';
    el.style.lineHeight = '1.12';
    el.style.whiteSpace = 'pre-wrap';
    el.style.wordBreak = 'break-word';
    el.style.overflowWrap = 'anywhere';
    if (st.bg) {
      el.style.background = st.bg;
      el.style.padding = '0.22em 0.45em';
      el.style.borderRadius = '0.12em';
    } else {
      el.style.background = 'transparent';
      el.style.padding = '0';
      el.style.borderRadius = '0';
    }
  }

  /* Positionne un élément selon la géométrie normalisée de l'instance (0..1) */
  function applyGeometry(el, inst, src) {
    el.style.position = 'absolute';
    el.style.left = (inst.x * 100) + '%';
    el.style.top = (inst.y * 100) + '%';
    el.style.width = (inst.w * 100) + '%';
    if (isTextLike(src)) {
      el.style.height = 'auto';
    } else {
      el.style.height = (inst.h * 100) + '%';
    }
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  /* Rapport largeur/hauteur depuis '16:9' (ou nombre) */
  function arOf(a) {
    if (!a) return 16 / 9;
    if (typeof a === 'number') return a > 0 ? a : 16 / 9;
    const m = String(a).split(':');
    const w = parseFloat(m[0]), h = parseFloat(m[1]);
    if (!w || !h) return 16 / 9;
    return w / h;
  }

  window.Common = { CH, uid, esc, FONTS, applyText, applyGeometry, clamp, arOf, clockText, isTextLike, pad2, cap };
})();
