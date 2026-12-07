import React, { useState } from 'react';
import { usePaged } from './Pager';
import { UserPlus, Trash2, Loader2, Search, Save, FileUp, Eye, EyeOff } from 'lucide-react';
import ImportUsersModal from './ImportUsersModal';
import { useConfirm } from '../ConfirmDialog';
import Skeleton from '../Skeleton';

const ROLE_OPTIONS = [
  ['agent', 'Agent'],
  ['admin', 'Admin'],
];
// The switches per role (server: lib/privileges.js).
const PRIVILEGES = {
  admin: [['manage_users', 'Manage users', 'Add, edit, import and delete agent accounts'], ['manage_campaigns', 'Manage campaigns', 'Create campaigns and assign agents'], ['manage_sheets', 'Upload & delete sheets', 'Upload, delete, restore and move spreadsheets'], ['view_reports', 'Reports & Activity', 'Reports, Activity and Live Floor']],
  agent: [['edit_cells', 'Editor', 'Off = View only: they see every sheet and button but can’t type, paste, format, merge, filter, comment or add rows. They can still call; the softphone fills the call results'], ['export', 'Export / download', 'Download the sheet as Excel'], ['insert_delete_rows', 'Insert & delete rows', 'Add or remove rows in a sheet']],
};

const EMPTY_FORM = { username: '', full_name: '', password: '', role: 'agent', must_change_password: true };

