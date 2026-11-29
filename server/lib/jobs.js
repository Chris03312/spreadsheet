// Background jobs for slow work (big imports, duplicating big spreadsheets).
// The request returns a job id at once (HTTP 202) and the browser polls
// GET /api/jobs/:id, so nobody waits on a long request and the server keeps
// answering everyone else's edits.
//
// Jobs run a few at a time (JOB_CONCURRENCY, default 2) so a burst of uploads
// can't swamp the database. One server process, so an in-memory registry is
// enough; finished jobs are forgotten after an hour.
const crypto = require('crypto');
const fs = require('fs');

const MAX_RUNNING = Math.max(1, Number(process.env.JOB_CONCURRENCY) || 2);
const KEEP_MS = 60 * 60 * 1000;

const jobs = new Map();
const queue = [];
let running = 0;

/** An error whose message is safe to show the user. */
function userError(message) {
  return Object.assign(new Error(message), { expose: true });
}

function pump() {
  while (running < MAX_RUNNING && queue.length) {
    const job = queue.shift();
    running++;
    job.status = 'running';
    job.startedAt = Date.now();
    Promise.resolve()
      .then(() => job.run(job))
      .then((result) => {
        job.status = 'done';
        job.result = result;
      })
      .catch((err) => {
        job.status = 'failed';
        job.error = job.cancelled ? 'Cancelled.' : err && err.expose ? err.message : `${job.label} failed. Please try again.`;
        console.error(`[Jobs] ${job.kind} ${job.id} failed:`, err && err.message);
      })
      .finally(() => {
        job.finishedAt = Date.now();
        job.run = null;
        running--;
        pump();
      });
  }
}

function prune() {
  const cutoff = Date.now() - KEEP_MS;
  for (const [id, job] of jobs) {
    if (job.finishedAt && job.finishedAt < cutoff) {
      // Exports leave a file in the temp folder (lib/exportJob.js).
      if (job.result && job.result.file) fs.rm(job.result.file, { force: true }, () => {});
      jobs.delete(id);
    }
  }
}

/** Queues `run(job)` (async, returns the result) for `userId`. Returns the job. A run that can be
 * stopped sets job.cancel = () => {...} and then rejects. */
function startJob(userId, kind, label, run) {
  prune();
  const job = {
    id: crypto.randomUUID(),
    userId,
    kind,
    label,
    status: 'queued',
    createdAt: Date.now(),
    result: null,
    error: null,
    run,
  };
  jobs.set(job.id, job);
  queue.push(job);
  pump();
  return job;
}

/** The caller's own job, or null. */
function getJob(id, userId) {
  const job = jobs.get(String(id));
  return job && job.userId === userId ? job : null;
}

function publicJob(job) {
  const ahead = job.status === 'queued' ? queue.indexOf(job) : -1;
  return {
    id: job.id,
    kind: job.kind,
    label: job.label,
    status: job.status,
    queuePosition: ahead >= 0 ? ahead + 1 : null,
    // The server-side file path of an export stays private.
    result: job.result && job.result.file ? { ...job.result, file: undefined } : job.result,
    error: job.error,
  };
}

/** Cancels the caller's queued job, or a running one that can be stopped. Returns false if it can't. */
function cancelJob(id, userId) {
  const job = getJob(id, userId);
  if (!job) return false;
  if (job.status === 'queued') {
    queue.splice(queue.indexOf(job), 1);
    Object.assign(job, { status: 'failed', error: 'Cancelled.', cancelled: true, finishedAt: Date.now(), run: null });
    return true;
  }
  if (job.status !== 'running' || !job.cancel) return false;
  job.cancelled = true;
  job.cancel();
  return true;
}

module.exports = { startJob, getJob, publicJob, cancelJob, userError };
