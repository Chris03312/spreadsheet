import { buildXlsx } from '../lib/excelExport';

// Builds the .xlsx download off the page's main thread (see lib/excelExport.js).
self.onmessage = (e) => {
  try {
    const buffer = buildXlsx(e.data.data, e.data.sheetName);
    self.postMessage({ ok: true, buffer }, [buffer]);
  } catch (err) {
    self.postMessage({ ok: false, message: err && err.message ? err.message : 'Export failed' });
  }
};
