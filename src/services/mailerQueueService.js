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

const MAX_DAILY_EMAILS = Number(process.env.DAILY_EMAIL_LIMIT || 20);
let isQueueProcessing = false;
let workerStarted = false;

function getStartOfTodayWIB() {
  const now = new Date();
  const wibOffsetMs = 7 * 60 * 60 * 1000;
  const wibDate = new Date(now.getTime() + wibOffsetMs);
  wibDate.setUTCHours(0, 0, 0, 0);
  return new Date(wibDate.getTime() - wibOffsetMs);
}

// Hitung kuota harian langsung dari MongoDB agar tidak reset saat Render restart
async function getDailyEmailQuotaStats() {
  try {
    const startOfToday = getStartOfTodayWIB();
    const sentToday = await ApplicationDraft.countDocuments({
      status: 'Terkirim',
      sentAt: { $gte: startOfToday }
    });
    return {
      sentToday,
      maxDaily: MAX_DAILY_EMAILS,
      remaining: Math.max(0, MAX_DAILY_EMAILS - sentToday)
    };
  } catch (err) {
    return {
      sentToday: 0,
      maxDaily: MAX_DAILY_EMAILS,
      remaining: MAX_DAILY_EMAILS
    };
  }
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
      'Konfigurasi pengirim email belum lengkap. Tambahkan GAS_MAILER_URL (disarankan untuk Render) atau BREVO_API_KEY di tab Environment Render.'
    );
  }

  const port = Number(process.env.SMTP_PORT || 465);
  return {
    user,
    transporter: nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port,
      secure: port === 465,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      auth: { user, pass }
    })
  };
}

// Jalur 1: Google Apps Script HTTPS Bridge (Gratis, 100% tembus firewall Render & masuk Sent Gmail)
async function sendViaGoogleAppsScript({ to, subject, body, attachment }) {
  const gasUrl = (process.env.GAS_MAILER_URL || '').trim();
  const payload = {
    secret: process.env.SESSION_SECRET || 'jobber_mail_secret',
    to,
    subject,
    body,
    attachmentName: attachment ? attachment.filename : null,
    attachmentBase64: attachment ? attachment.content.toString('base64') : null,
    attachmentMimeType: attachment ? 'application/pdf' : null
  };

  const res = await fetch(gasUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(25000),
    body: JSON.stringify(payload)
  });

  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`Respon Google Apps Script tidak valid: ${text.slice(0, 120)}`);
  }

  if (!res.ok || data.success === false) {
    throw new Error(data.message || `Gagal kirim via Google Apps Script (HTTP ${res.status})`);
  }
  return { messageId: data.messageId || `gas-${Date.now()}` };
}

// Jalur 2: Brevo HTTP API (Port 443 HTTPS, tembus firewall Render)
async function sendViaBrevoApi({ senderName, senderEmail, to, subject, body, attachment }) {
  const apiKey = (process.env.BREVO_API_KEY || '').trim();
  const payload = {
    sender: { name: senderName, email: senderEmail },
    to: [{ email: to }],
    replyTo: { email: senderEmail, name: senderName },
    subject,
    textContent: body
  };

  if (attachment) {
    payload.attachment = [{
      content: attachment.content.toString('base64'),
      name: attachment.filename
    }];
  }

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'api-key': apiKey,
      'content-type': 'application/json'
    },
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify(payload)
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.message || `Gagal kirim via Brevo API (HTTP ${res.status})`);
  }
  return { messageId: data.messageId || `brevo-${Date.now()}` };
}

