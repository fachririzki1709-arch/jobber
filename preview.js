const express = require('express');
const path = require('path');
const fs = require('fs');
const http = require('http');

const app = express();
const server = http.createServer(app);

function pick(val, def) {
  return (val !== undefined && val !== null && val !== '') ? val : def;
}

const PORT = pick(process.env.PORT, 3000);

/* Inisialisasi Socket.io opsional */
let io = null;
try {
  const { Server } = require('socket.io');
  io = new Server(server);
  io.on('connection', (socket) => {
    socket.emit('sync:connected', { status: 'ok' });
  });
} catch (_) {
  app.get('/socket.io/socket.io.js', (req, res) => {
    res.type('application/javascript').send('/* Socket.io preview stub */');
  });
}

/* Konfigurasi View Engine & Middleware */
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'src', 'views'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

/* Pengaman otomatis jika ada variabel EJS tambahan yang belum didefinisikan */
app.use((req, res, next) => {
  const originalRender = res.render.bind(res);
  res.render = function safeRender(view, options, callback) {
    const mergedLocals = Object.assign({}, res.locals, options ? options : {});
    const attemptRender = (localsObj, retries) => {
      originalRender(view, localsObj, (err, html) => {
        if (!err) {
          if (typeof callback === 'function') return callback(null, html);
          return res.send(html);
        }
        const msg = err.message || '';
        const undefMatch = msg.match(/([a-zA-Z_$][0-9a-zA-Z_$]*) is not defined/);
        if (undefMatch && retries > 0) {
          localsObj[undefMatch[1]] = '';
          return attemptRender(localsObj, retries - 1);
        }
        const iterMatch = msg.match(/([a-zA-Z_$][0-9a-zA-Z_$]*)\.(forEach|map|filter|slice|length) is not a function/);
        if (iterMatch && retries > 0) {
          localsObj[iterMatch[1]] = [];
          return attemptRender(localsObj, retries - 1);
        }
        if (typeof callback === 'function') return callback(err);
        return next(err);
      });
    };
    attemptRender(mergedLocals, 25);
  };
  next();
});

/* Fallback CSS Design System jika file design-system.css masih kosong */
const FALLBACK_DESIGN_CSS = [
  ':root { --bg-banner-gradient: linear-gradient(135deg, #4F46E5 0%, #7C3AED 100%); --bg-ai-bubble: linear-gradient(135deg, #EEF2FF 0%, #F3E8FF 100%); }',
  'body.workspace-canvas { background: radial-gradient(circle at 12% 10%, #E0E7FF 0%, #F4F6FF 45%, #EEF2FF 100%); color: #0F172A; font-family: "Plus Jakarta Sans", system-ui, -apple-system, sans-serif; }',
  '.bento-glass-panel { background: rgba(255, 255, 255, 0.82); backdrop-filter: blur(16px); border: 1px solid rgba(255, 255, 255, 0.9); box-shadow: 0 12px 32px -8px rgba(79, 70, 229, 0.08); }',
  '.bento-solid-card { background: #FFFFFF; border: 1px solid rgba(226, 232, 240, 0.85); box-shadow: 0 8px 24px -6px rgba(15, 23, 42, 0.05); }',
  '.btn-brand-gradient { background: linear-gradient(135deg, #4F46E5 0%, #6366F1 100%); color: #FFFFFF; box-shadow: 0 8px 20px -4px rgba(79, 70, 229, 0.4); }',
  '.no-scrollbar::-webkit-scrollbar { display: none; }'
].join('\n');

app.get('/public/css/design-system.css', (req, res, next) => {
  const cssPath = path.join(__dirname, 'src', 'public', 'css', 'design-system.css');
  if (!fs.existsSync(cssPath) ? true : fs.statSync(cssPath).size === 0) {
    return res.type('text/css').send(FALLBACK_DESIGN_CSS);
  }
  next();
});

app.use('/public', express.static(path.join(__dirname, 'src', 'public')));

function isAuthenticated(req) {
  const cookieHeader = pick(req.headers.cookie, '');
  return cookieHeader.includes('jobber_preview_auth=1');
}

