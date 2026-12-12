const nodemailer = require('nodemailer');
const { ApplicationDraft, DocumentBundlePreset } = require('../models');
const { downloadBufferFromGridFS } = require('./pdfService');

const MAX_DAILY_EMAILS = 20;
let sentTodayCount = 0;
let currentDayStamp = new Date().toDateString();
let isWorkerRunning = false;

function getTransporter() {
  return nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.GMAIL_USER,
      pass: process.env.GMAIL_APP_PASSWORD
    }
  });
}

// FR-05 & FR-13: Antrean pengiriman email dengan jeda acak 2-5 menit & maks 20/hari
function startMailerWorker(io) {
  if (isWorkerRunning) return;
  isWorkerRunning = true;

  const processNext = async () => {
    try {
      const today = new Date().toDateString();
      if (today !== currentDayStamp) {
        currentDayStamp = today;
        sentTodayCount = 0;
      }

      if (sentTodayCount >= MAX_DAILY_EMAILS) {
        console.log('[Anti-Banned Mailer] Kuota 20 email/hari tercapai. Menunda antrean hingga besok.');
        setTimeout(processNext, 15 * 60 * 1000);
        return;
      }

      const nextDraft = await ApplicationDraft.findOne({ status: 'Queued_Email' })
        .sort({ queuedForSendAt: 1 })
        .populate('jobId');

      if (nextDraft && nextDraft.jobId && !nextDraft.jobId.isScamBlocked) {
        const job = nextDraft.jobId;
        const attachments = [];

        if (nextDraft.presetId) {
          const preset = await DocumentBundlePreset.findById(nextDraft.presetId);
          if (preset && preset.mergedGridFsFileId) {
            const pdfBuffer = await downloadBufferFromGridFS(preset.mergedGridFsFileId);
            attachments.push({
              filename: preset.mergedFilename || 'Berkas_Lamaran_Fachri_Rizki_Fadillah.pdf',
              content: pdfBuffer,
              contentType: 'application/pdf'
            });
          }
        }

        if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD && job.targetEmail) {
          const transporter = getTransporter();
          await transporter.sendMail({
            from: `"Fachri Rizki Fadillah" <${process.env.GMAIL_USER}>`,
            to: job.targetEmail,
            subject: nextDraft.emailSubject,
            text: nextDraft.coverLetterBody,
            attachments
          });
        }

        const now = new Date();
        const sevenDaysLater = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

        nextDraft.status = 'Terkirim';
        nextDraft.sentAt = now;
        nextDraft.followUpDueAt = sevenDaysLater;
        await nextDraft.save();

        sentTodayCount += 1;
        console.log(`[Anti-Banned Mailer] Terkirim ke ${job.companyName} (${sentTodayCount}/${MAX_DAILY_EMAILS} hari ini)`);

        if (io) {
          io.to('owner_room').emit('sync:draft_updated', {
            draftId: String(nextDraft._id),
            status: 'Terkirim',
            sentAt: now,
            dailyRemaining: MAX_DAILY_EMAILS - sentTodayCount
          });
        }
      }
    } catch (err) {
      console.error('[Anti-Banned Mailer Error]:', err.message);
    }

    // Jeda acak 2 sampai 5 menit (120.000 ms - 300.000 ms) sesuai FR-05 & FR-13
    const randomDelayMs = Math.floor(Math.random() * (300000 - 120000 + 1)) + 120000;
    setTimeout(processNext, randomDelayMs);
  };

  setTimeout(processNext, 10000);
}

function getDailyEmailQuotaStats() {
  const today = new Date().toDateString();
  if (today !== currentDayStamp) {
    currentDayStamp = today;
    sentTodayCount = 0;
  }
  return {
    used: sentTodayCount,
    max: MAX_DAILY_EMAILS,
    remaining: Math.max(0, MAX_DAILY_EMAILS - sentTodayCount)
  };
}

module.exports = { startMailerWorker, getDailyEmailQuotaStats };