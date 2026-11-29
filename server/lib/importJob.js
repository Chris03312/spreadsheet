// Runs one upload import in a worker thread (workers/importWorker.js) and
// resolves with { id, report, sheetCount, name }. The raw upload is handed
// over without copying it through the main thread's JSON parser.
const path = require('path');
const { Worker } = require('worker_threads');
const { userError } = require('./jobs');

const WORKER = path.join(__dirname, '..', 'workers', 'importWorker.js');

// `job` (lib/jobs.js), when given, gets job.cancel: stopping the worker drops its
// database connection, so Postgres rolls back the half-saved spreadsheet.
function runImport(upload, { userId, campaignId, phoneFragments }, job) {
  // Transfer the upload to the worker. Copy only when the Buffer is a window
  // into a larger ArrayBuffer (a copy of a big upload is hundreds of MB).
  const ownsBuffer = upload.byteOffset === 0 && upload.byteLength === upload.buffer.byteLength;
  const buffer = ownsBuffer ? upload.buffer : upload.buffer.slice(upload.byteOffset, upload.byteOffset + upload.byteLength);
  return new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(WORKER, {
      workerData: { buffer, userId, campaignId, phoneFragments },
      transferList: [buffer],
    });
    // shortcut: a cancel in the last moment after COMMIT still leaves the spreadsheet saved; fine, it shows in the list.
    if (job) job.cancel = () => worker.terminate();
    worker.once('message', (msg) => {
      settled = true;
      if (msg.ok) resolve(msg);
      else reject(msg.expose ? userError(msg.message) : new Error(msg.message));
    });
    worker.once('error', (err) => {
      if (!settled) { settled = true; reject(err); }
    });
    worker.once('exit', (code) => {
      if (!settled) { settled = true; reject(new Error(`Import worker stopped (code ${code})`)); }
    });
  });
}

module.exports = { runImport };
