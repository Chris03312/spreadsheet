// Long-running work (imports, duplicates) tracked outside any page, so people
// keep working, or open another spreadsheet, while it runs. The server does
// the work as a background job (server/lib/jobs.js); this polls
// GET /api/jobs/:id and shows progress in <BackgroundTasks /> (App level).

import { saveBlob } from './format';

let tasks = [];
let nextId = 1;
let getToken = () => null;
const listeners = new Set();
const doneListeners = new Set();

const sleep = (ms, signal) => new Promise((r) => {
  const t = setTimeout(r, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
});
const controllers = new Map(); // task id -> AbortController, for tasks started with cancellable

/** Stops a cancellable task: the read or upload in the browser, or the job on the server. */
export function cancelTask(id) {
  const c = controllers.get(id);
  if (c) c.abort();
}

function emit() {
  listeners.forEach((fn) => fn(tasks));
}

function update(id, patch) {
  tasks = tasks.map((t) => (t.id === id ? { ...t, ...patch } : t));
  emit();
}

export function setTokenGetter(fn) {
  getToken = fn;
}

/** fn(tasks) now and on every change; returns unsubscribe. */
export function subscribe(fn) {
  listeners.add(fn);
  fn(tasks);
  return () => listeners.delete(fn);
}

/** fn(result, kind) when a job finishes successfully; returns unsubscribe. */
export function onTaskDone(fn) {
  doneListeners.add(fn);
  return () => doneListeners.delete(fn);
}

/** Saves the file a finished export job made (GET /api/jobs/:id/file). */
export async function downloadJobFile(jobId, fileName) {
  const res = await fetch(`/api/jobs/${jobId}/file`, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Download failed.');
  saveBlob(await res.blob(), fileName);
}

export function dismissTask(id) {
  tasks = tasks.filter((t) => t.id !== id);
  emit();
}

/**
 * POST with upload progress. Resolves to a fetch-like Response, so it can be
 * used anywhere `fetch` is; `onProgress(loaded, total)` fires while bytes go
 * out. fetch() cannot report upload progress, XHR can.
 */
export function uploadWithProgress(url, { method = 'POST', headers = {}, body, onProgress, signal }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    if (signal) signal.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.onabort = () => reject(new Error('Cancelled.'));
    xhr.open(method, url);
    Object.entries(headers).forEach(([k, v]) => { try { xhr.setRequestHeader(k, v); } catch { /* skipped by the browser */ } });
    if (xhr.upload && onProgress) {
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
    }
    xhr.onload = () => resolve({
      ok: xhr.status >= 200 && xhr.status < 300,
      status: xhr.status,
      json: async () => { try { return JSON.parse(xhr.responseText); } catch { return {}; } },
    });
    xhr.onerror = () => reject(new Error('Could not reach the server while uploading.'));
    xhr.send(body);
  });
}

/**
 * Starts a server job. `request(onProgress, say, signal)` sends it and returns the fetch
 * Response (HTTP 202 with { job }); `describe(result)` words the finished
 * message. `cancellable` shows a Cancel button (cancelTask); `signal` aborts then.
 */
export function startServerJob({ label, request, describe, cancellable = false }) {
  const id = nextId++;
  const controller = new AbortController();
  const { signal } = controller;
  if (cancellable) controllers.set(id, controller);
  tasks = [...tasks, { id, label, status: 'sending', message: 'Sending to the server…', cancellable }];
  emit();
  const cancelled = () => Object.assign(new Error('Cancelled.'), { cancelled: true });

  (async () => {
    try {
      const res = await request((loaded, total) => {
        const pct = total ? Math.min(99, Math.round((loaded / total) * 100)) : null;
        update(id, {
          status: 'sending',
          message: pct === null ? 'Sending to the server…' : `Uploading… ${pct}% (${Math.round(loaded / 1048576)} of ${Math.round(total / 1048576)} MB)`,
        });
      }, (message) => update(id, { status: 'sending', message }), signal); // say(): steps before the upload, e.g. reading the file
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(res.status === 413 ? 'The file is too large to upload.' : data.error || 'Request failed.');
      let job = data.job;
      let misses = 0;
      while (job.status === 'queued' || job.status === 'running') {
        if (signal.aborted) {
          await fetch(`/api/jobs/${job.id}/cancel`, { method: 'POST', headers: { Authorization: `Bearer ${getToken()}` } }).catch(() => {});
          throw cancelled();
        }
        update(id, {
          status: job.status,
          message: job.status === 'queued' ? `Waiting to start (#${job.queuePosition || 1} in line)…` : 'Working on it…',
        });
        await sleep(1500, signal);
        if (signal.aborted) continue; // cancel the job at the top of the loop
        try {
          const r = await fetch(`/api/jobs/${job.id}`, { headers: { Authorization: `Bearer ${getToken()}` } });
          if (r.status === 404) throw Object.assign(new Error('Lost track of this job (the server restarted). Refresh the list to check.'), { final: true });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          job = await r.json();
          misses = 0;
        } catch (err) {
          // Network blips: keep trying for about a minute.
          if (err.final || ++misses > 40) throw err.final ? err : new Error('Lost contact with the server.');
        }
      }
      if (job.status === 'failed') throw new Error(job.error || 'Failed.');
      const spreadsheet = job.result && job.result.spreadsheet;
      // Exports leave a file on the server: fetch it now, and keep a button in case the browser blocked it.
      const fileJobId = job.result && job.result.fileName ? job.id : null;
      update(id, {
        status: 'done',
        message: describe ? describe(job.result) : 'Done.',
        spreadsheetId: spreadsheet ? spreadsheet.id : null,
        fileJobId,
        fileName: fileJobId ? job.result.fileName : null,
      });
      if (fileJobId) downloadJobFile(fileJobId, job.result.fileName).catch(() => {});
      doneListeners.forEach((fn) => fn(job.result, job.kind));
    } catch (err) {
      const stopped = signal.aborted || err.cancelled;
      update(id, { status: 'failed', message: stopped ? 'Cancelled.' : err.message || 'Failed.', cancelled: stopped });
    } finally {
      controllers.delete(id);
      update(id, { cancellable: false });
    }
  })();
}
