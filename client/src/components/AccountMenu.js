import React, { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../AuthContext';
import { ChevronDown, UserPlus, LogOut, Loader2 } from 'lucide-react';

export default function AccountMenu() {
  const { user, sessions, logout, switchSession } = useAuth();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [switching, setSwitching] = useState('');
  const menuRef = useRef(null);
  const navigate = useNavigate();

  useEffect(() => {
    const onClickOutside = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  const others = sessions.filter((s) => s.username !== (user && user.username));

  const handleSwitch = async (username) => {
    setSwitching(username);
    setError('');
    try {
      await switchSession(username);
      setOpen(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setSwitching('');
    }
  };

  const handleLogout = () => {
    setOpen(false);
    logout();
    navigate('/login', { replace: true });
  };

  if (!user) return null;

  return (
    <div className="account-menu" ref={menuRef}>
      <button className="account-menu-trigger" onClick={() => setOpen(!open)}>
        <span className="navbar-user">
          {user.username} {user.is_system_admin ? <span className="role-badge role-sysadmin">System Administrator</span> : <span className={`role-badge role-${user.role}`}>{user.role}</span>}
        </span>
        <ChevronDown size={14} />
      </button>

      {open && (
        <div className="account-menu-dropdown">
          <div className="account-menu-header">Signed in as <strong>{user.username}</strong></div>

          {others.length > 0 && (
            <>
              <div className="account-menu-label">Switch account</div>
              {others.map((s) => (
                <button
                  key={s.username}
                  className="account-menu-item"
                  onClick={() => handleSwitch(s.username)}
                  disabled={switching === s.username}
                >
                  <span className="account-menu-avatar">{s.username.charAt(0).toUpperCase()}</span>
                  <span className="account-menu-name">
                    {s.username} <span className={`role-badge role-${s.role}`}>{s.role}</span>
                  </span>
                  {switching === s.username && <span className="account-menu-spinner" />}
                </button>
              ))}
            </>
          )}

          <button
            className="account-menu-item"
            onClick={() => {
              setOpen(false);
              navigate('/login', { state: { addAccount: true } });
            }}
          >
            <span className="account-menu-avatar account-menu-add"><UserPlus size={14} /></span>
            <span className="account-menu-name">Sign in another account</span>
          </button>

          {error && <div className="account-menu-error">{error}</div>}

          <div className="account-menu-sep" />

          <button className="account-menu-item account-menu-logout" onClick={handleLogout}>
            <span className="account-menu-avatar"><LogOut size={14} /></span>
            <span className="account-menu-name">Log out of {user.username}</span>
          </button>
        </div>
      )}
    </div>
  );
}
