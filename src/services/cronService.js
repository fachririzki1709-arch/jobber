const mongoose = require('mongoose');
const {
  CandidateProfile,
  DocumentAsset,
  DocumentBundlePreset,
  JobListing,
  ApplicationDraft,
  CompanyProfile,
  JobdeskLearning,
  JobPortal,
  BlacklistCompany
} = require('../models');

const {
  extractMultipleJobsFromPortalHtml,
  evaluateJobAndGeneratePack,
  getDefaultRegionCoords
} = require('./geminiService');
const { computeAndSaveExpense } = require('./commuteService');
const { sendHighMatchAlerts } = require('./notificationService');

// Skema konfigurasi jadwal Auto-Scan Portal Loker (tersimpan di MongoDB Atlas)
const portalScanConfigSchema = new mongoose.Schema({
  key: { type: String, default: 'default', unique: true },
  enabled: { type: Boolean, default: true },
  scheduleTimes: { type: [String], default: ['08:00', '13:00', '19:00'] },
  timezone: { type: String, default: 'Asia/Jakarta' },
  lastRunAt: { type: Date, default: null },
  lastRunTrigger: { type: String, default: '' },
  lastRunSummary: { type: String, default: 'Belum pernah dijalankan' },
  lastImportedCount: { type: Number, default: 0 }
}, { timestamps: true });

const PortalScanConfig = mongoose.models.PortalScanConfig || mongoose.model('PortalScanConfig', portalScanConfigSchema);

let activeIo = null;
let isScanningNow = false;
let scanStartedAt = 0;

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Ambil waktu WIB (Asia/Jakarta) saat ini dalam format YYYY-MM-DD dan HH:mm
function getCurrentWibParts(dateObj = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(dateObj);

  const map = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  const hourNum = Number(hour);
  const minNum = Number(map.minute);
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    timeStr: `${hour}:${map.minute}`,
    totalMinutes: hourNum * 60 + minNum
  };
}

function normalizeScheduleTimes(times = []) {
  const valid = [];
  for (const t of times) {
    const clean = String(t || '').trim();
    if (/^([01]\d|2[0-3]):([0-5]\d)$/.test(clean) && !valid.includes(clean)) {
      valid.push(clean);
    }
  }
  return valid.sort();
}

async function getPortalScanConfig() {
  let config = await PortalScanConfig.findOne({ key: 'default' });
  if (!config) {
    config = await PortalScanConfig.create({
      key: 'default',
      enabled: true,
      scheduleTimes: ['08:00', '13:00', '19:00'],
      timezone: 'Asia/Jakarta'
    });
  }
  return {
    enabled: Boolean(config.enabled),
    scheduleTimes: normalizeScheduleTimes(config.scheduleTimes),
    timezone: config.timezone || 'Asia/Jakarta',
    lastRunAt: config.lastRunAt,
    lastRunTrigger: config.lastRunTrigger || '',
    lastRunSummary: config.lastRunSummary || 'Belum pernah dijalankan',
    lastImportedCount: config.lastImportedCount || 0,
    isScanningNow
  };
}

async function updatePortalScanConfig({ enabled, scheduleTimes }) {
  const config = await getPortalScanConfig();
  const nextEnabled = typeof enabled === 'boolean' ? enabled : config.enabled;
  const nextTimes = Array.isArray(scheduleTimes)
    ? normalizeScheduleTimes(scheduleTimes)
    : config.scheduleTimes;

  await PortalScanConfig.findOneAndUpdate(
    { key: 'default' },
    {
      $set: {
        enabled: nextEnabled,
        scheduleTimes: nextTimes.length > 0 ? nextTimes : ['08:00']
      }
    },
    { upsert: true, new: true }
  );

  const updated = await getPortalScanConfig();
  if (activeIo) {
    activeIo.to('owner_room').emit('sync:portal_scan_config', updated);
  }
  return updated;
}

