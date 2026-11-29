/**
 * Softphone call engine (CallGate).
 *
 * Each agent places calls through their own CallGate Android phone
 * (github.com/call-gate-app/android-app). The server tells that phone to dial
 * and relays real call events (ringing / answered / ended) to the agent's
 * browser over Socket.io.
 *
 * CallGate webhooks are the source of truth when CALLGATE_WEBHOOK_URL is
 * configured. Without it the engine falls back to the old optimistic timing:
 * answered as soon as the phone accepts the dial, ended by the browser.
 */

const pool = require('./db/pool');
const rowOrder = require('./lib/rowOrder');
const { getAccess } = require('./lib/access');
const { normalizePhone, dialableNumber } = require('./lib/phone');
const { getCallgate, callgate, registerCallgateWebhooks } = require('./lib/callgate');
const { linkRecordingToLog } = require('./lib/recordings');

let io = null; // Socket.io server reference

// Per-user active call. Each agent has one phone line, so keying by user id
// keeps agents from ever touching each other's calls.
const activeByUser = new Map();

// Socket.io room used to scope call events to a specific agent.
function callRoom(userId) {
  return `call:user:${userId}`;
}

function emitCall(userId, event, payload) {
  if (!io || !userId) return;
  io.to(callRoom(userId)).emit(event, payload);
}

function publicCall(state) {
  return {
    userId: state.userId,
    phoneNumber: state.number,
    direction: state.direction,
    status: state.answeredAt ? 'answered' : state.ringingAt ? 'ringing' : 'dialing',
    startedAt: state.startedAt.toISOString(),
    ringingAt: state.ringingAt ? state.ringingAt.toISOString() : null,
    answeredAt: state.answeredAt ? state.answeredAt.toISOString() : null,
    seconds: Math.max(0, Math.round((Date.now() - (state.answeredAt || state.startedAt)) / 1000)),
  };
}

// Live calls for the admin floor view.
function getActiveCalls() {
  return [...activeByUser.values()].map(publicCall);
}

/**
 * Click-to-call through the agent's own CallGate phone (lib/callgate.js).
 * @param {string} phoneNumber – as typed or read from the sheet
 * @param {object} meta – { spreadsheetId, sheetId, rowIndex, userId }
 */
async function originateCall(phoneNumber, meta) {
  const phone = await getCallgate(meta.userId);
  if (!phone) throw new Error('Set up your phone first: click ⚙ in the softphone.');
  return callgateDial(phone, phoneNumber, meta);
}

async function callgateDial(phone, phoneNumber, meta) {
  const userId = meta.userId;
  if (!userId) throw new Error('You must be signed in to place calls.');
  // Any number goes through; the carrier announces wrong ones (lib/phone.js).
  const number = dialableNumber(phoneNumber);
  if (!number) throw new Error('Enter a number to call.');
  if (isUserBusy(userId) && !(await clearIfPhoneIdle(phone, userId))) {
    throw new Error('You are already on a call. End it first.');
  }

  const blocked = await pool.query('SELECT 1 FROM do_not_call WHERE phone = $1', [number]);
  if (blocked.rows.length) throw new Error('This number is on the do-not-call list.');

  // Register/replace the three call webhooks before dialing. The server address
  // may have changed since the agent saved their phone, so this runs per call.
  const webhooks = await registerCallgateWebhooks(phone, phone.hookToken)
    .then(() => true)
    .catch((err) => {
      console.warn(`[CallGate] user ${userId}: call webhooks not registered: ${err.message}`);
      return false;
    });

  const now = new Date();
  // Register state before POST so a fast call:ringing webhook cannot be
  // mistaken for an incoming call.
  const state = {
    userId, number, direction: 'outbound', startedAt: now, ringingAt: now,
    answeredAt: null, callgate: phone, webhooks,
  };
  activeByUser.set(userId, state);

  try {
    await callgate(phone, 'POST', { call: { phoneNumber: number } });
  } catch (err) {
    activeByUser.delete(userId);
    throw err;
  }

  const callInfo = {
    channelId: `callgate-${userId}`,
    phoneNumber: number,
    direction: 'outbound',
    startedAt: now.toISOString(),
    meta,
  };
  emitCall(userId, 'call:ringing', callInfo);
  // With webhooks the phone tells us the real answer time. Without them keep
  // the old behavior so the UI is still usable (timing is approximate).
  if (!webhooks) {
    state.answeredAt = now;
    emitCall(userId, 'call:answered', { channelId: callInfo.channelId, answeredAt: now.toISOString(), ringDuration: 0, approximate: true });
  }
  return callInfo;
}

