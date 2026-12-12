const jwt = require('jsonwebtoken');
const { DeviceSyncSession } = require('../models');

function initSyncHub(io, sessionMiddleware) {
  // Share Express Session ke Socket.io handshake
  io.use((socket, next) => {
    sessionMiddleware(socket.request, {}, next);
  });

  // FR-24: Validasi Session Cookie atau Bearer JWT pada Socket.io Handshake
  io.use((socket, next) => {
    const req = socket.request;
    if (req.session && req.session.ownerAuthenticated) {
      socket.ownerEmail = req.session.ownerEmail;
      socket.devicePlatform = socket.handshake.auth?.platform || 'web_desktop';
      socket.deviceId = socket.handshake.auth?.deviceId || `web-${socket.id}`;
      return next();
    }

    const token = socket.handshake.auth?.token;
    if (token) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET || 'jobber_v4_jwt_access_secret_2026');
        socket.ownerEmail = decoded.email;
        socket.devicePlatform = socket.handshake.auth?.platform || 'mobile_app';
        socket.deviceId = socket.handshake.auth?.deviceId || `mob-${socket.id}`;
        return next();
      } catch (err) {
        return next(new Error('Unauthorized Socket Token'));
      }
    }

    return next(new Error('Authentication required for Jobber Sync Hub'));
  });

  io.on('connection', async (socket) => {
    socket.join('owner_room');

    await DeviceSyncSession.findOneAndUpdate(
      { deviceId: socket.deviceId },
      {
        deviceId: socket.deviceId,
        platform: socket.devicePlatform,
        isOnline: true,
        lastSyncedAt: new Date()
      },
      { upsert: true }
    );

    io.to('owner_room').emit('sync:device_presence', {
      deviceId: socket.deviceId,
      platform: socket.devicePlatform,
      isOnline: true
    });

    // Broadcast perubahan lintas perangkat dalam < 2 detik (FR-21)
    socket.on('client:sync_event', (payload) => {
      socket.to('owner_room').emit(payload.event || 'sync:state_changed', payload.data || {});
    });

    socket.on('disconnect', async () => {
      await DeviceSyncSession.findOneAndUpdate(
        { deviceId: socket.deviceId },
        { isOnline: false, lastSyncedAt: new Date() }
      );
    });
  });
}

module.exports = { initSyncHub };