// Users: title + Add user, filters, table. Creating and editing happen in a
// modal that stays open while the admin is filling it in.
export default function UsersTab({ users, setUsers, currentUser, headers, loading, setError, setSuccess }) {
  const confirm = useConfirm();
  const [search, setSearch] = useState('');
  const [campaignFilter, setCampaignFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [panel, setPanel] = useState(null); // null | 'new' | user id
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // The edited agent's current password (System Administrator only): undefined = hidden, null = none kept yet.
  const [currentPassword, setCurrentPassword] = useState(undefined);

  const editing = panel && panel !== 'new' ? users.find((u) => u.id === panel) : null;
  const isMe = editing && editing.id === currentUser.id;
  // Admin accounts are the System Administrator's to add and change (your own stays yours).
  const lockedAdmin = editing && !isMe && editing.role === 'admin' && !currentUser.is_system_admin;
  const roleOptions = currentUser.is_system_admin || (editing && editing.role === 'admin') ? ROLE_OPTIONS : ROLE_OPTIONS.filter(([v]) => v !== 'admin');
  const setField = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  const openNew = () => { setForm(EMPTY_FORM); setFormError(''); setShowPassword(false); setPanel('new'); };
  const openEdit = (u) => { setForm({ username: u.username, full_name: u.full_name || '', password: '', role: u.role, privileges: { ...(u.can || {}) } }); setFormError(''); setShowPassword(false); setCurrentPassword(undefined); setPanel(u.id); };
  const closePanel = () => { setPanel(null); setFormError(''); setCurrentPassword(undefined); };
  const toggleCurrentPassword = async () => {
    if (currentPassword !== undefined) { setCurrentPassword(undefined); return; }
    try {
      const res = await fetch(`/api/auth/users/${editing.id}/password`, { headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load the password.');
      setCurrentPassword(data.password);
    } catch (err) {
      setFormError(err.message);
    }
  };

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
        if (currentUser.is_system_admin && !editing.is_system_admin) changes.privileges = form.privileges;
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

  const resetPhone = async () => {
    const ok = await confirm({
      title: 'Reset phone setup?',
      message: `Remove ${editing.username}'s phone settings? They will need to set up their phone again before calling.`,
      confirmLabel: 'Reset phone',
      danger: true,
    });
    if (!ok) return;
    setFormError('');
    try {
      const res = await fetch(`/api/auth/users/${editing.id}/callgate`, { method: 'DELETE', headers });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Failed to reset the phone.');
      setUsers((prev) => prev.map((x) => (x.id === editing.id ? { ...x, has_phone: false } : x)));
      setSuccess(`Reset the phone setup of ${editing.username}.`);
    } catch (err) {
      setFormError(err.message);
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
  const campaignNames = [...new Set(users.flatMap((u) => u.campaigns || []))]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  const filtered = users.filter((u) => (!roleFilter || u.role === roleFilter)
    && (!campaignFilter || (campaignFilter === '__none__'
      ? u.role === 'agent' && !(u.campaigns && u.campaigns.length)
      : (u.campaigns || []).includes(campaignFilter)))
    && (!q || [u.username, u.full_name, u.email].some((v) => (v || '').toLowerCase().includes(q))));
  const { pageItems: shown, pager } = usePaged(filtered, `${q}|${roleFilter}|${campaignFilter}`);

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
              <input type="search" value={search} onChange={(e) => { setSearch(e.target.value); }} placeholder="Search name or username…" aria-label="Search users" />
            </div>
            <select value={roleFilter} onChange={(e) => { setRoleFilter(e.target.value); }} aria-label="Role">
              <option value="">All roles</option>
              {ROLE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}s</option>)}
            </select>
            <select value={campaignFilter} onChange={(e) => { setCampaignFilter(e.target.value); }} aria-label="Campaign">
              <option value="">All campaigns</option>
              {campaignNames.map((n) => <option key={n} value={n}>{n}</option>)}
              <option value="__none__">No campaign</option>
            </select>
          </div>

          {loading ? (
            <Skeleton kind="table" rows={10} />
          ) : filtered.length === 0 ? (
            <p className="admin-empty">No users found.</p>
          ) : (
            <div className="admin-table-wrap">
              <table className="file-table">
                <thead><tr><th>Name</th><th>Role</th><th>Campaigns</th><th>Phone</th></tr></thead>
                <tbody>
                  {shown.map((u) => (
                    <tr key={u.id} onClick={() => openEdit(u)} className={panel === u.id ? 'is-selected' : ''}>
                      <td>
                        <button className="file-name" onClick={(e) => { e.stopPropagation(); openEdit(u); }}>
                          {u.full_name || u.username}{u.id === currentUser.id ? ' (you)' : ''}
                        </button>
                        <div className="muted small">{u.username}</div>
                      </td>
                      <td>{u.is_system_admin ? <span className="role-badge role-sysadmin">System Administrator</span> : <span className={`role-badge role-${u.role}`}>{u.role}</span>}</td>
                      <td className="muted">{u.role === 'agent' ? (u.campaigns && u.campaigns.length ? u.campaigns.join(', ') : 'None yet') : 'All'}</td>
                      <td>{u.role === 'agent' ? (u.has_phone ? <span className="pill pill-ok">Set up</span> : <span className="muted">Not set up</span>) : <span className="muted">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {pager}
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
              {editing && !isMe && (editing.is_system_admin || lockedAdmin) ? (
                <>
                  <p className="muted">{editing.is_system_admin
                    ? 'This is the System Administrator, the highest account in the system. Only that account can change itself, and it can\u2019t be deleted.'
                    : 'Only the System Administrator can change admin accounts.'}</p>
                  <div className="modal-actions"><button type="button" className="btn btn-secondary" onClick={closePanel}>Close</button></div>
                </>
              ) : (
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
                    {roleOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </div>
                {editing && currentUser.is_system_admin && editing.role === 'agent' && (
                  <div className="form-group">
                    <label>Current password</label>
                    <div className="password-field">
                      <input
                        type="text"
                        readOnly
                        value={currentPassword === undefined ? '••••••••' : currentPassword ?? ''}
                        placeholder="Not available yet: shown after their next password change"
                      />
                      <button
                        type="button"
                        className="password-toggle"
                        onClick={toggleCurrentPassword}
                        aria-label={currentPassword !== undefined ? 'Hide current password' : 'Show current password'}
                        aria-pressed={currentPassword !== undefined}
                        title={currentPassword !== undefined ? 'Hide' : 'Show'}
                      >
                        {currentPassword !== undefined ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                    </div>
                  </div>
                )}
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
                {panel === 'new' && (
                  <label className="checkbox-row">
                    <input type="checkbox" checked={form.must_change_password} onChange={(e) => setForm((f) => ({ ...f, must_change_password: e.target.checked }))} />
                    Change password at first login
                  </label>
                )}
                {editing && currentUser.is_system_admin && !editing.is_system_admin && PRIVILEGES[form.role] && (
                  <fieldset className="privileges">
                    <legend>Privileges</legend>
                    {PRIVILEGES[form.role].map(([key, label, hint]) => (
                      <label key={key} className="checkbox-row">
                        <input type="checkbox" checked={form.privileges[key] ?? (form.role === 'admin' || key === 'edit_cells')} onChange={(e) => setForm((f) => ({ ...f, privileges: { ...f.privileges, [key]: e.target.checked } }))} />
                        <span><strong>{label}</strong> <span className="muted small">{hint}</span></span>
                      </label>
                    ))}
                  </fieldset>
                )}
                {editing && editing.role === 'agent' && (
                  <p className="muted small">Campaigns: {editing.campaigns && editing.campaigns.length ? editing.campaigns.join(', ') : 'none'} (change them in Campaigns).</p>
                )}
                {editing && editing.role === 'agent' && (
                  <p className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    Phone: {editing.has_phone ? 'set up' : 'not set up'}
                    {editing.has_phone && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={resetPhone}>Reset phone setup</button>
                    )}
                  </p>
                )}
                <div className="modal-actions">
                  {editing && !isMe && !editing.is_system_admin && (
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
              )}
            </div>
          </div>
        )}
      </div>
      {importing && (
        <ImportUsersModal
          headers={headers}
          onClose={() => setImporting(false)}
          onImported={(created) => setUsers((prev) => [...created.map((u) => ({ campaigns: [], has_phone: false, ...u })), ...prev])}
        />
      )}
    </div>
  );
}