function requireAuth(req, res, next) {
  if (!isAuthenticated(req)) {
    return res.redirect('/login');
  }
  next();
}

/* Data Simulasi In-Memory */
const mockState = {
  profile: {
    fullName: 'Fachri Rizki Fadillah',
    username: 'fachri',
    email: 'fachririzki1709@gmail.com',
    isEcoMode: false,
    activeOrigin: {
      label: 'Cipanas, Cianjur',
      lat: -6.7335,
      lng: 107.0414,
      mode: 'saved_home'
    }
  },
  quota: { used: 3, remaining: 17, max: 20 },
  metrics: {
    totalApplications: 14,
    screeningPassed: 6,
    interviewOrFollowUpCount: 3,
    avgMatchRate: 89
  },
  drafts: [
    {
      _id: 'draft-1',
      status: 'Draf',
      isFollowUpReminded: false,
      emailSubject: 'Lamaran Kerja_Staff Gudang (Warehouse)_Fachri Rizki Fadillah',
      coverLetterBody: 'Yth. Bapak/Ibu HRD PT Amerta Indah Otsuka,\n\nDengan hormat, saya Fachri Rizki Fadillah bermaksud melamar posisi Staff Gudang. Saya memiliki pengalaman langsung dalam pengelolaan stok FEFO/FIFO, pengendalian kualitas (QC), serta administrasi logistik berbasis SAP & TMS.\n\nHormat saya,\nFachri Rizki Fadillah',
      presetId: { _id: 'preset-1', presetName: 'Otsuka' },
      interviewSchedule: {
        dateTime: '2026-12-10T09:00',
        locationOrLink: 'Kawasan Industri EJIP Cikarang / Zoom Meeting',
        prepNotes: 'Siap jelaskan pengalaman manajemen inventori FEFO, stock opname, dan akurasi Surat Jalan.'
      },
      formCheatSheet: [
        { question: 'Pengalaman Manajemen Gudang', suggestedAnswer: '1 tahun QC & Inbound/Outbound di PT Sindang Asih Makmur + 3 tahun Admin Transport Logistic (SAP/TMS) di Wings Group.' },
        { question: 'Keahlian Sistem & Administrasi', suggestedAnswer: 'SAP, TMS, Microsoft Excel (VLOOKUP, Pivot Table), FEFO/FIFO, dan Stock Opname.' }
      ],
      jobId: {
        _id: 'job-1',
        companyName: 'PT Amerta Indah Otsuka',
        jobTitle: 'Staff Gudang (Warehouse & FEFO)',
        region: 'Cikarang',
        rawLocation: 'Kawasan Industri EJIP, Cikarang Selatan',
        employmentType: 'Fulltime',
        salaryRange: 'Rp 5.100.000 - Rp 5.800.000',
        matchScore: 95,
        matchReason: 'Pengalaman kontrol stok FEFO, inbound/outbound Surat Jalan, serta pengoperasian SAP & TMS sangat cocok dengan kebutuhan gudang distribusi Otsuka.',
        matchedSkills: ['FEFO & FIFO', 'Manajemen Inventori', 'SAP & TMS', 'Stock Opname'],
        applicationType: 'EMAIL',
        applicationUrl: '',
        isScamBlocked: false,
        scamFlags: []
      }
    },
    {
      _id: 'draft-2',
      status: 'Terkirim',
      isFollowUpReminded: true,
      emailSubject: 'Lamaran Kerja_Admin Logistik & Supply Chain_Fachri Rizki Fadillah',
      coverLetterBody: 'Yth. HRD PT Novell Pharmaceutical Laboratories,\n\nSaya mengajukan lamaran untuk posisi Admin Logistik & Supply Chain dengan pengalaman mengoordinasikan 50+ armada distribusi dan akurasi dokumen pengiriman 95% on-time delivery.',
      presetId: { _id: 'preset-2', presetName: 'Novell' },
      interviewSchedule: { dateTime: null, locationOrLink: '', prepNotes: '' },
      formCheatSheet: [
        { question: 'Pengalaman Distribusi & Rute', suggestedAnswer: 'Mengelola jadwal pengiriman 50+ kendaraan dan efisiensi rute 15% di PT Cianjur Alam Utama (Wings Group).' }
      ],
      jobId: {
        _id: 'job-2',
        companyName: 'PT Novell Pharmaceutical Laboratories',
        jobTitle: 'Admin Logistik & Supply Chain',
        region: 'Parung Kuda',
        rawLocation: 'Parung Kuda, Kab. Sukabumi',
        employmentType: 'Fulltime',
        salaryRange: 'Rp 4.600.000 - Rp 5.200.000',
        matchScore: 88,
        matchReason: 'Kuat pada pengendalian dokumen distribusi, pelaporan Excel, dan kepatuhan standar penyimpanan gudang.',
        matchedSkills: ['Document Control', 'Microsoft Excel', 'Routing & TMS', 'Inbound/Outbound'],
        applicationType: 'EXTERNAL_FORM',
        applicationUrl: 'https://forms.gle/contoh-novell-karir',
        isScamBlocked: false,
        scamFlags: []
      }
    },
    {
      _id: 'draft-3',
      status: 'Draf',
      isFollowUpReminded: false,
      emailSubject: 'Lamaran Kerja_Quality Control & Admin Produksi_Fachri Rizki Fadillah',
      coverLetterBody: 'Yth. Tim Rekrutmen PT Cika Surya,\n\nSaya melamar posisi Quality Control & Admin Produksi dengan latar belakang inspeksi mutu produk, kalibrasi alat ukur digital, serta pelaporan harian terstruktur.',
      presetId: { _id: 'preset-3', presetName: 'Cika Surya' },
      interviewSchedule: { dateTime: null, locationOrLink: '', prepNotes: '' },
      formCheatSheet: [
        { question: 'Pengalaman Quality Control', suggestedAnswer: 'Pengujian kadar air, inspeksi standar kualitas produk, serta pengendalian sanitasi gudang.' }
      ],
      jobId: {
        _id: 'job-3',
        companyName: 'PT Cika Surya',
        jobTitle: 'Quality Control & Admin Produksi',
        region: 'Cianjur',
        rawLocation: 'Cianjur Kota, Jawa Barat',
        employmentType: 'Fulltime',
        salaryRange: 'Rp 3.800.000 - Rp 4.300.000',
        matchScore: 84,
        matchReason: 'Lokasi dekat dengan domisili Cipanas, Cianjur dan pengalaman QC serta administrasi produksi sangat relevan.',
        matchedSkills: ['Quality Control', 'Kalibrasi Alat', 'Admin Produksi', 'MS Office'],
        applicationType: 'COMPANY_WEB',
        applicationUrl: 'https://karir.cikasurya.co.id',
        isScamBlocked: false,
        scamFlags: []
      }
    }
  ],
  expenses: [
    { draftId: 'draft-1', distanceKm: 64, estimatedMinutes: 105, estimatedFuelCostIdr: 32000, isOver70KmWarning: false, rejectionReason: '' },
    { draftId: 'draft-2', distanceKm: 48, estimatedMinutes: 80, estimatedFuelCostIdr: 24000, isOver70KmWarning: false, rejectionReason: '' },
    { draftId: 'draft-3', distanceKm: 18, estimatedMinutes: 30, estimatedFuelCostIdr: 10000, isOver70KmWarning: false, rejectionReason: '' }
  ],
  learnings: [
    {
      draftId: 'draft-1',
      isUnderstood: true,
      companySummary: 'PT Amerta Indah Otsuka memproduksi minuman kesehatan (Pocari Sweat, Soyjoy) dengan standar gudang distribusi ketat berbasis sistem SAP & FEFO.',
      fiveKeyJobdesks: [
        'Memastikan pengeluaran barang mengikuti prinsip FEFO (First Expired First Out) dan FIFO.',
        'Melakukan verifikasi fisik barang masuk/keluar terhadap dokumen Surat Jalan & PO.',
        'Menginput mutasi stok harian ke dalam sistem SAP/WMS secara real-time.',
        'Melaksanakan Stock Opname berkala dan menjaga selisih stok di bawah 0,1%.',
        'Memastikan kebersihan palet, area staging, dan kepatuhan K3 gudang.'
      ],
      technicalGlossary: [
        { term: 'FEFO', definition: 'Barang dengan tanggal kedaluwarsa terdekat dikeluarkan lebih dulu.' },
        { term: 'Stock Opname', definition: 'Penghitungan fisik persediaan gudang untuk dicocokkan dengan data sistem.' }
      ]
    },
    {
      draftId: 'draft-2',
      isUnderstood: true,
      companySummary: 'PT Novell Pharmaceutical Laboratories adalah perusahaan farmasi nasional dengan fasilitas produksi di Parung Kuda, Sukabumi.',
      fiveKeyJobdesks: [
        'Mengatur penjadwalan pengiriman barang jadi ke cabang distribusi nasional.',
        'Memeriksa kelengkapan dokumen jalan dan Berita Acara Serah Terima (BAST).',
        'Memonitor lead-time pengiriman armada ekspedisi agar sesuai SLA.',
        'Menyusun laporan biaya operasional logistik mingguan dan bulanan.',
        'Berkoordinasi dengan tim QA/QC sebelum rilis pengiriman batch produk.'
      ],
      technicalGlossary: [
        { term: 'CPOB', definition: 'Cara Pembuatan Obat yang Baik (standar mutu & penyimpanan farmasi).' },
        { term: 'Lead Time', definition: 'Total waktu dari pesanan diproses hingga barang tiba di tujuan.' }
      ]
    },
    {
      draftId: 'draft-3',
      isUnderstood: false,
      companySummary: 'PT Cika Surya bergerak di bidang manufaktur dan distribusi di wilayah Cianjur.',
      fiveKeyJobdesks: [
        'Melakukan sampling dan inspeksi kualitas bahan baku maupun barang jadi.',
        'Mencatat hasil pengujian mutu ke dalam logsheet harian.',
        'Menahan (hold) produk yang tidak memenuhi standar spesifikasi.',
        'Melakukan pengecekan berkala alat ukur operasional.',
        'Menyusun rekap laporan produksi dan reject harian.'
      ],
      technicalGlossary: [
        { term: 'QC Pass', definition: 'Status produk yang telah lolos seluruh parameter uji kualitas.' }
      ]
    }
  ],
  robotSuggestions: [
    { text: 'Lamaran Otsuka ini 95% cocok, skill FEFO kamu sudah cukup', actionLabel: 'Cek Detail Otsuka', draftId: 'draft-1' },
    { text: 'Ingatkan follow-up H+7 untuk lamaran PT Novell Pharmaceutical', actionLabel: 'Kirim Follow-Up', draftId: 'draft-2' },
    { text: 'Posisi QC PT Cika Surya hanya 18 km dari Cipanas (hemat ongkos!)', actionLabel: 'Buka Draf', draftId: 'draft-3' }
  ],
  documents: [
    { _id: 'doc-1', docType: 'CV', title: 'CV_Fachri_Rizki_Fadillah_Logistik_2026.pdf', sizeBytes: 420800, extractedText: 'Fachri Rizki Fadillah - Admin Transport Logistic, QC, SAP, TMS, FEFO' },
    { _id: 'doc-2', docType: 'SERTIFIKAT', title: 'Sertifikat_BNSP_Jaringan_Komputer.pdf', sizeBytes: 512000, extractedText: 'BNSP' },
    { _id: 'doc-3', docType: 'PAKLARING', title: 'Paklaring_WingsGroup_SindangAsih.pdf', sizeBytes: 640000, extractedText: 'Paklaring' }
  ],
  presets: [
    { _id: 'preset-1', presetName: 'Otsuka', description: 'CV ATS + KTP + Ijazah + Paklaring + Sertifikat (Kompresi <= 2MB)', mergedSizeBytes: 1625292 },
    { _id: 'preset-2', presetName: 'Novell', description: 'Bundel lengkap standar industri farmasi & logistik', mergedSizeBytes: 1740800 },
    { _id: 'preset-3', presetName: 'Cika Surya', description: 'CV + Ijazah + Transkrip + Paklaring QC', mergedSizeBytes: 1480000 }
  ],
  portals: [
    { _id: 'p-1', name: 'JobStreet Indonesia', url: 'https://id.jobstreet.com', regionTag: 'Semua' },
    { _id: 'p-2', name: 'Loker Cianjur Official', url: 'https://lokercianjur.id', regionTag: 'Cianjur' },
    { _id: 'p-3', name: 'Info Loker Karawang & Cikarang', url: 'https://lokerkarawang.id', regionTag: 'Karawang' }
  ]
};

