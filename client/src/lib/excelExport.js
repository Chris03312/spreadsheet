import * as XLSX from 'xlsx';

// Downloads the grid as .xlsx, trimmed to the used range.
// (The free xlsx build can't write cell formatting, so only values are exported.)
export function downloadSheetAsExcel(data, sheetName, fileName) {
  let maxRow = -1;
  let maxCol = -1;
  data.forEach((row, r) =>
    row.forEach((cell, c) => {
      if (cell !== null && cell !== undefined && String(cell).trim() !== '') {
        if (r > maxRow) maxRow = r;
        if (c > maxCol) maxCol = c;
      }
    })
  );
  const rows = maxRow >= 0 ? data.slice(0, maxRow + 1).map((row) => row.slice(0, maxCol + 1)) : [];

  const wb = XLSX.utils.book_new();
  // Excel sheet names: max 31 chars, no []:*?/\
  const tab = String(sheetName || 'Sheet1').replace(/[[\]:*?/\\]/g, '_').slice(0, 31) || 'Sheet1';
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), tab);
  XLSX.writeFile(wb, `${String(fileName || 'spreadsheet').replace(/[\\/:*?"<>|]/g, '_')}.xlsx`);
}
