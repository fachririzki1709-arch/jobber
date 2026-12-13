const nodemailer = require('nodemailer');
const {
  ApplicationDraft,
  DocumentBundlePreset,
  CandidateProfile
} = require('../models');
const {
  compilePresetBundle,
  downloadBufferFromGridFS
} = require('./pdfService');

const MAX_DAILY_EMAILS = 20;
let sentTodayCount = 0;
let sentTodayDate = new Date().toISOString().slice(0, 10);

function refreshDailyCounter() {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== sentTodayDate) {
    sentTodayDate = today;
    sentTodayCount = 0;
  }
}

function getDailyEmailQuotaStats() {
  refreshDailyCounter();
  return {
    sentToday: sentTodayCount,
    maxDaily: MAX_DAILY_EMAILS,
    remaining: Math.max(0, MAX_DAILY_EMAILS - sentTodayCount)
  };
}

function createGmailTransporter() {
  const user = (process.env.SMTP_USER || process.env.GMAIL_USER || process.env.OWNER_EMAIL || '').trim();
  const pass = (process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');

  if (!user || !pass) {
    throw new Error('SMTP_USER atau SMTP_PASS (16 digit Google App Password) belum diatur di Environment Render.');
  }

  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT || 465),
    secure: Number(process.env.SMTP_PORT || 465) === 465,
    auth: { user, pass }
  });
}

// Fungsi inti pengirim email lamaran ke HRD (dipakai baik oleh Kirim Langsung maupun Antrean)
async function dispatchSingleDraftEmail(draftId) {
  refreshDailyCounter();
  if (sentTodayCount >= MAX_DAILY_EMAILS) {
    throw new Error(`Batas harian ${MAX_DAILY_EMAILS} email tercapai untuk mencegah blokir spam Gmail.`);
  }

  const draft = await ApplicationDraft.findById(draftId).populate('jobId');
  if (!draft || !draft.jobId) {
    throw new Error('Draf lamaran tidak ditemukan.');
  }

  const job = draft.jobId;
  if (!job.targetEmail) {
    throw new Error('Alamat email HRD tujuan kosong.');
  }

  const transporter = createGmailTransporter();
  const profile = await CandidateProfile.findOne({});
  const senderName = profile?.fullName || 'Fachri Rizki Fadillah';
  const senderEmail = (process.env.SMTP_USER || process.env.GMAIL_USER || process.env.OWNER_EMAIL || '').trim();

  // Siapkan lampiran PDF dari Preset jika tersedia
  const attachments = [];
  if (draft.presetId) {
    let preset = await DocumentBundlePreset.findById(draft.presetId);
    if (preset) {
      if (!preset.mergedGridFsFileId) {
        try {
          preset = await compilePresetBundle(preset._id);
        } catch (compileErr) {
          throw new Error(`Gagal menyusun lampiran PDF (${preset.presetName}): ${compileErr.message}`);
        }
      }
      if (preset && preset.mergedGridFsFileId) {
        const pdfBuffer = await downloadBufferFromGridFS(preset.mergedGridFsFileId);
        attachments.push({
          filename: preset.mergedFilename || `Lamaran_${senderName.replace(/\s+/g, '_')}.pdf`,
          content: pdfBuffer,
          contentType: 'application/pdf'
        });
      }
    }
  }

  const info = await transporter.sendMail({
    from: `"${senderName}" <${senderEmail}>`,
    to: job.targetEmail.trim(),
    subject: draft.emailSubject || `Lamaran Pekerjaan - ${job.jobTitle} - ${senderName}`,
    text: draft.coverLetterBody || '',
    attachments
  });

  const now = new Date();
  draft.status = 'Terkirim';
  draft.sentAt = now;
  draft.followUpDueAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  await draft.save();

  sentTodayCount += 1;
  return { messageId: info.messageId, draft };
}

// Worker antrean latar belakang
function startMailerQueueWorker(io) {
  setInterval(async () => {
    try {
      const nextDraft = await ApplicationDraft.findOne({ status: 'Queued_Email' }).sort({ queuedForSendAt: 1 });
      if (!nextDraft) return;

      const result = await dispatchSingleDraftEmail(nextDraft._id);
      if (io) {
        io.to('owner_room').emit('sync:draft_updated', {
          draftId: String(result.draft._id),
          status: 'Terkirim'
        });
      }
      console.log(`[MailerQueue] Terkirim ke HRD: ${result.messageId}`);
    } catch (err) {
      console.error('[MailerQueue Error]:', err.message);
    }
  }, 45 * 1000);
}

module.exports = {
  getDailyEmailQuotaStats,
  dispatchSingleDraftEmail,
  startMailerQueueWorker
};
