import { io } from 'socket.io-client';

// Connects to the same origin that served the page: in development the CRA
// proxy forwards /socket.io to the API server, in production the API server serves the page itself.
// REACT_APP_WS_URL overrides it (ignored if it points at localhost, which
// would be the visitor's own machine on other devices).
export function connectSocket(token) {
  const env = process.env.REACT_APP_WS_URL || '';
  const url = env && !env.includes('localhost') ? env : undefined;
  return io(url, { auth: { token } });
}
