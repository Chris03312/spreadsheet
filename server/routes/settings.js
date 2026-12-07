// Softphone column mapping: which spreadsheet columns hold the phone number and
// which get the dialing/talk/end times and call outcome. Mounted behind `authenticate`.
const express = require('express');
const { requireRole, requireSystemAdmin } = require('../middleware/auth');
const { getSetting, setSetting } = require('../lib/settings');
const { getSwitches, setSwitches, callsOn, smsOn } = require('../lib/switches');
const { getTimezone, setTimezone, listTimezones } = require('../lib/timezone');
const { emitAll } = require('../socket');
const { callService } = require('../lib/internal');

const router = express.Router();
const FIELDS = ['phone', 'dialingTime', 'ringTime', 'pickupTime', 'talkStartTime', 'endTime', 'dialingRounds', 'outcome', 'timeShortcut', 'wrapUp', 'wrapUpRequired'];
// wrapUp: the end-of-call form, exact column names in the order they are asked.
// wrapUpRequired: those of them the agent must fill before saving.
const DEFAULT_WRAP_UP = ['call result', 'call disposition', 'action', 'viber remarks', 'party', 'remarks', 'ptp date', 'ptp amount'];
// Columns added after a mapping may already have been saved: used until the admin saves them.
const DEFAULT_NEW = {
  ringTime: ['ring time'],
  pickupTime: ['customer pickup time', 'pickup time'],
  dialingRounds: ['dialing round'],
};

router.get('/call-columns', async (req, res) => {
  try {
    const saved = await getSetting('call_columns', {});
    res.json({ ...DEFAULT_NEW, ...saved, wrapUp: Array.isArray(saved.wrapUp) ? saved.wrapUp : DEFAULT_WRAP_UP });
  } catch (err) {
    console.error('Load call columns error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Body: { phone: ['phone', 'mobile'], endTime: ['end time'], ... } — lists of
// header fragments, matched case-insensitively.
router.put('/call-columns', requireRole('admin'), requireSystemAdmin, async (req, res) => {
  try {
    const clean = {};
    for (const f of FIELDS) {
      const list = Array.isArray(req.body[f]) ? req.body[f] : [];
      // wrapUp holds exact column names (kept as typed); the rest are matched
      // as lowercase fragments.
      const norm = (v) => String(v).replace(/[\s\u00a0]+/g, ' ').trim();
      clean[f] = [...new Set(list
        .map((v) => (f === 'wrapUp' || f === 'wrapUpRequired' ? norm(v) : norm(v).toLowerCase()))
        .filter(Boolean))];
    }
    clean.wrapUpRequired = clean.wrapUpRequired.filter((n) => clean.wrapUp.includes(n));
    res.json(await setSetting('call_columns', clean));
  } catch (err) {
    console.error('Save call columns error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// Call rules: { dialingTimeWindowMinutes } — agents may only enter a Dialing
// Time within this many minutes of the real time (0 = off). See lib/dialingRule.js.
router.get('/call-rules', async (req, res) => {
  try {
    res.json(await getSetting('call_rules', { dialingTimeWindowMinutes: 0 }));
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

router.put('/call-rules', requireRole('admin'), requireSystemAdmin, async (req, res) => {
  const minutes = Number(req.body && req.body.dialingTimeWindowMinutes);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
    return res.status(400).json({ error: 'Enter whole minutes from 0 (off) to 1440.' });
  }
  try {
    res.json(await setSetting('call_rules', { dialingTimeWindowMinutes: minutes }));
  } catch (err) {
    console.error('Save call rules error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// The office timezone (lib/timezone.js). Every signed-in user reads it; /timezones is the admin page's list.
router.get('/timezone', async (req, res) => {
  try {
    res.json({ timezone: await getTimezone() });
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

router.get('/timezones', requireRole('admin'), async (req, res) => {
  try {
    res.json({ timezone: await getTimezone(), zones: await listTimezones() });
  } catch (err) {
    console.error('Load timezones error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

router.put('/timezone', requireRole('admin'), requireSystemAdmin, async (req, res) => {
  try {
    const timezone = await setTimezone(req.body && req.body.timezone);
    if (!timezone) return res.status(400).json({ error: 'Choose a timezone from the list.' });
    emitAll('timezone', { timezone });
    console.log(`Timezone set to ${timezone} by ${req.user.username}`);
    res.json({ timezone });
  } catch (err) {
    console.error('Save timezone error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// On/off switches for everyone's softphone (lib/switches.js). Every signed-in user reads them.
router.get('/softphone-switches', async (req, res) => {
  try {
    res.json(await getSwitches());
  } catch (err) {
    res.status(500).json({ error: 'Server error.' });
  }
});

// Turning one off hides it in every open browser at once and stops what's running.
router.put('/softphone-switches', requireRole('admin'), requireSystemAdmin, async (req, res) => {
  try {
    const before = await getSwitches();
    const next = await setSwitches(req.body || {});
    emitAll('softphone-switches', next);
    if (callsOn(before) && !callsOn(next)) await callService('/internal/hangup-all', {}).catch((err) => console.error('Hang up all calls failed:', err.message));
    if (smsOn(before) && !smsOn(next)) await require('./sms').stopAllBlasts();
    console.log(`Softphone switches by ${req.user.username}: ${JSON.stringify(next)}`);
    res.json(next);
  } catch (err) {
    console.error('Save softphone switches error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

module.exports = router;
