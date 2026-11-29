import React, { useCallback, useEffect, useState } from 'react';
import { usePaged } from './Pager';
import { ShieldOff, Plus, Trash2, Loader2 } from 'lucide-react';
import { useConfirm } from '../ConfirmDialog';

// Admin-managed list of numbers agents may never dial. The server checks it
// before every CallGate dial, so stale lead lists cannot bypass it.
export default function DoNotCallSettings({ headers, readOnly }) {
  const confirm = useConfirm();
  const [rows, setRows] = useState([]);
  const { pageItems, pager } = usePaged(rows);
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
    const row = rows.find((r) => r.id === id);
    const ok = await confirm({
      title: 'Remove from Do Not Call?',
      message: `Allow calls to ${row ? row.phone : 'this number'} again?`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
    const res = await fetch(`/api/dnc/${id}`, { method: 'DELETE', headers });
    if (res.ok) setRows((prev) => prev.filter((r) => r.id !== id));
    else setError('Could not remove that number.');
  };

  return (
    <>
      <div className="admin-page-head">
        <div>
          <h2><ShieldOff size={20} aria-hidden="true" /> Do Not Call <span className="admin-count">{rows.length}</span></h2>
          <p className="page-subtitle">The softphone refuses to dial these numbers, even when they appear in a lead sheet.</p>
        </div>
      </div>
      {error && <div className="error-msg">{error}</div>}
      {readOnly && <div className="readonly-note" role="note">Only the System Administrator can change these settings.</div>}
      <fieldset className="readonly-fieldset" disabled={readOnly}>
      <form className="settings-card inline-form" onSubmit={add}>
        <div className="form-group">
          <label htmlFor="dnc-phone">Number</label>
          <input id="dnc-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="09XXXXXXXXX" />
        </div>
        <div className="form-group grow">
          <label htmlFor="dnc-reason">Reason (optional)</label>
          <input id="dnc-reason" type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Asked not to be called" />
        </div>
        <button className="btn btn-primary" disabled={busy || !phone.trim()}>
          {busy ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Add number
        </button>
      </form>

      {loading ? (
        <div className="goip-status-loading"><Loader2 size={18} className="spin" /> Loading…</div>
      ) : rows.length === 0 ? (
        <p className="admin-empty">No blocked numbers.</p>
      ) : (
        <div className="admin-table-wrap">
          <table className="file-table">
            <thead><tr><th>Number</th><th>Reason</th><th>Added by</th><th aria-label="Actions" /></tr></thead>
            <tbody>
              {pageItems.map((r) => (
                <tr key={r.id}>
                  <td><strong className="tabular">{r.phone}</strong></td>
                  <td className="muted">{r.reason || '—'}</td>
                  <td className="muted">{r.added_by || '—'}</td>
                  <td className="cell-actions">
                    <button className="btn btn-sm btn-secondary" onClick={() => remove(r.id)}><Trash2 size={13} /> Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {pager}
        </div>
      )}
      </fieldset>
    </>
  );
}
