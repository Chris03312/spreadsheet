import React, { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { useConfirm } from '../ConfirmDialog';
import Skeleton from '../Skeleton';

const SWITCHES = [
  ['softphone', 'Softphone', 'The whole softphone, for every agent.', 'The softphone disappears for every agent. Calls in progress end and SMS blasts that are sending stop.'],
  ['calls', 'Calls', 'Queue, dialer, call history and Call setup.', 'Calling disappears for every agent. Calls in progress end.'],
  ['sms', 'SMS', 'The SMS tab and SMS setup.', 'SMS disappears for every agent. Blasts that are sending stop (they can be sent again later).'],
];

// Admin → Softphone Settings: turn the softphone, calls or SMS on/off for everyone.
// Saving changes every open browser at once; turning back on lets agents carry on.
export default function SoftphoneSwitches({ headers, readOnly }) {
  const confirm = useConfirm();
  const [saved, setSaved] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    fetch('/api/settings/softphone-switches', { headers })
      .then((r) => r.json()).then((s) => { setSaved(s); setDraft(s); })
      .catch(() => setMsg({ ok: false, text: 'Could not load the softphone switches.' }));
  }, [headers]);

  const changed = !!saved && SWITCHES.some(([k]) => saved[k] !== draft[k]);

  const save = async () => {
    // Warn about each part being turned off: it stops work in progress for everyone.
    const off = SWITCHES.filter(([k]) => saved[k] && !draft[k]);
    if (off.length && !(await confirm({
      title: 'Turn it off for everyone?',
      message: off.map(([, , , warning]) => warning).join(' '),
      confirmLabel: 'Save',
      danger: true,
    }))) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/settings/softphone-switches', { method: 'PUT', headers, body: JSON.stringify(draft) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'Save failed');
      setSaved(out);
      setDraft(out);
      setMsg({ ok: true, text: 'Saved. Every open softphone has changed.' });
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
          <h2>Softphone Settings</h2>
          <p className="page-subtitle">Turn parts of the softphone on or off for every agent. Saving changes it right away in every open browser.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={save} disabled={readOnly || busy || !changed}>
          <Save size={14} /> {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
      {readOnly && <div className="readonly-note" role="note">Only the System Administrator can change these settings.</div>}
      {msg && <div className={msg.ok ? 'success-msg' : 'error-msg'}>{msg.text}</div>}
      {!draft && !msg && <Skeleton kind="list" rows={3} />}
      {draft && SWITCHES.map(([key, label, hint]) => {
        const sub = key !== 'softphone';
        const on = draft[key] && (!sub || draft.softphone);
        return (
          <div key={key} className={`softphone-switch${sub ? ' sub' : ''}`}>
            <button
              type="button"
              role="switch"
              aria-checked={draft[key]}
              aria-label={label}
              className={`toggle${draft[key] ? ' on' : ''}`}
              disabled={readOnly || busy || (sub && !draft.softphone)}
              onClick={() => { setMsg(null); setDraft({ ...draft, [key]: !draft[key] }); }}
            >
              <span className="toggle-knob" />
            </button>
            <span className="softphone-switch-text">
              <strong>{label}</strong> <span className={on ? 'on' : 'off'}>{on ? 'On' : 'Off'}</span>
              <small>{hint}</small>
            </span>
          </div>
        );
      })}
    </section>
  );
}
