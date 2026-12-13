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
let isQueueProcessing = false;
let workerStarted = false;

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
  const user = (
    process.env.SMTP_USER ||
    process.env.GMAIL_USER ||
    process.env.EMAIL_USER ||
    process.env.OWNER_EMAIL ||
    ''
  ).trim();

  const pass = (
    process.env.SMTP_PASS ||
    process.env.GMAIL_APP_PASSWORD ||
    process.env.EMAIL_PASS ||
    ''
  ).replace(/\s+/g, '');

  if (!user || !pass) {
    throw new Error(
      'Konfigurasi Gmail SMTP belum lengkap. Isi variabel SMTP_USER dan SMTP_PASS (16 digit Google App Password) di menu Environment Render.'
    );
  }

  const port = Number(process.env.SMTP_PORT || 465);
  return {
    user,
    transporter: nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port,
      secure: port === 465,
      auth: { user, pass }
    })
  };
}

// Pengirim inti email lamaran + bundel PDF GridFS (dipakai oleh Kirim Langsung maupun Antrean)
async function dispatchSingleDraftEmail(draftId, { skipAttachment = false } = {}) {
  refreshDailyCounter();
  if (sentTodayCount >= MAX_DAILY_EMAILS) {
    throw new Error(`Batas aman harian (${MAX_DAILY_EMAILS} email/hari) sudah tercapai.`);
  }

  const draft = await ApplicationDraft.findById(draftId).populate('jobId');
  if (!draft || !draft.jobId) {
    throw new Error('Draf lamaran tidak ditemukan.');
  }

  const job = draft.jobId;
  if (job.isScamBlocked) {
    throw new Error('Lowongan ini diblokir oleh sistem Anti-Scam.');
  }

  const recipientEmail = String(job.targetEmail || '').trim();
  if (!recipientEmail || !recipientEmail.includes('@')) {
    throw new Error('Alamat email HRD tujuan tidak valid atau masih kosong.');
  }

  const { user: senderEmail, transporter } = createGmailTransporter();
  const profile = await CandidateProfile.findOne({});
  const senderName = profile?.fullName || 'Fachri Rizki Fadillah';

  // Siapkan lampiran bundel PDF jika preset dipilih
  const attachments = [];
  if (!skipAttachment && draft.presetId) {
    let preset = await DocumentBundlePreset.findById(draft.presetId);
    if (preset) {
      if (!preset.mergedGridFsFileId) {
        try {
          preset = await compilePresetBundle(preset._id);
        } catch (compileErr) {
          throw new Error(
            `Lampiran PDF "${preset.presetName}" belum siap (${compileErr.message}). Unggah dokumen di menu Dokumen atau pilih opsi "Tanpa Lampiran PDF".`
          );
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
    to: recipientEmail,
    replyTo: senderEmail,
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
  return {
    messageId: info.messageId,
    recipientEmail,
    attachmentCount: attachments.length,
    draft
  };
}

// Worker antrean latar belakang untuk draf berstatus Queued_Email
function startMailerQueueWorker(io) {
  if (workerStarted) return;
  workerStarted = true;
  console.log('[MailerQueue] Worker pengirim email latar belakang aktif.');

  setInterval(async () => {
    if (isQueueProcessing) return;
    isQueueProcessing = true;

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
      console.log(`[MailerQueue] Berhasil terkirim ke ${result.recipientEmail} (ID: ${result.messageId})`);
    } catch (err) {
      console.error('[MailerQueue Error]:', err.message);
    } finally {
      isQueueProcessing = false;
    }
  }, 45 * 1000);
}

module.exports = {
  getDailyEmailQuotaStats,
  dispatchSingleDraftEmail,
  startMailerWorker: startMailerQueueWorker,
  startMailerQueueWorker,
  initMailerQueue: startMailerQueueWorker,
  initMailerWorker: startMailerQueueWorker
};
