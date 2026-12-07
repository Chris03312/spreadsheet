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
// Cells without a font of their own are Calibri, Excel's default (uploads leave it out: xlsxParse.js).
export const DEFAULT_FONT = 'Calibri';
/** CSS fonts for a cell: its own, then look-alikes for fonts this computer doesn't have. */
export const fontStack = (ff) => `${ff ? `"${String(ff).replace(/["\\]/g, '')}", ` : ''}Calibri, Carlito, Arial, sans-serif`;
/** Size on screen: Calibri is drawn smaller than Arial, so it needs a little more to read the same. */
export const fontPx = (fs) => Math.round((fs || BASE_FONT_PX) * 1.1);
const PLAIN_NUMBER = /^-?(?:0|[1-9][0-9]{0,14})(?:[.][0-9]+)?$/;
const ALIGN = { 0: 'center', 1: 'left', 2: 'right' };

// The toolbar's 123 menu, in Google Sheets' groups.
export const NUMBER_FORMATS = [
  [
    { label: 'Automatic', fa: 'General' },
    { label: 'Plain text', fa: '@' },
  ], [
    { label: 'Number', fa: '#,##0.00', sample: '1,000.12' },
    { label: 'Percent', fa: '0.00%', sample: '10.12%' },
    { label: 'Scientific', fa: '0.00E+00', sample: '1.01E+03' },
  ], [
    { label: 'Accounting', fa: '"₱" #,##0.00;"₱" (#,##0.00)', sample: '₱ (1,000.12)' },
    { label: 'Financial', fa: '#,##0.00;(#,##0.00)', sample: '(1,000.12)' },
    { label: 'Currency', fa: '"₱"#,##0.00', sample: '₱1,000.12' },
    { label: 'Currency rounded', fa: '"₱"#,##0', sample: '₱1,000' },
  ], [
    { label: 'Date', fa: 'm/d/yyyy', sample: '9/26/2008' },
    { label: 'Time', fa: 'h:mm:ss AM/PM', sample: '3:59:00 PM' },
    { label: 'Date time', fa: 'm/d/yyyy h:mm:ss', sample: '9/26/2008 15:59:00' },
    { label: 'Duration', fa: '[h]:mm:ss', sample: '24:01:00' },
  ],
];
// What the menu's three "Custom …" windows offer to start from.
export const CUSTOM_FORMATS = {
  'Custom currency': ['"₱"#,##0.00', '"₱"#,##0', '"$"#,##0.00', '"€"#,##0.00', '"PHP" #,##0.00', '#,##0.00 "PHP"'],
  'Custom date and time': ['yyyy-mm-dd', 'mm/dd/yyyy', 'dd/mm/yyyy', 'mmm d, yyyy', 'mmmm d, yyyy', 'dddd, mmmm d, yyyy', 'd-mmm-yy', 'h:mm AM/PM', 'hh:mm', 'mm/dd/yyyy h:mm AM/PM'],
  'Custom number format': ['0', '0.00', '#,##0', '#,##0.0', '0%', '00000000000'],
};

/** A number format with one decimal place more (delta 1) or fewer (-1), as the toolbar's
 * .0 / .00 buttons do. Formats without digits (dates, text) come back unchanged. */
export function stepDecimals(fa, delta) {
  if (fa === '@') return fa;
  return (!fa || fa === 'General' ? '0' : fa).split(';').map((part) => { // positive;negative
    const m = part.match(/^(.*?0)(\.0+)?((?:E[+-]0+)?[^0]*)$/);
    if (!m) return part;
    const n = Math.max(0, Math.min(10, (m[2] ? m[2].length - 1 : 0) + delta));
    return m[1] + (n ? `.${'0'.repeat(n)}` : '') + m[3];
  }).join(';');
}

// Cells hold text as typed or as Excel showed it, so formats read 1,000.12, ₱500, (25) and 10% too.
// A leading zero (0917…) is a phone number or code, never a number.
const NUMBER_TEXT = /^(-|\()?\s*[₱$]?\s*((?:0|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{0,14})(?:\.\d+)?)\s*(%)?(\))?$/;
function numberFromText(text) {
  const m = text.match(NUMBER_TEXT);
  if (!m || (m[1] === '(') !== !!m[4]) return null;
  return (Number(m[2].replace(/,/g, '')) / (m[3] ? 100 : 1)) * (m[1] ? -1 : 1);
}

// Dates (9/26/2008, 9/26/08, 2008-09-26), times, or both, as Excel's day number.
const DATE_TEXT = /^(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2}))?(?:(?:^|[ T]+)(\d{1,4}):(\d{2})(?::(\d{2}))?(?:\s*([ap])m)?)?$/i;
function dateFromText(text) {
  const m = text && text.match(DATE_TEXT);
  if (!m) return null;
  let days = 0;
  if (m[1] || m[4]) {
    let y = Number(m[1] || m[6]);
    if (y < 100) y += y < 30 ? 2000 : 1900; // as Excel
    const mo = Number(m[2] || m[4]);
    const d = Number(m[3] || m[5]);
    const t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null; // 13/40/2026
    days = t.getTime() / 86400000 + 25569;
  }
  if (!m[7]) return days;
  let h = Number(m[7]);
  if (Number(m[8]) > 59 || Number(m[9] || 0) > 59 || (m[10] && (h < 1 || h > 12)) || (days && h > 23)) return null;
  if (m[10]) h = (h % 12) + (m[10].toLowerCase() === 'p' ? 12 : 0);
  return days + (h * 3600 + Number(m[8]) * 60 + Number(m[9] || 0)) / 86400;
}

/** The text a cell shows: the value with its number format applied. Other text shows as it is. */
export function displayValue(value, style) {
  const fa = style && style.extra && style.extra.ct && style.extra.ct.fa;
  if (!fa || fa === 'General' || fa === '@') return value;
  const text = String(value === null || value === undefined ? '' : value).trim();
  try {
    const isDate = SSF.is_date(fa);
    const n = PLAIN_NUMBER.test(text) ? Number(text) : (isDate ? dateFromText : numberFromText)(text);
    if (n === null) return value;
    return SSF.format(fa, n) || (isDate ? value : ''); // a number too big to be a date stays visible
  } catch {
    return value;
  }
}

/** A custom format's example, or null when the format isn't valid. */
export function formatSample(fa) {
  try {
    const [one, other] = SSF.is_date(fa) ? ['9/26/2008 15:59:00', '1/2/2013 4:05:06'].map(dateFromText) : [1234.56, 7];
    const sample = SSF.format(fa, one);
    return sample !== SSF.format(fa, other) ? sample : null; // plain words would hide the cell's value
  } catch {
    return null;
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
    theme.baseFontStyle = `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${fontPx(x.fs)}px`;
  }
  if (x.ff) theme.fontFamily = fontStack(x.ff);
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