function buildViewLocals(activeSection) {
  const section = pick(activeSection, 'dashboard');
  return {
    title: 'Jobber — Personal Pro',
    pageTitle: 'Jobber — Personal Pro',
    activeTab: section,
    activeNav: section,
    user: mockState.profile,
    profile: mockState.profile,
    origin: mockState.profile.activeOrigin,
    isEcoMode: mockState.profile.isEcoMode,
    ownerEmailHint: mockState.profile.email,
    ownerEmail: mockState.profile.email,
    ownerUsername: mockState.profile.username,
    drafts: mockState.drafts,
    quota: mockState.quota,
    metrics: mockState.metrics,
    expenses: mockState.expenses,
    learnings: mockState.learnings,
    robotSuggestions: mockState.robotSuggestions,
    documents: mockState.documents,
    presets: mockState.presets,
    portals: mockState.portals,
    history: mockState.drafts,
    interviews: [],
    notifications: [],
    error: null,
    errorMessage: null,
    message: null
  };
}

/* ==========================================================================
   RUTE AUTENTIKASI & HALAMAN UTAMA
   ========================================================================== */
app.get('/', (req, res) => {
  return res.redirect(isAuthenticated(req) ? '/dashboard' : '/login');
});

app.get('/login', (req, res) => {
  if (isAuthenticated(req)) return res.redirect('/dashboard');

  const loginPath = path.join(__dirname, 'src', 'views', 'login.ejs');
  if (fs.existsSync(loginPath) && fs.statSync(loginPath).size > 0) {
    return res.render('login', {
      title: 'Login — Jobber Personal Pro',
      pageTitle: 'Login — Jobber Personal Pro',
      error: null,
      errorMessage: null,
      message: null,
      ownerEmailHint: mockState.profile.email,
      ownerEmail: mockState.profile.email,
      ownerUsername: mockState.profile.username
    });
  }

  return res.send('<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8" /><title>Login</title></head><body><form method="POST" action="/login"><button type="submit">Masuk</button></form></body></html>');
});

