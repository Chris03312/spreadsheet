import * as XLSX from 'xlsx';

// Rows beyond this are dropped (the upload is flagged as trimmed).
export const IMPORT_MAX_ROWS = 100000;
export const IMPORT_MAX_COLS = 200;

// Parses a workbook into the exact payload shape the import API expects.
// Runs inside a Web Worker so big files never block the UI thread; the
// returned `bodyString` is ready to be sent as the POST body directly, so
// the main thread never has to stringify a huge object either.
export function parseWorkbookForImport(buf, fileName, onProgress) {
  const wb = XLSX.read(buf, { type: 'array' });
  const baseName = (fileName.replace(/\.[^.]+$/, '') || 'Imported').slice(0, 255);
  let cellCount = 0;
  let truncated = false;

  const sheets = wb.SheetNames.map((name, i) => {
    if (onProgress) onProgress(i + 1, wb.SheetNames.length, String(name));
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' });
    const cells = [];
    rows.forEach((rowArr, r) => {
      if (r >= IMPORT_MAX_ROWS) {
        truncated = true;
        return;
      }
      rowArr.forEach((cell, c) => {
        if (c >= IMPORT_MAX_COLS) {
          truncated = true;
          return;
        }
        if (cell !== null && cell !== undefined && String(cell).trim() !== '') {
          cells.push({ row: r, col: c, value: String(cell) });
        }
      });
    });
    cellCount += cells.length;
    return { name: String(name).slice(0, 255), cells };
  });

  const bodyString = JSON.stringify({
    name: baseName,
    description: `Imported from ${fileName}`,
    sheets,
  });

  return {
    meta: {
      sheetNames: wb.SheetNames.map((n) => String(n)),
      cellCount,
      truncated,
    },
    bodyString,
  };
}
