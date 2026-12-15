require('dotenv').config();
const path = require('path');
const http = require('http');
const express = require('express');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const helmet = require('helmet');
const { Server } = require('socket.io');

const { connectDB, seedInitialData } = require('./src/config/db');
const { initSyncHub } = require('./src/sockets/syncHub');
const { startMailerWorker } = require('./src/services/mailerQueueService');
const { startCronJobs } = require('./src/services/cronService');
const webRoutes = require('./src/routes/webRoutes');
const apiRoutes = require('./src/routes/apiRoutes');

const app = express();
const server = http.createServer(app);
const isProd = process.env.NODE_ENV === 'production';

// Wajib untuk reverse proxy HTTPS di Render agar cookie secure terbaca
app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));

app.use(cors({
  origin: true,
  credentials: true
}));

app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
app.use(cookieParser());

<<<<<<< HEAD
// Pastikan MONGODB_URI memiliki nama database agar session & data aplikasi berada di DB yang sama
const mongoUri = process.env.MONGODB_URI;
if (!mongoUri) {
=======
if (!process.env.MONGODB_URI) {
>>>>>>> 3689240 (update)
  console.error('[Jobber v4.0] FATAL: MONGODB_URI belum diatur di Environment!');
  process.exit(1);
}

<<<<<<< HEAD
=======
// Session Store terpusat di MongoDB Atlas (FR-24 Remember Me hingga 30 Hari sesuai login.ejs)
>>>>>>> 3689240 (update)
const THIRTY_DAYS_SEC = 30 * 24 * 60 * 60;
const sessionMiddleware = session({
  name: 'jobber.sid',
  secret: process.env.SESSION_SECRET || 'jobber_fallback_secret',
  resave: false,
  saveUninitialized: false,
  store: MongoStore.create({
<<<<<<< HEAD
    mongoUrl: mongoUri,
=======
    mongoUrl: process.env.MONGODB_URI,
>>>>>>> 3689240 (update)
    dbName: process.env.MONGODB_DB_NAME || 'jobber',
    collectionName: 'web_sessions',
    ttl: THIRTY_DAYS_SEC
  }),
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: 24 * 60 * 60 * 1000
  }
});

app.use(sessionMiddleware);

// Normalisasi form login & variabel global EJS
app.use((req, res, next) => {
  if (req.method === 'POST' && req.path === '/login' && req.body) {
    if (req.body.email && !req.body.username) {
      req.body.username = req.body.email.trim();
    }
    if (req.body.remember) {
      req.session.cookie.maxAge = THIRTY_DAYS_SEC * 1000;
    }
  }

  const cleanOrigin = (process.env.OWNER_ORIGIN || 'Cipanas, Cianjur').replace(/^["']|["']$/g, '');
<<<<<<< HEAD
=======

  // Variabel global aman untuk template login.ejs & dashboard.ejs
>>>>>>> 3689240 (update)
  res.locals.ownerEmail = process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com';
  res.locals.ownerName = process.env.OWNER_NAME || 'Fachri';
  res.locals.domisili = cleanOrigin;
  res.locals.gmailGuardLimit = Number(process.env.DAILY_EMAIL_LIMIT || 20);
  res.locals.email = (req.body && req.body.email) || req.query.email || res.locals.ownerEmail;
  res.locals.error = req.query.error || null;
  next();
});

// Setup EJS & Static Assets (termasuk root publicDir untuk manifest.json, icons, dll.)
const publicDir = path.join(__dirname, 'src', 'public');
const staticOptions = {
  etag: true,
  maxAge: isProd ? '1h' : 0,
  setHeaders: (res, filePath) => {
    if (!isProd && (filePath.endsWith('.js') || filePath.endsWith('.css'))) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    }
  }
};

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'src', 'views'));
app.use(express.static(publicDir, staticOptions));
app.use('/public', express.static(publicDir, staticOptions));
app.use('/js', express.static(path.join(publicDir, 'js'), staticOptions));
app.use('/css', express.static(path.join(publicDir, 'css'), staticOptions));

