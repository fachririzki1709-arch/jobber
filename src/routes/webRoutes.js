const express = require('express');
const bcrypt = require('bcryptjs');
const router = express.Router();

const {
  OwnerAuth,
  CandidateProfile,
  DocumentAsset,
  DocumentBundlePreset,
  ApplicationDraft,
  JobdeskLearning,
  JobPortal,
  BlacklistCompany,
  ApplicationExpense,
  InterviewSession
} = require('../models');
const { loginRateLimiter, requireOwnerAuth } = require('../middlewares/authGuard');
const { getDailyEmailQuotaStats } = require('../services/mailerQueueService');
const { buildProactiveRobotSuggestions } = require('../services/geminiService');

function wantsJsonResponse(req) {
  const accept = req.headers.accept || '';
  return req.xhr || req.is('application/json') || (accept.includes('application/json') && !accept.includes('text/html'));
}

// GET /login — Halaman Glassmorphism Login (FR-24)
router.get('/login', (req, res) => {
  if (req.session && req.session.ownerAuthenticated) {
    return res.redirect('/dashboard');
  }
  const defaultEmail = process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com';
  return res.render('login', {
    ownerEmailHint: defaultEmail,
    email: req.query.email || defaultEmail,
    error: req.query.error || null
  });
});

// POST /login — Verifikasi Kredensial Pemilik + Brute-Force Lockout (FR-24)
router.post('/login', loginRateLimiter, async (req, res) => {
  const defaultEmail = process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com';
  const email = (req.body.email || req.body.username || '').toLowerCase().trim();
  const password = req.body.password || '';
  const rememberMe =
    req.body.rememberMe === true ||
    req.body.rememberMe === 'true' ||
    req.body.rememberMe === 'on' ||
    req.body.remember === true ||
    req.body.remember === 'true' ||
    req.body.remember === 'on';

  const sendError = (statusCode, message) => {
    if (wantsJsonResponse(req)) {
      return res.status(statusCode).json({ success: false, message });
    }
    return res.status(statusCode).render('login', {
      ownerEmailHint: defaultEmail,
      email: email || defaultEmail,
      error: message
    });
  };

  try {
    const owner = await OwnerAuth.findOne({ email });
    if (!owner) {
      return sendError(401, 'Akses ditolak. Email tidak terdaftar sebagai pemilik sah.');
    }

    if (owner.lockUntil && owner.lockUntil > new Date()) {
      const remainingMin = Math.ceil((owner.lockUntil - new Date()) / 60000);
      return sendError(429, `Akun terkunci sementara karena 5x gagal login. Coba lagi dalam ${remainingMin} menit.`);
    }

    const isMatch = await bcrypt.compare(password, owner.passwordHash);
    if (!isMatch) {
      owner.failedAttempts += 1;
      if (owner.failedAttempts >= 5) {
        owner.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
      }
      await owner.save();

      const sisa = Math.max(0, 5 - owner.failedAttempts);
      const errMsg = sisa > 0
        ? `Kata sandi salah. Sisa percobaan: ${sisa}x.`
        : 'Batas 5x percobaan terlampaui. Akun dikunci selama 15 menit.';
      return sendError(401, errMsg);
    }

    owner.failedAttempts = 0;
    owner.lockUntil = null;
    owner.lastLoginAt = new Date();
    await owner.save();

    req.session.ownerAuthenticated = true;
    req.session.ownerEmail = owner.email;
    if (rememberMe) {
      req.session.cookie.maxAge = 30 * 24 * 60 * 60 * 1000;
    }

    return req.session.save(() => {
      if (wantsJsonResponse(req)) {
        return res.json({
          success: true,
          message: 'Autentikasi berhasil. Membuka workspace Jobber...',
          redirectTo: '/dashboard'
        });
      }
      return res.redirect('/dashboard');
    });
  } catch (err) {
    return sendError(500, err.message || 'Terjadi kesalahan saat memverifikasi akun.');
  }
});

// POST /logout — Keluar dari sesi aktif
router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('jobber.sid', { path: '/' });
    if (wantsJsonResponse(req)) {
      return res.json({ success: true, redirectTo: '/login' });
    }
    return res.redirect('/login');
  });
});

// Root redirect
router.get('/', requireOwnerAuth, (req, res) => res.redirect('/dashboard'));

// GET /dashboard — Ruang Kerja Utama Adaptif (Desktop Bento, Web Mobile & PWA)
router.get(['/dashboard', '/jobs', '/documents', '/interview', '/history', '/portals'], requireOwnerAuth, async (req, res) => {
  try {
    const cleanOrigin = (process.env.OWNER_ORIGIN || 'Cipanas, Cianjur').replace(/^["']|["']$/g, '');
    const profileDoc = await CandidateProfile.findOne({});
    const profile = profileDoc || {
      fullName: 'Fachri Rizki Fadillah',
      email: process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com',
      phone: process.env.MY_WA_NUMBER || '6281234567890',
      address: cleanOrigin,
      activeOrigin: { mode: 'saved_home', lat: -6.7335, lng: 107.0414, label: cleanOrigin },
      isEcoMode: false
    };

    const drafts = await ApplicationDraft.find({})
      .populate('jobId')
      .populate('presetId')
      .sort({ updatedAt: -1 });
    const expenses = await ApplicationExpense.find({});
    const learnings = await JobdeskLearning.find({});
    const documents = await DocumentAsset.find({}).sort({ createdAt: -1 });
    const presets = await DocumentBundlePreset.find({});
    const portals = await JobPortal.find({}).sort({ isBuiltIn: -1, createdAt: -1 });
    const blacklist = await BlacklistCompany.find({}).sort({ createdAt: -1 });
    const interviews = await InterviewSession.find({}).sort({ createdAt: -1 });

    const quota = await getDailyEmailQuotaStats();
    const robotSuggestions = buildProactiveRobotSuggestions({ drafts, expenses });

    // Hitung metrik asli tanpa angka palsu
    const totalApplications = drafts.filter(d =>
      ['Queued_Email', 'Terkirim', 'Applied via Form', 'Applied via Company Web', 'Interview', 'Diterima', 'Ditolak'].includes(d.status)
    ).length;
    const screeningPassed = drafts.filter(d => ['Interview', 'Diterima'].includes(d.status)).length;
    const interviewOrFollowUpCount = drafts.filter(d => d.status === 'Interview' || d.isFollowUpReminded).length;
    const validScores = drafts.map(d => d.jobId?.matchScore || 0).filter(s => s > 0);
    const avgMatchRate = validScores.length > 0
      ? Math.round(validScores.reduce((a, b) => a + b, 0) / validScores.length)
      : 0;

    const activeTab = req.path.replace('/', '') || 'dashboard';
    const rawBaseUrl = process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;

    return res.render('dashboard', {
      activeTab,
      profile,
      drafts,
      expenses,
      learnings,
      documents,
      presets,
      portals,
      blacklist,
      interviews,
      quota,
      robotSuggestions,
      metrics: {
        totalApplications,
        screeningPassed,
        interviewOrFollowUpCount,
        avgMatchRate
      },
      appBaseUrl: rawBaseUrl.replace(/\/+$/, '')
    });
  } catch (err) {
    console.error('[Dashboard Render Error]:', err);
    return res.status(500).send(`Terjadi kesalahan memuat dashboard: ${err.message}`);
  }
});

module.exports = router;
