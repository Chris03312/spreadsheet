import React, { useState, useEffect } from 'react';
import { Save, Phone, CheckCircle2, Clock, ClipboardCheck, Timer, Columns3, GripVertical, ArrowUp, ArrowDown, X, Plus } from 'lucide-react';
import Skeleton from '../Skeleton';

const toText = (list) => (list || []).join(', ');
const toList = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);

// Column mapping, by card. Each field holds header words, comma-separated; a
// column matches when its header contains any of them (capitals ignored).
const CALL_TIMES = [
  ['dialingTime', 'Dialing time', 'Agent presses Call'],
  ['ringTime', 'Ring time', 'Customer’s phone rings'],
  ['pickupTime', 'Pickup time', 'Customer answers'],
  ['talkStartTime', 'Talk start', 'Customer answers'],
  ['endTime', 'End time', 'Call ends'],
];
const COLUMN_KEYS = ['phone', 'outcome', 'dialingRounds', 'timeShortcut', ...CALL_TIMES.map(([k]) => k)];

const SECTIONS = [
  { key: 'columns', label: 'Column mapping', icon: Columns3 },
  { key: 'form', label: 'End-of-call form', icon: ClipboardCheck },
  { key: 'rules', label: 'Call rules', icon: Timer },
];

// What the end-of-call form shows for a column name (as the softphone decides).
const fieldKind = (name) => (/date/i.test(name) ? 'date' : /amount/i.test(name) ? 'amount' : 'text or list');

