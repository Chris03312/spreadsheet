import React, { useRef, useState } from 'react';
import { Download, FileUp, Loader2, X, Upload } from 'lucide-react';
import { downloadSheetAsExcel } from '../../lib/excelExport';

const COLUMNS = ['Username', 'Full Name', 'Role', 'Password', 'Campaigns', 'First Login'];
const FIELD = { username: 'username', 'full name': 'full_name', fullname: 'full_name', name: 'full_name', role: 'role', password: 'password', campaigns: 'campaigns', campaign: 'campaigns', 'first login': 'first_login', firstlogin: 'first_login' };
const key = (v) => String(v ?? '').replace(/[\s _]+/g, ' ').trim().toLowerCase();
const MAX = 500;

// Reads the first sheet: a header row (Username, Full Name, Role, Password and
// optional Campaigns, any order) then one user per row. Blank rows are ignored.
async function readUsers(file) {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
  if (!rows.length) throw new Error('The file is empty.');
  const cols = rows[0].map((h) => FIELD[key(h)] || FIELD[key(h).replace(/ /g, '')] || null);
  const missing = ['username', 'password'].filter((f) => !cols.includes(f));
  if (missing.length) throw new Error(`Row 1 needs the columns ${COLUMNS.slice(0, 4).join(', ')} (Campaigns and First Login are optional). Missing: ${missing.join(', ')}.`);
  return rows.slice(1)
    .map((r) => Object.fromEntries(cols.map((f, i) => [f, String(r[i] ?? '').trim()]).filter(([f]) => f)))
    .filter((u) => Object.values(u).some(Boolean));
}

// Admin → Users → Import users: download the template, fill it, upload it.
export default function ImportUsersModal({ headers, onClose, onImported }) {
  const [users, setUsers] = useState(null);
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { created, skipped }
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef(null);

  const template = () => downloadSheetAsExcel(
    [COLUMNS, ['jdelacruz', 'Juan Dela Cruz', 'agent', 'changeme123', 'MPL, MEC', 'yes'], ['msantos', 'Maria Santos', 'admin', 'changeme456', '', 'no']],
    'Users',
    'user-import-template',
  );

  const pick = async (file) => {
    if (!file) return;
    setError('');
    setResult(null);
    setUsers(null);
    setFileName(file.name);
    try {
      const list = await readUsers(file);
      if (!list.length) throw new Error('No users found under the header row.');
      if (list.length > MAX) throw new Error(`The file has ${list.length} users; import at most ${MAX} at a time.`);
      setUsers(list);
    } catch (err) {
      setError(err.message || 'Could not read this file.');
    }
  };

  const run = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/auth/admin/import-users', { method: 'POST', headers, body: JSON.stringify({ users }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Import failed.');
      setResult(data);
      setUsers(null);
      if (data.created.length) onImported(data.created);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-overlay" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal modal-wide import-users" role="dialog" aria-modal="true" aria-labelledby="import-users-title">
        <div className="side-panel-head">
          <h2 id="import-users-title">Import users</h2>
          <button className="btn btn-sm btn-secondary" onClick={onClose} disabled={busy} aria-label="Close"><X size={14} /></button>
        </div>

        <section className="import-step">
          <h3><span className="step-num">1</span> Download the template</h3>
          <p className="muted">One user per row. Columns: <b>Username</b>, <b>Full Name</b>, <b>Role</b> (agent or admin), <b>Password</b> (at least 6 characters), and optionally <b>Campaigns</b>: one or more existing campaign names separated by commas, e.g. <i>MPL, MEC</i>, and <b>First Login</b>: <i>yes</i> (or blank) makes them change the password at first login, <i>no</i> keeps it. Agents need a full name. Up to {MAX} users per file.</p>
          <button className="btn btn-secondary" onClick={template}><Download size={14} /> Download template (.xlsx)</button>
        </section>

        <section className="import-step">
          <h3><span className="step-num">2</span> Upload the filled file</h3>
          <button
            type="button"
            className={`drop-zone${dragOver ? ' over' : ''}`}
            onClick={() => inputRef.current && inputRef.current.click()}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); pick(e.dataTransfer.files[0]); }}
          >
            <FileUp size={26} aria-hidden="true" />
            <span>{fileName || 'Drop the file here, or click to choose'}</span>
            <small className="muted">.xlsx, .xls or .csv</small>
          </button>
          <input ref={inputRef} type="file" accept=".xlsx,.xls,.csv" hidden onChange={(e) => { pick(e.target.files[0]); e.target.value = ''; }} />

          {error && <div className="error-msg">{error}</div>}

          {users && (
            <>
              <p className="muted">{users.length} user{users.length === 1 ? '' : 's'} found. Existing usernames are skipped, not changed. Campaign names must already exist (Admin → Campaigns).</p>
              <div className="admin-table-wrap import-preview">
                <table className="file-table">
                  <thead><tr><th>Username</th><th>Full Name</th><th>Role</th><th>Password</th><th>Campaigns</th><th>First Login</th></tr></thead>
                  <tbody>
                    {users.slice(0, 8).map((u, i) => (
                      <tr key={i}><td>{u.username}</td><td>{u.full_name}</td><td>{u.role || 'agent'}</td><td className="muted">{u.password ? '••••••' : ''}</td><td>{u.campaigns || <span className="muted">—</span>}</td><td>{u.first_login || 'yes'}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {users.length > 8 && <p className="muted small">…and {users.length - 8} more.</p>}
            </>
          )}
        </section>

        {result && (
          <section className="import-step">
            <div className="success-msg">Created {result.created.length} user{result.created.length === 1 ? '' : 's'}.{result.skipped.length ? ` Skipped ${result.skipped.length}.` : ''}</div>
            {result.skipped.length > 0 && (
              <div className="admin-table-wrap import-preview">
                <table className="file-table">
                  <thead><tr><th>Row</th><th>Username</th><th>Why skipped</th></tr></thead>
                  <tbody>
                    {result.skipped.map((s) => <tr key={s.row}><td>{s.row}</td><td>{s.username || '—'}</td><td className="muted">{s.reason}</td></tr>)}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        <div className="modal-actions">
          <button className="btn btn-secondary" onClick={onClose} disabled={busy}>{result ? 'Done' : 'Cancel'}</button>
          <button className="btn btn-primary" onClick={run} disabled={!users || busy}>
            {busy ? <><Loader2 size={14} className="spin" /> Importing…</> : <><Upload size={14} /> Import {users ? users.length : ''} users</>}
          </button>
        </div>
      </div>
    </div>
  );
}
