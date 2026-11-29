import React, { useState } from 'react';
import { useAuth } from '../AuthContext';
import Logo from '../components/Logo';
import { Lock, KeyRound, Loader2, LogOut } from 'lucide-react';

// Shown instead of the app until a new account (or one whose password an admin
// reset) picks its own password.
export default function ChangePassword() {
  const { user, token, passwordChanged, logout } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (next.length < 6) { setError('The new password must be at least 6 characters.'); return; }
    if (next !== again) { setError('The new passwords don’t match.'); return; }
    setSaving(true);
    try {
      const res = await fetch('/api/auth/me/password', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: current, new_password: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Password not changed.');
      passwordChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="auth-container">
      <div className="auth-card">
        <div className="auth-logo"><Logo size={26} /></div>
        <h1>Set your password</h1>
        <p className="subtitle">Hi {user.full_name || user.username}, choose your own password before you start.</p>

        {error && <div className="error-msg" role="alert">{error}</div>}

        <form onSubmit={submit}>
          <div className="form-group">
            <label htmlFor="cp-current"><Lock size={14} /> Current password (the one you were given)</label>
            <input id="cp-current" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required autoFocus />
          </div>
          <div className="form-group">
            <label htmlFor="cp-new"><KeyRound size={14} /> New password</label>
            <input id="cp-new" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" minLength={6} required />
          </div>
          <div className="form-group">
            <label htmlFor="cp-again"><KeyRound size={14} /> New password again</label>
            <input id="cp-again" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" minLength={6} required />
          </div>
          <button type="submit" className="btn btn-primary btn-block" disabled={saving}>
            {saving ? <><Loader2 size={16} className="spin" /> Saving…</> : 'Save password'}
          </button>
        </form>

        <button type="button" className="btn btn-secondary btn-block" style={{ marginTop: 10 }} onClick={logout}><LogOut size={16} /> Sign out</button>
      </div>
    </div>
  );
}
