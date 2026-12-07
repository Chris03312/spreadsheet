import * as XLSX from 'xlsx';

// Rows beyond this are dropped (the upload is flagged as trimmed).
export const IMPORT_MAX_ROWS = 500000;
export const IMPORT_MAX_COLS = 200;

// A cell as Excel shows it: dates, %, money and booleans as their formatted text.
// Plain ("General") numbers stay raw so long phone numbers don't become 6.39E+11.
export function shownValue(cell) {
  if (!cell || cell.v === undefined || cell.v === null) return '';
  if (cell.t === 'n' && (!cell.z || cell.z === 'General') && (cell.w === undefined || /e/i.test(cell.w))) return String(cell.v);
  return String(cell.w !== undefined ? cell.w : cell.v);
}

// Fonts, alignment and borders come from exceljs, which holds the whole workbook in
// memory. In a bigger file the big tabs are blanked out of a copy first, so the small
// tabs (templates) keep everything and the big ones keep fill colours and column widths.
const FULL_STYLES_MAX_BYTES = 15 * 1024 * 1024;
const BIG_TAB_XML_BYTES = 2 * 1024 * 1024; // a tab's XML past this is a data tab, too big for exceljs
const STRIPPED_MAX_BYTES = 64 * 1024 * 1024; // the copy without big tabs (uncompressed: mostly shared strings)
export const MAX_STYLED_CELLS = 200000; // per tab; past this, formatting is dropped (flagged)
const EXCEL_DEFAULT_PT = 11;
const BASE_FONT_PX = 12; // the grid's default size, shown for Excel's default 11pt
const H_ALIGN = { center: 0, centerContinuous: 0, left: 1, right: 2 };
const V_ALIGN = { middle: 0, top: 1, bottom: 2 };

