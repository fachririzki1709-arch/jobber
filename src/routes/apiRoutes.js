const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const router = express.Router();

const {
  OwnerAuth,
  CandidateProfile,
  DocumentAsset,
  DocumentBundlePreset,
  JobListing,
  ApplicationDraft,
  CompanyProfile,
  JobdeskLearning,
  JobPortal,
  BlacklistCompany,
  InterviewSession,
  ApplicationExpense,
  DeviceSyncSession,
  WebAutofillSession
} = require('../models');

const {
  loginRateLimiter,
  requireOwnerAuth,
  signAccessToken,
  signRefreshToken
} = require('../middlewares/authGuard');

const {
  scanCandidateDocumentsWithAI,
  parseJobPosterOrText,
  evaluateJobAndGeneratePack,
  getDefaultRegionCoords,
  mapWebFormFields,
  generateInterviewQuestions,
  evaluateInterviewAnswer,
  buildProactiveRobotSuggestions
} = require('../services/geminiService');

const {
  saveIndividualDocument,
  compilePresetBundle,
  downloadBufferFromGridFS
} = require('../services/pdfService');

const { computeAndSaveExpense } = require('../services/commuteService');
const { getDailyEmailQuotaStats, dispatchSingleDraftEmail } = require('../services/mailerQueueService');
const { sendHighMatchAlerts } = require('../services/notificationService');
const {
  runPortalAutoScan,
  getPortalScanConfig,
  updatePortalScanConfig
} = require('../services/cronService');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Endpoint Health-Check ringan untuk mencegah Render Free Tier tidur (spin-down)
router.get('/health', (req, res) => {
  return res.status(200).json({
    status: 'alive',
    app: 'Jobber',
    timestamp: new Date().toISOString()
  });
});

