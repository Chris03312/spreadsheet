// The office timezone (Admin → Timezone). Every time on screen uses it, whatever this
// computer is set to: toLocaleString & co. get it as their default below. Code that needs
// the hour or the day uses officeInput / fromOfficeInput, not getHours().
export const DEFAULT_TIMEZONE = 'Asia/Manila';
const KEY = 'timezone'; // the last one known, for the first screen before the server answers
let zone = DEFAULT_TIMEZONE;

export function setTimezone(next) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: next }); // throws on one this browser doesn't know
    if (typeof next !== 'string') return;
    zone = next;
    localStorage.setItem(KEY, next);
  } catch { /* keep the current one */ }
}
try { const saved = localStorage.getItem(KEY); if (saved) setTimezone(saved); } catch { /* storage off */ }

['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'].forEach((name) => {
  const original = Date.prototype[name];
  // eslint-disable-next-line no-extend-native
  Date.prototype[name] = function inOfficeTime(locales, options) {
    return original.call(this, locales, { timeZone: zone, ...options });
  };
});

/** A moment as the office's "YYYY-MM-DDTHH:MM", the form a datetime-local input takes. */
export function officeInput(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(date)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** The moment an office "YYYY-MM-DDTHH:MM" stands for. */
export function fromOfficeInput(text) {
  const wanted = Date.parse(`${text}Z`);
  let t = wanted;
  // Twice: the first guess can be on the other side of a daylight saving change.
  for (let i = 0; i < 2; i += 1) t += wanted - Date.parse(`${officeInput(t)}Z`);
  return new Date(t);
}

/** Office time `hour`:00, `days` from today. */
export function officeHour(hour, days = 0, now = Date.now()) {
  const day = new Date(Date.parse(`${officeInput(now).slice(0, 10)}T00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  return fromOfficeInput(`${day}T${String(hour).padStart(2, '0')}:00`);
}
