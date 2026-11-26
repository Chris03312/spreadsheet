import React, { useState, useEffect } from 'react';
import { Save } from 'lucide-react';

const FIELDS = [
  ['phone', 'Phone number', 'Where the softphone reads the number to dial'],
  ['dialingTime', 'Dialing time', 'Filled when the agent presses Call'],
  ['talkStartTime', 'Talk start time', 'Filled when the call is answered'],
  ['endTime', 'End time', 'Filled when the call ends'],
  ['outcome', 'Call outcome', 'Filled with Completed / No Answer / Busy'],
  ['timeShortcut', 'Ctrl+Shift+; columns', 'Columns where the shortcut stamps the current time'],
  ['wrapUp', 'End-of-call form', 'Exact column names asked after each call, in order. A column with a Dropdowns list becomes a select; the rest are text fields.'],
];

const toText = (list) => (list || []).join(', ');
const toList = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);

// Which spreadsheet columns the softphone reads and fills, matched by header
// text (any header containing one of the words, case-insensitive).
export default function CallColumnsSettings({ headers }) {
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState(null);

  const [windowMinutes, setWindowMinutes] = useState('0');

  useEffect(() => {
    fetch('/api/settings/call-columns', { headers })
      .then((res) => res.json())
      .then((data) => setForm(Object.fromEntries(FIELDS.map(([k]) => [k, toText(data[k])]))))
      .catch(() => setMsg({ type: 'error', text: 'Failed to load column mapping.' }));
    fetch('/api/settings/call-rules', { headers })
      .then((res) => res.json())
      .then((data) => setWindowMinutes(String((data && data.dialingTimeWindowMinutes) || 0)))
      .catch(() => {});
  }, [headers]);

  const save = async () => {
    setMsg(null);
    const body = Object.fromEntries(FIELDS.map(([k]) => [k, toList(form[k])]));
    const [cols, rules] = await Promise.all([
      fetch('/api/settings/call-columns', { method: 'PUT', headers, body: JSON.stringify(body) }),
      fetch('/api/settings/call-rules', { method: 'PUT', headers, body: JSON.stringify({ dialingTimeWindowMinutes: Number(windowMinutes) || 0 }) }),
    ]);
    if (!rules.ok) {
      const data = await rules.json().catch(() => ({}));
      setMsg({ type: 'error', text: data.error || 'Failed to save the Dialing Time rule.' });
      return;
    }
    setMsg(cols.ok ? { type: 'success', text: 'Saved. Agents get the columns next time they open a spreadsheet; the Dialing Time rule applies at once.' } : { type: 'error', text: 'Failed to save.' });
  };

  if (!form) return null;

  return (
    <>
      <div className="admin-page-head">
        <div>
          <h2>Call Settings</h2>
          <p className="page-subtitle">Which columns the softphone reads and fills, and the rules agents work under.</p>
        </div>
        <button className="btn btn-primary" onClick={save}><Save size={14} /> Save</button>
      </div>
      {msg && <div className={msg.type === 'error' ? 'error-msg' : 'success-msg'}>{msg.text}</div>}

      <section className="settings-card">
        <h3>Spreadsheet columns</h3>
        <p className="page-subtitle">Header words, comma-separated. A column matches when its header (row 1) contains any of them.</p>
        <div className="settings-grid">
          {FIELDS.map(([key, label, hint]) => (
            <div className="form-group" key={key}>
              <label htmlFor={`cc-${key}`}>{label}</label>
              <input
                id={`cc-${key}`}
                type="text"
                value={form[key]}
                onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                placeholder={hint}
              />
              <small className="field-hint">{hint}</small>
            </div>
          ))}
        </div>
      </section>

      <section className="settings-card">
        <h3>Rules</h3>
        <div className="form-group settings-narrow">
          <label htmlFor="cc-window">Dialing Time allowed window (minutes)</label>
          <input id="cc-window" type="number" min="0" max="1440" value={windowMinutes} onChange={(e) => setWindowMinutes(e.target.value)} />
          <small className="field-hint">0 = off. An agent&apos;s time outside the window is put back and marked Reverted in the cell&apos;s history.</small>
        </div>
      </section>
    </>
  );
}
