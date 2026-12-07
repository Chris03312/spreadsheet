// Socket.io: presence, cursors and softphone call events.
// Data changes (cells, formatting, comments, rows) are saved over REST and
// broadcast from those routes through emitToSheet().
const { Server } = require('socket.io');
const pool = require('./db/pool');
const jwt = require('jsonwebtoken');
const { userFromToken } = require('./middleware/auth');
const { can } = require('./lib/privileges');
const { getAccess } = require('./lib/access');
const { registerCallSocketHandlers } = require('./callSocket');

let io = null;
// Viewers per sheet: sheetId -> Map(socketId -> { id, username, full_name, role, access }).
const sheetRooms = new Map();

// One entry per user even when they have several tabs open.
function roomUsers(sheetId) {
  const byUser = new Map();
  for (const e of (sheetRooms.get(sheetId) || new Map()).values()) {
    if (!byUser.has(e.id)) byUser.set(e.id, { id: e.id, username: e.username, full_name: e.full_name, role: e.role, cursor: null });
    if (e.cursor) byUser.get(e.id).cursor = e.cursor; // the cell they have selected (real row)
  }
  return [...byUser.values()];
}

// Sends `event` to everyone viewing the sheet except `exceptSocketId`.
function emitToSheet(sheetId, event, payload, { exceptSocketId } = {}) {
  if (!io) return;
  for (const socketId of (sheetRooms.get(Number(sheetId)) || new Map()).keys()) {
    if (socketId !== exceptSocketId) io.to(socketId).emit(event, payload);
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
    // The login is checked only on connecting: end the connection with the session (8 hours from sign-in).
    const { exp } = jwt.decode(socket.handshake.auth.token);
    const sessionEnd = setTimeout(() => socket.disconnect(true), exp * 1000 - Date.now());
    socket.on('disconnect', () => clearTimeout(sessionEnd));

    // Admins get live edit notifications from every spreadsheet.
    if (socket.user.role === 'admin' && can(socket.user, 'view_reports')) socket.join('admins');

    registerCallSocketHandlers(socket);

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

        leaveSheet(socket);
        if (socket.spreadsheetId && socket.spreadsheetId !== spreadsheetId) {
          socket.leave(`spreadsheet:${socket.spreadsheetId}`);
        }
        socket.join(`spreadsheet:${spreadsheetId}`);
        socket.spreadsheetId = spreadsheetId;
        socket.sheetId = sheetId;

        if (!sheetRooms.has(sheetId)) sheetRooms.set(sheetId, new Map());
        const { id, username, full_name, role } = socket.user;
        sheetRooms.get(sheetId).set(socket.id, { id, username, full_name, role, access });
        emitToSheet(sheetId, 'users-update', roomUsers(sheetId));
        socket.emit('access-granted', { access, sheetId });
      } catch (err) {
        console.error('Join spreadsheet error:', err);
        socket.emit('error', { message: 'Server error' });
      }
    });

    socket.on('cursor-move', (data = {}) => {
      if (!socket.sheetId) return;
      const row = Number(data.row);
      const col = Number(data.col);
      if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0) return;
      const entry = (sheetRooms.get(socket.sheetId) || new Map()).get(socket.id);
      if (!entry) return;
      entry.cursor = { row, col };
      // Everyone in the tab gets the list with each person's selected cell (Google Sheets-style cursors).
      emitToSheet(socket.sheetId, 'users-update', roomUsers(socket.sheetId), { exceptSocketId: socket.id });
    });

    socket.on('disconnect', () => leaveSheet(socket));
  });

  return io;
}

// Sends `event` to every connected browser.
function emitAll(event, payload) {
  if (io) io.emit(event, payload);
}

module.exports = { createSocketServer, emitToSheet, emitAll };
