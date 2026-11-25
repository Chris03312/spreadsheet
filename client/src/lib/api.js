// Every API call in the app goes through window.fetch. When an access token
// expires, that used to surface as a bare 401 in whatever screen made the call
// with no way back except a page reload. Instead: intercept the 401 once, ask
// the auth layer for a renewed token (it owns the rotating refresh token and the
// single-use protection), then replay the request with it. The retry is safe
// because the server rejected the original request before doing any work.
//
// AuthProvider installs the handlers, so this module stays React-free and can't
// create an import cycle with AuthContext.

// Logging in/out and refreshing handle their own auth; retrying them would loop.
const SKIP = ['/api/auth/login', '/api/auth/register', '/api/auth/refresh', '/api/auth/logout'];

let handlers = null;
let restore = null;

function authHeaderOf(input, init) {
  const headers = (init && init.headers) || (typeof input !== 'string' && input && input.headers);
  if (!headers) return null;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) return headers.get('Authorization');
  if (Array.isArray(headers)) {
    const hit = headers.find(([k]) => String(k).toLowerCase() === 'authorization');
    return hit ? hit[1] : null;
  }
  return headers.Authorization || headers.authorization || null;
}

// Installs the interceptor and returns the uninstall function.
export function installAuthFetch({ renew }) {
  handlers = { renew };
  if (restore) return restore;

  // Bare `fetch` calls resolve to globalThis.fetch, so patch that (it is the
  // window's fetch in the browser).
  const target = typeof globalThis !== 'undefined' ? globalThis : window;
  const original = target.fetch.bind(target);

  target.fetch = async (input, init) => {
    const res = await original(input, init);
    if (res.status !== 401 || !handlers) return res;

    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!url.startsWith('/api/') || SKIP.some((p) => url.startsWith(p))) return res;
    // Unauthenticated endpoints can't be fixed by a new token.
    if (!authHeaderOf(input, init)) return res;

    const token = await handlers.renew();
    if (!token) return res;

    // Rebuild the headers with the fresh token, dropping any previous spelling
    // of the same header so the server doesn't see two of them.
    const base = (init && init.headers) || {};
    const headers = typeof Headers !== 'undefined' && base instanceof Headers
      ? Object.fromEntries(base.entries())
      : Array.isArray(base) ? Object.fromEntries(base) : { ...base };
    Object.keys(headers).forEach((key) => {
      if (key.toLowerCase() === 'authorization') delete headers[key];
    });
    headers.Authorization = `Bearer ${token}`;
    return original(input, { ...(init || {}), headers });
  };

  let active = true;
  restore = () => {
    if (!active) return;
    active = false;
    target.fetch = original;
    handlers = null;
    restore = null;
  };
  return restore;
}
