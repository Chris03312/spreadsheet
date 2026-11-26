// Runs one tab export in a worker thread (workers/exportWorker.js) and resolves
// with { file, fileName, rows }. The file lives in the OS temp folder until the
// job is forgotten (lib/jobs.js deletes it then).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Worker } = require('worker_threads');

const WORKER = path.join(__dirname, '..', 'workers', 'exportWorker.js');
const DIR = path.join(os.tmpdir(), 'spreadsheet-exports');

function runExport({ spreadsheetId, sheetId, sheetName, fileName }) {
  fs.mkdirSync(DIR, { recursive: true });
  const file = path.join(DIR, `${crypto.randomUUID()}.xlsx`);
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, value) => { if (!settled) { settled = true; fn(value); } };
    const worker = new Worker(WORKER, { workerData: { spreadsheetId, sheetId, sheetName, file } });
    worker.once('message', (msg) => {
      if (msg.ok) done(resolve, { file, fileName, rows: msg.rows });
      else { fs.rm(file, { force: true }, () => {}); done(reject, new Error(msg.message)); }
    });
    worker.once('error', (err) => { fs.rm(file, { force: true }, () => {}); done(reject, err); });
    worker.once('exit', (code) => done(reject, new Error(`Export worker stopped (code ${code})`)));
  });
}

module.exports = { runExport };
