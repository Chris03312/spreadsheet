import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { SoftphoneDock } from '../components/SoftphoneHost';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import Logo from '../components/Logo';
import AccountMenu from '../components/AccountMenu';
import { useConfirm } from '../components/ConfirmDialog';
import { ArrowLeft, Trash2, RotateCcw, Loader2 } from 'lucide-react';

const formatDate = (value) => new Date(value).toLocaleString([], {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});

// Restores/deletes in flight live outside the page, so leaving the Trash and
// coming back still shows "Deleting…" (the request keeps running meanwhile).
let pending = {}; // id -> 'restore' | 'delete'
const gone = new Set(); // ids deleted forever: hidden even if this page was reopened while it ran
const listeners = new Set();
const markBusy = (id, action) => {
  pending = { ...pending };
  if (action) pending[id] = action; else delete pending[id];
  listeners.forEach((fn) => fn(pending));
};

// Spreadsheets moved to the Trash. Agents see their own; admins see every one.
export default function Trash() {
  const { token } = useAuth();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  // Every request in flight, so several rows can be deleted at once and each keeps its own spinner.
  const [busy, setBusy] = useState(pending);
  useEffect(() => {
    listeners.add(setBusy);
    setBusy(pending);
    return () => listeners.delete(setBusy);
  }, []);

  const headers = useMemo(() => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }), [token]);

  const load = useCallback(() => {
    setError('');
    fetch('/api/spreadsheets/trash', { headers })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error())))
      .then((data) => setItems(Array.isArray(data) ? data : []))
      .catch(() => {
        setItems([]);
        setError('Could not load the Trash.');
      });
  }, [headers]);

  useEffect(() => { load(); }, [load]);

  const restore = async (sheet) => {
    const ok = await confirm({
      title: 'Restore spreadsheet?',
      message: `“${sheet.name}” will be moved back to your spreadsheets.`,
      confirmLabel: 'Restore',
    });
    if (!ok) return;
    markBusy(sheet.id, 'restore');
    setError('');
    try {
      const res = await fetch(`/api/spreadsheets/${sheet.id}/restore`, { method: 'POST', headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not restore that spreadsheet.');
      setItems((prev) => (prev || []).filter((s) => s.id !== sheet.id));
    } catch (err) {
      setError(err.message);
    } finally {
      markBusy(sheet.id, null);
    }
  };

  const deleteForever = async (sheet) => {
    const ok = await confirm({
      title: 'Delete permanently?',
      message: `“${sheet.name}” and all of its data will be deleted forever. This cannot be undone.`,
      confirmLabel: 'Delete forever',
      danger: true,
    });
    if (!ok) return;
    markBusy(sheet.id, 'delete');
    setError('');
    try {
      const res = await fetch(`/api/spreadsheets/${sheet.id}/permanent`, { method: 'DELETE', headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not delete that spreadsheet.');
      gone.add(sheet.id);
      setItems((prev) => (prev || []).filter((s) => s.id !== sheet.id));
    } catch (err) {
      setError(err.message);
    } finally {
      markBusy(sheet.id, null);
    }
  };

  const shown = items && items.filter((s) => !gone.has(s.id));

  const owner = (sheet) => sheet.creator_full_name || sheet.creator_name || 'Unknown';

  return (
    <div>
      <nav className="navbar">
        <div className="navbar-brand" style={{ cursor: 'pointer' }} onClick={() => navigate('/')}>
          <span className="logo-mark"><Logo size={22} /></span>
          Spreadsheet
        </div>
        <div className="navbar-right">
          <SoftphoneDock />
          <button className="btn btn-sm btn-secondary" onClick={() => navigate('/')}>
            <ArrowLeft size={14} /> Back to spreadsheets
          </button>
          <AccountMenu />
        </div>
      </nav>

      <div className="dashboard">
        <div className="dashboard-header">
          <div>
            <h1><Trash2 size={22} aria-hidden="true" /> Trash</h1>
            <p className="page-subtitle">Spreadsheets you moved to the Trash. Restore one to keep working on it.</p>
          </div>
        </div>

        {error && <div className="error-msg">{error}</div>}

        {shown === null ? (
          <p className="admin-empty"><Loader2 size={15} className="spin" /> Loading…</p>
        ) : shown.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon"><Trash2 size={36} strokeWidth={1.2} /></div>
            <h3>Trash is empty</h3>
            <p>Spreadsheets you move to the Trash will appear here.</p>
          </div>
        ) : (
          <div className="admin-table-wrap">
            <table className="file-table">
              <thead>
                <tr><th>Name</th><th>Created by</th><th>Moved to Trash</th><th aria-label="Actions" /></tr>
              </thead>
              <tbody>
                {shown.map((sheet) => (
                  <tr key={sheet.id}>
                    <td><strong>{sheet.name}</strong></td>
                    <td className="muted">{owner(sheet)}</td>
                    <td className="muted">{sheet.deleted_at ? formatDate(sheet.deleted_at) : '—'}</td>
                    <td>
                      <div className="file-actions">
                        <button
                          className="btn btn-sm btn-primary"
                          onClick={() => restore(sheet)}
                          disabled={!!busy[sheet.id]}
                        >
                          {busy[sheet.id] === 'restore'
                            ? <Loader2 size={13} className="spin" />
                            : <RotateCcw size={13} />} Restore
                        </button>
                        <button
                          className="btn btn-sm btn-danger"
                          onClick={() => deleteForever(sheet)}
                          disabled={!!busy[sheet.id]}
                          title="Delete permanently"
                        >
                          {busy[sheet.id] === 'delete'
                            ? <><Loader2 size={13} className="spin" /> Deleting…</>
                            : <><Trash2 size={13} /> Delete</>}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