// Pengirim inti email lamaran + bundel PDF GridFS
async function dispatchSingleDraftEmail(draftId, { skipAttachment = false } = {}) {
  const quota = await getDailyEmailQuotaStats();
  if (quota.sentToday >= MAX_DAILY_EMAILS) {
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

  const profile = await CandidateProfile.findOne({});
  const senderName = profile?.fullName || 'Fachri Rizki Fadillah';
  const senderEmail = (
    process.env.OWNER_EMAIL ||
    process.env.GMAIL_USER ||
    'fachririzki1709@gmail.com'
  ).trim();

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

  const subject = draft.emailSubject || `Lamaran Pekerjaan - ${job.jobTitle} - ${senderName}`;
  const bodyText = draft.coverLetterBody || '';
  const primaryAttachment = attachments[0] || null;

  let sendResult;
  if (process.env.GAS_MAILER_URL) {
    sendResult = await sendViaGoogleAppsScript({
      to: recipientEmail,
      subject,
      body: bodyText,
      attachment: primaryAttachment
    });
  } else if (process.env.BREVO_API_KEY) {
    sendResult = await sendViaBrevoApi({
      senderName,
      senderEmail,
      to: recipientEmail,
      subject,
      body: bodyText,
      attachment: primaryAttachment
    });
  } else {
    const { user: smtpUser, transporter } = createGmailTransporter();
    try {
      sendResult = await transporter.sendMail({
        from: `"${senderName}" <${smtpUser}>`,
        to: recipientEmail,
        replyTo: smtpUser,
        subject,
        text: bodyText,
        attachments
      });
    } catch (smtpErr) {
      if (smtpErr.code === 'ETIMEDOUT' || smtpErr.code === 'ESOCKET' || /timeout/i.test(smtpErr.message)) {
        throw new Error(
          'Koneksi SMTP diblokir oleh firewall Render Free Tier. Tambahkan variabel GAS_MAILER_URL atau BREVO_API_KEY di tab Environment Render agar pengiriman menggunakan jalur HTTPS.'
        );
      }
      throw smtpErr;
    }
  }

  const now = new Date();
  draft.status = 'Terkirim';
  draft.sentAt = now;
  draft.followUpDueAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  await draft.save();

  return {
    messageId: sendResult.messageId,
    recipientEmail,
    attachmentCount: attachments.length,
    draft
  };
}

// Worker antrean latar belakang untuk draf berstatus Queued_Email (jeda aman anti-spam)
function startMailerQueueWorker(io) {
  if (workerStarted) return;
  workerStarted = true;
  console.log('[MailerQueue] Worker pengirim email latar belakang aktif.');

  const scheduleNextRun = () => {
    const jitterMs = (120 + Math.floor(Math.random() * 180)) * 1000; // Jeda acak 2 - 5 menit
    setTimeout(async () => {
      if (!isQueueProcessing) {
        isQueueProcessing = true;
        try {
          const nextDraft = await ApplicationDraft.findOne({ status: 'Queued_Email' }).sort({ queuedForSendAt: 1 });
          if (nextDraft) {
            try {
              const result = await dispatchSingleDraftEmail(nextDraft._id);
              if (io) {
                io.to('owner_room').emit('sync:draft_updated', {
                  draftId: String(result.draft._id),
                  status: 'Terkirim'
                });
              }
              console.log(`[MailerQueue] Berhasil terkirim ke ${result.recipientEmail} (ID: ${result.messageId})`);
            } catch (sendErr) {
              console.error(`[MailerQueue] Gagal kirim draf ${nextDraft._id}:`, sendErr.message);
              // Kembalikan ke Draf agar antrean di belakangnya tidak macet permanen
              nextDraft.status = 'Draf';
              await nextDraft.save();
              if (io) {
                io.to('owner_room').emit('sync:draft_updated', {
                  draftId: String(nextDraft._id),
                  status: 'Draf',
                  error: sendErr.message
                });
              }
            }
          }
        } finally {
          isQueueProcessing = false;
        }
      }
      scheduleNextRun();
    }, jitterMs);
  };

  scheduleNextRun();
}

module.exports = {
  getDailyEmailQuotaStats,
  dispatchSingleDraftEmail,
  startMailerWorker: startMailerQueueWorker,
  startMailerQueueWorker,
  initMailerQueue: startMailerQueueWorker,
  initMailerWorker: startMailerQueueWorker
};
