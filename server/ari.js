/**
 * Asterisk ARI Integration
 *
 * Connects to Asterisk via the ARI (Asterisk REST Interface) to:
 *  - originate outbound calls
 *  - handle inbound calls
 *  - relay call events (ringing, answered, hungup) to connected clients via Socket.io
 *  - manage call recordings
 *
 * The connection (URL, user, password, context) comes from the admin's Call
 * Settings in the database. Until an ARI URL is saved there, calls are disabled.
 */

const ari = require('ari-client');
const pool = require('./db/pool');
const { getAccess } = require('./lib/access');
const { visibleRows } = require('./lib/rows');
const { normalizePhone, INVALID_PHONE } = require('./lib/phone');
const { getAsteriskConfig } = require('./lib/settings');

let client = null;
let io = null; // Socket.io server reference

// Per-channel call state. Each entry is keyed by ARI channel id and holds a
// single agent's active call so multiple agents can use the softphone at once.
const activeByChannel = new Map();

// Current connection settings ({ ariUrl, ariUser, ariPassword, ariContext }).
// ariContext is both the dialplan context for outbound calls and the Stasis app name.
let conn = {};
let retryTimer = null;
let generation = 0; // bumps on reconnect so a stale connect attempt gives up

// Socket.io room used to scope call events to a specific agent's extension.
// Unknown/blank extensions fall back to a broadcast so legacy clients still work.
function callRoom(ext) {
  return `call:${ext}`;
}

// Emit a call event to the room for an extension (or all if extension unknown).
function emitCall(extension, event, payload) {
  if (!io) return;
  if (extension) {
    io.to(callRoom(extension)).emit(event, payload);
  } else {
    io.emit(event, payload);
  }
}

// Convenience: clear an entry from the active-call map.
function clearChannel(channelId) {
  if (channelId) activeByChannel.delete(channelId);
}

/**
 * Initialise the ARI connection.  Called once at server startup.
 * @param {Server} socketIo – the Socket.io server instance
 */
async function initARI(socketIo) {
  if (socketIo) io = socketIo;
  const gen = generation;
  clearTimeout(retryTimer);

  try {
    conn = (await getAsteriskConfig()).connection;
    if (!conn.ariUrl) {
      console.log('[ARI] No ARI URL in Call Settings – calls are disabled until an admin sets one');
      return;
    }
    const connected = await ari.connect(conn.ariUrl, conn.ariUser, conn.ariPassword);
    if (gen !== generation) {
      // Settings changed while connecting; drop this connection.
      try { connected.stop(); } catch (e) { /* already closed */ }
      return;
    }
    client = connected;
    console.log('[ARI] Connected to Asterisk at', conn.ariUrl);

    // Listen for StasisStart (a channel entered our app)
    client.on('StasisStart', handleStasisStart);
    // Listen for channel events
    client.on('StasisEnd', handleStasisEnd);
    // Outbound calls run in the dialplan; we get their events by subscribing
    // to each channel (see originateCall).
    client.on('Dial', handleDial);
    client.on('ChannelStateChange', handleStateChange);
    client.on('ChannelHangupRequest', handleChannelEnd);
    client.on('ChannelDestroyed', handleChannelEnd);

    // Start the ARI application
    await client.start(conn.ariContext);
    console.log(`[ARI] Stasis app "${conn.ariContext}" started`);
  } catch (err) {
    if (gen !== generation) return;
    console.error('[ARI] Failed to connect:', err.message);
    console.log('[ARI] Will retry in 10s...');
    retryTimer = setTimeout(() => initARI(), 10000);
  }
}

// Drop the current connection and connect again with the saved settings
// (called after the admin saves Call Settings).
function reconnectARI() {
  generation += 1;
  clearTimeout(retryTimer);
  if (client) {
    try { client.stop(); } catch (e) { /* already closed */ }
    client = null;
  }
  initARI();
}

