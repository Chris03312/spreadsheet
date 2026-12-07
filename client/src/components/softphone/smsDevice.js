// Which SMS phone this browser tab sends from (sessionStorage: per tab, kept on refresh).
// Each tab can pick a different phone, so one agent can run two blasts at once.
const KEY = 'smsDeviceId';
export const tabDevice = () => Number(sessionStorage.getItem(KEY)) || null;
export const setTabDevice = (id) => (id ? sessionStorage.setItem(KEY, String(id)) : sessionStorage.removeItem(KEY));
export const deviceLabel = (d, i) => `Phone ${i + 1} · ${String(d.url).replace(/^https?:\/\//, '').replace(/:\d+$/, '')}${d.sim1 || d.sim2 ? ` · ${d.sim1 || d.sim2}` : ''}`;
