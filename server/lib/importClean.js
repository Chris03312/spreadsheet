// Import cleanup: normalize phone-like columns, report duplicates, and split
// worksheets larger than the grid's practical editing limit into tabs.
const { normalizePhone } = require('./phone');

const DEFAULT_MAX_ROWS = 10000;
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

function splitSheet(sheet, maxRows) {
  const maxRow = sheet.cells.reduce((m, c) => Math.max(m, c.row), 0);
  if (maxRow < maxRows) return [sheet];
  const header = sheet.cells.filter((c) => c.row === 0);
  const body = sheet.cells.filter((c) => c.row > 0);
  const count = Math.ceil((maxRow + 1) / maxRows);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const start = i * maxRows;
    const end = start + maxRows;
    const cells = [
      ...header,
      ...body
        .filter((c) => c.row >= start && c.row < end)
        .map((c) => ({ ...c, row: c.row - start })),
    ];
    out.push({ name: `${sheet.name} (${i + 1})`.slice(0, 255), cells });
  }
  return out;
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
