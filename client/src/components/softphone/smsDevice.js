// Which SMS phone this browser tab sends from (sessionStorage: per tab, kept on refresh).
// Each tab can pick a different phone, so one agent can run two blasts at once.
const KEY = 'smsDeviceId';
export const tabDevice = () => Number(sessionStorage.getItem(KEY)) || null;
export const setTabDevice = (id) => (id ? sessionStorage.setItem(KEY, String(id)) : sessionStorage.removeItem(KEY));
export const deviceLabel = (d, i) => `Phone ${i + 1} · ${String(d.url).replace(/^https?:\/\//, '').replace(/:\d+$/, '')}${d.sim1 || d.sim2 ? ` · ${d.sim1 || d.sim2}` : ''}`;
// { slot, carrier, number } from the phone -> "SIM 1 · TNT · 0912…"
export const simLabel = (sim) => [`SIM ${sim.slot}`, sim.carrier, sim.number].filter(Boolean).join(' · ');
// The phone reports a changed SIM at once ('call:sim-changed'); this check is for a lost report, a phone
// that went off or came back, and apps older than 2.2.
export const SIM_POLL_MS = 10000;
