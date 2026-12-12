const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { OwnerAuth } = require('../models');

// Rate limiter anti brute-force pada endpoint login (FR-24)
const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Terlalu banyak percobaan masuk. Coba lagi dalam 15 menit.'
  }
});

// Middleware Dual Auth: Mengizinkan Web Session Cookie ATAU Bearer JWT (Mobile App & Smart Bookmarklet)
async function requireOwnerAuth(req, res, next) {
  try {
    // 1. Cek Web Session
    if (req.session && req.session.ownerAuthenticated && req.session.ownerEmail) {
      req.owner = { email: req.session.ownerEmail, authVia: 'web_session' };
      return next();
    }

    // 2. Cek Bearer JWT Token (Mobile App / Bookmarklet)
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7)
      : (req.query.token || null);

    if (token) {
      const decoded = jwt.verify(token, process.env.JWT_SECRET || 'jobber_v4_jwt_access_secret_2026');
      const owner = await OwnerAuth.findOne({ email: decoded.email });
      if (owner) {
        req.owner = { email: owner.email, authVia: 'jwt_bearer', deviceName: decoded.deviceName || 'Mobile/Bookmarklet' };
        return next();
      }
    }

    // Tolak akses tak terautentikasi
    if (req.originalUrl.startsWith('/api/')) {
      return res.status(401).json({
        success: false,
        code: 'UNAUTHORIZED',
        message: 'Sesi tidak valid atau telah berakhir. Silakan masuk kembali.'
      });
    }
    return res.redirect('/login');
  } catch (err) {
    if (req.originalUrl.startsWith('/api/')) {
      return res.status(401).json({
        success: false,
        code: 'TOKEN_EXPIRED',
        message: 'Token kedaluwarsa atau tidak sah.'
      });
    }
    return res.redirect('/login');
  }
}

function signAccessToken(email, deviceName = 'Mobile App') {
  return jwt.sign(
    { email, deviceName, type: 'access' },
    process.env.JWT_SECRET || 'jobber_v4_jwt_access_secret_2026',
    { expiresIn: '1h' }
  );
}

function signRefreshToken(email, deviceName = 'Mobile App') {
  return jwt.sign(
    { email, deviceName, type: 'refresh' },
    process.env.JWT_REFRESH_SECRET || 'jobber_v4_jwt_refresh_secret_2026',
    { expiresIn: '30d' }
  );
}

module.exports = {
  loginRateLimiter,
  requireOwnerAuth,
  signAccessToken,
  signRefreshToken
};