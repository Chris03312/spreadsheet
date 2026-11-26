// Import cleanup: normalize phone-like columns, report duplicates, and (when a
// limit is passed explicitly) split oversized worksheets into tabs. Imports
// keep the uploaded tab layout: a one-sheet file opens as one sheet.
const { normalizePhone } = require('./phone');

// No split by default; the viewer loads big tabs in pages.
const DEFAULT_MAX_ROWS = Infinity;
const lower = (v) => String(v || '').trim().toLowerCase();

function phoneColumnIndexes(cells, fragments) {
  const header = new Map();
  cells.filter((c) => c.row === 0).forEach((c) => header.set(c.col, lower(c.value)));
  const cols = [];
  header.forEach((text, col) => {
    if (fragments.some((f) => f && text.includes(lower(f)))) cols.push(col);
  });
  return cols;
}

// Splits a sheet over the row limit into tabs. Every tab repeats the header
// (row 0) and holds up to maxRows - 1 data rows right below it, so no data
// row ever lands on a header row.
function splitSheet(sheet, maxRows) {
  const maxRow = sheet.cells.reduce((m, c) => Math.max(m, c.row), 0);
  if (maxRow < maxRows) return [sheet];
  const perTab = maxRows - 1;
  const header = sheet.cells.filter((c) => c.row === 0);
  const tabs = Array.from({ length: Math.ceil(maxRow / perTab) }, () => [...header]);
  for (const c of sheet.cells) {
    if (c.row === 0) continue;
    const i = Math.floor((c.row - 1) / perTab); // data rows 1..perTab -> tab 0, and so on
    tabs[i].push({ ...c, row: c.row - i * perTab });
  }
  return tabs.map((cells, i) => ({ name: `${sheet.name} (${i + 1})`.slice(0, 255), cells }));
}

/**
 * @param {Array<{name:string, cells:Array<{row:number,col:number,value:string}>}>} sheets
 * @param {string[]} phoneFragments – header words for phone columns
 * @param {number} maxRows
 */
function prepareImportSheets(sheets, phoneFragments = [], maxRows = DEFAULT_MAX_ROWS) {
  const report = {
    normalized: 0,
    invalid: 0,
    duplicates: [],
    split_sheets: 0,
    total_rows: 0,
  };
  const seen = new Map();
  const duplicateRows = new Set();

  const cleaned = sheets.map((sheet) => {
    const phoneCols = phoneColumnIndexes(sheet.cells, phoneFragments);
    const cells = sheet.cells.map((cell) => {
      if (cell.row === 0 || !phoneCols.includes(cell.col)) return cell;
      const normalized = normalizePhone(cell.value);
      if (!normalized) {
        if (String(cell.value || '').trim()) report.invalid += 1;
        return cell;
      }
      if (normalized !== String(cell.value)) report.normalized += 1;
      const first = seen.get(normalized);
      if (first) {
        duplicateRows.add(cell.row);
        if (report.duplicates.length < 50 && !report.duplicates.some((d) => d.phone === normalized)) {
          report.duplicates.push({ phone: normalized, first_row: first + 1, row: cell.row + 1 });
        }
      } else {
        seen.set(normalized, cell.row);
      }
      return { ...cell, value: normalized };
    });
    return { name: sheet.name, cells };
  });

  const expanded = cleaned.flatMap((sheet) => {
    const parts = splitSheet(sheet, maxRows);
    if (parts.length > 1) report.split_sheets += parts.length - 1;
    return parts;
  });

  report.total_rows = cleaned.reduce((sum, sheet) => sum + (sheet.cells.reduce((m, c) => Math.max(m, c.row), 0) + 1), 0);
  report.duplicate_rows = duplicateRows.size;
  return { sheets: expanded, report };
}

module.exports = { prepareImportSheets, DEFAULT_MAX_ROWS };