// The file with every worksheet whose XML is bigger than `limit` emptied, or null when
// none is that big. (The shared strings stay: the small tabs' text points into them.)
export async function withoutBigTabs(buf, limit = BIG_TAB_XML_BYTES) {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buf);
  const size = (f) => (f._data && f._data.uncompressedSize) || 0; // shortcut: JSZip internal, stable in 3.x
  const big = Object.values(zip.files).filter((f) => /^xl\/worksheets\/[^/]+\.xml$/.test(f.name) && size(f) > limit);
  if (!big.length) return null;
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  big.forEach((f) => zip.file(f.name, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet ${ns}><sheetData/></worksheet>`));
  return zip.generateAsync({ type: 'arraybuffer', compression: 'STORE' });
}

async function loadFullStyles(buf, fileName) {
  if (!/\.xlsx$/i.test(fileName)) return null;
  try {
    let src = buf;
    if (buf.byteLength > FULL_STYLES_MAX_BYTES) {
      src = await withoutBigTabs(buf);
      if (!src || src.byteLength > STRIPPED_MAX_BYTES) return null;
    }
    const { default: ExcelJS } = await import('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(src);
    return wb;
  } catch {
    return null; // formatting is a bonus: the values still import
  }
}

// Excel border styles -> { w: width 1–3, d: 1 when dashed/dotted }.
const BORDER = {
  hair: [1, 1], dotted: [1, 1], dashed: [1, 1], dashDot: [1, 1], dashDotDot: [1, 1], thin: [1, 0],
  mediumDashed: [2, 1], mediumDashDot: [2, 1], mediumDashDotDot: [2, 1], slantDashDot: [2, 1], medium: [2, 0],
  thick: [3, 0], double: [3, 0],
};
const EXCEL_DEFAULT_FONT = 'Calibri'; // left out so plain cells stay unstyled (the grid's default: sheetStyles.js)
export const MAX_MERGES = 20000; // per tab
export const MAX_ROW_HEIGHTS = 10000; // per tab; rows past this get the normal height

/** Rows whose height isn't the normal one, as { row: px }. `normalPt`: the tab's own default height. */
export function importedRowHeights(ws, lastRow, normalPt) {
  const out = {};
  const rows = ws['!rows'] || [];
  let n = 0;
  for (let r = 0; r <= lastRow && n < MAX_ROW_HEIGHTS; r += 1) {
    const row = rows[r] || {};
    const px = Math.round(((row.hpt || normalPt || 15) * 4) / 3);
    // 18–21 px is Excel's and Google's normal row: those keep the grid's own height.
    if (row.hidden || (px >= 18 && px <= 21)) continue;
    out[r] = Math.max(14, px);
    n += 1;
  }
  return out;
}

/** A cell's borders as { t, r, b, l: [width, '#RRGGBB', dashed] }, or null. */
function importedBorders(border) {
  if (!border) return null;
  const out = {};
  [['top', 't'], ['right', 'r'], ['bottom', 'b'], ['left', 'l']].forEach(([side, k]) => {
    const s = border[side];
    const kind = s && BORDER[s.style];
    if (kind) out[k] = [kind[0], argbHex(s.color) || '#000000', kind[1]];
  });
  return Object.keys(out).length ? out : null;
}

/** Merged ranges of a SheetJS sheet as [{ r, c, rs, cs }], relative to its used range and limits. */
export function importedMerges(ws, range, lastRow, lastCol) {
  return (ws['!merges'] || [])
    .filter((m) => m.s.r >= range.s.r && m.s.c >= range.s.c && m.s.r <= lastRow && m.s.c <= lastCol)
    .map((m) => ({
      r: m.s.r - range.s.r,
      c: m.s.c - range.s.c,
      rs: Math.min(m.e.r, lastRow) - m.s.r + 1,
      cs: Math.min(m.e.c, lastCol) - m.s.c + 1,
    }))
    .filter((m) => m.rs > 1 || m.cs > 1)
    .slice(0, MAX_MERGES);
}

const argbHex = (color) => (color && typeof color.argb === 'string' && color.argb.length >= 6 ? `#${color.argb.slice(-6).toUpperCase()}` : null);

/**
 * A cell's formatting in the grid's stored shape ({ bold, italic, color,
 * background, extra }), or null when plain. `sj` is the SheetJS cell (fill),
 * `ex` the exceljs cell (font, alignment, fill of empty cells).
 */
export function importedStyle(sj, ex) {
  const st = {};
  const extra = {};
  const fill = sj && sj.s;
  let bg = fill && fill.patternType === 'solid' && fill.fgColor && typeof fill.fgColor.rgb === 'string' ? `#${fill.fgColor.rgb.slice(-6).toUpperCase()}` : null;
  if (!bg && ex && ex.fill && ex.fill.type === 'pattern' && ex.fill.pattern === 'solid') bg = argbHex(ex.fill.fgColor);
  if (bg && bg !== '#FFFFFF') st.background = bg;
  const font = ex && ex.font;
  if (font) {
    if (font.name && font.name !== EXCEL_DEFAULT_FONT) extra.ff = String(font.name).slice(0, 60);
    if (font.bold) st.bold = true;
    if (font.italic) st.italic = true;
    const color = argbHex(font.color);
    if (color && color !== '#000000') st.color = color;
    if (font.underline) extra.un = 1;
    if (font.strike) extra.cl = 1;
    if (font.size && font.size !== EXCEL_DEFAULT_PT) {
      extra.fs = Math.min(96, Math.max(6, Math.round((font.size * BASE_FONT_PX) / EXCEL_DEFAULT_PT)));
    }
  }
  const al = ex && ex.alignment;
  if (al) {
    if (H_ALIGN[al.horizontal] !== undefined) extra.ht = H_ALIGN[al.horizontal];
    if (V_ALIGN[al.vertical] !== undefined) extra.vt = V_ALIGN[al.vertical];
    if (al.wrapText) extra.tb = 2;
  }
  const bd = importedBorders(ex && ex.border);
  if (bd) extra.bd = bd;
  if (Object.keys(extra).length) st.extra = extra;
  return Object.keys(st).length ? st : null;
}

// Parses workbooks ([{ buf, fileName }]) into the exact payload shape the
// import API expects: one spreadsheet named after the first file. One file keeps
// its worksheet names; with several, each worksheet becomes a tab named after its
// file ("File" or "File - Sheet"). Runs inside a Web Worker so big files never
// block the UI thread; `bodyString` is ready to be sent as the POST body directly.
export async function parseWorkbooksForImport(files, onProgress) {
  const baseOf = (fileName) => fileName.replace(/\.[^.]+$/, '') || 'Imported';
  const used = new Set();
  const uniqueTab = (wanted) => {
    const base = (String(wanted).trim() || 'Sheet').slice(0, 245);
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i += 1) name = `${base} (${i})`;
    used.add(name.toLowerCase());
    return name;
  };
  let cellCount = 0;
  let truncated = false;
  let stylesTrimmed = false;
  const sheets = [];
  const total = files.length;

  for (let fi = 0; fi < files.length; fi += 1) {
    const { buf, fileName } = files[fi];
    const csv = /\.csv$/i.test(fileName);
    // CSV is read as plain text so values like 0917… keep their leading zero.
    const wb = XLSX.read(buf, { type: 'array', cellNF: true, cellStyles: !csv, raw: csv });
    const full = csv ? null : await loadFullStyles(buf, fileName);
    wb.SheetNames.forEach((name) => {
      if (onProgress) onProgress(fi + 1, total, files.length > 1 ? `${fileName}: ${name}` : String(name));
      const ws = wb.Sheets[name];
      const exWs = full ? full.getWorksheet(String(name)) : null;
      const cells = [];
      const styles = [];
      const colWidths = {};
      let rowHeights = {};
      let merges = [];
      if (ws['!ref']) {
        // Cells keep their place (a title in B3 stays in B3), like Google Sheets' import.
        const range = XLSX.utils.decode_range(ws['!ref']);
        if (range.e.r >= IMPORT_MAX_ROWS || range.e.c >= IMPORT_MAX_COLS) truncated = true;
        const lastRow = Math.min(range.e.r, IMPORT_MAX_ROWS - 1);
        const lastCol = Math.min(range.e.c, IMPORT_MAX_COLS - 1);
        for (let r = range.s.r; r <= lastRow; r += 1) {
          for (let c = range.s.c; c <= lastCol; c += 1) {
            const sj = ws[XLSX.utils.encode_cell({ r, c })];
            const value = shownValue(sj);
            if (value.trim() !== '') cells.push({ row: r, col: c, value });
            const style = importedStyle(sj, exWs ? exWs.findCell(r + 1, c + 1) : null);
            if (!style) continue;
            if (styles.length >= MAX_STYLED_CELLS) { stylesTrimmed = true; continue; }
            styles.push({ row: r, col: c, ...style });
          }
        }
        rowHeights = importedRowHeights(ws, lastRow, exWs && exWs.properties && exWs.properties.defaultRowHeight);
        merges = importedMerges(ws, { s: { r: 0, c: 0 } }, lastRow, lastCol);
        (ws['!cols'] || []).forEach((col, c) => {
          if (col && col.wpx && c <= lastCol) colWidths[c] = Math.max(20, Math.round(col.wpx));
        });
      }
      cellCount += cells.length;
      const tab = files.length === 1 ? String(name) : wb.SheetNames.length === 1 ? baseOf(fileName) : `${baseOf(fileName)} - ${name}`;
      sheets.push({ name: uniqueTab(tab), cells, styles, colWidths, rowHeights, merges });
    });
  }

  const fileNames = files.map((f) => f.fileName);
  const bodyString = JSON.stringify({
    name: baseOf(fileNames[0]).slice(0, 255),
    description: `Imported from ${fileNames.join(', ')}`.slice(0, 1000),
    sheets,
  });

  return {
    meta: { sheetNames: sheets.map((sh) => sh.name), cellCount, truncated, stylesTrimmed },
    bodyString,
  };
}