function handleLoginSuccess(res) {
  res.setHeader('Set-Cookie', 'jobber_preview_auth=1; Path=/; HttpOnly; SameSite=Lax');
  return res.json({
    success: true,
    token: 'preview-jwt-token-fachri-2026',
    redirectTo: '/dashboard'
  });
}

app.post('/login', (req, res) => {
  const contentType = pick(req.headers['content-type'], '');
  const acceptHeader = pick(req.headers.accept, '');
  const wantsJson = contentType.includes('application/json') ? true : (acceptHeader.includes('application/json') ? true : Boolean(req.xhr));
  if (wantsJson) {
    return handleLoginSuccess(res);
  }
  res.setHeader('Set-Cookie', 'jobber_preview_auth=1; Path=/; HttpOnly; SameSite=Lax');
  return res.redirect('/dashboard');
});

app.post('/api/v1/auth/login', (req, res) => handleLoginSuccess(res));

app.post(['/logout', '/api/v1/auth/logout-all'], (req, res) => {
  res.setHeader('Set-Cookie', 'jobber_preview_auth=; Path=/; Max-Age=0');
  return res.json({ success: true, redirectTo: '/login' });
});

app.get('/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'jobber_preview_auth=; Path=/; Max-Age=0');
  return res.redirect('/login');
});

