import { SSF } from 'xlsx';

// Cell formatting for the new grid (pages/SheetView.js). Styles are stored as
// the old grid stored them (server cell_styles rows), so both grids show the
// same formatting:
//   bold, italic, color (text), background (fill), highlighted + highlight_color,
//   extra: ff font, fs size, un underline, cl strikethrough,
//          ht 0 center / 1 left / 2 right, vt 0 middle / 1 top / 2 bottom,
//          tb 0 clip / 1 overflow / 2 wrap, ct { fa: number format, t }.

export const HIGHLIGHT_FALLBACK = '#d1fae5';
export const BASE_FONT_PX = 12;
const PLAIN_NUMBER = /^-?(?:0|[1-9][0-9]{0,14})(?:[.][0-9]+)?$/;
const ALIGN = { 0: 'center', 1: 'left', 2: 'right' };

export const NUMBER_FORMATS = [
  { label: 'Automatic', fa: 'General' },
  { label: 'Number 1,000.12', fa: '#,##0.00' },
  { label: 'Whole number 1,000', fa: '#,##0' },
  { label: 'Plain 1000.12', fa: '0.00' },
  { label: 'Percent 10.12%', fa: '0.00%' },
  { label: 'Currency ₱1,000.12', fa: '"₱"#,##0.00' },
  { label: 'Date 2026-11-26', fa: 'yyyy-mm-dd' },
  { label: 'Date 11/26/2026', fa: 'mm/dd/yyyy' },
  { label: 'Plain text', fa: '@' },
];

/** A number format with one decimal place more (delta 1) or fewer (-1), as the toolbar's
 * .0 / .00 buttons do. Formats without digits (dates, text) come back unchanged. */
export function stepDecimals(fa, delta) {
  const m = (!fa || fa === 'General' ? '0' : fa).match(/^(.*?0)(\.0+)?([^0]*)$/);
  if (!m || fa === '@') return fa;
  const n = Math.max(0, Math.min(10, (m[2] ? m[2].length - 1 : 0) + delta));
  return m[1] + (n ? `.${'0'.repeat(n)}` : '') + m[3];
}

/** The text a cell shows: the value with its number format applied (numbers only). */
export function displayValue(value, style) {
  const fa = style && style.extra && style.extra.ct && style.extra.ct.fa;
  if (!fa || fa === 'General' || fa === '@' || !PLAIN_NUMBER.test(String(value))) return value;
  try {
    return SSF.format(fa, Number(value));
  } catch {
    return value;
  }
}

/**
 * Glide cell options for a style: themeOverride, contentAlign, allowWrapping.
 * `numeric` decides the default alignment (numbers right, text left).
 */
export function cellLook(style, numeric) {
  const out = { contentAlign: numeric ? 'right' : 'left' };
  if (!style) return out;
  const x = style.extra || {};
  const theme = {};
  if (style.color) theme.textDark = style.color;
  const fill = style.highlighted ? (style.highlight_color || HIGHLIGHT_FALLBACK) : style.background;
  if (fill) theme.bgCell = fill;
  if (style.bold || style.italic || x.fs) {
    theme.baseFontStyle = `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${x.fs || BASE_FONT_PX}px`;
  }
  if (x.ff) theme.fontFamily = String(x.ff);
  if (Object.keys(theme).length) out.themeOverride = theme;
  if (ALIGN[x.ht]) out.contentAlign = ALIGN[x.ht];
  if (x.tb === 2) out.allowWrapping = true;
  return out;
}

const EMPTY = { bold: false, italic: false, color: '', background: '', extra: null };

/**
 * The style to save after applying a toolbar change.
 * patch: { bold?, italic?, color?, background?, extra?: { key: value|null } } (null removes a key).
 */
export function applyPatch(style, patch) {
  const base = { ...EMPTY, ...(style || {}) };
  const next = { ...base };
  ['bold', 'italic', 'color', 'background'].forEach((k) => { if (patch[k] !== undefined) next[k] = patch[k]; });
  if (patch.extra) {
    const extra = { ...(base.extra || {}) };
    Object.entries(patch.extra).forEach(([k, v]) => {
      if (v === null || v === undefined) delete extra[k];
      else extra[k] = v;
    });
    next.extra = Object.keys(extra).length ? extra : null;
  }
  return next;
}

/** A style after a live `styles-changed` message (another user's change, or ours echoed). */
export function applyRemote(style, msg) {
  if (msg.remove) return null;
  if (msg.highlighted !== undefined) {
    return { ...(style || EMPTY), highlighted: !!msg.highlighted, highlight_color: msg.highlightColor || null };
  }
  return {
    ...(style || {}),
    bold: !!msg.bold,
    italic: !!msg.italic,
    color: msg.color || '',
    background: msg.background || '',
    extra: msg.extra || null,
  };
}

/** Whether a toggle (bold, italic, un, cl, tb=2) is on for the style. */
export function isOn(style, key) {
  if (!style) return false;
  if (key === 'bold' || key === 'italic') return !!style[key];
  const x = style.extra || {};
  if (key === 'wrap') return x.tb === 2;
  return x[key] === 1;
}
