/**
 * Socket.IO: live chat messages, typing indicators, presence and site-call updates.
 * Rooms: `user:<id>` for each signed-in user, `admins` for all admins.
 */
const { Server } = require('socket.io');
const { userFromToken } = require('./middleware/auth');

let io = null;
const online = new Map(); // userId -> open socket count

function init(httpServer, corsOrigin) {
  io = new Server(httpServer, { cors: { origin: corsOrigin || true } });

  io.use(async (socket, next) => {
    try {
      socket.user = await userFromToken(socket.handshake.auth && socket.handshake.auth.token);
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const id = String(socket.user._id);
    socket.join(`user:${id}`);
    if (socket.user.role === 'admin') socket.join('admins');

    online.set(id, (online.get(id) || 0) + 1);
    io.to('admins').emit('presence', { userId: id, online: true });

    // Typing indicator: relayed to the other side of the thread only
    socket.on('chat:typing', (data) => {
      const engineerId = socket.user.role === 'engineer' ? id : String((data && data.engineerId) || '');
      if (!engineerId) return;
      const payload = { engineerId, userId: id, name: socket.user.name };
      if (socket.user.role === 'engineer') io.to('admins').emit('chat:typing', payload);
      else io.to(`user:${engineerId}`).emit('chat:typing', payload);
    });

    socket.on('disconnect', () => {
      const n = (online.get(id) || 1) - 1;
      if (n <= 0) {
        online.delete(id);
        io.to('admins').emit('presence', { userId: id, online: false });
      } else online.set(id, n);
    });
  });
  return io;
}

const toUser = (userId, event, payload) => io && io.to(`user:${userId}`).emit(event, payload);
const toAdmins = (event, payload) => io && io.to('admins').emit(event, payload);
const isOnline = (userId) => online.has(String(userId));

module.exports = { init, toUser, toAdmins, isOnline };
