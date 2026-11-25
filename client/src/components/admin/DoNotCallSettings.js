import React, { useCallback, useEffect, useState } from 'react';
import { ShieldOff, Plus, Trash2, Loader2 } from 'lucide-react';

// Admin-managed list of numbers agents may never dial. The server checks it
// before every CallGate dial, so stale lead lists cannot bypass it.
export default function DoNotCallSettings({ headers }) {
  const [rows, setRows] = useState([]);
  const [phone, setPhone] = useState('');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/dnc', { headers });
      if (!res.ok) throw new Error();
      setRows(await res.json());
    } catch {
      setError('Could not load the do-not-call list.');
    } finally {
      setLoading(false);
    }
  }, [headers]);

  useEffect(() => { load(); }, [load]);

  const add = async (e) => {
    e.preventDefault();
    if (!phone.trim()) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/dnc', {
        method: 'POST',
        headers,
        body: JSON.stringify({ phone, reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not add that number.');
      setPhone('');
      setReason('');
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id) => {
    if (!window.confirm('Allow calls to this number again?')) return;
    const res = await fetch(`/api/dnc/${id}`, { method: 'DELETE', headers });
    if (res.ok) setRows((prev) => prev.filter((r) => r.id !== id));
    else setError('Could not remove that number.');
  };

  return (
    <div className="asterisk-block">
      <div className="asterisk-block-header">
        <h4 className="asterisk-block-title"><ShieldOff size={14} /> Do Not Call</h4>
        <span className="dnc-count">{rows.length} number{rows.length === 1 ? '' : 's'}</span>
      </div>
      <p className="page-subtitle">
        The softphone refuses to dial these numbers, including when they appear in a lead sheet.
      </p>
      {error && <div className="goip-status-error">⚠ {error}</div>}

      <form className="dnc-form" onSubmit={add}>
        <input
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="09XXXXXXXXX"
          aria-label="Phone number"
        />
        <input
          type="text"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Reason (optional)"
          aria-label="Reason"
        />
        <button className="btn btn-sm btn-primary" disabled={busy || !phone.trim()}>
          {busy ? <Loader2 size={13} className="spin" /> : <Plus size={13} />} Add
        </button>
      </form>

      {loading ? (
        <div className="goip-status-loading"><Loader2 size={18} className="spin" /> Loading…</div>
      ) : rows.length === 0 ? (
        <div className="goip-updated">No blocked numbers.</div>
      ) : (
        <div className="dnc-list">
          {rows.map((r) => (
            <div key={r.id} className="dnc-row">
              <span className="dnc-phone">{r.phone}</span>
              <span className="dnc-reason">{r.reason || '—'}</span>
              <span className="dnc-meta">{r.added_by ? `by ${r.added_by}` : ''}</span>
              <button className="softphone-icon-btn danger" onClick={() => remove(r.id)} title="Remove">
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
