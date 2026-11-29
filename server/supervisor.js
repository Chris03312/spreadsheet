/**
 * Keeps the server running: starts server/index.js as a child process and
 * starts it again whenever it stops (a crash, running out of memory), so a
 * crash costs agents a few seconds instead of lasting until someone notices.
 *
 * Restarts wait 1s, doubling up to 30s while it keeps crashing right away; the
 * wait resets once the server has stayed up for a minute. Ctrl+C stops both.
 *
 *   npm start            (node server/supervisor.js)
 */
const { fork } = require('child_process');
const path = require('path');

const SERVER = process.env.SUPERVISE || path.join(__dirname, 'index.js'); // SUPERVISE: for tests
const MAX_WAIT_MS = 30000;
const STABLE_MS = 60000;

let child = null;
let wait = 1000;
let stopping = false;

function start() {
  const startedAt = Date.now();
  child = fork(SERVER, process.argv.slice(2), { stdio: 'inherit' });
  child.on('exit', (code, signal) => {
    child = null;
    if (stopping) return;
    if (Date.now() - startedAt > STABLE_MS) wait = 1000;
    console.error(`[Supervisor] Server stopped (${signal || `code ${code}`}) at ${new Date().toLocaleString()}. Restarting in ${wait / 1000}s.`);
    setTimeout(start, wait);
    wait = Math.min(wait * 2, MAX_WAIT_MS);
  });
}

function stop() {
  stopping = true;
  if (!child) process.exit(0);
  child.once('exit', () => process.exit(0));
  child.kill();
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
start();
