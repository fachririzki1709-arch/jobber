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
const { getDailyEmailQuotaStats } = require('../services/mailerQueueService');
const { sendHighMatchAlerts } = require('../services/notificationService');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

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

// Logout semua perangkat (FR-24)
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
      education: 'SMKN 1 Cianjur - Teknik Komputer dan Jaringan',
      skills: ['Manajemen Inventori', 'FEFO & FIFO', 'SAP & TMS', 'Warehouse Inbound/Outbound', 'Quality Control'],
      experienceSummary: 'Admin Transport Logistic & Route Planner; Quality Control & Inbound/Outbound Coordinator',
      activeOrigin: { mode: 'saved_home', lat: -6.7335, lng: 107.0414, label: 'Cipanas, Cianjur' },
      isEcoMode: false
    };

    const cvDoc = await DocumentAsset.findOne({ docType: 'CV' }).sort({ createdAt: -1 });
    const cvText = cvDoc ? cvDoc.extractedText : profile.experienceSummary;

    // 1. Ekstrak poster/teks via Gemini Flash Vision OCR
    const parsedJob = await parseJobPosterOrText({
      imageBuffer: req.file ? req.file.buffer : null,
      mimeType: req.file ? req.file.mimetype : null,
      rawText,
      sourceUrl
    });

    const safeCompanyName = parsedJob.companyName || 'Perusahaan Tanpa Nama';
    const safeJobTitle = parsedJob.jobTitle || 'Staff Gudang / Logistik';

    // Cek apakah perusahaan masuk daftar Blacklist (FR-11)
    const existingBlacklist = await BlacklistCompany.findOne({
      companyName: new RegExp(`^${safeCompanyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')
    });

    // Cek anti-duplikasi 30 hari terakhir (FR-06)
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const existingJob = await JobListing.findOne({
      companyName: new RegExp(`^${safeCompanyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      jobTitle: new RegExp(`^${safeJobTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      createdAt: { $gte: thirtyDaysAgo }
    });

    // 2. Evaluasi Matching Score, Anti-Scam, Surat Lamaran & 5 Jobdesk Learning Gate
    const aiPack = await evaluateJobAndGeneratePack({
      jobData: parsedJob,
      profile,
      cvText,
      isEcoMode: Boolean(profile.isEcoMode)
    });

    if (existingBlacklist) {
      aiPack.isScamBlocked = true;
      aiPack.scamScore = 100;
      aiPack.scamFlags.push(`Perusahaan ada di Blacklist: ${existingBlacklist.reason}`);
    }

    // Jika terdeteksi scam baru, simpan otomatis ke BlacklistCompany (FR-11)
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
      matchReason: aiPack.matchReason,
      matchedSkills: aiPack.matchedSkills,
      missingSkills: aiPack.missingSkills,
      scamScore: aiPack.scamScore,
      scamFlags: aiPack.scamFlags,
      isScamBlocked: aiPack.isScamBlocked,
      recommendedPresetName: aiPack.recommendedPresetName
    });

    // Cari preset dokumen perusahaan yang paling cocok (FR-03)
    const preset = await DocumentBundlePreset.findOne({
      presetName: new RegExp(aiPack.recommendedPresetName, 'i')
    }) || await DocumentBundlePreset.findOne({});

    // Status otomatis 'Draf' jika skor > 75 & aman; 'Baru' jika skor <= 75 (FR-07)
    const initialStatus = (!aiPack.isScamBlocked && aiPack.matchScore > 75) ? 'Draf' : 'Baru';

    const draft = await ApplicationDraft.create({
      jobId: job._id,
      presetId: preset ? preset._id : null,
      emailSubject: aiPack.emailSubject,
      coverLetterBody: aiPack.coverLetterBody,
      formCheatSheet: aiPack.formCheatSheet,
      status: initialStatus
    });

    // Simpan CompanyProfile & JobdeskLearning (FR-10)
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

    // Hitung jarak & ongkos dinamis dari activeOrigin (FR-19)
    const expense = await computeAndSaveExpense({
      draftId: draft._id,
      activeOrigin: profile.activeOrigin,
      destinationCoords: destCoords,
      destinationLabel: `${job.companyName} (${job.region})`
    });

    // Kirim WA Fonnte + Mobile Push Notif jika Match Score > 85 (FR-17)
    if (!job.isScamBlocked && job.matchScore > 85) {
      await sendHighMatchAlerts({ job, draftId: draft._id, distanceKm: expense.distanceKm });
    }

    // Broadcast real-time ke Web & Mobile via Socket.io (FR-21)
    if (io) {
      io.to('owner_room').emit('sync:new_job_draft', {
        draftId: String(draft._id),
        companyName: job.companyName,
        jobTitle: job.jobTitle,
        region: job.region,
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
// 3. LEARNING GATE, KIRIM EMAIL ANTREAN, FORM SUBMIT & SIMPAN (FR-05, 06, 10, 16)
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

    // Cek anti-dobel lamar 30 hari terakhir (FR-06)
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const duplicateSent = await ApplicationDraft.findOne({
      _id: { $ne: draft._id },
      status: { $in: ['Queued_Email', 'Terkirim', 'Applied via Form', 'Applied via Company Web', 'Interview'] },
      updatedAt: { $gte: thirtyDaysAgo }
    }).populate('jobId');

    if (duplicateSent && duplicateSent.jobId && duplicateSent.jobId.companyName.toLowerCase() === job.companyName.toLowerCase()) {
      return res.status(409).json({
        success: false,
        message: `Proteksi Anti-Duplikasi: Anda sudah melamar ke ${job.companyName} dalam 30 hari terakhir.`
      });
    }

    if (req.body.targetEmail !== undefined) {
      job.targetEmail = req.body.targetEmail.trim();
      await job.save();
    }
    if (!job.targetEmail) {
      return res.status(400).json({ success: false, message: 'Alamat email HRD tujuan masih kosong. Isi email HRD terlebih dahulu.' });
    }

    if (req.body.emailSubject) draft.emailSubject = req.body.emailSubject;
    if (req.body.coverLetterBody) draft.coverLetterBody = req.body.coverLetterBody;
    if (req.body.presetId) draft.presetId = req.body.presetId;

    draft.status = 'Queued_Email';
    draft.queuedForSendAt = new Date();
    await draft.save();

    const io = req.app.get('io');
    if (io) {
      io.to('owner_room').emit('sync:draft_updated', {
        draftId: String(draft._id),
        status: 'Queued_Email'
      });
    }

    return res.json({
      success: true,
      message: 'Lamaran masuk antrean Anti-Banned Mailer (jeda acak 2-5 menit, maks 20/hari).',
      draft,
      quota: getDailyEmailQuotaStats()
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Tandai sudah dikirim manual lewat aplikasi Gmail HP / perangkat lain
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


// FR-16 & FR-22: Tandai Sudah Submit Form atau Website Perusahaan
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
    if (io) {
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

// Update status umum, jadwal interview (FR-12), atau catatan penolakan (FR-20)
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
    if (io) {
      io.to('owner_room').emit('sync:draft_updated', { draftId: String(draft._id), status: draft.status });
    }

    return res.json({ success: true, draft });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// ============================================================================
// 4. DOKUMEN TERPUSAT, PRESET PERUSAHAAN & UNDUH PDF GRIDFS (FR-02 & FR-03)
// ============================================================================
router.post('/documents/upload', requireOwnerAuth, upload.single('pdfFile'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'File PDF wajib dipilih.' });

    const asset = await saveIndividualDocument({
      buffer: req.file.buffer,
      originalFilename: req.file.originalname,
      docType: req.body.docType || 'CV',
      title: req.body.title || req.file.originalname
    });

    // Otomatis kompilasi ulang seluruh preset perusahaan agar tetap sinkron (FR-03)
    const presets = await DocumentBundlePreset.find({});
    for (const p of presets) {
      try {
        await compilePresetBundle(p._id);
      } catch (e) {
        // Lewati jika dokumen belum lengkap
      }
    }

    return res.json({ success: true, asset });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/presets', requireOwnerAuth, async (req, res) => {
  try {
    const { presetName, targetCompanyKeyword, description, mergeOrder } = req.body;
    const preset = await DocumentBundlePreset.create({
      presetName,
      targetCompanyKeyword: targetCompanyKeyword || presetName.toLowerCase(),
      description: description || mergeOrder.join(' -> '),
      mergeOrder: Array.isArray(mergeOrder) ? mergeOrder : ['CV', 'KTP', 'IJAZAH', 'PAKLARING']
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
      education: 'SMKN 1 Cianjur - Teknik Komputer dan Jaringan',
      experienceSummary: 'Admin Transport Logistic & Route Planner; Quality Control & Inbound/Outbound Coordinator',
      standardEssays: {}
    };
    const cvDoc = await DocumentAsset.findOne({ docType: 'CV' }).sort({ createdAt: -1 });
    const cvText = cvDoc ? cvDoc.extractedText : profile.experienceSummary;

    const cleanDomain = (domain || 'unknown.co.id').toLowerCase().replace(/^www\./, '');
    const mappings = await mapWebFormFields({ fields: fields || [], profile, cvText });

    // Simpan ke cache WebAutofillSession untuk menghemat kuota Gemini (FR-20 & FR-22)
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

    // Cari preset paling relevan dengan domain perusahaan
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
    const profile = await CandidateProfile.findOne({});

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

    // Hitung ulang jarak & ongkos seluruh draf aktif dari lokasi pengguna baru (FR-19)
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
    await CandidateProfile.updateOne({}, { $set: { isEcoMode } });

    const io = req.app.get('io');
    if (io) {
      io.to('owner_room').emit('sync:eco_mode_updated', { isEcoMode });
    }

    return res.json({ success: true, isEcoMode });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// FR-14: Tambah Portal Dinamis
router.post('/portals', requireOwnerAuth, async (req, res) => {
  try {
    const portal = await JobPortal.create({
      name: req.body.name,
      url: req.body.url,
      regionTag: req.body.regionTag || 'Semua',
      isPaid: Boolean(req.body.isPaid),
      isBuiltIn: false
    });
    return res.json({ success: true, portal });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// FR-14: Sinkronisasi / Tarik Loker dari Portal Terdaftar
router.post('/portals/sync', requireOwnerAuth, async (req, res) => {
  try {
    const portalId = req.body.portalId || null;
    const query = portalId ? { _id: portalId } : {};
    const portals = await JobPortal.find(query).limit(5);

    if (portals.length === 0) {
      return res.status(404).json({ success: false, message: 'Belum ada portal loker yang terdaftar.' });
    }

    const profile = await CandidateProfile.findOne({});
    const cvDoc = await DocumentAsset.findOne({ docType: 'CV' }).sort({ createdAt: -1 });
    const cvText = cvDoc ? cvDoc.extractedText : (profile?.experienceSummary || '');
    const results = [];

    for (const portal of portals) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 9000);
        const response = await fetch(portal.url, {
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8'
          }
        });
        clearTimeout(timeout);

        if (!response.ok) {
          results.push({ portal: portal.name, status: 'blocked_or_error', code: response.status });
          continue;
        }

        const html = await response.text();
        const strippedText = html
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 6000);

        if (strippedText.length < 150) {
          results.push({ portal: portal.name, status: 'empty_content' });
          continue;
        }

        const parsedJob = await parseJobPosterOrText({
          rawText: `Sumber Portal: ${portal.name} (${portal.regionTag})\n${strippedText}`,
          sourceUrl: portal.url
        });

        const aiPack = await evaluateJobAndGeneratePack({
          jobData: parsedJob,
          profile,
          cvText,
          isEcoMode: Boolean(profile?.isEcoMode)
        });

        const existingJob = await JobListing.findOne({
          companyName: parsedJob.companyName,
          jobTitle: parsedJob.jobTitle
        });

        if (!existingJob && parsedJob.companyName && parsedJob.companyName !== 'Perusahaan Tanpa Nama') {
          const destCoords = getDefaultRegionCoords(parsedJob.region);
          const job = await JobListing.create({
            ...parsedJob,
            destinationCoordinates: destCoords,
            matchScore: aiPack.matchScore,
            matchReason: aiPack.matchReason,
            matchedSkills: aiPack.matchedSkills,
            missingSkills: aiPack.missingSkills,
            scamScore: aiPack.scamScore,
            scamFlags: aiPack.scamFlags,
            isScamBlocked: aiPack.isScamBlocked,
            recommendedPresetName: aiPack.recommendedPresetName
          });

          const preset = await DocumentBundlePreset.findOne({
            presetName: new RegExp(aiPack.recommendedPresetName, 'i')
          }) || await DocumentBundlePreset.findOne({});

          const draft = await ApplicationDraft.create({
            jobId: job._id,
            presetId: preset ? preset._id : null,
            emailSubject: aiPack.emailSubject,
            coverLetterBody: aiPack.coverLetterBody,
            formCheatSheet: aiPack.formCheatSheet,
            status: (!aiPack.isScamBlocked && aiPack.matchScore > 75) ? 'Draf' : 'Baru'
          });

          await JobdeskLearning.create({
            draftId: draft._id,
            companySummary: aiPack.companySummary,
            fiveKeyJobdesks: aiPack.fiveKeyJobdesks,
            technicalGlossary: aiPack.technicalGlossary,
            isUnderstood: false
          });

          if (profile?.activeOrigin) {
            await computeAndSaveExpense({
              draftId: draft._id,
              activeOrigin: profile.activeOrigin,
              destinationCoords: destCoords,
              destinationLabel: `${job.companyName} (${job.region})`
            });
          }

          results.push({ portal: portal.name, status: 'imported', jobTitle: job.jobTitle, companyName: job.companyName });
        } else {
          results.push({ portal: portal.name, status: 'no_new_jobs' });
        }
      } catch (portalErr) {
        results.push({ portal: portal.name, status: 'failed', message: portalErr.message });
      }
    }

    return res.json({
      success: true,
      message: 'Sinkronisasi portal selesai.',
      results
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Hapus Portal Kustom
router.delete('/portals/:id', requireOwnerAuth, async (req, res) => {
  try {
    await JobPortal.findByIdAndDelete(req.params.id);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// FR-18: Simulasi Interview HRD AI
router.post('/interview/start', requireOwnerAuth, async (req, res) => {
  try {
    const { draftId, companyName, jobTitle } = req.body;
    const rawQuestions = await generateInterviewQuestions({
      companyName: companyName || 'PT Amerta Indah Otsuka',
      jobTitle: jobTitle || 'Staff Gudang'
    });

    const session = await InterviewSession.create({
      draftId: draftId || null,
      companyName: companyName || 'PT Amerta Indah Otsuka',
      jobTitle: jobTitle || 'Staff Gudang',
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

// FR-21: Endpoint Sync State Lengkap untuk Mobile App & Offline Cache Reconciliation
router.get('/sync/state', requireOwnerAuth, async (req, res) => {
  try {
    const profile = await CandidateProfile.findOne({});
    const drafts = await ApplicationDraft.find({}).populate('jobId').populate('presetId').sort({ updatedAt: -1 });
    const expenses = await ApplicationExpense.find({});
    const learnings = await JobdeskLearning.find({});
    const presets = await DocumentBundlePreset.find({});
    const portals = await JobPortal.find({});
    const robotSuggestions = buildProactiveRobotSuggestions({ drafts, expenses });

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
      quota: getDailyEmailQuotaStats()
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Penangan error Multer & JSON API agar selalu mengembalikan respon JSON rapi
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
