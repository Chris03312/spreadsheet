import * as XLSX from 'xlsx';

// Builds the .xlsx file (ArrayBuffer) for the grid, trimmed to the used range.
// (The free xlsx build can't write cell formatting, so only values are exported.)
// Pure, so it runs in workers/xlsxExport.worker.js.
export function buildXlsx(data, sheetName) {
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
  return XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
}

// Builds the file in a Web Worker (a big sheet would otherwise freeze the
// page while it's generated), falling back to the page if workers are unavailable.
function buildOffThread(data, sheetName) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL('../workers/xlsxExport.worker.js', import.meta.url));
    } catch (err) {
      resolve(buildXlsx(data, sheetName));
      return;
    }
    worker.onmessage = (e) => {
      worker.terminate();
      if (e.data && e.data.ok) resolve(e.data.buffer);
      else reject(new Error((e.data && e.data.message) || 'Export failed'));
    };
    worker.onerror = () => {
      worker.terminate();
      try {
        resolve(buildXlsx(data, sheetName));
      } catch (err) {
        reject(err);
      }
    };
    worker.postMessage({ data, sheetName });
  });
}

// Downloads the grid as .xlsx. Resolves when the download has started.
export async function downloadSheetAsExcel(data, sheetName, fileName) {
  const buffer = await buildOffThread(data, sheetName);
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${String(fileName || 'spreadsheet').replace(/[\\/:*?"<>|]/g, '_')}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
