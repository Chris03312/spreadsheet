import * as XLSX from 'xlsx';

// Rows beyond this are dropped (the upload is flagged as trimmed).
export const IMPORT_MAX_ROWS = 500000;
export const IMPORT_MAX_COLS = 200;

// The import payload is mostly repeated keys ({"row":…,"col":…,"value":…}),
// so gzip shrinks it roughly 10–20x. That keeps a very large sheet well under
// the server's body limit; null means the browser cannot compress.
export async function gzipImportBody(str) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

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

// Reads a picked file into the upload body, in its own Web Worker (so a big
// file never freezes the page) that is closed when done; runs inline if workers
// are unavailable. onStatus(message) reports progress. Resolves to
// { meta: { sheetNames, cellCount, truncated }, body, compressed }.
export async function readFileForImport(file, onStatus = () => {}) {
  onStatus('Reading file…');
  const buf = await file.arrayBuffer();
  let parsed;
  try {
    parsed = await new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker(new URL('../workers/xlsxParse.worker.js', import.meta.url));
      } catch (err) {
        reject(Object.assign(new Error('worker-unavailable'), { infra: true }));
        return;
      }
      worker.onmessage = (e) => {
        const d = e.data || {};
        if (d.type === 'progress') onStatus(`Reading "${d.sheetName}" (${d.current}/${d.total})…`);
        else if (d.type === 'status') onStatus(d.message);
        else if (d.type === 'done') { worker.terminate(); resolve(d); }
        else if (d.type === 'error') { worker.terminate(); reject(new Error(d.message || 'Parse failed')); }
      };
      worker.onerror = () => { worker.terminate(); reject(Object.assign(new Error('Worker crashed'), { infra: true })); };
      worker.postMessage({ buf, fileName: file.name }, [buf]);
    });
  } catch (err) {
    if (!err.infra) throw err;
    parsed = parseWorkbookForImport(await file.arrayBuffer(), file.name);
  }
  // The worker sends a gzipped body; an inline parse sends the JSON string, compressed here.
  let body = parsed.bodyBytes || parsed.bodyString;
  let compressed = !!parsed.bodyBytes;
  if (!compressed) {
    const gz = await gzipImportBody(body);
    if (gz) { body = gz; compressed = true; }
  }
  return { meta: parsed.meta, body, compressed };
}