// End Call always tells the agent's phone to hang up and always answers the
// browser with call:ended, even when the server has no record of the call
// (e.g. it restarted mid-call) — otherwise the softphone stays stuck "in call".
// The server still thinks the agent is on a call (e.g. a "call ended" event was
// lost). Asks the phone; if it is idle, closes the stale call so the new one can
// go out. True when cleared. Phones without a status endpoint keep the block.
async function clearIfPhoneIdle(phone, userId) {
  try {
    const status = await (await callgate(phone, 'GET', null, '/status')).json();
    if (status.inCall) return false;
    finishCallgate(userId, { hangupCause: 'normal' });
    return true;
  } catch (err) {
    return false;
  }
}

async function hangupCall(channelId, userId) {
  if (!userId) return;
  const state = activeByUser.get(userId);
  const phone = (state && state.callgate) || await getCallgate(userId).catch(() => null);
  if (!state && !phone) return; // nothing to end and no phone to tell
  const failed = phone
    ? await callgate(phone, 'DELETE').then(() => null, (err) => err)
    : new Error('Your phone is not set up.');
  if (state) {
    finishCallgate(userId, { hangupCause: 'normal' });
  } else {
    // Unknown call: no timing to report; the browser uses its own.
    emitCall(userId, 'call:ended', { channelId: `callgate-${userId}`, endedAt: new Date().toISOString(), hangupCause: 'normal' });
  }
  if (failed) throw new Error(`${failed.message} End the call on the phone.`);
}

function finishCallgate(userId, { hangupCause = 'normal' } = {}) {
  const state = activeByUser.get(userId);
  if (!state) return; // already ended (End Call and the webhook can race)
  activeByUser.delete(userId);
  const now = new Date();
  const ringingAt = state.ringingAt || state.startedAt;
  const answeredAt = state.answeredAt || null;
  const ringDuration = Math.max(0, Math.round(((answeredAt || now) - ringingAt) / 1000));
  const talkDuration = answeredAt ? Math.max(0, Math.round((now - answeredAt) / 1000)) : 0;
  emitCall(userId, 'call:ended', {
    channelId: `callgate-${userId}`,
    direction: state.direction,
    phoneNumber: state.number,
    startedAt: state.startedAt.toISOString(),
    answeredAt: answeredAt ? answeredAt.toISOString() : null,
    endedAt: now.toISOString(),
    ringDuration,
    talkDuration,
    hangupCause,
  });
}

// Events posted by the agent's phone. `payload` is CallGate's payload object
// ({ phoneNumber }) and is optional.
function callgateEvent(userId, event, payload = {}) {
  if (!userId) return;
  const number = normalizePhone(payload.phoneNumber) || String(payload.phoneNumber || '').trim();
  const state = activeByUser.get(userId);
  const now = new Date();

  if (event === 'call:ringing') {
    if (state) {
      // Outgoing call started ringing. It may already be set optimistically.
      if (!state.ringingAt) state.ringingAt = now;
      return;
    }
    // No call of ours is active: the phone is ringing on its own (incoming).
    const incoming = {
      userId, number, direction: 'inbound', startedAt: now, ringingAt: now,
      answeredAt: null, callgate: null, webhooks: true,
    };
    activeByUser.set(userId, incoming);
    emitCall(userId, 'call:incoming', {
      channelId: `callgate-${userId}`,
      phoneNumber: number,
      direction: 'inbound',
      startedAt: now.toISOString(),
    });
    return;
  }

  if (event === 'call:started') {
    if (!state) return; // e.g. an outgoing call whose ringing event was missed
    if (!state.answeredAt) {
      state.answeredAt = now;
      if (!state.ringingAt) state.ringingAt = now;
      const ringDuration = Math.max(0, Math.round((now - state.ringingAt) / 1000));
      emitCall(userId, 'call:answered', {
        channelId: `callgate-${userId}`,
        answeredAt: now.toISOString(),
        ringDuration,
      });
    }
    return;
  }

  if (event === 'call:ended') {
    if (state) finishCallgate(userId, { hangupCause: payload.reason || 'normal' });
  }
}