<<<<<<< HEAD
// Health check endpoint untuk UptimeRobot / Render agar instance tidak tidur
=======
// Endpoint ringan untuk UptimeRobot / Render agar instance tidak tidur
>>>>>>> 3689240 (update)
app.get('/healthz', (req, res) => {
  res.status(200).json({ status: 'ok', uptime: Math.floor(process.uptime()) });
});

<<<<<<< HEAD
// Inisialisasi Socket.io dengan transport fallback untuk proxy Render
=======
// Inisialisasi Socket.io Real-Time Sync Hub (FR-21 & FR-24)
>>>>>>> 3689240 (update)
const io = new Server(server, {
  cors: { origin: true, credentials: true },
  transports: ['websocket', 'polling'],
  pingTimeout: 30000,
  pingInterval: 25000
});
initSyncHub(io, sessionMiddleware);
app.set('io', io);

// Penonaktifan rute registrasi publik (Single-Tenant)
app.all(['/register', '/signup', '/api/v1/auth/register', '/api/v1/auth/signup'], (req, res) => {
  if (req.originalUrl.startsWith('/api')) {
    return res.status(404).json({
      success: false,
      message: 'Registrasi publik dinonaktifkan. Sistem Single-Tenant.'
    });
  }
  return res.redirect('/login');
});

// Mount REST API utama
app.use('/api/v1', apiRoutes);

