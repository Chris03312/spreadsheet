import React, { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { setTimezone, DEFAULT_TIMEZONE } from '../../lib/timezone';
import Skeleton from '../Skeleton';

// "UTC+8" for a zone, now (daylight saving included).
const offset = (zone) => {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName').value.replace('GMT', 'UTC');
  } catch { return ''; }
};
const label = (zone) => `${zone.replace(/_/g, ' ')} (${offset(zone)})${zone === DEFAULT_TIMEZONE ? ' – Philippine time' : ''}`;

// Admin → Timezone: the office's timezone, for everyone (server/lib/timezone.js).
export default function TimezoneSettings({ headers, readOnly }) {
  const [zones, setZones] = useState([]); // [[zone, label]]
  const [saved, setSaved] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    fetch('/api/settings/timezones', { headers })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => { setZones(d.zones.map((z) => [z, label(z)])); setSaved(d.timezone); setDraft(d.timezone); })
      .catch(() => setMsg({ ok: false, text: 'Could not load the timezones.' }));
  }, [headers]);
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/settings/timezone', { method: 'PUT', headers, body: JSON.stringify({ timezone: draft }) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'Save failed');
      setTimezone(out.timezone);
      setSaved(out.timezone);
      setMsg({ ok: true, text: 'Saved. Pages already open show it after a reload.' });
    } catch (err) {
      setMsg({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="admin-section">
      <div className="admin-page-head">
        <div>
          <h2>Timezone</h2>
          <p className="page-subtitle">The office’s time, for everyone: the times on screen, when “today” starts in reports and SIM approvals, the Dialing Time rule and the nightly cleanup.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={save} disabled={readOnly || busy || !draft || draft === saved}>
          <Save size={14} /> {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
      {readOnly && <p className="page-subtitle">Only the System Administrator can change this.</p>}
      {msg && <div className={msg.ok ? 'success-msg' : 'error-msg'} role="status">{msg.text}</div>}
      {!draft && !msg && <Skeleton kind="form" rows={1} />}
      {draft && (
        <div className="form-group" style={{ maxWidth: 420 }}>
          <label htmlFor="office-timezone">Office timezone</label>
          <select id="office-timezone" value={draft} onChange={(e) => { setMsg(null); setDraft(e.target.value); }} disabled={readOnly || busy}>
            {zones.map(([z, text]) => <option key={z} value={z}>{text}</option>)}
          </select>
          <p className="page-subtitle" style={{ marginTop: 8 }}>
            Time there now: <strong className="tabular">{now.toLocaleString('en-US', { timeZone: draft, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })}</strong>
          </p>
        </div>
      )}
    </section>
  );
}
