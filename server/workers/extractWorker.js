// Builds one Extract to Excel report (lib/extract.js) off the main thread and
// posts it back as a JSON string, so the server only forwards the text.
const { parentPort, workerData } = require('worker_threads');
const pool = require('../db/pool');
const { buildExtract } = require('../lib/extract');

buildExtract(workerData)
  .then((result) => parentPort.postMessage({ ok: true, json: JSON.stringify(result) }))
  .catch((err) => parentPort.postMessage({ ok: false, message: err.message }))
  .finally(() => pool.end().catch(() => {}));
