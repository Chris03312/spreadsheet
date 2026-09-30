import { parseWorkbookForImport } from '../lib/xlsxImport';

self.onmessage = (e) => {
  const { buf, fileName } = e.data;
  try {
    const result = parseWorkbookForImport(buf, fileName, (current, total, sheetName) => {
      self.postMessage({ type: 'progress', current, total, sheetName });
    });
    self.postMessage({
      type: 'done',
      meta: result.meta,
      bodyString: result.bodyString,
    });
  } catch (err) {
    self.postMessage({
      type: 'error',
      message: err && err.message ? err.message : 'Parse failed',
    });
  }
};
