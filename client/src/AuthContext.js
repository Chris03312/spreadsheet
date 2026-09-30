import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

const AuthContext = createContext(null);

const SESSIONS_KEY = 'spreadsheet_sessions';
const ACTIVE_KEY = 'spreadsheet_active_user';

function loadSessions() {
  try {
    return JSON.parse(localStorage.getItem(SESSIONS_KEY)) || {};
  } catch {
    return {};
  }
}

function saveSessions(sessions) {
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions));
  } catch {
    // Storage full/unavailable — ignore; session just won't persist.
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  // sessions: { [username]: { token, role } } — every account signed in on this browser
  const [sessions, setSessions] = useState(loadSessions);

  const setActive = useCallback((username) => {
    try {
      localStorage.setItem(ACTIVE_KEY, username);
    } catch {
      // ignore
    }
  }, []);

  // Validate a token against the server and set the current user.
  const activateToken = useCallback(async (username, tok) => {
    const res = await fetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${tok}` },
    });
    if (!res.ok) throw new Error('Invalid token');
    const data = await res.json();
    setUser(data);
    setToken(tok);
    setActive(username);
    return data;
  }, [setActive]);

  // On load, restore the last active session (fall back to any saved one).
  useEffect(() => {
    let cancelled = false;

    (async () => {
      const stored = loadSessions();
      const names = Object.keys(stored);
      if (names.length === 0) {
        if (!cancelled) setLoading(false);
        return;
      }

      const lastActive = localStorage.getItem(ACTIVE_KEY);
      const preferred = stored[lastActive] ? lastActive : names[0];

      try {
        await activateToken(preferred, stored[preferred].token);
      } catch {
        // Saved token expired/revoked — drop it and try the next session.
        const next = { ...stored };
        delete next[preferred];
        saveSessions(next);
        setSessions(next);
        const rest = Object.keys(next);
        if (rest.length > 0) {
          try {
            await activateToken(rest[0], next[rest[0]].token);
          } catch {
            // All sessions dead — stay logged out.
          }
        }
      }
      if (!cancelled) setLoading(false);
    })();

    return () => { cancelled = true; };
  }, [activateToken]);

  // Keep the switcher menu in sync across tabs without auto-switching users.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === SESSIONS_KEY) setSessions(loadSessions());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const login = async (username, password) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    // Save this account's session alongside any existing ones.
    const stored = { ...loadSessions(), [data.user.username]: { token: data.token, role: data.user.role } };
    saveSessions(stored);
    setSessions(stored);
    setUser(data.user);
    setToken(data.token);
    setActive(data.user.username);
    return data.user;
  };

  const register = async (username, password) => {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);

    const stored = { ...loadSessions(), [data.user.username]: { token: data.token, role: data.user.role } };
    saveSessions(stored);
    setSessions(stored);
    setUser(data.user);
    setToken(data.token);
    setActive(data.user.username);
    return data.user;
  };

  // Switch to another account that's already signed in on this browser.
  const switchSession = async (username) => {
    const stored = loadSessions();
    const session = stored[username];
    if (!session) throw new Error('No saved session for that account.');
    try {
      await activateToken(username, session.token);
    } catch {
      // Token is dead — remove it so the menu doesn't offer it again.
      const next = { ...stored };
      delete next[username];
      saveSessions(next);
      setSessions(next);
      throw new Error('That session has expired. Please sign in again.');
    }
  };

  // Logs out only the current account; other saved sessions stay intact.
  const logout = () => {
    const stored = { ...loadSessions() };
    if (user) {
      delete stored[user.username];
      saveSessions(stored);
      setSessions(stored);
    }
    try {
      localStorage.removeItem(ACTIVE_KEY);
    } catch {
      // ignore
    }
    setUser(null);
    setToken(null);
  };

  const sessionList = Object.entries(sessions).map(([username, s]) => ({
    username,
    role: (s && s.role) || 'user',
  }));

  return (
    <AuthContext.Provider
      value={{ user, token, loading, sessions: sessionList, login, register, logout, switchSession }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
