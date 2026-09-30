// CRA dev-server proxy: forward API calls and the websocket to the backend,
// but let the SPA handle all other routes (so deep links like /login, /admin,
// /spreadsheet/:id serve index.html instead of being proxied to Express).
const { createProxyMiddleware } = require('http-proxy-middleware');

const target = process.env.API_URL || 'http://localhost:5000';

module.exports = function (app) {
  // The path goes to createProxyMiddleware (not app.use) so websocket upgrades
  // are filtered too — otherwise the dev server's own hot-reload socket would
  // be proxied to the API server as well.
  app.use(createProxyMiddleware('/api', { target, changeOrigin: true }));
  app.use(createProxyMiddleware('/socket.io', { target, changeOrigin: true, ws: true }));
};