/**
 * Click-to-call. Rings the agent's own phone (PJSIP endpoint agent-<ext>);
 * when they pick up, the dialplan (context = ARI context, extension = the
 * number) dials the customer through a GOIP gateway and records the call.
 * The channel runs in the dialplan, not in our Stasis app, so we subscribe to
 * it to receive its events (see handleDial / handleChannelEnd).
 *
 * @param {string} phoneNumber – as typed or read from the sheet
 * @param {object} meta – { spreadsheetId, sheetId, rowIndex, userId, sipExtension }
 * @returns {Promise<object>} call info
 */
async function originateCall(phoneNumber, meta) {
  if (!client) {
    throw new Error('ARI not connected');
  }
  const extension = meta.sipExtension;
  if (!extension) throw new Error('No phone extension is assigned to this account.');
  const number = normalizePhone(phoneNumber);
  if (!number) throw new Error(INVALID_PHONE);

  const channel = await client.channels.originate({
    endpoint: `PJSIP/agent-${extension}`,
    context: conn.ariContext,
    extension: number,
    priority: 1,
    callerId: `"${number}" <${number}>`, // what the agent's phone displays
    timeout: 30, // seconds the agent's phone rings
    // The agent's browser phone answers this call by itself (see client lib/webphone.js).
    variables: { 'PJSIP_HEADER(add,Call-Info)': 'answer-after=0' },
  });
  await client.applications.subscribe({ applicationName: conn.ariContext, eventSource: `channel:${channel.id}` });

  const now = new Date();
  activeByChannel.set(channel.id, {
    channel,
    extension,
    number,
    direction: 'outbound',
    createdAt: now,
    agentUp: false, // the agent's phone answered
    ringStart: null, // customer's phone started ringing
    started: null, // customer answered
    dialstatus: null,
  });

  const callInfo = {
    channelId: channel.id,
    phoneNumber: number,
    direction: 'outbound',
    startedAt: now.toISOString(),
    meta,
  };
  // The agent's own phone is ringing first.
  emitCall(extension, 'call:ringing', callInfo);
  return callInfo;
}

// The channel an agent may control: the one they name if it's theirs,
// otherwise their current call. Agents can never touch another agent's call.
function ownChannelId(channelId, extension) {
  if (!extension) return null;
  const state = channelId && activeByChannel.get(channelId);
  if (state && state.extension === extension) return channelId;
  return findActiveChannelId(extension);
}

/**
 * Answer an incoming call ringing on the agent's own extension.
 */
async function answerCall(channelId, extension) {
  if (!client) throw new Error('ARI not connected');
  const id = ownChannelId(channelId, extension);
  if (!id) throw new Error('No incoming call on your extension.');
  const channel = await client.channels.get({ channelId: id });
  await channel.answer();
}

/**
 * Hang up the agent's call.
 */
async function hangupCall(channelId, extension) {
  if (!client) throw new Error('ARI not connected');
  try {
    const id = ownChannelId(channelId, extension);
    if (id) {
      const channel = await client.channels.get({ channelId: id });
      await channel.hangup();
    }
  } catch (err) {
    console.error('[ARI] Hangup error:', err.message);
  }
}

// Find the id of the active call channel for a given agent extension.
function findActiveChannelId(extension) {
  if (!extension) return null;
  for (const [id, state] of activeByChannel) {
    if (state.extension === extension) return id;
  }
  return null;
}

// True while the agent's extension is ringing or on a call.
function isExtensionBusy(extension) {
  return findActiveChannelId(extension) !== null;
}

// ─── Event Handlers ──────────────────────────────────────────

function handleStasisStart(event, channel) {
  console.log('[ARI] StasisStart:', channel.id, channel.name);

  // Inbound call entered our Stasis app (from dialplan: Stasis(softphone-app)).
  // For inbound calls the agent is identified by the dialplan extension the
  // call is destined for (e.g. Stasis(softphone-app, agent-1001)).
  const callerNumber = channel.caller && channel.caller.number ? channel.caller.number : 'Unknown';
  const destNumber = channel.dialplan && channel.dialplan.exten ? channel.dialplan.exten : '';

  console.log('[ARI] Inbound call from', callerNumber, 'to', destNumber);

  const ringStart = new Date();

  // If this channel already has tracking (e.g. an outbound call we originated
  // that entered Stasis) reuse its entry rather than overwriting it.
  if (!activeByChannel.has(channel.id)) {
    activeByChannel.set(channel.id, {
      channel,
      extension: destNumber,
      ringStart,
      started: null,
      recording: null,
      direction: 'inbound',
    });
  }

  const state = activeByChannel.get(channel.id);
  const extension = state.extension;

  // Notify the destination agent's clients of the inbound call
  emitCall(extension, 'call:inbound', {
    channelId: channel.id,
    callerNumber,
    destNumber,
    startedAt: (state.ringStart || new Date()).toISOString(),
  });
  emitCall(extension, 'call:ringing', {
    channelId: channel.id,
    direction: 'inbound',
    phoneNumber: callerNumber,
    startedAt: (state.ringStart || new Date()).toISOString(),
  });
}

