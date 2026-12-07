// The browsers' call actions, in the main server (it owns their live connections).
// Dialing and hanging up are done by the calls service (call-server.js); if it is
// down or restarting, only calling fails: spreadsheets and SMS carry on.
const pool = require('./db/pool');
const rowOrder = require('./lib/rowOrder');
const { getAccess } = require('./lib/access');
const { linkRecordingToLog } = require('./lib/recordings');
const { callService } = require('./lib/internal');
const { callRoom } = require('./softphone');

async function calls(path, body) {
  try {
    return await callService(path, body);
  } catch (err) {
    if (err.status) throw err; // the calls service answered: its own message (e.g. "Set up your phone first")
    throw new Error('Calling is restarting or unavailable. Try again in a moment; spreadsheets and SMS still work.');
  }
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
    const callInfo = await calls('/internal/dial', {
      phoneNumber: data.phoneNumber,
      spreadsheetId: data.spreadsheetId,
      sheetId: data.sheetId,
      rowIndex: data.rowIndex,
      userId,
    });
    socket.emit('call:initiated', callInfo);
  });
  handle('call:hangup', () => calls('/internal/hangup', { userId }));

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

module.exports = { registerCallSocketHandlers };
