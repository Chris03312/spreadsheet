import React, { useState } from 'react';
import { UserPlus, Trash2, Loader2, Search, Save, FileUp, Eye, EyeOff } from 'lucide-react';
import ImportUsersModal from './ImportUsersModal';
import { useConfirm } from '../ConfirmDialog';

const ROLE_OPTIONS = [
  ['agent', 'Agent'],
  ['admin', 'Admin'],
];
const EMPTY_FORM = { username: '', full_name: '', password: '', role: 'agent' };

// Users: title + Add user, filters, table. Creating and editing happen in a
// modal that stays open while the admin is filling it in.
export default function UsersTab({ users, setUsers, currentUser, headers, loading, setError, setSuccess }) {
  const confirm = useConfirm();
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [panel, setPanel] = useState(null); // null | 'new' | user id
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const editing = panel && panel !== 'new' ? users.find((u) => u.id === panel) : null;
  const isMe = editing && editing.id === currentUser.id;
  const setField = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  const openNew = () => { setForm(EMPTY_FORM); setFormError(''); setShowPassword(false); setPanel('new'); };
  const openEdit = (u) => { setForm({ username: u.username, full_name: u.full_name || '', password: '', role: u.role }); setFormError(''); setShowPassword(false); setPanel(u.id); };
  const closePanel = () => { setPanel(null); setFormError(''); };

  const save = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setFormError('');
    setSaving(true);
    try {
      if (panel === 'new') {
        const res = await fetch('/api/auth/admin/create-user', { method: 'POST', headers, body: JSON.stringify(form) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to create user.');
        setUsers((prev) => [{ ...data, campaigns: [], has_phone: false }, ...prev]);
        setSuccess(data.role === 'agent'
          ? `Agent "${data.username}" created. Add them to campaigns in Campaigns.`
          : `Admin "${data.username}" created.`);
      } else {
        const changes = { full_name: form.full_name.trim(), role: form.role };
        if (form.password) changes.password = form.password;
        const res = await fetch(`/api/auth/users/${editing.id}`, { method: 'PUT', headers, body: JSON.stringify(changes) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to update user.');
        setUsers((prev) => prev.map((x) => (x.id === editing.id ? { ...x, ...data } : x)));
        setSuccess(`Saved ${editing.username}. ${form.password ? 'New password set; they must sign in again.' : 'Changes apply the next time they sign in.'}`);
      }
      setPanel(null);
    } catch (err) {
      setFormError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const deleteUser = async () => {
    const ok = await confirm({
      title: 'Delete user?',
      message: `Delete ${editing.username}? This cannot be undone.`,
      confirmLabel: 'Delete user',
      danger: true,
    });
    if (!ok) return;
    setFormError('');
    try {
      const res = await fetch(`/api/auth/users/${editing.id}`, { method: 'DELETE', headers });
      if (!res.ok) throw new Error((await res.json()).error || 'Failed to delete user.');
      setUsers((prev) => prev.filter((x) => x.id !== editing.id));
      setSuccess(`Deleted ${editing.username}.`);
      closePanel();
    } catch (err) {
      setFormError(err.message);
    }
  };

  const q = search.trim().toLowerCase();
  const filtered = users.filter((u) => (!roleFilter || u.role === roleFilter)
    && (!q || [u.username, u.full_name, u.email].some((v) => (v || '').toLowerCase().includes(q))));

  return (
    <div className="admin-tab-body">
      <div className="admin-page-head">
        <div>
          <h2>Users <span className="admin-count">{filtered.length}</span></h2>
          <p className="page-subtitle">Who can sign in, their role and campaigns.</p>
        </div>
        <div className="head-actions">
          <button className="btn btn-secondary" onClick={() => setImporting(true)}><FileUp size={15} /> Import users</button>
          <button className="btn btn-primary" onClick={openNew}><UserPlus size={15} /> Add user</button>
        </div>
      </div>

      <div className="admin-with-panel">
        <div className="admin-with-panel-main">
          <div className="admin-filters">
            <div className="admin-search">
              <Search size={15} />
              <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or username…" aria-label="Search users" />
            </div>
            <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Role">
              <option value="">All roles</option>
              {ROLE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}s</option>)}
            </select>
          </div>

          {loading ? (
            <p className="admin-empty">Loading users...</p>
          ) : filtered.length === 0 ? (
            <p className="admin-empty">No users found.</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="file-table">
                <thead><tr><th>Name</th><th>Role</th><th>Campaigns</th><th>Phone</th></tr></thead>
                <tbody>
                  {filtered.map((u) => (
                    <tr key={u.id} onClick={() => openEdit(u)} className={panel === u.id ? 'is-selected' : ''}>
                      <td>
                        <button className="file-name" onClick={(e) => { e.stopPropagation(); openEdit(u); }}>
                          {u.full_name || u.username}{u.id === currentUser.id ? ' (you)' : ''}
                        </button>
                        <div className="muted small">{u.username}</div>
                      </td>
                      <td><span className={`role-badge role-${u.role}`}>{u.role}</span></td>
                      <td className="muted">{u.role === 'agent' ? (u.campaigns && u.campaigns.length ? u.campaigns.join(', ') : 'None yet') : 'All'}</td>
                      <td>{u.role === 'agent' ? (u.has_phone ? <span className="pill pill-ok">Set up</span> : <span className="muted">Not set up</span>) : <span className="muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {panel && (
          <div className="modal-overlay">
            <div className="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="user-modal-title">
              <h2 id="user-modal-title">
                {panel === 'new' ? 'Add user' : `Edit ${editing ? editing.full_name || editing.username : ''}`}
              </h2>
              {formError && <div className="error-msg">{formError}</div>}
              <form onSubmit={save}>
                <div className="form-group">
                  <label>Username</label>
                  <input type="text" value={form.username} onChange={setField('username')} required disabled={panel !== 'new'} autoFocus />
                </div>
                <div className="form-group">
                  <label>Full name</label>
                  <input type="text" value={form.full_name} onChange={setField('full_name')} placeholder="e.g. Juan Dela Cruz" required={form.role === 'agent'} maxLength={100} />
                </div>
                <div className="form-group">
                  <label>Role</label>
                  <select value={form.role} onChange={setField('role')} disabled={isMe}>
                    {ROLE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </div>
                <div className="form-group">
                  <label>{panel === 'new' ? 'Password' : 'New password'}</label>
                  <div className="password-field">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={form.password}
                      onChange={setField('password')}
                      placeholder={panel === 'new' ? 'At least 6 characters' : 'Leave blank to keep'}
                      required={panel === 'new'}
                      minLength={6}
                      autoComplete="new-password"
                    />
                    <button
                      type="button"
                      className="password-toggle"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      aria-pressed={showPassword}
                      title={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>
                {editing && editing.role === 'agent' && (
                  <p className="muted small">Campaigns: {editing.campaigns && editing.campaigns.length ? editing.campaigns.join(', ') : 'none'} (change them in Campaigns).</p>
                )}
                <div className="modal-actions">
                  {editing && !isMe && (
                    <button type="button" className="btn btn-danger" style={{ marginRight: 'auto' }} onClick={deleteUser}>
                      <Trash2 size={14} /> Delete
                    </button>
                  )}
                  <button type="button" className="btn btn-secondary" onClick={closePanel}>Cancel</button>
                  <button type="submit" className="btn btn-primary" disabled={saving}>
                    {saving ? <Loader2 size={14} className="spin" /> : panel === 'new' ? <UserPlus size={14} /> : <Save size={14} />} {panel === 'new' ? 'Create' : 'Save'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
      {importing && (
        <ImportUsersModal
          headers={headers}
          onClose={() => setImporting(false)}
          onImported={(created) => setUsers((prev) => [...created.map((u) => ({ ...u, campaigns: [], has_phone: false })), ...prev])}
        />
      )}
    </div>
  );
}