function handleStasisEnd(event, channel) {
  console.log('[ARI] StasisEnd:', channel.id);
  const state = activeByChannel.get(channel.id);
  if (state) {
    // Calculate final durations if not already done
    const now = new Date();
    if (!state.started && state.ringStart) {
      // Call was never answered (missed/abandoned)
      const ringDuration = Math.round((now - state.ringStart) / 1000);
      emitCall(state.extension, 'call:ended', {
        channelId: channel.id,
        endedAt: now.toISOString(),
        ringDuration,
        talkDuration: 0,
        hangupCause: 'no-answer',
      });
    }
    clearChannel(channel.id);
  }
}

// Dial progress on an outbound call: the caller is the agent's channel and
// the peer is the customer leg via the GOIP.
function handleDial(event) {
  const callerId = event.caller && event.caller.id;
  const state = callerId && activeByChannel.get(callerId);
  if (!state || state.direction !== 'outbound') return;
  const status = event.dialstatus || '';
  const now = new Date();

  if (!state.ringStart && (status === '' || status === 'RINGING' || status === 'PROGRESS')) {
    // Agent picked up; the customer's phone is now ringing.
    state.ringStart = now;
    emitCall(state.extension, 'call:ringing', {
      channelId: callerId,
      direction: 'outbound',
      phoneNumber: state.number,
      startedAt: now.toISOString(),
    });
  } else if (status === 'ANSWER' && !state.started) {
    state.started = now;
    emitCall(state.extension, 'call:answered', {
      channelId: callerId,
      answeredAt: now.toISOString(),
      ringDuration: state.ringStart ? Math.round((now - state.ringStart) / 1000) : 0,
    });
  } else if (status) {
    state.dialstatus = status;
  }
}

// The agent's phone picked up (their browser answers app calls by itself).
function handleStateChange(event, channel) {
  const state = activeByChannel.get(channel.id);
  if (state && channel.state === 'Up') state.agentUp = true;
}

// Dial status -> the hangup cause the softphone turns into Completed / Busy / No Answer.
const CAUSE_BY_DIALSTATUS = {
  BUSY: 'busy',
  CONGESTION: 'congestion',
  CHANUNAVAIL: 'congestion',
  NOANSWER: 'no-user-response',
  CANCEL: 'no-user-response',
};

// Sub-path under /var/spool/asterisk/recording where the dialplan's
// MixMonitor saves answered calls as <channel id>.wav (see asteriskConfig.js).
const RECORDING_DIR = 'softphone';

// End of an outbound call (ChannelHangupRequest, or ChannelDestroyed as a fallback).
function handleChannelEnd(event, channel) {
  const state = activeByChannel.get(channel.id);
  if (!state || state.direction !== 'outbound') return;
  clearChannel(channel.id);
  const now = new Date();
  let hangupCause;
  if (state.started) hangupCause = 'normal';
  else if (state.ringStart) hangupCause = CAUSE_BY_DIALSTATUS[state.dialstatus] || 'no-user-response';
  else if (state.agentUp) hangupCause = 'no-dial'; // e.g. the 600 echo test — nobody else was called
  else hangupCause = 'agent-no-answer'; // the agent's phone never picked up
  emitCall(state.extension, 'call:ended', {
    channelId: channel.id,
    endedAt: now.toISOString(),
    ringDuration: state.ringStart ? Math.round(((state.started || now) - state.ringStart) / 1000) : 0,
    talkDuration: state.started ? Math.round((now - state.started) / 1000) : 0,
    hangupCause,
    recording: state.started ? `${RECORDING_DIR}/${channel.id}` : null,
  });
}
/**
 * Register call-related socket events from connected clients.
 * @param {Socket} socket – an individual client socket
 */
