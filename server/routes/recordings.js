// Plays a call recording. Mounted behind authenticate: only people who can
// open the spreadsheet the call was logged on may listen to it.
const express = require('express');
const path = require('path');
const pool = require('../db/pool');
const { getAccess } = require('../lib/access');
const { RECORDINGS_DIR, isRecordingName } = require('../lib/recordings');

const router = express.Router();

router.get('/:name', async (req, res) => {
  const name = String(req.params.name || '');
  if (!isRecordingName(name)) return res.status(400).json({ error: 'Invalid recording name.' });
  try {
    const { rows } = await pool.query('SELECT spreadsheet_id FROM call_logs WHERE recording_url = $1 LIMIT 1', [name]);
    if (!rows.length || !(await getAccess(req.user, rows[0].spreadsheet_id))) {
      return res.status(404).json({ error: 'Recording not found.' });
    }
    res.type('audio/mp4');
    // Saving the file keeps its readable name (Agent_Lead_Phone_Time.m4a).
    res.set('Content-Disposition', `inline; filename="${name}"`);
    res.sendFile(path.join(RECORDINGS_DIR, name), (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'Recording file is missing.' });
    });
  } catch (err) {
    console.error('Recording error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;
