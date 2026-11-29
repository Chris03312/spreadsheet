// Status of the caller's background jobs (lib/jobs.js). Mounted behind authenticate.
const express = require('express');
const { getJob, publicJob, cancelJob } = require('../lib/jobs');

const router = express.Router();

router.get('/:id', (req, res) => {
  const job = getJob(req.params.id, req.user.id);
  if (!job) return res.status(404).json({ error: 'Job not found (it may have finished over an hour ago).' });
  res.json(publicJob(job));
});

// Stop a queued job, or a running import (lib/jobs.js cancelJob).
router.post('/:id/cancel', (req, res) => {
  if (!cancelJob(req.params.id, req.user.id)) return res.status(409).json({ error: 'This job can no longer be cancelled.' });
  res.json({ ok: true });
});

// The file a finished export made (only its owner can fetch it; kept for an hour).
router.get('/:id/file', (req, res) => {
  const job = getJob(req.params.id, req.user.id);
  if (!job || job.status !== 'done' || !job.result || !job.result.file) {
    return res.status(404).json({ error: 'That file is no longer available. Download again.' });
  }
  res.download(job.result.file, job.result.fileName, (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: 'That file is no longer available. Download again.' });
  });
});

module.exports = router;