function registerCallSocketHandlers(socket) {
  // Call events are scoped to the agent's admin-assigned extension (loaded
  // from the database at connect time) — never one the browser picks.
  const ext = socket.user.sip_extension || null;
  socket.sipExtension = ext;
  if (ext) socket.join(callRoom(ext));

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
      userId: socket.user.id,
      sipExtension: ext,
    });
    socket.emit('call:initiated', callInfo);
  });
  handle('call:answer', (data) => answerCall(data.channelId, ext));
  handle('call:hangup', (data) => hangupCall(data.channelId, ext));

  // Save call log + notes to database
  socket.on('call:save-log', async (data) => {
    try {
      const userId = socket.user.id;
      const access = await getAccess(socket.user, data.spreadsheetId);
      const visible = access && await visibleRows(socket.user, access, data.spreadsheetId, data.sheetId);
      if (!access || (visible && !visible.rows.has(Number(data.rowIndex)))) {
        socket.emit('call:error', { message: 'You can only log calls on your own rows.' });
        return;
      }
      const result = await pool.query(
        `INSERT INTO call_logs
          (spreadsheet_id, sheet_id, row_index, user_id, direction, phone_number,
           call_state, ring_duration, talk_duration, recording_url, notes,
           started_at, answered_at, ended_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING *`,
        [
          data.spreadsheetId,
          data.sheetId,
          data.rowIndex,
          userId,
          data.direction || 'outbound',
          data.phoneNumber || '',
          data.callState || 'completed',
          data.ringDuration || 0,
          data.talkDuration || 0,
          data.recordingUrl || null,
          data.notes || '',
          data.startedAt,
          data.answeredAt || null,
          data.endedAt,
        ]
      );
      socket.emit('call:log-saved', result.rows[0]);
    } catch (err) {
      console.error('[ARI] Failed to save call log:', err.message);
      socket.emit('call:error', { message: 'Failed to save call log' });
    }
  });
}

// Proxy a stored recording's audio from Asterisk's ARI stored-recording endpoint
// to the caller (used to play recordings back in the browser).
function streamRecording(name, response) {
  if (!client || !conn.ariUrl) {
    response.status(503).json({ error: 'ARI not connected' });
    return;
  }
  const http = require('http');
  const urlObj = new URL(conn.ariUrl);
  const path = `/ari/recordings/stored/${encodeURIComponent(name)}/file`;
  const options = {
    hostname: urlObj.hostname,
    port: urlObj.port || 8088,
    path,
    method: 'GET',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${conn.ariUser}:${conn.ariPassword}`).toString('base64'),
      Accept: 'audio/*',
    },
  };

  const req = http.request(options, (res) => {
    if (res.statusCode === 200) {
      response.status(200);
      response.setHeader('Content-Type', res.headers['content-type'] || 'audio/wav');
      response.setHeader('Content-Length', res.headers['content-length']);
      response.setHeader('Accept-Ranges', 'bytes');
      response.setHeader('Cache-Control', 'no-cache');
      res.pipe(response);
    } else {
      response.status(res.statusCode === 404 ? 404 : 502).json({
        error: res.statusCode === 404 ? 'Recording not found' : 'Failed to fetch recording',
      });
    }
  });
  req.on('error', (err) => {
    if (!response.headersSent) response.status(502).json({ error: err.message });
    else response.end();
  });
  req.setTimeout(15000, () => {
    req.destroy();
    if (!response.headersSent) response.status(504).json({ error: 'Recording request timed out' });
  });
  req.end();
}

// Report whether the ARI connection is currently established.
function isAriConnected() {
  return !!client;
}

module.exports = {
  initARI,
  originateCall,
  answerCall,
  hangupCall,
  registerCallSocketHandlers,
  streamRecording,
  isAriConnected,
  isExtensionBusy,
  reconnectARI,
};
