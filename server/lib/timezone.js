// The office timezone (Admin → Timezone, Philippine time until changed): when "today"
// starts in reports and SMS approvals, the Dialing Time rule, the nightly cleanup.
// Saved times stay in the server's own clock whatever is picked here, so changing it
// never shifts old records: only the edges of a day and the times shown move.
const pool = require('../db/pool');
const { getSetting, setSetting } = require('./settings');

const DEFAULT_TIMEZONE = 'Asia/Manila';

// SQL, for queries: read from settings each time, as three processes use it.
const ZONE = `COALESCE((SELECT value #>> '{}' FROM settings WHERE key = 'timezone'), '${DEFAULT_TIMEZONE}')`;
/** Today's date in the office. */
const TODAY = `(NOW() AT TIME ZONE ${ZONE})::date`;
/** When an office day (SQL date) starts, as our created_at columns are saved. */
const dayStart = (date) => `(((${date})::timestamp AT TIME ZONE ${ZONE})::timestamp)`;

const getTimezone = () => getSetting('timezone', DEFAULT_TIMEZONE);

/** Every timezone Node and Postgres both know. */
async function listTimezones() {
  const { rows } = await pool.query('SELECT name FROM pg_timezone_names');
  const known = new Set(rows.map((r) => r.name));
  return [...new Set([DEFAULT_TIMEZONE, 'UTC', ...Intl.supportedValuesOf('timeZone')])].filter((z) => known.has(z)).sort();
}

/** Saves it; null when it isn't on the list. */
async function setTimezone(zone) {
  return (await listTimezones()).includes(zone) ? setSetting('timezone', zone) : null;
}

/** The office's clock at `date`: a Date whose UTC fields (getUTCHours…) are the office's. */
function officeClock(date, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(date).map((x) => [x.type, Number(x.value)]));
  return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second));
}

module.exports = { DEFAULT_TIMEZONE, TODAY, dayStart, getTimezone, setTimezone, listTimezones, officeClock };