app.get('/dashboard', requireAuth, (req, res) => {
  const dashPath = path.join(__dirname, 'src', 'views', 'dashboard.ejs');
  if (!fs.existsSync(dashPath) ? true : fs.statSync(dashPath).size === 0) {
    return res.send('<h2>File <code>src/views/dashboard.ejs</code> masih kosong.</h2>');
  }
  const tabParam = pick(req.query.tab, 'dashboard');
  return res.render('dashboard', buildViewLocals(tabParam));
});

/* Rute Dinamis untuk Semua Halaman Lain (documents, interview, history, portals, dll.) */
app.get('/:page', requireAuth, (req, res, next) => {
  const page = req.params.page;
  if (page.startsWith('api') ? true : (page.startsWith('public') ? true : page.includes('.'))) {
    return next();
  }

  const targetEjs = path.join(__dirname, 'src', 'views', page + '.ejs');
  if (fs.existsSync(targetEjs) && fs.statSync(targetEjs).size > 0) {
    return res.render(page, buildViewLocals(page));
  }

  const dashPath = path.join(__dirname, 'src', 'views', 'dashboard.ejs');
  if (fs.existsSync(dashPath) && fs.statSync(dashPath).size > 0) {
    return res.render('dashboard', buildViewLocals(page));
  }

  return next();
});