// ============================================================================
// 1. AUTH ENDPOINTS (FR-24: Mobile App & Smart Bookmarklet JWT Auth)
// ============================================================================
router.post('/auth/login', loginRateLimiter, async (req, res) => {
  try {
    const email = (req.body.email || '').toLowerCase().trim();
    const password = req.body.password || '';
    const deviceName = req.body.deviceName || 'Mobile App Jobber';
    const platform = req.body.platform || 'mobile_app';

    const owner = await OwnerAuth.findOne({ email });
    if (!owner) {
      return res.status(401).json({ success: false, message: 'Email pemilik tidak ditemukan.' });
    }

    if (owner.lockUntil && owner.lockUntil > new Date()) {
      return res.status(429).json({ success: false, message: 'Akun terkunci sementara (15 menit).' });
    }

    const valid = await bcrypt.compare(password, owner.passwordHash);
    if (!valid) {
      owner.failedAttempts += 1;
      if (owner.failedAttempts >= 5) owner.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
      await owner.save();
      return res.status(401).json({ success: false, message: 'Kata sandi salah.' });
    }

    owner.failedAttempts = 0;
    owner.lockUntil = null;
    owner.lastLoginAt = new Date();

    const accessToken = signAccessToken(owner.email, deviceName);
    const refreshToken = signRefreshToken(owner.email, deviceName);

    owner.refreshTokens.push({
      token: refreshToken,
      deviceName,
      platform,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    });
    await owner.save();

    return res.json({
      success: true,
      accessToken,
      refreshToken,
      owner: { email: owner.email, name: 'Fachri Rizki Fadillah' }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/auth/refresh', async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) return res.status(400).json({ success: false, message: 'Refresh token wajib dikirim.' });

    const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET || 'jobber_v4_jwt_refresh_secret_2026');
    const owner = await OwnerAuth.findOne({ email: decoded.email, 'refreshTokens.token': refreshToken });
    if (!owner) return res.status(401).json({ success: false, message: 'Refresh token dicabut atau tidak sah.' });

    const accessToken = signAccessToken(owner.email, decoded.deviceName);
    return res.json({ success: true, accessToken });
  } catch (err) {
    return res.status(401).json({ success: false, message: 'Refresh token kedaluwarsa.' });
  }
});

router.post('/auth/logout-all', requireOwnerAuth, async (req, res) => {
  await OwnerAuth.updateOne({ email: req.owner.email }, { $set: { refreshTokens: [] } });
  if (req.session) req.session.destroy(() => {});
  return res.json({ success: true, message: 'Seluruh sesi perangkat Web & Mobile telah dicabut.' });
});

// ============================================================================
// 2. QUICK CAPTURE POSTER / TEKS / URL & EVALUASI AI (FR-01, FR-07..11, FR-17)
// ============================================================================
router.post('/jobs/quick-capture', requireOwnerAuth, upload.single('posterImage'), async (req, res) => {
  try {
    const rawText = (req.body.rawText || '').trim();
    const sourceUrl = (req.body.sourceUrl || '').trim();

    if (!req.file && !rawText && !sourceUrl) {
      return res.status(400).json({
        success: false,
        message: 'Pilih gambar poster loker, tempel teks informasi lowongan, atau masukkan URL terlebih dahulu.'
      });
    }

    const io = req.app.get('io');
    const profile = await CandidateProfile.findOne({}) || {
      fullName: 'Fachri Rizki Fadillah',
      email: process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com',
      phone: process.env.MY_WA_NUMBER || '6281234567890',
      address: 'Cipanas, Kabupaten Cianjur, Jawa Barat',
      education: '',
      skills: [],
      aiScannedCategories: [],
      aiScannedSkills: [],
      aiPortfolioHighlights: [],
      experienceSummary: '',
      activeOrigin: { mode: 'saved_home', lat: -6.7335, lng: 107.0414, label: 'Cipanas, Cianjur' },
      isEcoMode: false
    };

    // Gabungkan teks CV terbaru & Portofolio terbaru sebagai konteks evaluasi AI
    const cvDoc = await DocumentAsset.findOne({ docType: 'CV' }).sort({ createdAt: -1 });
    const portfolioDoc = await DocumentAsset.findOne({ docType: { $in: ['PORTOFOLIO', 'PORTFOLIO'] } }).sort({ createdAt: -1 });
    const combinedDocsText = [
      cvDoc?.extractedText ? `[CV TERBARU]:\n${cvDoc.extractedText}` : '',
      portfolioDoc?.extractedText ? `[PORTOFOLIO TERBARU]:\n${portfolioDoc.extractedText}` : ''
    ].filter(Boolean).join('\n\n') || profile.experienceSummary;

    // 1. Ekstrak poster/teks via Gemini Vision OCR
    const parsedJob = await parseJobPosterOrText({
      imageBuffer: req.file ? req.file.buffer : null,
      mimeType: req.file ? req.file.mimetype : null,
      rawText,
      sourceUrl
    });

    const safeCompanyName = (parsedJob.companyName || 'Perusahaan Tanpa Nama').trim();
    const safeJobTitle = (parsedJob.jobTitle || 'Posisi Lowongan').trim();

    const existingBlacklist = await BlacklistCompany.findOne({
      companyName: new RegExp(`^${escapeRegex(safeCompanyName)}$`, 'i')
    });

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const existingJob = await JobListing.findOne({
      companyName: new RegExp(`^${escapeRegex(safeCompanyName)}$`, 'i'),
      jobTitle: new RegExp(`^${escapeRegex(safeJobTitle)}$`, 'i'),
      createdAt: { $gte: thirtyDaysAgo }
    });

    // 2. Evaluasi Matching Score berbasis CV & Portofolio + Kategori Kecocokan AI
    const aiPack = await evaluateJobAndGeneratePack({
      jobData: parsedJob,
      profile,
      cvText: combinedDocsText,
      isEcoMode: Boolean(profile.isEcoMode)
    });

    if (existingBlacklist) {
      aiPack.isScamBlocked = true;
      aiPack.scamScore = 100;
      aiPack.scamFlags.push(`Perusahaan ada di Blacklist: ${existingBlacklist.reason}`);
    }

    if (aiPack.isScamBlocked && !existingBlacklist) {
      await BlacklistCompany.create({
        companyName: safeCompanyName,
        contactEmailOrPhone: parsedJob.targetEmail || parsedJob.applicationUrl,
        reason: aiPack.scamFlags.join('; ') || 'Terdeteksi indikasi penipuan rekrutmen',
        scamScore: aiPack.scamScore
      });
    }

    const destCoords = getDefaultRegionCoords(parsedJob.region);

    const job = await JobListing.create({
      ...parsedJob,
      companyName: safeCompanyName,
      jobTitle: safeJobTitle,
      destinationCoordinates: destCoords,
      matchScore: aiPack.matchScore,
      matchedCategory: aiPack.matchedCategory,
      portfolioMatchNote: aiPack.portfolioMatchNote,
      matchReason: aiPack.matchReason,
      matchedSkills: aiPack.matchedSkills,
      missingSkills: aiPack.missingSkills,
      scamScore: aiPack.scamScore,
      scamFlags: aiPack.scamFlags,
      isScamBlocked: aiPack.isScamBlocked,
      recommendedPresetName: aiPack.recommendedPresetName
    });

    const preset = await DocumentBundlePreset.findOne({
      presetName: new RegExp(escapeRegex(aiPack.recommendedPresetName || ''), 'i')
    }) || await DocumentBundlePreset.findOne({});

    const initialStatus = (!aiPack.isScamBlocked && aiPack.matchScore > 75) ? 'Draf' : 'Baru';

    const draft = await ApplicationDraft.create({
      jobId: job._id,
      presetId: preset ? preset._id : null,
      emailSubject: aiPack.emailSubject,
      coverLetterBody: aiPack.coverLetterBody,
      formCheatSheet: aiPack.formCheatSheet,
      status: initialStatus
    });

    await CompanyProfile.findOneAndUpdate(
      { companyName: job.companyName },
      { companyName: job.companyName, summary: aiPack.companySummary },
      { upsert: true }
    );

    const learning = await JobdeskLearning.create({
      draftId: draft._id,
      companySummary: aiPack.companySummary,
      fiveKeyJobdesks: aiPack.fiveKeyJobdesks,
      technicalGlossary: aiPack.technicalGlossary,
      isUnderstood: false
    });

    const expense = await computeAndSaveExpense({
      draftId: draft._id,
      activeOrigin: profile.activeOrigin,
      destinationCoords: destCoords,
      destinationLabel: `${job.companyName} (${job.region})`
    });

    if (!job.isScamBlocked && job.matchScore > 85) {
      await sendHighMatchAlerts({ job, draftId: draft._id, distanceKm: expense.distanceKm });
    }

    if (io) {
      io.to('owner_room').emit('sync:new_job_draft', {
        draftId: String(draft._id),
        companyName: job.companyName,
        jobTitle: job.jobTitle,
        region: job.region,
        matchedCategory: job.matchedCategory,
        matchScore: job.matchScore,
        isScamBlocked: job.isScamBlocked
      });
    }

    return res.json({
      success: true,
      duplicateWarning: Boolean(existingJob),
      job,
      draft,
      learning,
      expense
    });
  } catch (err) {
    console.error('[Quick Capture Error]:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ============================================================================
// 3. LEARNING GATE, KIRIM EMAIL LANGSUNG / ANTREAN, FORM SUBMIT (FR-05, 06, 10, 16)
// ============================================================================
router.post('/drafts/:id/learning-ack', requireOwnerAuth, async (req, res) => {
  try {
    const isUnderstood = Boolean(req.body.isUnderstood);
    const learning = await JobdeskLearning.findOneAndUpdate(
      { draftId: req.params.id },
      { isUnderstood, understoodAt: isUnderstood ? new Date() : null },
      { new: true }
    );

    const io = req.app.get('io');
    if (io) {
      io.to('owner_room').emit('sync:learning_updated', {
        draftId: req.params.id,
        isUnderstood
      });
    }

    return res.json({ success: true, learning });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/drafts/:id/send-email', requireOwnerAuth, async (req, res) => {
  try {
    const draft = await ApplicationDraft.findById(req.params.id).populate('jobId');
    if (!draft || !draft.jobId) return res.status(404).json({ success: false, message: 'Draf tidak ditemukan.' });

    const job = draft.jobId;
    if (job.isScamBlocked) {
      return res.status(403).json({ success: false, message: 'DIBLOKIR ANTI-SCAM: Lowongan mengandung indikasi penipuan.' });
    }

    const forceOverride = Boolean(req.body.forceOverride);
    if (job.matchScore <= 75 && !forceOverride) {
      return res.status(400).json({
        success: false,
        message: `Skor kecocokan (${job.matchScore}%) di bawah ambang batas minimal > 75%. Centang opsi Override untuk tetap mengirim.`
      });
    }

    const learning = await JobdeskLearning.findOne({ draftId: draft._id });
    if (!learning || !learning.isUnderstood) {
      return res.status(400).json({ success: false, message: 'Wajib mencentang "Saya Paham" pada 5 Jobdesk Learning Gate terlebih dahulu (FR-10).' });
    }

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const sameCompanyJobs = await JobListing.find({
      companyName: new RegExp(`^${escapeRegex(job.companyName.trim())}$`, 'i')
    }).select('_id');
    const sameCompanyJobIds = sameCompanyJobs.map(j => j._id);

    const duplicateSent = await ApplicationDraft.findOne({
      _id: { $ne: draft._id },
      jobId: { $in: sameCompanyJobIds },
      status: { $in: ['Queued_Email', 'Terkirim', 'Applied via Form', 'Applied via Company Web', 'Interview', 'Diterima'] },
      updatedAt: { $gte: thirtyDaysAgo }
    });

    if (duplicateSent && !forceOverride) {
      return res.status(409).json({
        success: false,
        message: `Proteksi Anti-Duplikasi: Anda sudah melamar ke ${job.companyName} dalam 30 hari terakhir.`
      });
    }

    if (req.body.targetEmail !== undefined) {
      job.targetEmail = String(req.body.targetEmail).trim();
      await job.save();
    }
    if (!job.targetEmail || !job.targetEmail.includes('@')) {
      return res.status(400).json({ success: false, message: 'Alamat email HRD tujuan masih kosong atau tidak valid. Isi email HRD terlebih dahulu.' });
    }

    if (req.body.emailSubject) draft.emailSubject = req.body.emailSubject;
    if (req.body.coverLetterBody) draft.coverLetterBody = req.body.coverLetterBody;

    const skipAttachment = req.body.presetId === 'NONE';
    if (!skipAttachment && req.body.presetId) {
      draft.presetId = req.body.presetId;
    }
    await draft.save();

    const io = req.app.get('io');
    const sendNow = req.body.sendNow !== false;

    if (sendNow) {
      const dispatchResult = await dispatchSingleDraftEmail(draft._id, { skipAttachment });
      if (io) {
        io.to('owner_room').emit('sync:draft_updated', {
          draftId: String(draft._id),
          status: 'Terkirim'
        });
      }

      const quota = await getDailyEmailQuotaStats();
      return res.json({
        success: true,
        message: `Email lamaran berhasil terkirim ke ${dispatchResult.recipientEmail} (${dispatchResult.attachmentCount} lampiran PDF).`,
        draft: dispatchResult.draft,
        quota
      });
    }

    draft.status = 'Queued_Email';
    draft.queuedForSendAt = new Date();
    await draft.save();

    if (io) {
      io.to('owner_room').emit('sync:draft_updated', {
        draftId: String(draft._id),
        status: 'Queued_Email'
      });
    }

    const quota = await getDailyEmailQuotaStats();
    return res.json({
      success: true,
      message: 'Lamaran masuk antrean Anti-Banned Mailer (jeda acak 2-5 menit, maks 20/hari).',
      draft,
      quota
    });
  } catch (err) {
    console.error('[Send Email Error]:', err.message);
    return res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/drafts/:id/mark-email-sent', requireOwnerAuth, async (req, res) => {
  try {
    const now = new Date();
    const followUpDueAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const updates = {
      status: 'Terkirim',
      sentAt: now,
      followUpDueAt
    };
    if (req.body.emailSubject) updates.emailSubject = req.body.emailSubject;
    if (req.body.coverLetterBody) updates.coverLetterBody = req.body.coverLetterBody;

    const draft = await ApplicationDraft.findByIdAndUpdate(req.params.id, updates, { new: true });
    const io = req.app.get('io');
    if (io && draft) {
      io.to('owner_room').emit('sync:draft_updated', { draftId: String(draft._id), status: 'Terkirim' });
    }
    return res.json({ success: true, draft });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/drafts/:id/mark-submitted', requireOwnerAuth, async (req, res) => {
  try {
    const channel = req.body.channel === 'COMPANY_WEB' ? 'Applied via Company Web' : 'Applied via Form';
    const now = new Date();
    const followUpDueAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const draft = await ApplicationDraft.findByIdAndUpdate(
      req.params.id,
      { status: channel, sentAt: now, followUpDueAt },
      { new: true }
    );

    const io = req.app.get('io');
    if (io && draft) {
      io.to('owner_room').emit('sync:draft_updated', {
        draftId: String(draft._id),
        status: channel
      });
    }

    return res.json({ success: true, draft });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.patch('/drafts/:id', requireOwnerAuth, async (req, res) => {
  try {
    const updates = {};
    if (req.body.status) updates.status = req.body.status;
    if (req.body.interviewSchedule) updates.interviewSchedule = req.body.interviewSchedule;
    if (typeof req.body.isFollowUpReminded === 'boolean') updates.isFollowUpReminded = req.body.isFollowUpReminded;

    const draft = await ApplicationDraft.findByIdAndUpdate(req.params.id, updates, { new: true });

    if (req.body.rejectionReason !== undefined || req.body.evaluationNotes !== undefined) {
      await ApplicationExpense.findOneAndUpdate(
        { draftId: req.params.id },
        {
          ...(req.body.rejectionReason !== undefined ? { rejectionReason: req.body.rejectionReason } : {}),
          ...(req.body.evaluationNotes !== undefined ? { evaluationNotes: req.body.evaluationNotes } : {})
        },
        { upsert: true }
      );
    }

    const io = req.app.get('io');
    if (io && draft) {
      io.to('owner_room').emit('sync:draft_updated', { draftId: String(draft._id), status: draft.status });
    }

    return res.json({ success: true, draft });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ============================================================================
// 4. DOKUMEN TERPUSAT, AI SCAN CV/PORTOFOLIO, PRESET & UNDUH PDF (FR-02 & FR-03)
// ============================================================================
router.post('/documents/upload', requireOwnerAuth, upload.single('pdfFile'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'File PDF wajib dipilih.' });

    const docType = String(req.body.docType || 'CV').toUpperCase().trim();
    const asset = await saveIndividualDocument({
      buffer: req.file.buffer,
      originalFilename: req.file.originalname,
      docType,
      title: req.body.title || req.file.originalname
    });

    // Kompilasi ulang preset perusahaan
    const presets = await DocumentBundlePreset.find({});
    for (const p of presets) {
      try {
        await compilePresetBundle(p._id);
      } catch (e) {}
    }

    // FITUR BARU: Otomatis jalankan AI Scanner untuk mengekstrak kategori kecocokan dari CV & Portofolio
    let aiScan = null;
    if (['CV', 'PORTOFOLIO', 'PORTFOLIO', 'SERTIFIKAT', 'PAKLARING'].includes(docType)) {
      try {
        aiScan = await scanCandidateDocumentsWithAI({ reevaluateDrafts: false });
        const io = req.app.get('io');
        if (io) {
          io.to('owner_room').emit('sync:profile_categories_updated', aiScan);
        }
      } catch (scanErr) {
        console.warn('[Auto AI Doc Scan]:', scanErr.message);
      }
    }

    return res.json({
      success: true,
      asset,
      aiScan,
      message: aiScan
        ? `Dokumen berhasil diunggah & dipindai AI! Ditemukan ${aiScan.categories.length} kategori kecocokan.`
        : 'Dokumen berhasil diunggah & diekstrak!'
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// FITUR BARU: Scan ulang manual CV & Portofolio dengan AI untuk memperbarui kategori kecocokan
router.post('/profile/scan-documents', requireOwnerAuth, async (req, res) => {
  try {
    const reevaluateDrafts = req.body?.reevaluateDrafts !== false;
    const scanResult = await scanCandidateDocumentsWithAI({ reevaluateDrafts });

    const io = req.app.get('io');
    if (io) {
      io.to('owner_room').emit('sync:profile_categories_updated', scanResult);
    }

    return res.json({
      success: true,
      message: `AI berhasil memindai CV & Portofolio: ${scanResult.categories.length} kategori kecocokan ditemukan.`,
      scanResult
    });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
});

// FITUR BARU: Ambil daftar kategori kecocokan hasil scan CV & Portofolio
router.get('/profile/matching-categories', requireOwnerAuth, async (req, res) => {
  try {
    const profile = await CandidateProfile.findOne({});
    return res.json({
      success: true,
      categories: profile?.aiScannedCategories || [],
      skills: profile?.aiScannedSkills || profile?.skills || [],
      targetRoles: profile?.aiScannedRoles || [],
      portfolioHighlights: profile?.aiPortfolioHighlights || [],
      summaryNote: profile?.scannedDocsSummary || '',
      lastDocumentScanAt: profile?.lastDocumentScanAt || null
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/presets', requireOwnerAuth, async (req, res) => {
  try {
    const { presetName, targetCompanyKeyword, description, mergeOrder } = req.body;
    const orderList = Array.isArray(mergeOrder) ? mergeOrder : ['CV', 'KTP', 'IJAZAH', 'PAKLARING'];
    const preset = await DocumentBundlePreset.create({
      presetName,
      targetCompanyKeyword: targetCompanyKeyword || presetName.toLowerCase(),
      description: description || orderList.join(' -> '),
      mergeOrder: orderList
    });

    try {
      await compilePresetBundle(preset._id);
    } catch (e) {}

    return res.json({ success: true, preset });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/presets/:id/compile', requireOwnerAuth, async (req, res) => {
  try {
    const preset = await compilePresetBundle(req.params.id);
    return res.json({ success: true, preset });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/presets/:id/download', requireOwnerAuth, async (req, res) => {
  try {
    let preset = await DocumentBundlePreset.findById(req.params.id);
    if (!preset) return res.status(404).send('Preset tidak ditemukan.');

    if (!preset.mergedGridFsFileId) {
      preset = await compilePresetBundle(preset._id);
    }

    const buffer = await downloadBufferFromGridFS(preset.mergedGridFsFileId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${preset.mergedFilename}"`);
    return res.send(buffer);
  } catch (err) {
    return res.status(400).send(err.message);
  }
});

// ============================================================================
// 5. SMART COMPANY WEB AUTOFILL API (FR-22)
// ============================================================================
router.post('/autofill/map', requireOwnerAuth, async (req, res) => {
  try {
    const { domain, fields } = req.body;
    const profile = await CandidateProfile.findOne({}) || {
      fullName: 'Fachri Rizki Fadillah',
      email: process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com',
      phone: process.env.MY_WA_NUMBER || '6281234567890',
      address: 'Cipanas, Kabupaten Cianjur, Jawa Barat',
      education: '',
      experienceSummary: '',
      standardEssays: {}
    };
    const cvDoc = await DocumentAsset.findOne({ docType: 'CV' }).sort({ createdAt: -1 });
    const portfolioDoc = await DocumentAsset.findOne({ docType: { $in: ['PORTOFOLIO', 'PORTFOLIO'] } }).sort({ createdAt: -1 });
    const cvText = [cvDoc?.extractedText, portfolioDoc?.extractedText].filter(Boolean).join('\n\n') || profile.experienceSummary;

    const cleanDomain = (domain || 'unknown.co.id').toLowerCase().replace(/^www\./, '');
    const mappings = await mapWebFormFields({ fields: fields || [], profile, cvText });

    await WebAutofillSession.findOneAndUpdate(
      { domain: cleanDomain },
      {
        domain: cleanDomain,
        fieldMappings: mappings.map(m => ({
          fieldKey: m.fieldKey,
          labelHint: m.labelHint,
          selector: m.selector,
          defaultValue: m.value
        })),
        $inc: { hitCount: 1 }
      },
      { upsert: true }
    );

    const allPresets = await DocumentBundlePreset.find({});
    const matchedPreset = allPresets.find(p =>
      p.targetCompanyKeyword && cleanDomain.includes(p.targetCompanyKeyword.toLowerCase())
    ) || allPresets[0];

    return res.json({
      success: true,
      mappings,
      recommendedPreset: matchedPreset
        ? {
            id: matchedPreset._id,
            name: matchedPreset.presetName,
            downloadUrl: `/api/v1/presets/${matchedPreset._id}/download`,
            filename: matchedPreset.mergedFilename || `Berkas_${matchedPreset.presetName}_Fachri.pdf`
          }
        : null
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ============================================================================
// 6. LOKASI DINAMIS (FR-19), MODE HEMAT (FR-20), PORTAL (FR-14) & INTERVIEW (FR-18)
// ============================================================================
router.post('/profile/origin', requireOwnerAuth, async (req, res) => {
  try {
    const { mode, lat, lng, label, saveAsHome } = req.body;
    let profile = await CandidateProfile.findOne({});
    if (!profile) {
      profile = new CandidateProfile({
        fullName: 'Fachri Rizki Fadillah',
        email: process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com'
      });
    }

    const nextOrigin = {
      mode: mode || 'live_gps',
      lat: Number(lat),
      lng: Number(lng),
      label: label || (mode === 'live_gps' ? 'GPS Real-Time Saat Ini' : 'Pin Lokasi Kustom'),
      updatedAt: new Date()
    };

    profile.activeOrigin = nextOrigin;
    if (saveAsHome) {
      profile.homeCoordinates = { lat: nextOrigin.lat, lng: nextOrigin.lng, label: nextOrigin.label };
    }
    await profile.save();

    const activeDrafts = await ApplicationDraft.find({}).populate('jobId');
    for (const d of activeDrafts) {
      if (d.jobId && d.jobId.destinationCoordinates?.lat) {
        await computeAndSaveExpense({
          draftId: d._id,
          activeOrigin: nextOrigin,
          destinationCoords: d.jobId.destinationCoordinates,
          destinationLabel: `${d.jobId.companyName} (${d.jobId.region})`
        });
      }
    }

    const io = req.app.get('io');
    if (io) {
      io.to('owner_room').emit('sync:location_updated', nextOrigin);
    }

    return res.json({ success: true, activeOrigin: nextOrigin });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/profile/eco-mode', requireOwnerAuth, async (req, res) => {
  try {
    const isEcoMode = Boolean(req.body.isEcoMode);
    await CandidateProfile.findOneAndUpdate(
      {},
      { $set: { isEcoMode } },
      { upsert: true }
    );

    const io = req.app.get('io');
    if (io) {
      io.to('owner_room').emit('sync:eco_mode_updated', { isEcoMode });
    }

    return res.json({ success: true, isEcoMode });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/portals', requireOwnerAuth, async (req, res) => {
  try {
    let url = String(req.body.url || '').trim();
    if (url && !/^https?:\/\//i.test(url)) {
      url = `https://${url}`;
    }
    const isPaid = req.body.isPaid === true || req.body.isPaid === 'true' || req.body.isPaid === 'on';

    const portal = await JobPortal.create({
      name: req.body.name,
      url,
      regionTag: req.body.regionTag || 'Semua',
      isPaid,
      isBuiltIn: false
    });
    return res.json({ success: true, portal });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/portals/scan-config', requireOwnerAuth, async (req, res) => {
  try {
    const config = await getPortalScanConfig();
    return res.json({ success: true, config });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/portals/scan-config', requireOwnerAuth, async (req, res) => {
  try {
    const { enabled, scheduleTimes } = req.body;
    const config = await updatePortalScanConfig({ enabled, scheduleTimes });
    return res.json({
      success: true,
      message: 'Jadwal Auto-Scanning Portal Loker berhasil diperbarui.',
      config
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/portals/sync', requireOwnerAuth, async (req, res) => {
  try {
    const portalId = req.body.portalId || null;
    const scanResult = await runPortalAutoScan({ portalId, trigger: 'manual' });
    const statusCode = scanResult.success ? 200 : 409;
    return res.status(statusCode).json(scanResult);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/portals/:id', requireOwnerAuth, async (req, res) => {
  try {
    await JobPortal.findByIdAndDelete(req.params.id);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/interview/start', requireOwnerAuth, async (req, res) => {
  try {
    const { draftId, companyName, jobTitle } = req.body;
    const rawQuestions = await generateInterviewQuestions({
      companyName: companyName || 'Perusahaan Target',
      jobTitle: jobTitle || 'Posisi Dilamar'
    });

    const session = await InterviewSession.create({
      draftId: draftId || null,
      companyName: companyName || 'Perusahaan Target',
      jobTitle: jobTitle || 'Posisi Dilamar',
      questions: rawQuestions.map((q, idx) => ({
        questionNumber: idx + 1,
        questionText: q,
        userAnswer: '',
        score: 0,
        aiFeedback: ''
      }))
    });

    return res.json({ success: true, session });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/interview/:sessionId/answer', requireOwnerAuth, async (req, res) => {
  try {
    const { questionIndex, userAnswer } = req.body;
    const session = await InterviewSession.findById(req.params.sessionId);
    if (!session) return res.status(404).json({ success: false, message: 'Sesi interview tidak ditemukan.' });

    const q = session.questions[questionIndex];
    if (!q) return res.status(400).json({ success: false, message: 'Nomor pertanyaan tidak valid.' });

    const evalResult = await evaluateInterviewAnswer({
      companyName: session.companyName,
      jobTitle: session.jobTitle,
      questionText: q.questionText,
      userAnswer
    });

    q.userAnswer = userAnswer;
    q.score = evalResult.score;
    q.aiFeedback = evalResult.aiFeedback;

    const answered = session.questions.filter(item => item.score > 0);
    session.overallScore = answered.length > 0
      ? Math.round(answered.reduce((acc, item) => acc + item.score, 0) / answered.length)
      : 0;

    await session.save();
    return res.json({ success: true, session });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/sync/state', requireOwnerAuth, async (req, res) => {
  try {
    const profile = await CandidateProfile.findOne({});
    const drafts = await ApplicationDraft.find({}).populate('jobId').populate('presetId').sort({ updatedAt: -1 });
    const expenses = await ApplicationExpense.find({});
    const learnings = await JobdeskLearning.find({});
    const presets = await DocumentBundlePreset.find({});
    const portals = await JobPortal.find({});
    const robotSuggestions = buildProactiveRobotSuggestions({ drafts, expenses });
    const quota = await getDailyEmailQuotaStats();

    return res.json({
      success: true,
      syncedAt: new Date(),
      profile,
      drafts,
      expenses,
      learnings,
      presets,
      portals,
      robotSuggestions,
      quota
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(400).json({
      success: false,
      message: err.code === 'LIMIT_FILE_SIZE'
        ? 'Ukuran gambar poster atau PDF melebihi batas maksimal 15 MB.'
        : `Gagal mengunggah file: ${err.message}`
    });
  }
  if (err) {
    return res.status(500).json({ success: false, message: err.message || 'Terjadi kesalahan pada server API.' });
  }
  return next();
});

module.exports = router;
