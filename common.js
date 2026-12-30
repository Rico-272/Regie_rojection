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

  /* Applique le style d'un texte (source de type text) sur un élément */
  function applyText(el, src) {
    const st = src.style || {};
    el.textContent = src.text || '';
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
    if (src && src.kind === 'text') {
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

  window.Common = { CH, uid, esc, FONTS, applyText, applyGeometry, clamp, arOf };
})();