/* ==========================================================================
   ENDPOINT SIMULASI API INTERAKTIF
   ========================================================================== */
app.get('/api/v1/sync/state', (req, res) => res.json({ success: true, state: mockState }));

app.post('/api/v1/jobs/quick-capture', (req, res) => {
  const ts = Date.now();
  const newId = 'draft-' + ts;
  const jobId = 'job-' + ts;
  mockState.drafts.unshift({
    _id: newId,
    status: 'Draf',
    isFollowUpReminded: false,
    emailSubject: 'Lamaran Kerja_Warehouse & Logistics_Fachri Rizki Fadillah',
    coverLetterBody: 'Yth. HRD Perusahaan,\n\nSaya Fachri Rizki Fadillah bermaksud melamar posisi yang dibuka sesuai kualifikasi pengalaman Gudang, QC, dan SAP/TMS saya.',
    presetId: { _id: 'preset-1', presetName: 'Otsuka' },
    interviewSchedule: { dateTime: null, locationOrLink: '', prepNotes: '' },
    formCheatSheet: [{ question: 'Keahlian Utama', suggestedAnswer: 'FEFO, SAP/TMS, Stock Opname, Excel' }],
    jobId: {
      _id: jobId,
      companyName: 'PT Hasil Scan Poster AI',
      jobTitle: 'Staff Warehouse & Admin Logistik',
      region: 'Karawang',
      rawLocation: 'Kawasan Surya Cipta, Karawang',
      employmentType: 'Fulltime',
      salaryRange: 'Rp 5.200.000 - Rp 5.700.000',
      matchScore: 91,
      matchReason: 'Hasil ekstraksi AI menunjukkan kecocokan tinggi dengan pengalaman logistik dan QC.',
      matchedSkills: ['FEFO', 'SAP/TMS', 'Warehouse'],
      applicationType: 'EMAIL',
      applicationUrl: '',
      isScamBlocked: false,
      scamFlags: []
    }
  });
  mockState.expenses.push({ draftId: newId, distanceKm: 68, estimatedMinutes: 110, estimatedFuelCostIdr: 34000, isOver70KmWarning: false, rejectionReason: '' });
  mockState.learnings.push({
    draftId: newId,
    isUnderstood: false,
    companySummary: 'Perusahaan manufaktur kawasan industri Karawang.',
    fiveKeyJobdesks: ['Kontrol stok masuk/keluar', 'Input SAP/WMS', 'Stock opname berkala', 'Verifikasi Surat Jalan', 'Menjaga standar K3'],
    technicalGlossary: [{ term: 'FIFO', definition: 'First In First Out.' }]
  });
  mockState.metrics.totalApplications += 1;
  res.json({ success: true, message: 'Poster berhasil diekstrak!' });
});

app.post('/api/v1/drafts/:id/learning-ack', (req, res) => {
  const body = req.body || {};
  const item = mockState.learnings.find((l) => l.draftId === req.params.id);
  if (item) item.isUnderstood = Boolean(body.isUnderstood);
  res.json({ success: true });
});

app.post('/api/v1/drafts/:id/send-email', (req, res) => {
  const body = req.body || {};
  const draft = mockState.drafts.find((d) => d._id === req.params.id);
  if (draft) {
    draft.status = 'Queued_Email';
    if (body.emailSubject) draft.emailSubject = body.emailSubject;
    if (body.coverLetterBody) draft.coverLetterBody = body.coverLetterBody;
  }
  res.json({ success: true, message: 'Email lamaran masuk antrean anti-banned (jeda acak 2–5 menit)!' });
});

