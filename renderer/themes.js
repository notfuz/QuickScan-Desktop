'use strict';
// Theme registry. To add a theme:
//   1. add an entry here (id, name, blurb and, if it has them, variants),
//   2. add its colours and styling in style.css under [data-theme="id"] (and [data-variant="..."]),
//   3. drop its icons in build/icons as <id>.png, or <id>-<variant>.png when it has variants.
// The picker, Settings and the window icon pick it up from there.
const QS_THEMES = [
  { id: 'night', name: 'Night', blurb: 'Dark, flat and bold. The default.', variants: null },
  { id: 'classic', name: 'Classic', blurb: 'The original QuickScan look.', variants: [['light', 'Light'], ['dark', 'Dark']] },
];
const QS_DEFAULT = { theme: 'night', variant: 'light' };

function qsNormalize(theme, variant) {
  const t = QS_THEMES.find((x) => x.id === theme) || QS_THEMES.find((x) => x.id === QS_DEFAULT.theme);
  const v = t.variants ? (t.variants.some(([id]) => id === variant) ? variant : t.variants[0][0]) : null;
  return { theme: t.id, variant: v };
}
// Every look a user can pick: one per theme, or one per variant when a theme has variants.
function qsLooks() {
  return QS_THEMES.flatMap((t) => (t.variants
    ? t.variants.map(([v, label]) => ({ theme: t.id, variant: v, name: t.name + ' ' + label, blurb: t.blurb }))
    : [{ theme: t.id, variant: null, name: t.name, blurb: t.blurb }]));
}
const qsIconKey = (theme, variant) => theme + (variant ? '-' + variant : '');
function qsSet(el, theme, variant) {
  const n = qsNormalize(theme, variant);
  el.dataset.theme = n.theme;
  if (n.variant) el.dataset.variant = n.variant; else delete el.dataset.variant;
  return n;
}
// Remember the look in localStorage so the next start can paint it before settings load.
function qsApply(theme, variant) {
  const n = qsSet(document.documentElement, theme, variant);
  try { localStorage.setItem('qs.theme', n.theme); localStorage.setItem('qs.variant', n.variant || ''); } catch { /* storage blocked */ }
  return n;
}
(() => {
  let t = QS_DEFAULT.theme, v = QS_DEFAULT.variant;
  try { t = localStorage.getItem('qs.theme') || t; v = localStorage.getItem('qs.variant') || v; } catch { /* storage blocked */ }
  qsSet(document.documentElement, t, v);
})();
