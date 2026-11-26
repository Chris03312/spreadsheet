import React, { useCallback, useEffect, useState } from 'react';
import { CalendarClock, Phone, X, Loader2, Trash2, CalendarPlus } from 'lucide-react';
import { formatTime } from '../../lib/format';
import { useConfirm } from '../ConfirmDialog';

function localInput(date) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Scheduled callbacks for the active sheet, backed by the existing
// scheduled-calls API and scheduler. The scheduler dials due rows through the
// agent's own CallGate phone, one call at a time.
export default function CallbacksPanel({
  spreadsheetId, sheetId, headers, seed, onClose, onDial, onChanged,
}) {
  const confirm = useConfirm();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [phone, setPhone] = useState(seed?.phone || '');
  const [rowIndex, setRowIndex] = useState(Number.isInteger(seed?.row) ? seed.row : null);
  const [when, setWhen] = useState(localInput(Date.now() + 60 * 60 * 1000));
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const q = new URLSearchParams({ spreadsheetId: String(spreadsheetId) });
      if (sheetId) q.set('sheetId', String(sheetId));
      const res = await fetch(`/api/scheduled-calls?${q}`, { headers });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setItems(Array.isArray(data) ? data : []);
    } catch {
      setError('Could not load callbacks.');
    } finally {
      setLoading(false);
    }
  }, [spreadsheetId, sheetId, headers]);

  useEffect(() => { load(); }, [load]);

  const create = async (e) => {
    e.preventDefault();
    if (!phone.trim() || !when) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/scheduled-calls', {
        method: 'POST',
        headers,
        body: JSON.stringify([{
          spreadsheetId,
          sheetId,
          rowIndex,
          phone_number: phone.trim(),
          call_at: new Date(when).toISOString(),
          notes: notes.trim(),
        }]),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not schedule that callback.');
      setNotes('');
      await load();
      if (onChanged) onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (item) => {
    const ok = await confirm({
      title: 'Cancel this callback?',
      message: `The callback to ${item.phone_number} will not be dialed.`,
      confirmLabel: 'Cancel callback',
      cancelLabel: 'Keep it',
      danger: true,
    });
    if (!ok) return;
    const res = await fetch(`/api/scheduled-calls/${item.id}/cancel`, { method: 'POST', headers });
    if (res.ok) {
      await load();
      if (onChanged) onChanged();
    } else setError('Could not cancel that callback.');
  };

  const pending = items.filter((i) => i.status === 'scheduled');
  const now = Date.now();

  return (
    <div className="callbacks-overlay" onClick={onClose}>
      <div className="callbacks-panel" onClick={(e) => e.stopPropagation()}>
        <div className="callbacks-head">
          <div><CalendarClock size={16} /> Callbacks</div>
          <button className="softphone-icon-btn" onClick={onClose} title="Close"><X size={14} /></button>
        </div>

        {error && <div className="softphone-sms-msg error">{error}</div>}

        <form className="callbacks-form" onSubmit={create}>
          <div className="callbacks-form-title"><CalendarPlus size={13} /> Schedule a callback</div>
          <div className="callbacks-form-grid">
            <label>
              <span>Number</span>
              <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="09XXXXXXXXX" />
            </label>
            <label>
              <span>When</span>
              <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
            </label>
          </div>
          <label className="callbacks-notes">
            <span>Notes</span>
            <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </label>
          <button className="btn btn-sm btn-primary" disabled={busy || !phone.trim() || !when}>
            {busy ? <Loader2 size={13} className="spin" /> : <CalendarPlus size={13} />} Schedule
          </button>
        </form>

        <div className="callbacks-list-head">
          <span>Scheduled</span>
          <span>{pending.length}</span>
        </div>

        {loading ? (
          <div className="callbacks-empty"><Loader2 size={15} className="spin" /> Loading…</div>
        ) : pending.length === 0 ? (
          <div className="callbacks-empty">No callbacks scheduled for this sheet.</div>
        ) : (
          <div className="callbacks-list">
            {pending.map((item) => {
              const due = new Date(item.call_at).getTime() <= now;
              return (
                <div key={item.id} className={`callbacks-item${due ? ' due' : ''}`}>
                  <div className="callbacks-item-main">
                    <span className="callbacks-item-phone">{item.phone_number}</span>
                    <span className="callbacks-item-when">
                      {formatTime(item.call_at)}{due ? ' · due now' : ''}
                      {item.row_index !== null ? ` · row ${item.row_index + 1}` : ''}
                    </span>
                    {item.notes && <span className="callbacks-item-notes">{item.notes}</span>}
                  </div>
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => onDial({ number: item.phone_number, row: item.row_index })}
                    title="Call now through your gateway phone"
                  >
                    <Phone size={12} /> Call
                  </button>
                  <button className="softphone-icon-btn danger" onClick={() => cancel(item)} title="Cancel"><Trash2 size={13} /></button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
