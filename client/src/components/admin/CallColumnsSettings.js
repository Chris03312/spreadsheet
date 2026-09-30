import React, { useState, useEffect } from 'react';
import { Save } from 'lucide-react';

const FIELDS = [
  ['phone', 'Phone number', 'Where the softphone reads the number to dial'],
  ['dialingTime', 'Dialing time', 'Filled when the agent presses Call'],
  ['talkStartTime', 'Talk start time', 'Filled when the call is answered'],
  ['endTime', 'End time', 'Filled when the call ends'],
  ['outcome', 'Call outcome', 'Filled with Completed / No Answer / Busy'],
  ['timeShortcut', 'Ctrl+Shift+; columns', 'Columns where the shortcut stamps the current time'],
  ['agent', 'Agent column (exact header)', "Header of the column holding each row's agent full name"],
];

const toText = (list) => (list || []).join(', ');
const toList = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);

// Which spreadsheet columns the softphone reads and fills, matched by header
// text (any header containing one of the words, case-insensitive).
export default function CallColumnsSettings({ headers }) {
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    fetch('/api/settings/call-columns', { headers })
      .then((res) => res.json())
      .then((data) => setForm(Object.fromEntries(FIELDS.map(([k]) => [k, toText(data[k])]))))
      .catch(() => setMsg({ type: 'error', text: 'Failed to load column mapping.' }));
  }, [headers]);

  const save = async () => {
    setMsg(null);
    const body = Object.fromEntries(FIELDS.map(([k]) => [k, toList(form[k])]));
    const res = await fetch('/api/settings/call-columns', { method: 'PUT', headers, body: JSON.stringify(body) });
    setMsg(res.ok ? { type: 'success', text: 'Column mapping saved. Agents get it next time they open a spreadsheet.' } : { type: 'error', text: 'Failed to save.' });
  };

  if (!form) return null;

  return (
    <div className="asterisk-block">
      <div className="asterisk-block-header">
        <h4 className="asterisk-block-title">Spreadsheet Columns</h4>
        <button className="btn btn-sm btn-primary" onClick={save}><Save size={13} /> Save</button>
      </div>
      <p className="page-subtitle">
        Header words that identify each column, comma-separated. A column matches when its
        header (row 1) contains any of the words — except the Agent column, whose header must
        equal one of the names exactly. Agents only see rows whose Agent cell is their full name.
      </p>
      {msg && <div className={msg.type === 'error' ? 'error-msg' : 'success-msg'}>{msg.text}</div>}
      <div className="asterisk-conn-grid">
        {FIELDS.map(([key, label, hint]) => (
          <div className="form-group" key={key}>
            <label>{label}</label>
            <input
              type="text"
              value={form[key]}
              onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
              title={hint}
              placeholder={hint}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
