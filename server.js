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

// Dukungan reverse proxy (Render / Nginx) agar cookie secure & IP pembacaan sesi akurat
app.set('trust proxy', 1);

// Konfigurasi keamanan HTTP yang tetap mengizinkan CDN Tailwind, Google Fonts & Bookmarklet API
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

// Session Store terpusat di MongoDB Atlas (FR-24 Remember Me hingga 30 Hari sesuai login.ejs)
const THIRTY_DAYS_SEC = 30 * 24 * 60 * 60;
const sessionMiddleware = session({
  name: 'jobber.sid',
  secret: process.env.SESSION_SECRET || 'jobber_fallback_secret',
  resave: false,
  saveUninitialized: false,
  store: MongoStore.create({
    mongoUrl: process.env.MONGODB_URI,
    collectionName: 'web_sessions',
    ttl: THIRTY_DAYS_SEC
  }),
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProd,
    maxAge: 24 * 60 * 60 * 1000 // Default 1 hari, otomatis diperpanjang 30 hari jika Remember Me dicentang
  }
});

app.use(sessionMiddleware);

// Jembatan sinkronisasi login.ejs <-> webRoutes.js (normalisasi field & durasi Remember Me)
app.use((req, res, next) => {
  if (req.method === 'POST' && req.path === '/login' && req.body) {
    if (req.body.email && !req.body.username) {
      req.body.username = req.body.email.trim();
    }
    if (req.body.remember) {
      req.session.cookie.maxAge = THIRTY_DAYS_SEC * 1000;
    }
  }

  // Variabel global aman untuk template login.ejs & dashboard.ejs
  res.locals.ownerEmail = process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com';
  res.locals.ownerName = process.env.OWNER_NAME || 'Fachri';
  res.locals.domisili = process.env.OWNER_ORIGIN || 'Cipanas, Cianjur';
  res.locals.gmailGuardLimit = Number(process.env.DAILY_EMAIL_LIMIT || 20);
  res.locals.email = (req.body && req.body.email) || req.query.email || res.locals.ownerEmail;
  res.locals.error = req.query.error || null;
  next();
});

// Setup EJS & Static Assets (dengan kontrol cache agar update motion-engine.js & app.js langsung aktif)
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
app.use('/public', express.static(publicDir, staticOptions));
app.use('/js', express.static(path.join(publicDir, 'js'), staticOptions));
app.use('/css', express.static(path.join(publicDir, 'css'), staticOptions));

// Inisialisasi Socket.io Real-Time Sync Hub (FR-21 & FR-24)
const io = new Server(server, {
  cors: { origin: true, credentials: true }
});
initSyncHub(io, sessionMiddleware);
app.set('io', io);

// Penonaktifan total rute registrasi publik (FR-24 Single-Tenant)
app.all(['/register', '/signup', '/api/v1/auth/register', '/api/v1/auth/signup'], (req, res) => {
  if (req.originalUrl.startsWith('/api')) {
    return res.status(404).json({
      success: false,
      message: 'Registrasi publik dinonaktifkan. Sistem Single-Tenant.'
    });
  }
  return res.redirect('/login');
});

// Mount REST API & Web Routes utama
app.use('/api/v1', apiRoutes);

// Fallback Endpoint untuk 3D AI Robot Co-Pilot (terhubung dengan motion-engine.js)
app.post('/api/v1/robot/ask', async (req, res) => {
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

  // Gunakan Gemini API secara opsional jika GEMINI_API_KEY tersedia di .env
  if (process.env.GEMINI_API_KEY) {
    try {
      const apiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [{
                text: `Kamu adalah asisten karier AI di aplikasi Jobber untuk Fachri Rizki Fadillah (domisili Cipanas, Cianjur; pengalaman Admin Transport Logistic & Route Planner Wings Group dan QC & Inbound/Outbound Coordinator; sertifikasi BNSP TKJ). Jawab pertanyaan berikut secara singkat maksimal 2 kalimat dalam bahasa Indonesia yang ramah dan konkret: "${question}"`
              }]
            }]
          })
        }
      );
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
      console.warn('[Jobber Robot AI] Fallback ke respons lokal:', err.message);
    }
  }

  return res.json({
    success: true,
    reply: fallbackReply,
    actionLabel,
    draftId
  });
});

app.use('/', webRoutes);

// Global Error Handler agar request bermasalah tidak membuat server crash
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

    server.listen(PORT, () => {
      const activeOwner = process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com';
      console.log(`[Jobber v4.0] Server aktif pada http://localhost:${PORT}`);
      console.log(`[Jobber v4.0] Single-Tenant Mode terkunci untuk: ${activeOwner}`);
    });
  } catch (bootErr) {
    console.error('[Jobber v4.0] Gagal menjalankan server:', bootErr);
    process.exit(1);
  }
})();