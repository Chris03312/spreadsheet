/**
 * Keeps the server running: starts server/index.js (the page, spreadsheets, browsers'
 * live connection), server/sms-server.js (SMS) and server/call-server.js (calls) as
 * separate child processes, and starts each
 * again whenever it stops (a crash, running out of memory). One stopping never
 * stops the other, and a crash costs a few seconds instead of lasting until
 * someone notices.
 *
 * Restarts wait 1s, doubling up to 30s while it keeps crashing right away; the
 * wait resets once it has stayed up for a minute. Ctrl+C stops everything.
 *
 *   npm start            (node server/supervisor.js)
 */
const { fork } = require('child_process');
const path = require('path');

// SUPERVISE: one script only (for tests).
const SCRIPTS = process.env.SUPERVISE
  ? [process.env.SUPERVISE]
  : [path.join(__dirname, 'index.js'), path.join(__dirname, 'sms-server.js'), path.join(__dirname, 'call-server.js')];
const MAX_WAIT_MS = 30000;
const STABLE_MS = 60000;

let stopping = false;
const children = new Set();

function keepRunning(script) {
  const name = path.basename(script);
  let wait = 1000;
  const start = () => {
    const startedAt = Date.now();
    const child = fork(script, process.argv.slice(2), { stdio: 'inherit' });
    children.add(child);
    child.on('exit', (code, signal) => {
      children.delete(child);
      if (stopping) {
        if (!children.size) process.exit(0);
        return;
      }
      if (Date.now() - startedAt > STABLE_MS) wait = 1000;
      console.error(`[Supervisor] ${name} stopped (${signal || `code ${code}`}) at ${new Date().toLocaleString()}. Restarting in ${wait / 1000}s.`);
      setTimeout(start, wait);
      wait = Math.min(wait * 2, MAX_WAIT_MS);
    });
  };
  start();
}

function stop() {
  stopping = true;
  if (!children.size) process.exit(0);
  for (const child of children) child.kill();
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
SCRIPTS.forEach(keepRunning);