app.post('/api/v1/drafts/:id/follow-up', (req, res) => {
  const draft = mockState.drafts.find((d) => d._id === req.params.id);
  if (draft) {
    draft.isFollowUpReminded = false;
    draft.status = 'Follow-Up Terkirim';
  }
  res.json({ success: true, message: 'Email follow-up H+7 berhasil dijadwalkan!' });
});

app.post('/api/v1/drafts/:id/mark-submitted', (req, res) => {
  const body = req.body || {};
  const draft = mockState.drafts.find((d) => d._id === req.params.id);
  if (draft) {
    draft.status = body.channel === 'COMPANY_WEB' ? 'Applied via Company Web' : 'Applied via Form';
  }
  res.json({ success: true });
});

app.patch('/api/v1/drafts/:id', (req, res) => {
  const body = req.body || {};
  const draft = mockState.drafts.find((d) => d._id === req.params.id);
  if (draft) {
    if (body.status) draft.status = body.status;
    if (body.interviewSchedule) draft.interviewSchedule = body.interviewSchedule;
  }
  if (body.rejectionReason !== undefined) {
    const exp = mockState.expenses.find((e) => e.draftId === req.params.id);
    if (exp) exp.rejectionReason = body.rejectionReason;
  }
  res.json({ success: true });
});

app.post('/api/v1/profile/origin', (req, res) => {
  const body = req.body || {};
  mockState.profile.activeOrigin = {
    label: pick(body.label, 'Lokasi Kustom'),
    lat: body.lat,
    lng: body.lng,
    mode: pick(body.mode, 'custom_pin')
  };
  res.json({ success: true });
});

app.post('/api/v1/profile/eco-mode', (req, res) => {
  const body = req.body || {};
  mockState.profile.isEcoMode = Boolean(body.isEcoMode);
  res.json({ success: true });
});

app.post('/api/v1/documents/upload', (req, res) => {
  mockState.documents.push({
    _id: 'doc-' + Date.now(),
    docType: 'SERTIFIKAT',
    title: 'Dokumen_Baru_Terunggah.pdf',
    sizeBytes: 385000,
    extractedText: 'Teks berhasil diekstrak'
  });
  res.json({ success: true });
});

app.delete('/api/v1/documents/:id', (req, res) => {
  mockState.documents = mockState.documents.filter((d) => d._id !== req.params.id);
  res.json({ success: true });
});

app.post('/api/v1/presets', (req, res) => {
  const body = req.body || {};
  mockState.presets.push({
    _id: 'preset-' + Date.now(),
    presetName: pick(body.presetName, 'Preset Baru'),
    description: pick(body.description, 'Bundel PDF terkompresi <= 2MB'),
    mergedSizeBytes: 1520000
  });
  res.json({ success: true });
});

app.post('/api/v1/presets/:id/compile', (req, res) => {
  const preset = mockState.presets.find((p) => p._id === req.params.id);
  if (preset) preset.mergedSizeBytes = 1580000;
  res.json({ success: true });
});

app.get('/api/v1/presets/:id/download', (req, res) => {
  res.type('application/pdf').send('%PDF-1.4\n% Preview Bundel Lamaran Fachri Rizki Fadillah (<= 2MB)\n%%EOF');
});

app.post('/api/v1/portals', (req, res) => {
  const body = req.body || {};
  mockState.portals.push({
    _id: 'p-' + Date.now(),
    name: pick(body.name, 'Portal Baru'),
    url: pick(body.url, 'https://example.com'),
    regionTag: pick(body.regionTag, 'Semua')
  });
  res.json({ success: true });
});

app.delete('/api/v1/portals/:id', (req, res) => {
  mockState.portals = mockState.portals.filter((p) => p._id !== req.params.id);
  res.json({ success: true });
});

