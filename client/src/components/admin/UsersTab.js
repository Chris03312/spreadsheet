import React, { useState } from 'react';
import { UserPlus, Trash2, Loader2, Search, Phone, Megaphone } from 'lucide-react';

const ROLE_OPTIONS = [
  ['agent', 'Agent'],
  ['admin', 'Admin'],
];
const EMPTY_FORM = { username: '', full_name: '', password: '', role: 'agent', sip_extension: '' };

// Create users, change their role, full name and phone extension, delete them.
// An agent's full name is matched against spreadsheets' Agent column.
export default function UsersTab({ users, setUsers, currentUser, headers, loading, setError, setSuccess }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState('');

  const setField = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));

  const createUser = async (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setCreating(true);
    try {
      const res = await fetch('/api/auth/admin/create-user', { method: 'POST', headers, body: JSON.stringify(form) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create user.');
      setUsers((prev) => [{ ...data, campaigns: [] }, ...prev]);
      setForm(EMPTY_FORM);
      setSuccess(data.role === 'agent'
        ? `Agent "${data.username}" created. Add them to campaigns in the Campaigns tab.`
        : `Admin "${data.username}" created.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  };

  // PATCH-style update of role and/or extension.
  const updateUser = async (u, changes) => {
    setError('');
    try {
      const res = await fetch(`/api/auth/users/${u.id}`, { method: 'PUT', headers, body: JSON.stringify(changes) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update user.');
      setUsers((prev) => prev.map((x) => (x.id === u.id ? { ...x, ...data } : x)));
      if (changes.sip_extension !== undefined) {
        setSuccess(data.sip_extension ? `${u.username} now uses extension ${data.sip_extension}.` : `Removed ${u.username}'s extension.`);
      }
      if (changes.full_name !== undefined) {
        setSuccess(`${u.username}'s full name is now "${data.full_name || ''}".`);
      }
    } catch (err) {
      setError(err.message);
      setUsers((prev) => [...prev]); // re-render to reset edited inputs
    }
  };

  const deleteUser = async (u) => {
    if (!window.confirm(`Delete ${u.username}? This cannot be undone.`)) return;
    try {
      const res = await fetch(`/api/auth/users/${u.id}`, { method: 'DELETE', headers });
      if (!res.ok) throw new Error((await res.json()).error || 'Failed to delete user.');
      setUsers((prev) => prev.filter((x) => x.id !== u.id));
    } catch (err) {
      setError(err.message);
    }
  };

  const q = search.trim().toLowerCase();
  const filtered = q
    ? users.filter((u) => [u.username, u.full_name, u.email].some((v) => (v || '').toLowerCase().includes(q)))
    : users;

  return (
    <div className="admin-tab-body">
      <section className="admin-section">
        <h2>Create User</h2>
        <form onSubmit={createUser} className="admin-create-form">
          <div className="form-group">
            <label>Username</label>
            <input type="text" value={form.username} onChange={setField('username')} placeholder="Username" required />
          </div>
          <div className="form-group">
            <label>Full name</label>
            <input
              type="text"
              value={form.full_name}
              onChange={setField('full_name')}
              placeholder="As written in the Agent column"
              required={form.role === 'agent'}
              maxLength={100}
            />
          </div>
          <div className="form-group">
            <label>Password</label>
            <input type="password" value={form.password} onChange={setField('password')} placeholder="Password" required minLength={6} />
          </div>
          <div className="form-group">
            <label>Role</label>
            <select value={form.role} onChange={setField('role')}>
              {ROLE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label>Phone extension</label>
            <input type="text" inputMode="numeric" value={form.sip_extension} onChange={setField('sip_extension')} placeholder="e.g. 1002 (optional)" />
          </div>
          <button type="submit" className="btn btn-primary" disabled={creating}>
            {creating ? <><Loader2 size={15} className="spin" /> Creating...</> : <><UserPlus size={15} /> Create User</>}
          </button>
        </form>
      </section>

      <section className="admin-section">
        <div className="admin-section-header">
          <h2>User Management <span className="admin-count">{filtered.length}</span></h2>
        </div>
        <div className="admin-search">
          <Search size={15} />
          <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search users..." />
        </div>

        {loading ? (
          <p className="admin-empty">Loading users...</p>
        ) : filtered.length === 0 ? (
          <p className="admin-empty">No users found.</p>
        ) : (
          <div className="user-card-grid">
            {filtered.map((u) => {
              const isMe = u.id === currentUser.id;
              return (
                <div key={u.id} className="user-card">
                  <div className="user-card-top">
                    <span className="user-card-avatar">{(u.full_name || u.username).charAt(0).toUpperCase()}</span>
                    <span className={`role-badge role-${u.role}`}>{u.role}</span>
                  </div>
                  <div className="user-card-name">
                    {u.full_name || u.username}
                    {isMe && <span className="user-card-me">(you)</span>}
                  </div>
                  <div className="user-card-email">{u.username}{u.email ? ` · ${u.email}` : ''}</div>
                  {u.role === 'agent' && (
                    <div className="user-card-campaigns" title="Campaigns (set in the Campaigns tab)">
                      <Megaphone size={12} aria-hidden="true" />
                      {u.campaigns && u.campaigns.length ? u.campaigns.join(', ') : 'No campaigns yet'}
                    </div>
                  )}
                  <div className="user-card-meta">
                    <span>ID {u.id}</span>
                    <span>Joined {new Date(u.created_at).toLocaleDateString()}</span>
                  </div>

                  <div className="user-card-field">
                    <label>Role</label>
                    <select value={u.role} onChange={(e) => updateUser(u, { role: e.target.value })} disabled={isMe}>
                      {ROLE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </div>
                  <div className="user-card-field">
                    <label>Full name</label>
                    <input
                      key={`${u.id}-name-${u.full_name || ''}`}
                      type="text"
                      defaultValue={u.full_name || ''}
                      placeholder="Not set"
                      maxLength={100}
                      aria-label={`Full name of ${u.username}`}
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (v !== (u.full_name || '')) updateUser(u, { full_name: v });
                      }}
                      onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
                    />
                  </div>
                  <div className="user-card-field">
                    <label>Extension</label>
                    <div className="card-ext-input">
                      <Phone size={13} aria-hidden="true" />
                      <input
                        key={`${u.id}-${u.sip_extension || ''}`}
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        defaultValue={u.sip_extension || ''}
                        placeholder="Not set"
                        aria-label={`Phone extension for ${u.username}`}
                        onInput={(e) => { e.target.value = e.target.value.replace(/[^0-9]/g, '').slice(0, 10); }}
                        onBlur={(e) => {
                          const v = e.target.value.trim();
                          if (v !== (u.sip_extension || '')) updateUser(u, { sip_extension: v });
                        }}
                        onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
                      />
                    </div>
                  </div>

                  {!isMe && (
                    <div className="card-actions user-card-actions">
                      <button className="btn btn-sm btn-danger" onClick={() => deleteUser(u)}>
                        <Trash2 size={13} /> Delete
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