<<<<<<< HEAD
// Endpoint 3D AI Robot Co-Pilot (terhubung dengan motion-engine.js)
app.post('/api/v1/robot/ask', async (req, res) => {
  const isLoggedIn = Boolean(
    req.session && (
=======
// Endpoint untuk 3D AI Robot Co-Pilot (terhubung dengan motion-engine.js & mobile inline chat)
app.post('/api/v1/robot/ask', async (req, res) => {
  const isLoggedIn = Boolean(
    req.session && (
      req.session.ownerAuthenticated ||
>>>>>>> 3689240 (update)
      req.session.user ||
      req.session.userId ||
      req.session.isAuthenticated ||
      req.session.authenticated ||
      req.session.loggedIn ||
      req.session.owner
    )
  );
  if (!isLoggedIn) {
    return res.status(401).json({ success: false, message: 'Sesi habis. Silakan login kembali.' });
  }

  const question = String((req.body && req.body.question) || '').trim();
  if (!question) {
    return res.status(400).json({ success: false, message: 'Pertanyaan tidak boleh kosong.' });
  }

  const qLower = question.toLowerCase();
  let fallbackReply = 'Lamaran PT Amerta Indah Otsuka punya kecocokan tertinggi (95%) dengan pengalaman FEFO & kontrol dokumen logistik kamu. Pastikan bundel PDF <= 2 MB sebelum dikirim!';
  let actionLabel = 'Cek Otsuka 95%';
  let draftId = 'draft-1';

  if (qLower.includes('jarak') || qLower.includes('ongkos') || qLower.includes('bensin') || qLower.includes('cipanas')) {
    fallbackReply = 'Titik berangkat aktif dari Cipanas, Cianjur. Target radius hijau <= 70 km meliputi Sukabumi, Bogor, dan Cianjur kota agar biaya commute tetap efisien.';
    actionLabel = 'Lihat Peta Draf';
  } else if (qLower.includes('pdf') || qLower.includes('berkas') || qLower.includes('cv') || qLower.includes('dokumen')) {
    fallbackReply = 'Gunakan preset Gudang & Logistik agar CV ATS, Sertifikat BNSP TKJ, dan Paklaring otomatis digabung terkompresi <= 2 MB.';
    actionLabel = 'Buka Draf Utama';
  } else if (qLower.includes('interview') || qLower.includes('hrd') || qLower.includes('wawancara')) {
    fallbackReply = 'Saat wawancara HRD, tonjolkan pencapaian 95% On-Time Delivery (50+ armada/hari) dan akurasi stok FEFO tanpa selisih.';
    actionLabel = 'Siap Latihan';
  }

<<<<<<< HEAD
  const apiKey = process.env.GEMINI_API_KEY;
  if (apiKey && apiKey.startsWith('AIza')) {
    try {
      const apiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
        {
=======
  // Mendukung format GEMINI_API_KEY lama (AIza...) maupun baru (AQ....)
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (apiKey && (apiKey.startsWith('AIza') || apiKey.startsWith('AQ.'))) {
    const promptText = `Kamu adalah asisten karier AI di aplikasi Jobber untuk Fachri Rizki Fadillah (domisili Cipanas, Cianjur; pengalaman Admin Transport Logistic & Route Planner Wings Group dan QC & Inbound/Outbound Coordinator; sertifikasi BNSP TKJ). Jawab pertanyaan berikut secara singkat maksimal 2 kalimat dalam bahasa Indonesia yang ramah dan konkret: "${question}"`;
    const endpoints = [
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      ...(apiKey.startsWith('AQ.')
        ? [`https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`]
        : [])
    ];

    for (const url of endpoints) {
      try {
        const apiRes = await fetch(url, {
>>>>>>> 3689240 (update)
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(12000),
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: promptText }] }]
          })
<<<<<<< HEAD
        }
      );

      if (!apiRes.ok) {
        const errBody = await apiRes.text();
        throw new Error(`HTTP ${apiRes.status}: ${errBody.slice(0, 120)}`);
      }

      const data = await apiRes.json();
      const aiText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (aiText) {
        return res.json({
          success: true,
          reply: aiText.trim(),
          actionLabel,
          draftId
=======
>>>>>>> 3689240 (update)
        });

        if (!apiRes.ok) {
          const errBody = await apiRes.text();
          throw new Error(`HTTP ${apiRes.status}: ${errBody.slice(0, 120)}`);
        }

        const data = await apiRes.json();
        const aiText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (aiText) {
          return res.json({
            success: true,
            reply: aiText.trim(),
            actionLabel,
            draftId
          });
        }
      } catch (err) {
        console.warn('[Jobber Robot AI] Mencoba endpoint berikutnya:', err.message);
      }
    }
  } else if (apiKey) {
    console.warn('[Jobber Robot AI] GEMINI_API_KEY tidak valid (harus diawali AIza...).');
  }

  return res.json({
    success: true,
    reply: fallbackReply,
    actionLabel,
    draftId
  });
});

app.use('/', webRoutes);

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('[Jobber Server Error]:', err);
  if (req.originalUrl.startsWith('/api')) {
    return res.status(err.status || 500).json({
      success: false,
      message: err.message || 'Terjadi kesalahan pada server Jobber.'
    });
  }
  return res.status(err.status || 500).send('Terjadi kesalahan internal pada server Jobber.');
});

// Boot Server
const PORT = process.env.PORT || 3000;
(async () => {
  try {
    await connectDB();
    await seedInitialData();
    startMailerWorker(io);
    startCronJobs(io);

    server.listen(PORT, '0.0.0.0', () => {
      const activeOwner = process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com';
      console.log(`[Jobber v4.0] Server aktif pada port ${PORT}`);
      console.log(`[Jobber v4.0] Single-Tenant Mode terkunci untuk: ${activeOwner}`);
    });
  } catch (bootErr) {
    console.error('[Jobber v4.0] Gagal menjalankan server:', bootErr);
    process.exit(1);
  }
})();

<<<<<<< HEAD
// Graceful shutdown untuk Render deploy / spin-down
=======
>>>>>>> 3689240 (update)
process.on('SIGTERM', () => {
  console.log('[Jobber v4.0] Menerima SIGTERM, menutup server...');
  server.close(() => process.exit(0));
});