app.post('/api/v1/interview/start', (req, res) => {
  const body = req.body || {};
  const comp = pick(body.companyName, 'perusahaan kami');
  const role = pick(body.jobTitle, 'ini');
  res.json({
    success: true,
    session: {
      _id: 'int-' + Date.now(),
      questions: [
        { questionNumber: 1, questionText: 'Ceritakan pengalaman Anda mengelola stok FEFO/FIFO yang relevan untuk ' + comp + '?' },
        { questionNumber: 2, questionText: 'Bagaimana cara Anda menangani selisih stok saat proses Stock Opname berlangsung?' },
        { questionNumber: 3, questionText: 'Sistem ERP atau Warehouse Management System apa saja yang pernah Anda operasikan?' },
        { questionNumber: 4, questionText: 'Bagaimana langkah Anda memastikan ketepatan jadwal pengiriman armada (On-Time Delivery)?' },
        { questionNumber: 5, questionText: 'Mengapa Anda tertarik melamar posisi ' + role + '?' }
      ]
    }
  });
});

app.post('/api/v1/interview/:id/answer', (req, res) => {
  const body = req.body || {};
  const ans = pick(body.userAnswer, '').trim();
  const score = ans.length > 40 ? 92 : 78;
  res.json({
    success: true,
    session: {
      questions: Array.from({ length: 5 }, (_, i) => ({
        score: i === body.questionIndex ? score : 0,
        aiFeedback: 'Jawaban terstruktur! Tambahkan metrik pencapaian konkret (misal: 95% on-time delivery atau selisih stok < 0,1%).'
      }))
    }
  });
});

app.post('/api/v1/autofill/map', (req, res) => {
  const body = req.body || {};
  const fields = Array.isArray(body.fields) ? body.fields : [];
  const mappings = fields.map((f) => {
    const hint = `${f.name || ''} ${f.label || ''} ${f.placeholder || ''}`.toLowerCase();
    let value = '';
    if (hint.includes('nama') || hint.includes('name')) value = mockState.profile.fullName;
    else if (hint.includes('email')) value = mockState.profile.email;
    else if (hint.includes('domisili') || hint.includes('alamat') || hint.includes('kota')) value = 'Cipanas, Cianjur, Jawa Barat';
    else if (hint.includes('pengalaman') || hint.includes('skill')) value = 'Admin Transport Logistic (SAP/TMS), Quality Control, FEFO/FIFO, Stock Opname';
    return { selector: f.selector, value };
  });
  res.json({
    success: true,
    mappings,
    recommendedPreset: {
      downloadUrl: '/api/v1/presets/preset-1/download',
      filename: 'Bundel_Lamaran_Fachri_Rizki_Fadillah.pdf'
    }
  });
});

app.post('/api/v1/robot/ask', (req, res) => {
  const body = req.body || {};
  const q = pick(body.question, '').toLowerCase();
  let reply = 'Lamaran PT Amerta Indah Otsuka punya kecocokan tertinggi (95%) dengan pengalaman FEFO & SAP kamu.';
  let draftId = 'draft-1';
  let actionLabel = 'Buka Otsuka';

  if (q.includes('ongkos') ? true : (q.includes('jarak') ? true : q.includes('dekat'))) {
    reply = 'PT Cika Surya di Cianjur hanya berjarak 18 km (~30 menit, estimasi bensin Rp 10.000) dari Cipanas.';
    draftId = 'draft-3';
    actionLabel = 'Cek Cika Surya';
  } else if (q.includes('follow') ? true : q.includes('novell')) {
    reply = 'Lamaran ke PT Novell Pharmaceutical (Parung Kuda) sudah masuk jadwal pengingat follow-up H+7.';
    draftId = 'draft-2';
    actionLabel = 'Cek Novell';
  } else if (q.includes('interview') ? true : q.includes('wawancara')) {
    reply = 'Gunakan metode STAR saat latihan 5 pertanyaan Interview HRD agar skor jawaban tembus > 90.';
  }

  res.json({ success: true, reply, draftId, actionLabel });
});

server.listen(PORT, () => {
  console.log('\n=======================================================');
  console.log('  Jobber Preview Server berjalan di: http://localhost:' + PORT);
  console.log('  1. Buka http://localhost:' + PORT + '/login');
  console.log('  2. Semua halaman & tab dashboard kini aktif');
  console.log('=======================================================\n');
});