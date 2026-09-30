// Socket.io: presence, cursors and softphone call events.
// Data changes (cells, formatting, comments, rows) are saved over REST and
// broadcast from those routes through emitToSheet(), which filters every
// message down to the rows each viewer may see.
const { Server } = require('socket.io');
const pool = require('./db/pool');
const { userFromToken } = require('./middleware/auth');
const { getAccess } = require('./lib/access');
const { visibleRows } = require('./lib/rows');
const { registerCallSocketHandlers } = require('./ari');

let io = null;
// Viewers per sheet: sheetId -> Map(socketId -> { id, username, full_name, role, access, visible }).
// `visible` is null (every row) or { rows: Set, agentCol } — see lib/rows.js.
const sheetRooms = new Map();

// One entry per user even when they have several tabs open.
function roomUsers(sheetId) {
  const byUser = new Map();
  for (const e of (sheetRooms.get(sheetId) || new Map()).values()) {
    if (!byUser.has(e.id)) byUser.set(e.id, { id: e.id, username: e.username, full_name: e.full_name, role: e.role });
  }
  return [...byUser.values()];
}

// Sends `event` to everyone viewing the sheet except `exceptSocketId`.
// `filter(payload, visible)` trims the payload to a viewer's rows and returns
// null when nothing is left for them; omit it for row-less events.
function emitToSheet(sheetId, event, payload, { exceptSocketId, filter } = {}) {
  if (!io) return;
  for (const [socketId, entry] of sheetRooms.get(Number(sheetId)) || []) {
    if (socketId === exceptSocketId) continue;
    const data = filter ? filter(payload, entry.visible) : payload;
    if (data) io.to(socketId).emit(event, data);
  }
}

function createSocketServer(server, allowedOrigins) {
  io = new Server(server, {
    cors: { origin: allowedOrigins, methods: ['GET', 'POST'] },
  });

  io.use(async (socket, next) => {
    try {
      const user = await userFromToken(socket.handshake.auth.token);
      if (!user) return next(new Error('Invalid token'));
      socket.user = user;
      next();
    } catch (err) {
      next(new Error('Invalid token'));
    }
  });

  function leaveSheet(socket) {
    const sheetId = socket.sheetId;
    if (!sheetId || !sheetRooms.has(sheetId)) return;
    sheetRooms.get(sheetId).delete(socket.id);
    if (sheetRooms.get(sheetId).size === 0) sheetRooms.delete(sheetId);
    else emitToSheet(sheetId, 'users-update', roomUsers(sheetId));
  }

  io.on('connection', (socket) => {
    // Admins get live edit notifications from every spreadsheet.
    if (socket.user.role === 'admin') socket.join('admins');

    registerCallSocketHandlers(socket);

    // Also sent again after a 'sheet-reload' so row visibility is recomputed.
    socket.on('join-spreadsheet', async (data = {}) => {
      try {
        const spreadsheetId = Number(data.spreadsheetId);
        const access = await getAccess(socket.user, spreadsheetId);
        if (!access) {
          socket.emit('error', { message: 'Access denied' });
          return;
        }
        // Resolve the sheet (tab), falling back to the spreadsheet's first sheet.
        const { rows } = await pool.query(
          `SELECT id FROM sheets WHERE spreadsheet_id = $1 AND ($2::int IS NULL OR id = $2)
           ORDER BY position, id LIMIT 1`,
          [spreadsheetId, data.sheetId ? Number(data.sheetId) : null]
        );
        if (rows.length === 0) {
          socket.emit('error', { message: 'Sheet not found' });
          return;
        }
        const sheetId = rows[0].id;
        const visible = await visibleRows(socket.user, access, spreadsheetId, sheetId);

        leaveSheet(socket);
        if (socket.spreadsheetId && socket.spreadsheetId !== spreadsheetId) {
          socket.leave(`spreadsheet:${socket.spreadsheetId}`);
        }
        socket.join(`spreadsheet:${spreadsheetId}`);
        socket.spreadsheetId = spreadsheetId;
        socket.sheetId = sheetId;

        if (!sheetRooms.has(sheetId)) sheetRooms.set(sheetId, new Map());
        const { id, username, full_name, role } = socket.user;
        sheetRooms.get(sheetId).set(socket.id, { id, username, full_name, role, access, visible });
        emitToSheet(sheetId, 'users-update', roomUsers(sheetId));
        socket.emit('access-granted', { access, sheetId });
      } catch (err) {
        console.error('Join spreadsheet error:', err);
        socket.emit('error', { message: 'Server error' });
      }
    });

    // Cursors only reach viewers who can see that row.
    socket.on('cursor-move', (data = {}) => {
      if (!socket.sheetId) return;
      const row = Number(data.row);
      const col = Number(data.col);
      if (!Number.isInteger(row) || !Number.isInteger(col)) return;
      emitToSheet(socket.sheetId, 'cursor-moved', {
        row, col, username: socket.user.username, userId: socket.user.id,
      }, {
        exceptSocketId: socket.id,
        filter: (p, visible) => (!visible || visible.rows.has(row) ? p : null),
      });
    });

    socket.on('disconnect', () => leaveSheet(socket));
  });

  return io;
}

module.exports = { createSocketServer, emitToSheet };
