import { parseWorkbookForImport, gzipImportBody } from '../lib/xlsxImport';

self.onmessage = async (e) => {
  const { buf, fileName } = e.data;
  try {
    const result = parseWorkbookForImport(buf, fileName, (current, total, sheetName) => {
      self.postMessage({ type: 'progress', current, total, sheetName });
    });
    // Compress here so the big JSON string never has to be copied to the main
    // thread, and so the upload body stays small.
    self.postMessage({ type: 'status', message: 'Compressing for upload…' });
    const gz = await gzipImportBody(result.bodyString);
    if (gz) self.postMessage({ type: 'done', meta: result.meta, bodyBytes: gz }, [gz.buffer]);
    else self.postMessage({ type: 'done', meta: result.meta, bodyString: result.bodyString });
  } catch (err) {
    self.postMessage({
      type: 'error',
      message: err && err.message ? err.message : 'Parse failed',
    });
  }
};
