import { parseWorkbooksForImport, IMPORT_MAX_ROWS, IMPORT_MAX_COLS } from './xlsxParse';

// Parsing lives in xlsxParse.js (no Worker or import.meta, so tests can load it).
export { parseWorkbooksForImport, IMPORT_MAX_ROWS, IMPORT_MAX_COLS };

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

// Reads picked file(s) into one upload body, in its own Web Worker (so a big
// file never freezes the page) that is closed when done; runs inline if workers
// are unavailable. onStatus(message) reports progress. Resolves to
// { meta: { sheetNames, cellCount, truncated }, body, compressed }.
export async function readFileForImport(fileOrFiles, onStatus = () => {}, signal) {
  const picked = Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles];
  const readAll = () => Promise.all(picked.map(async (f) => ({ buf: await f.arrayBuffer(), fileName: f.name })));
  onStatus(picked.length > 1 ? `Reading ${picked.length} files…` : 'Reading file…');
  const files = await readAll();
  if (signal && signal.aborted) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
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
      if (signal) signal.addEventListener('abort', () => { worker.terminate(); reject(Object.assign(new Error('Cancelled.'), { cancelled: true })); }, { once: true });
      worker.postMessage({ files }, files.map((f) => f.buf));
    });
  } catch (err) {
    if (!err.infra) throw err;
    parsed = await parseWorkbooksForImport(await readAll(), null); // the worker took the first buffers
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