// Which spreadsheet columns the softphone reads and fills, the end-of-call
// form, and the rules agents work under. One Save covers every section.
export default function CallColumnsSettings({ headers, readOnly }) {
  const [section, setSection] = useState('columns');
  const [form, setForm] = useState(null); // column key -> comma text
  const [wrapUp, setWrapUp] = useState([]); // end-of-call form: exact column names, in order
  const [required, setRequired] = useState([]); // names in wrapUp the agent must fill
  const [newField, setNewField] = useState('');
  const [drag, setDrag] = useState(null); // index being dragged
  const [dragOver, setDragOver] = useState(null);
  const [windowMinutes, setWindowMinutes] = useState('0');
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch('/api/settings/call-columns', { headers })
      .then((res) => res.json())
      .then((data) => {
        setForm(Object.fromEntries(COLUMN_KEYS.map((k) => [k, toText(data[k])])));
        setWrapUp(Array.isArray(data.wrapUp) ? data.wrapUp : []);
        setRequired(Array.isArray(data.wrapUpRequired) ? data.wrapUpRequired : null); // null: never saved, filled below
      })
      .catch(() => setMsg({ type: 'error', text: 'Failed to load the call settings.' }));
    fetch('/api/settings/call-rules', { headers })
      .then((res) => res.json())
      .then((data) => setWindowMinutes(String((data && data.dialingTimeWindowMinutes) || 0)))
      .catch(() => {});
  }, [headers]);

  const save = async () => {
    setMsg(null);
    setSaving(true);
    const body = { ...Object.fromEntries(COLUMN_KEYS.map((k) => [k, toList(form[k])])), wrapUp, wrapUpRequired: requiredNow.filter((n) => wrapUp.includes(n)) };
    try {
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
    } catch {
      setMsg({ type: 'error', text: 'Failed to save. Check the connection and try again.' });
    } finally {
      setSaving(false);
    }
  };

  const move = (from, to) => {
    if (from === null || to < 0 || to >= wrapUp.length || from === to) return;
    setWrapUp((list) => { const next = list.slice(); const [item] = next.splice(from, 1); next.splice(to, 0, item); return next; });
  };
  const addField = (e) => {
    e.preventDefault();
    const name = newField.replace(/\s+/g, ' ').trim();
    if (!name || wrapUp.some((n) => n.toLowerCase() === name.toLowerCase())) return;
    setWrapUp((list) => [...list, name]);
    setNewField('');
  };

  if (!form) return msg ? <div className="error-msg">{msg.text}</div> : <Skeleton kind="form" rows={6} />;

  const words = (key, label) => (
    <label className="call-field">
      <span>{label}</span>
      <input type="text" value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
    </label>
  );
  // As the softphone decides: Call outcome columns are set automatically (not
  // asked); the field the queue waits for is the first "disposition", else "result".
  const outcomeWords = toList(form.outcome || '');
  const isAuto = (n) => outcomeWords.some((w) => n.toLowerCase().includes(w));
  const byDispo = wrapUp.findIndex((n) => !isAuto(n) && /disposition/i.test(n));
  const resultIndex = byDispo >= 0 ? byDispo : wrapUp.findIndex((n) => !isAuto(n) && /result/i.test(n));
  // Never saved: the call result field starts ticked, as the softphone treats it.
  const requiredNow = required || (resultIndex >= 0 ? [wrapUp[resultIndex]] : []);

  return (
    <>
      <div className="admin-page-head">
        <div>
          <h2>Call Settings</h2>
          <p className="page-subtitle">How the softphone reads and fills each spreadsheet. Columns are matched by header words, ignoring capitals.</p>
        </div>
        <button className="btn btn-primary" onClick={save} disabled={saving || readOnly}><Save size={14} /> {saving ? 'Saving…' : 'Save settings'}</button>
      </div>
      {msg && <div className={msg.type === 'error' ? 'error-msg' : 'success-msg'}>{msg.text}</div>}

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Call settings sections">
          <div className="settings-nav-label">Calls</div>
          {SECTIONS.map(({ key, label, icon: Icon }) => (
            <button key={key} type="button" className={`settings-nav-item${section === key ? ' active' : ''}`} aria-current={section === key ? 'page' : undefined} onClick={() => setSection(key)}>
              <Icon size={15} aria-hidden="true" /> {label}
            </button>
          ))}
        </nav>

        <fieldset className="settings-content readonly-fieldset" disabled={readOnly}>
          {readOnly && <div className="readonly-note" role="note">Only the System Administrator can change these settings.</div>}
          {section === 'columns' && (
            <>
              <p className="page-subtitle settings-lead">Each card lists the header words a column is found by. Separate words with commas.</p>
              <div className="call-cards">
                <section className="call-card">
                  <div className="call-card-head">
                    <span className="call-card-icon"><Phone size={20} /></span>
                    <div><h3>Who to call</h3><span>Read from the row</span></div>
                  </div>
                  {words('phone', 'Phone number')}
                  <p className="admin-cell-muted">Agents&apos; queues hold only rows whose Agent Name column (any header with “agent” or “assigned”) has their name.</p>
                </section>

                <section className="call-card">
                  <div className="call-card-head">
                    <span className="call-card-icon"><CheckCircle2 size={20} /></span>
                    <div><h3>Call result</h3><span>Written when the call ends</span></div>
                  </div>
                  <div className="call-card-pair">
                    {words('outcome', 'Call outcome')}
                    {words('dialingRounds', 'Dialing rounds (+1 per dial)')}
                  </div>
                  <p className="admin-cell-muted">Set automatically when the call ends (Talked / Contact_Unanswered); agents don&apos;t pick it. Fix a wrong one in the sheet.</p>
                </section>

                <section className="call-card call-card-wide">
                  <div className="call-card-head">
                    <span className="call-card-icon"><Clock size={20} /></span>
                    <div><h3>Call times</h3><span>Stamped on the dialed number&apos;s row as the call moves along</span></div>
                  </div>
                  <ol className="call-steps">
                    {CALL_TIMES.map(([key, label, when], i) => (
                      <li key={key}>
                        <label className="call-step">
                          <strong>{i + 1} · {label}</strong>
                          <span>{when}</span>
                          <input type="text" value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} aria-label={`${label} column words`} />
                        </label>
                      </li>
                    ))}
                  </ol>
                  {words('timeShortcut', 'Ctrl+Shift+; stamps the time by hand in these columns')}
                </section>
              </div>
            </>
          )}

          {section === 'form' && (
            <section className="call-card call-card-wide">
              <div className="call-card-head">
                <span className="call-card-icon"><ClipboardCheck size={20} /></span>
                <div><h3>End-of-call form</h3><span>Asked in the softphone after each call, in this order. Drag (or use the arrows) to reorder.</span></div>
              </div>
              {!wrapUp.length && <p className="admin-empty">No fields — the softphone only asks for the call result.</p>}
              <ol className="wrapup-list">
                {wrapUp.map((name, i) => (
                  <li
                    key={name}
                    className={`wrapup-item${drag === i ? ' dragging' : ''}${dragOver === i ? ' drag-over' : ''}${i === resultIndex ? ' is-result' : ''}`}
                    draggable
                    onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = 'move'; }}
                    onDragEnd={() => { setDrag(null); setDragOver(null); }}
                    onDragOver={(e) => { e.preventDefault(); setDragOver(i); }}
                    onDrop={(e) => { e.preventDefault(); move(drag, i); setDrag(null); setDragOver(null); }}
                  >
                    <GripVertical size={14} className="dropdown-option-grip" aria-hidden="true" />
                    <span className="wrapup-num">{i + 1}</span>
                    <span className="wrapup-name">{name}</span>
                    <span className="wrapup-kind">{isAuto(name) ? 'Set automatically' : i === resultIndex ? 'Call result' : fieldKind(name)}</span>
                    {!isAuto(name) && (
                      <label className="wrapup-required" title="The agent must fill this before saving">
                        <input
                          type="checkbox"
                          checked={requiredNow.includes(name)}
                          onChange={(e) => setRequired(e.target.checked ? [...requiredNow, name] : requiredNow.filter((n) => n !== name))}
                        /> Required
                      </label>
                    )}
                    <button type="button" className="wrapup-btn" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label={`Move ${name} up`}><ArrowUp size={13} /></button>
                    <button type="button" className="wrapup-btn" onClick={() => move(i, i + 1)} disabled={i === wrapUp.length - 1} aria-label={`Move ${name} down`}><ArrowDown size={13} /></button>
                    <button type="button" className="wrapup-btn" onClick={() => setWrapUp((list) => list.filter((n) => n !== name))} aria-label={`Remove ${name}`}><X size={13} /></button>
                  </li>
                ))}
              </ol>
              <form className="wrapup-add" onSubmit={addField}>
                <input type="text" value={newField} onChange={(e) => setNewField(e.target.value)} placeholder="Column name, exactly as in the sheet" aria-label="Add a column to the form" maxLength={100} />
                <button type="submit" className="btn btn-sm btn-secondary" disabled={!newField.trim()}><Plus size={14} /> Add column</button>
              </form>
              <p className="admin-cell-muted">A column with a list in Admin → Dropdowns becomes a pick-list; “date” columns get a date picker, “amount” columns a number field. Tick Required for fields agents must fill before they can save. Remember to Save.</p>
            </section>
          )}

          {section === 'rules' && (
            <section className="call-card call-card-wide">
              <div className="call-card-head">
                <span className="call-card-icon"><Timer size={20} /></span>
                <div><h3>Call rules</h3><span>Apply to agents at once when saved</span></div>
              </div>
              <div className="form-group settings-narrow">
                <label htmlFor="cc-window">Dialing Time allowed window (minutes)</label>
                <input id="cc-window" type="number" min="0" max="1440" value={windowMinutes} onChange={(e) => setWindowMinutes(e.target.value)} />
                <small className="field-hint">0 = off. An agent&apos;s time outside the window is put back and marked Reverted in the cell&apos;s history.</small>
              </div>
            </section>
          )}
        </fieldset>
      </div>
    </>
  );
}
