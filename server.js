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

// Session Store terpusat di MongoDB Atlas (FR-24 Remember Me 7 Hari)
const sessionMiddleware = session({
  name: 'jobber.sid',
  secret: process.env.SESSION_SECRET || 'jobber_fallback_secret',
  resave: false,
  saveUninitialized: false,
  store: MongoStore.create({
    mongoUrl: process.env.MONGODB_URI,
    collectionName: 'web_sessions',
    ttl: 7 * 24 * 60 * 60
  }),
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 24 * 60 * 60 * 1000 // Default 1 hari, diperpanjang menjadi 7 hari jika Remember Me dicentang
  }
});

app.use(sessionMiddleware);

// Setup EJS & Static Assets
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'src', 'views'));
app.use('/public', express.static(path.join(__dirname, 'src', 'public')));

// Inisialisasi Socket.io Real-Time Sync Hub (FR-21 & FR-24)
const io = new Server(server, {
  cors: { origin: true, credentials: true }
});
initSyncHub(io, sessionMiddleware);
app.set('io', io);

// Penonaktifan total rute registrasi publik (FR-24)
app.all(['/register', '/signup', '/api/v1/auth/register', '/api/v1/auth/signup'], (req, res) => {
  if (req.originalUrl.startsWith('/api')) {
    return res.status(404).json({ success: false, message: 'Registrasi publik dinonaktifkan. Sistem Single-Tenant.' });
  }
  return res.redirect('/login');
});

// Mount Web & REST API Routes
app.use('/api/v1', apiRoutes);
app.use('/', webRoutes);

// Boot Server
const PORT = process.env.PORT || 3000;
(async () => {
  await connectDB();
  await seedInitialData();
  startMailerWorker(io);
  startCronJobs(io);

  server.listen(PORT, () => {
    console.log(`[Jobber v4.0] Server aktif pada http://localhost:${PORT}`);
    console.log(`[Jobber v4.0] Single-Tenant Mode terkunci untuk: ${process.env.OWNER_EMAIL}`);
  });
})();