function cleanHtmlOrXmlToText(raw) {
  // Decode entitas HTML/CDATA terlebih dahulu agar tag tersembunyi ikut bersih
  let decoded = String(raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, ' $1 ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ');

  // Pertahankan URL dari tag <link> pada RSS feed agar Gemini mendapat tautan lowongan asli
  decoded = decoded.replace(/<link>([^<]+)<\/link>/gi, ' [URL: $1] ');

  return decoded
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Ambil konten teks dari HTML langsung, RSS Feed portal, atau fallback feed regional
async function fetchPortalReadableContent(portal) {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml,text/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8'
  };

  const tryFetchText = async (targetUrl) => {
    try {
      const res = await fetch(targetUrl, {
        signal: AbortSignal.timeout(9000),
        headers
      });
      if (!res.ok) return '';
      const raw = await res.text();
      return cleanHtmlOrXmlToText(raw);
    } catch (_) {
      return '';
    }
  };

  // 1. Coba URL utama portal
  const text = await tryFetchText(portal.url);
  if (text.length >= 400 && !/enable javascript|cloudflare|access denied|captcha/i.test(text.slice(0, 400))) {
    return text;
  }

  // 2. Coba RSS Feed standar (WordPress / Blogger)
  try {
    const u = new URL(portal.url);
    const origin = u.origin;
    const feedUrls = [`${origin}/feed/`, `${origin}/feeds/posts/default?alt=rss`];
    for (const fUrl of feedUrls) {
      const feedText = await tryFetchText(fUrl);
      if (feedText.length >= 250) return feedText;
    }
  } catch (_) {}

  // 3. Fallback RSS Pencarian Lowongan Kerja Indonesia sesuai wilayah portal
  const regionQuery = portal.regionTag && portal.regionTag !== 'Semua'
    ? portal.regionTag
    : 'Cianjur OR Karawang OR Cikarang OR Sukabumi';
  const rssSearchUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(`lowongan kerja staff gudang OR logistik OR admin ${regionQuery} when:7d`)}&hl=id&gl=ID&ceid=ID:id`;
  return await tryFetchText(rssSearchUrl);
}

// Jalankan pemindaian portal loker (bisa dipanggil Auto-Scan maupun tombol Refresh Manual)
async function runPortalAutoScan({ portalId = null, trigger = 'manual' } = {}) {
  // Lepas kunci otomatis jika pemindaian sebelumnya menggantung > 3 menit
  if (isScanningNow && Date.now() - scanStartedAt < 3 * 60 * 1000) {
    return {
      success: false,
      message: 'Proses pemindaian portal loker sedang berjalan. Mohon tunggu sebentar...',
      importedCount: 0,
      results: []
    };
  }

  isScanningNow = true;
  scanStartedAt = Date.now();
  const io = activeIo;

  try {
    const query = portalId ? { _id: portalId } : {};
    const portals = await JobPortal.find(query).sort({ isBuiltIn: 1, createdAt: -1 });

    if (portals.length === 0) {
      return {
        success: false,
        message: 'Belum ada portal loker yang terdaftar.',
        importedCount: 0,
        results: []
      };
    }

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
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    let totalImported = 0;
    const results = [];

    for (const portal of portals) {
      try {
        const readableText = await fetchPortalReadableContent(portal);
        if (!readableText || readableText.length < 120) {
          results.push({ portal: portal.name, status: 'empty_or_blocked', imported: 0 });
          continue;
        }

        const extractedJobs = await extractMultipleJobsFromPortalHtml({
          portalName: portal.name,
          regionTag: portal.regionTag,
          sourceUrl: portal.url,
          contentText: readableText
        });

        let portalImported = 0;

        for (const parsedJob of extractedJobs) {
          const escapedCompany = escapeRegex(parsedJob.companyName);
          const escapedTitle = escapeRegex(parsedJob.jobTitle);

          // Lewati jika sudah ada di database dalam 30 hari terakhir
          const duplicate = await JobListing.findOne({
            companyName: new RegExp(`^${escapedCompany}$`, 'i'),
            jobTitle: new RegExp(`^${escapedTitle}$`, 'i'),
            createdAt: { $gte: thirtyDaysAgo }
          });
          if (duplicate) continue;

          const existingBlacklist = await BlacklistCompany.findOne({
            companyName: new RegExp(`^${escapedCompany}$`, 'i')
          });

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

          const safePresetKeyword = escapeRegex(aiPack.recommendedPresetName || 'Otsuka');
          const preset = await DocumentBundlePreset.findOne({
            presetName: new RegExp(safePresetKeyword, 'i')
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

          await JobdeskLearning.create({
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
              matchScore: job.matchScore,
              isScamBlocked: job.isScamBlocked
            });
          }

          portalImported += 1;
          totalImported += 1;
        }

        results.push({
          portal: portal.name,
          status: portalImported > 0 ? 'imported' : 'up_to_date',
          imported: portalImported
        });

        await new Promise(resolve => setTimeout(resolve, 700));
      } catch (err) {
        results.push({ portal: portal.name, status: 'error', message: err.message, imported: 0 });
      }
    }

    const summary = totalImported > 0
      ? `Berhasil menarik ${totalImported} loker baru dari ${portals.length} portal.`
      : `Selesai memindai ${portals.length} portal (belum ada loker baru di luar daftar saat ini).`;

    await PortalScanConfig.findOneAndUpdate(
      { key: 'default' },
      {
        $set: {
          lastRunAt: new Date(),
          lastRunTrigger: trigger,
          lastRunSummary: summary,
          lastImportedCount: totalImported
        }
      },
      { upsert: true }
    );

    if (io) {
      io.to('owner_room').emit('sync:portal_scan_finished', {
        trigger,
        importedCount: totalImported,
        summary,
        results
      });
    }

    return {
      success: true,
      message: summary,
      importedCount: totalImported,
      results
    };
  } finally {
    isScanningNow = false;
  }
}

// Periksa pengingat follow-up H+7 otomatis
async function checkFollowUpReminders() {
  try {
    const now = new Date();
    await ApplicationDraft.updateMany(
      {
        status: { $in: ['Terkirim', 'Applied via Form', 'Applied via Company Web'] },
        followUpDueAt: { $lte: now },
        isFollowUpReminded: false
      },
      { $set: { isFollowUpReminded: true } }
    );
  } catch (err) {
    console.error('[Cron FollowUp Error]:', err.message);
  }
}

// Cek apakah ada slot jadwal WIB hari ini yang sudah lewat dan belum dieksekusi (anti-terlewat saat Render bangun)
function findDueScheduleSlot(config) {
  const nowParts = getCurrentWibParts(new Date());
  const lastRunParts = config.lastRunAt ? getCurrentWibParts(new Date(config.lastRunAt)) : null;

  for (const slot of config.scheduleTimes) {
    const [h, m] = slot.split(':').map(Number);
    const slotMinutes = h * 60 + m;

    // Jika jam slot hari ini sudah tiba/lewat
    if (nowParts.totalMinutes >= slotMinutes) {
      const alreadyRanForThisSlot =
        lastRunParts &&
        lastRunParts.dateKey === nowParts.dateKey &&
        lastRunParts.totalMinutes >= slotMinutes;

      if (!alreadyRanForThisSlot) {
        return slot;
      }
    }
  }
  return null;
}

// Inisialisasi Worker Penjadwal Otomatis WIB (Asia/Jakarta)
function startCronJobs(io) {
  activeIo = io;
  console.log('[CronService] Scheduler Auto-Scan Portal Loker (WIB Asia/Jakarta) aktif.');

  const tick = async () => {
    try {
      await checkFollowUpReminders();

      const config = await getPortalScanConfig();
      if (!config.enabled || config.scheduleTimes.length === 0) return;

      const dueSlot = findDueScheduleSlot(config);
      if (dueSlot) {
        console.log(`[CronService] Menjalankan Auto-Scan Portal Loker untuk jadwal ${dueSlot} WIB...`);
        await runPortalAutoScan({ trigger: `auto_${dueSlot}_WIB` });
      }
    } catch (err) {
      console.error('[CronService Tick Error]:', err.message);
    }
  };

  // Jalankan pengecekan langsung saat server bangun dari sleep Render, lalu ulangi tiap 30 detik
  setTimeout(tick, 5000);
  setInterval(tick, 30 * 1000);
}

module.exports = {
  startCronJobs,
  runPortalAutoScan,
  getPortalScanConfig,
  updatePortalScanConfig
};
