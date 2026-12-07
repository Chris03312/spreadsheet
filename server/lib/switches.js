// Admin on/off switches for everyone's softphone: the whole softphone, calls, SMS.
// Off hides that part in every open browser and the server refuses it.
const { getSetting, setSetting } = require('./settings');

const DEFAULTS = { softphone: true, calls: true, sms: true };
// Read fresh each time: the main server and the SMS service (separate processes) both use them.
async function getSwitches() {
  return { ...DEFAULTS, ...(await getSetting('softphone_switches', {})) };
}

async function setSwitches(body) {
  const next = { softphone: body.softphone !== false, calls: body.calls !== false, sms: body.sms !== false };
  await setSetting('softphone_switches', next);
  return next;
}

const callsOn = (s) => s.softphone && s.calls;
const smsOn = (s) => s.softphone && s.sms;

module.exports = { getSwitches, setSwitches, callsOn, smsOn };