// Backwards-compatible helper used by the webhook route.
function endCallgateCall(userId) {
  if (userId && activeByUser.has(userId)) finishCallgate(userId, { hangupCause: 'normal' });
}

// True while the agent's phone is on a call.
function isUserBusy(userId) {
  return !!(userId && activeByUser.has(userId));
}

/**
 * Register call-related socket events from connected clients.
 * @param {Socket} socket – an individual client socket
 */
function registerCallSocketHandlers(socket) {
  const userId = socket.user.id;
  socket.join(callRoom(userId));

  // Runs a call action, reporting failures back to this socket only.
  const handle = (event, fn) => socket.on(event, async (data = {}) => {
    try {
      await fn(data);
    } catch (err) {
      socket.emit('call:error', { message: err.message });
    }
  });

  handle('call:dial', async (data) => {
    const callInfo = await originateCall(data.phoneNumber, {
      spreadsheetId: data.spreadsheetId,
      sheetId: data.sheetId,
      rowIndex: data.rowIndex,
      userId,
    });
    socket.emit('call:initiated', callInfo);
  });
  handle('call:hangup', () => hangupCall(null, userId));

  // Save call log + notes to database
  socket.on('call:save-log', async (data) => {
    try {
      // A call dialed outside any spreadsheet (dashboard, admin panel) is logged without one.
      const sheetless = data.spreadsheetId === undefined || data.spreadsheetId === null || data.spreadsheetId === '';
      if (sheetless) { data.spreadsheetId = null; data.sheetId = null; data.rowIndex = -1; }
      const access = sheetless || await getAccess(socket.user, data.spreadsheetId);
      if (!access) {
        socket.emit('call:error', { message: 'You have no access to this spreadsheet.' });
        return;
      }
      // rowIndex is the position on screen; call_logs store the row id (lib/rowOrder.js).
      const [logRid] = Number.isInteger(data.rowIndex) && data.rowIndex >= 0 && data.sheetId
        ? await rowOrder.ridsForRead(data.sheetId, [data.rowIndex]) : [null];
      const result = await pool.query(
        `INSERT INTO call_logs
          (spreadsheet_id, sheet_id, row_index, user_id, direction, phone_number,
           call_state, ring_duration, talk_duration, notes,
           started_at, answered_at, ended_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING *`,
        [
          data.spreadsheetId,
          data.sheetId,
          logRid ?? -1,
          userId,
          data.direction || 'outbound',
          data.phoneNumber || '',
          data.callState || 'completed',
          data.ringDuration || 0,
          data.talkDuration || 0,
          data.notes || '',
          data.startedAt,
          data.answeredAt || null,
          data.endedAt,
        ]
      );
      // The gateway phone may have uploaded this call's recording already.
      await linkRecordingToLog(result.rows[0].id).catch((err) => {
        console.error('[Softphone] Recording link failed:', err.message);
      });
      socket.emit('call:log-saved', result.rows[0]);
    } catch (err) {
      console.error('[Softphone] Failed to save call log:', err.message);
      socket.emit('call:error', { message: 'Failed to save call log' });
    }
  });
}

function attachSocketServer(server) {
  io = server;
}

module.exports = {
  attachSocketServer,
  registerCallSocketHandlers,
  originateCall,
  hangupCall,
  isUserBusy,
  endCallgateCall,
  callgateEvent,
  getActiveCalls,
  getActiveCall: (userId) => (activeByUser.has(userId) ? publicCall(activeByUser.get(userId)) : null),
};
