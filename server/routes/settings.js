// Softphone column mapping: which spreadsheet columns hold the phone number and
// which get the dialing/talk/end times and call outcome. Mounted behind `authenticate`.
const express = require('express');
const { requireRole } = require('../middleware/auth');
const { getSetting, setSetting } = require('../lib/settings');

const router = express.Router();
const FIELDS = ['phone', 'dialingTime', 'talkStartTime', 'endTime', 'outcome', 'timeShortcut', 'agent'];

router.get('/call-columns', async (req, res) => {
  try {
    res.json(await getSetting('call_columns', {}));
  } catch (err) {
    console.error('Load call columns error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Body: { phone: ['phone', 'mobile'], endTime: ['end time'], ... } — lists of
// header fragments, matched case-insensitively.
router.put('/call-columns', requireRole('admin'), async (req, res) => {
  try {
    const clean = {};
    for (const f of FIELDS) {
      const list = Array.isArray(req.body[f]) ? req.body[f] : [];
      clean[f] = [...new Set(list.map((v) => String(v).trim().toLowerCase()).filter(Boolean))];
    }
    res.json(await setSetting('call_columns', clean));
  } catch (err) {
    console.error('Save call columns error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;
