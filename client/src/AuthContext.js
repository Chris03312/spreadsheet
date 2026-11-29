import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { installAuthFetch } from './lib/api';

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

function tokenExpiry(token) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return payload.exp ? payload.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

async function requestRefresh(refreshToken) {
  const res = await fetch('/api/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || 'Session expired');
    // 401 means the token itself is dead; anything else (offline, 5xx) is worth
    // retrying, so callers need to tell them apart.
    err.status = res.status;
    throw err;
  }
  return data;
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

  // Save a refreshed token pair for one account.
  const storeSession = useCallback((username, data) => {
    const stored = {
      ...loadSessions(),
      [username]: { token: data.token, refreshToken: data.refreshToken, role: data.user.role },
    };
    saveSessions(stored);
    setSessions(stored);
    return stored;
  }, []);

  // Exchange the saved refresh token for a new pair. Refresh tokens are
  // single-use and rotate, so two tabs (or two timers) can race the same token:
  // the loser gets a 401 even though the account is fine. When that happens,
  // pick up the pair the winning tab already stored and retry once. Only after
  // that fails is the session really gone — then drop it so the app returns to
  // the login screen instead of looping on 401s with a dead token.
  const doRefresh = useCallback(async (username) => {
    const stored = () => (loadSessions()[username] || null);
    const signOutLocally = () => {
      const next = { ...loadSessions() };
      delete next[username];
      saveSessions(next);
      setSessions(next);
      setUser(null);
      setToken(null);
    };

    const first = stored();
    if (!first || !first.refreshToken) {
      signOutLocally();
      const err = new Error('Session expired. Please sign in again.');
      err.status = 401;
      throw err;
    }

    try {
      const data = await requestRefresh(first.refreshToken);
      // Logged out while the refresh was on its way: don't bring the session back.
      if (!stored()) { signOutLocally(); throw Object.assign(new Error('Signed out.'), { status: 401 }); }
      storeSession(username, data);
      setUser(data.user);
      setToken(data.token);
      return data;
    } catch (err) {
      if (err.status !== 401 && err.status !== 403) throw err;
      const newer = stored();
      const rotatedElsewhere = newer && newer.refreshToken && newer.refreshToken !== first.refreshToken;
      if (!rotatedElsewhere) {
        signOutLocally();
        throw err;
      }
      try {
        const data = await requestRefresh(newer.refreshToken);
        if (!stored()) { signOutLocally(); throw Object.assign(new Error('Signed out.'), { status: 401 }); }
        storeSession(username, data);
        setUser(data.user);
        setToken(data.token);
        return data;
      } catch (retryErr) {
        if (retryErr.status === 401 || retryErr.status === 403) signOutLocally();
        throw retryErr;
      }
    }
  }, [storeSession]);

  const refreshRef = useRef(null);

  // Several requests can 401 at the same moment. Refresh tokens are single-use,
  // so they all share one rotation instead of racing each other into a 401.
  const refreshSession = useCallback((username) => {
    const current = refreshRef.current;
    if (current && current.username === username) return current.promise;
    const promise = doRefresh(username);
    refreshRef.current = { username, promise };
    const clear = () => {
      if (refreshRef.current && refreshRef.current.promise === promise) refreshRef.current = null;
    };
    promise.then(clear, clear);
    return promise;
  }, [doRefresh]);

  // The live session, read by the fetch interceptor installed below.
  const authState = useRef({ user: null, token: null });
  useEffect(() => {
    authState.current = { user, token };
  }, [user, token]);

  // An API call that comes back 401 (expired access token) renews once and
  // replays itself, so screens don't fail just because a shift ran long.
  useEffect(() => installAuthFetch({
    renew: () => {
      const { user: current, token: access } = authState.current;
      if (!current || !access) return Promise.resolve(null);
      return refreshSession(current.username).then((data) => data.token).catch(() => null);
    },
  }), [refreshSession]);

  // Validate a token against the server and set the current user. If the
  // access token has expired, exchange the refresh token for a new pair.
  const activateToken = useCallback(async (username, session) => {
    let tok = session.token;
    let res = await fetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${tok}` },
    });
    if (!res.ok && session.refreshToken) {
      const data = await requestRefresh(session.refreshToken);
      storeSession(username, data);
      setUser(data.user);
      setToken(data.token);
      setActive(username);
      return data.user;
    }
    if (!res.ok) throw new Error('Invalid token');
    const data = await res.json();
    setUser(data);
    setToken(tok);
    setActive(username);
    return data;
  }, [setActive, storeSession]);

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
        await activateToken(preferred, stored[preferred]);
      } catch {
        // Saved token expired/revoked — drop it and try the next session.
        const next = { ...stored };
        delete next[preferred];
        saveSessions(next);
        setSessions(next);
        const rest = Object.keys(next);
        if (rest.length > 0) {
          try {
            await activateToken(rest[0], next[rest[0]]);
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
  // Signed out in another tab (the account's session is gone): sign out here too.
  // A page the browser restores with Back (back/forward cache) is checked the same way.
  useEffect(() => {
    const dropIfSignedOut = () => {
      const current = authState.current.user;
      if (current && !loadSessions()[current.username]) {
        setUser(null);
        setToken(null);
      }
    };
    const onStorage = (e) => {
      if (e.key !== SESSIONS_KEY) return;
      setSessions(loadSessions());
      dropIfSignedOut();
    };
    const onPageShow = (e) => { if (e.persisted) dropIfSignedOut(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', onPageShow);
    };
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
    const stored = { ...loadSessions(), [data.user.username]: { token: data.token, refreshToken: data.refreshToken, role: data.user.role } };
    saveSessions(stored);
    setSessions(stored);
    setUser(data.user);
    setToken(data.token);
    setActive(data.user.username);
    return data.user;
  };

  // Refresh the access token shortly before it expires, so a long shift in one
  // tab doesn't suddenly hit 401s.
  useEffect(() => {
    if (!token || !user) return undefined;
    const exp = tokenExpiry(token);
    if (!exp) return undefined;
    const delay = Math.max(5000, exp - Date.now() - 5 * 60 * 1000);
    let retry = null;
    const tick = async () => {
      try {
        await refreshSession(user.username);
      } catch (err) {
        // A dead refresh token already signed us out; an offline server or a
        // 5xx must not leave the tab without a future attempt.
        if (err.status === 401 || err.status === 403) return;
        retry = setTimeout(tick, 60000);
      }
    };
    const timer = setTimeout(tick, delay);
    return () => {
      clearTimeout(timer);
      clearTimeout(retry);
    };
  }, [token, user, refreshSession]);

  // Switch to another account that's already signed in on this browser.
  const switchSession = async (username) => {
    const stored = loadSessions();
    const session = stored[username];
    if (!session) throw new Error('No saved session for that account.');
    try {
      await activateToken(username, session);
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
      const session = stored[user.username];
      if (session && session.refreshToken) {
        fetch('/api/auth/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: session.refreshToken }),
        }).catch(() => {});
      }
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

  // After the first-sign-in password change (pages/ChangePassword.js).
  const passwordChanged = () => setUser((u) => (u ? { ...u, must_change_password: false } : u));

  return (
    <AuthContext.Provider
      value={{ user, token, loading, sessions: sessionList, login, logout, switchSession, passwordChanged }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
