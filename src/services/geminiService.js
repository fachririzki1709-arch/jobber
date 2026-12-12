const { GoogleGenerativeAI } = require('@google/generative-ai');

const genAI = process.env.GEMINI_API_KEY
  ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY)
  : null;

const TARGET_REGIONS = ['Cianjur', 'Karawang', 'Cikarang', 'Cikampek', 'Sukabumi', 'Parung Kuda'];

// Normalisasi daerah lokal otomatis (FR-01 & FR-04)
function normalizeRegion(rawText = '') {
  const text = rawText.toLowerCase();
  if (text.includes('cianjur') || text.includes('cipanas') || text.includes('ciranjang') || text.includes('cikalong')) return 'Cianjur';
  if (text.includes('karawang') || text.includes('kiic') || text.includes('surya cipta') || text.includes('klari') || text.includes('telukjambe')) return 'Karawang';
  if (text.includes('cikarang') || text.includes('jababeka') || text.includes('mm2100') || text.includes('ejip') || text.includes('delta silicon') || text.includes('bekasi')) return 'Cikarang';
  if (text.includes('cikampek') || text.includes('bic') || text.includes('bukit indah') || text.includes('purwakarta')) return 'Cikampek';
  if (text.includes('parung kuda') || text.includes('parungkuda') || text.includes('cicurug') || text.includes('cibadak')) return 'Parung Kuda';
  if (text.includes('sukabumi')) return 'Sukabumi';
  return 'Lainnya';
}

// Koordinat pusat kawasan industri/kota tujuan untuk kalkulasi FR-19
function getDefaultRegionCoords(region) {
  const map = {
    'Cianjur': { lat: -6.8168, lng: 107.1425 },
    'Karawang': { lat: -6.3227, lng: 107.3376 },
    'Cikarang': { lat: -6.3006, lng: 107.1528 },
    'Cikampek': { lat: -6.4167, lng: 107.4556 },
    'Sukabumi': { lat: -6.9277, lng: 106.9300 },
    'Parung Kuda': { lat: -6.8475, lng: 106.7628 },
    'Lainnya': { lat: -6.5971, lng: 106.8060 }
  };
  return map[region] || map['Lainnya'];
}

// Deteksi cepat kata kunci Anti-Scam lokal + AI (FR-11)
function quickScamCheck(text = '') {
  const lower = text.toLowerCase();
  const redFlags = [];
  if (/biaya\s*admin|administrasi\s*awal|transfer\s*biaya|uang\s*seragam|uang\s*tes|akomodasi\s*dikembalikan/.test(lower)) {
    redFlags.push('Terdeteksi permintaan biaya admin / transfer uang');
  }
  if (/bit\.ly\/.*wa|admin\s*recruitment\s*wa\s*berbayar/.test(lower)) {
    redFlags.push('Tautan atau kontak rekrutmen mencurigakan');
  }
  return redFlags;
}

function safeJsonParse(rawText, fallback) {
  try {
    const cleaned = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
    return JSON.parse(cleaned);
  } catch (e) {
    return fallback;
  }
}

// FR-01: Ekstrak Poster Loker (Gambar / Teks / URL) via Gemini 1.5 Flash Vision
async function parseJobPosterOrText({ imageBuffer, mimeType, rawText, sourceUrl }) {
  const localFlags = quickScamCheck(rawText || '');

  if (!genAI) {
    const region = normalizeRegion(rawText || 'Cianjur');
    return {
      companyName: 'PT Amerta Indah Otsuka',
      jobTitle: 'Staff Gudang & Logistik',
      rawLocation: region,
      region,
      applicationType: (sourceUrl || '').includes('forms.') ? 'EXTERNAL_FORM' : 'EMAIL',
      targetEmail: 'recruitment@example.co.id',
      applicationUrl: sourceUrl || '',
      mandatorySubjectRule: '',
      employmentType: 'Fulltime',
      salaryRange: 'Rp 4,5 - 5,5 juta/bulan',
      qualifications: ['Min. SMA/SMK Sederajat', 'Memahami sistem FEFO/FIFO & SAP', 'Teliti & siap kerja shift'],
      rawDescription: rawText || 'Posisi Staff Gudang mengelola inbound/outbound barang dan stok FEFO.',
      scamFlags: localFlags
    };
  }

  const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
  const prompt = `Ekstrak informasi lowongan kerja dari gambar poster atau teks berikut menjadi JSON murni tanpa markdown:
{
  "companyName": "Nama Perusahaan",
  "jobTitle": "Posisi Lowongan",
  "rawLocation": "Alamat/Kota penempatan",
  "region": "Pilih satu: Cianjur | Karawang | Cikarang | Cikampek | Sukabumi | Parung Kuda | Lainnya",
  "applicationType": "EMAIL | EXTERNAL_FORM | COMPANY_WEB",
  "targetEmail": "email HRD jika ada, kosong jika tidak",
  "applicationUrl": "URL form/web jika ada",
  "mandatorySubjectRule": "Format subjek wajib jika tertulis di poster, kosong jika tidak",
  "employmentType": "Fulltime / Kontrak",
  "salaryRange": "Estimasi gaji jika tercantum atau Kompetitif",
  "qualifications": ["poin 1", "poin 2"],
  "rawDescription": "Ringkasan tugas & detail loker",
  "scamFlags": ["isi jika ada indikasi penipuan / biaya admin, kosong [] jika aman"]
}
Teks tambahan: ${rawText || ''}
URL: ${sourceUrl || ''}`;

  const parts = [prompt];
  if (imageBuffer && mimeType) {
    parts.push({
      inlineData: {
        data: imageBuffer.toString('base64'),
        mimeType
      }
    });
  }

  const result = await model.generateContent(parts);
  const parsed = safeJsonParse(result.response.text(), {});
  const region = TARGET_REGIONS.includes(parsed.region)
    ? parsed.region
    : normalizeRegion(`${parsed.rawLocation || ''} ${rawText || ''}`);

  return {
    companyName: parsed.companyName || 'Perusahaan Tanpa Nama',
    jobTitle: parsed.jobTitle || 'Staff Gudang / Logistik',
    rawLocation: parsed.rawLocation || region,
    region,
    applicationType: ['EMAIL', 'EXTERNAL_FORM', 'COMPANY_WEB'].includes(parsed.applicationType)
      ? parsed.applicationType
      : 'EMAIL',
    targetEmail: parsed.targetEmail || '',
    applicationUrl: parsed.applicationUrl || sourceUrl || '',
    mandatorySubjectRule: parsed.mandatorySubjectRule || '',
    employmentType: parsed.employmentType || 'Fulltime',
    salaryRange: parsed.salaryRange || 'Kompetitif',
    qualifications: Array.isArray(parsed.qualifications) ? parsed.qualifications : [],
    rawDescription: parsed.rawDescription || rawText || '',
    scamFlags: [...new Set([...localFlags, ...(Array.isArray(parsed.scamFlags) ? parsed.scamFlags : [])])]
  };
}

// FR-07, FR-08, FR-10, FR-11: Evaluasi Kecocokan (>75), Anti-Scam, Surat Lamaran & 5 Jobdesk Learning Gate
async function evaluateJobAndGeneratePack({ jobData, profile, cvText, isEcoMode = false }) {
  const combinedText = `${jobData.companyName} ${jobData.jobTitle} ${jobData.rawDescription} ${(jobData.qualifications || []).join(' ')}`;
  const localScam = quickScamCheck(combinedText);

  if (!genAI) {
    const isScam = localScam.length > 0;
    const score = isScam ? 15 : 92;
    return {
      matchScore: score,
      matchReason: isScam
        ? 'Diblokir otomatis karena terdeteksi indikasi pungutan biaya admin.'
        : `Pengalaman logistik, SAP/TMS, dan kontrol stok FEFO sangat sesuai untuk ${jobData.jobTitle} di ${jobData.companyName}.`,
      matchedSkills: ['Manajemen Inventori', 'FEFO', 'SAP & TMS', 'Data Entry'],
      missingSkills: [],
      scamScore: isScam ? 95 : 5,
      scamFlags: localScam,
      isScamBlocked: isScam,
      recommendedPresetName: jobData.companyName.toLowerCase().includes('novell')
        ? 'Novell'
        : jobData.companyName.toLowerCase().includes('cika')
          ? 'Cika Surya'
          : 'Otsuka',
      emailSubject: jobData.mandatorySubjectRule || `Lamaran Pekerjaan - ${jobData.jobTitle} - ${profile.fullName}`,
      coverLetterBody: `Yth. Bapak/Ibu HRD ${jobData.companyName},\n\nDengan hormat,\nSaya yang bertanda tangan di bawah ini, ${profile.fullName}, bermaksud mengajukan lamaran pekerjaan untuk posisi ${jobData.jobTitle} di ${jobData.companyName}.\n\nSaya memiliki pengalaman kerja di bidang administrasi transportasi logistik (SAP/TMS) di PT Cianjur Alam Utama (Wings Group) serta Quality Control & Inbound/Outbound di PT Sindang Asih Makmur, terbiasa mengelola akurasi stok (FEFO/FIFO), dokumen pengiriman, dan standar operasional gudang.\n\nSebagai bahan pertimbangan, saya lampirkan bundel dokumen lengkap (CV, KTP, Ijazah, Transkrip, Sertifikat, dan Paklaring) dalam 1 file PDF terkompresi.\n\nHormat saya,\n${profile.fullName}\n${profile.phone}`,
      companySummary: `${jobData.companyName} bergerak di sektor manufaktur/distribusi yang membutuhkan ketelitian alur keluar-masuk barang dan kepatuhan standar operasional.`,
      fiveKeyJobdesks: [
        'Memeriksa kesesuaian fisik barang masuk (inbound) dan keluar (outbound) terhadap Surat Jalan & sistem.',
        'Menerapkan metode rotasi stok FEFO (First Expired, First Out) dan FIFO secara disiplin.',
        'Melakukan pencatatan mutasi stok harian secara akurat ke dalam sistem ERP/SAP & Microsoft Excel.',
        'Melaksanakan Stock Opname berkala dan memastikan selisih stok nol (zero discrepancy).',
        'Menjaga kebersihan area penyimpanan (5R/GMP/CPOB) dan keselamatan kerja gudang.'
      ],
      technicalGlossary: [
        { term: 'FEFO', definition: 'First Expired, First Out — Barang dengan tanggal kedaluwarsa terdekat wajib dikeluarkan lebih dulu.' },
        { term: 'SAP', definition: 'Systems, Applications & Products — Perangkat lunak ERP untuk pencatatan transaksi inventori dan logistik.' },
        { term: 'CPOB', definition: 'Cara Pembuatan Obat yang Baik — Standar ketat mutu, sanitasi, dan penyimpanan pada industri farmasi.' }
      ],
      formCheatSheet: [
        { question: 'Nama Lengkap', suggestedAnswer: profile.fullName },
        { question: 'Email Aktif', suggestedAnswer: profile.email },
        { question: 'Nomor WhatsApp', suggestedAnswer: profile.phone },
        { question: 'Domisili Saat Ini', suggestedAnswer: profile.address },
        { question: 'Pendidikan Terakhir', suggestedAnswer: profile.education },
        { question: 'Pengalaman Relevan', suggestedAnswer: profile.experienceSummary },
        { question: 'Motivasi Melamar', suggestedAnswer: profile.standardEssays?.motivation || '' }
      ]
    };
  }

  const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
  const cvContext = isEcoMode ? (cvText || '').slice(0, 1200) : (cvText || '').slice(0, 3500);

  const prompt = `Anda adalah asisten rekrutmen & anti-scam pribadi untuk ${profile.fullName}.
Evaluasi lowongan berikut terhadap profil kandidat dan kembalikan JSON murni:
Profil Kandidat:
- Nama: ${profile.fullName}
- Pendidikan: ${profile.education}
- Keahlian: ${(profile.skills || []).join(', ')}
- Ringkasan Pengalaman: ${profile.experienceSummary}
- Teks CV: ${cvContext}

Lowongan Target:
- Perusahaan: ${jobData.companyName}
- Posisi: ${jobData.jobTitle}
- Daerah: ${jobData.region} (${jobData.rawLocation})
- Aturan Subjek Wajib: ${jobData.mandatorySubjectRule || 'Tidak ada'}
- Deskripsi & Kualifikasi: ${combinedText}

Kembalikan JSON persis dengan kunci:
{
  "matchScore": 0-100,
  "matchReason": "Alasan singkat kecocokan",
  "matchedSkills": ["skill cocok 1", "skill cocok 2"],
  "missingSkills": ["skill kurang jika ada"],
  "scamScore": 0-100,
  "scamFlags": ["alasan jika scam, [] jika aman"],
  "isScamBlocked": true/false (true jika ada biaya admin / penipuan / scamScore >= 60),
  "recommendedPresetName": "Otsuka | Novell | Cika Surya",
  "emailSubject": "Patuhi mandatorySubjectRule 100% jika ada, atau 'Lamaran Pekerjaan - ${jobData.jobTitle} - ${profile.fullName}'",
  "coverLetterBody": "Surat lamaran bahasa Indonesia profesional, natural, menyebut lampiran PDF lengkap",
  "companySummary": "Profil singkat bidang industri perusahaan",
  "fiveKeyJobdesks": ["Jobdesk 1", "Jobdesk 2", "Jobdesk 3", "Jobdesk 4", "Jobdesk 5"],
  "technicalGlossary": [
    {"term": "FEFO", "definition": "Arti singkat"},
    {"term": "SAP", "definition": "Arti singkat"},
    {"term": "CPOB", "definition": "Arti singkat"}
  ],
  "formCheatSheet": [
    {"question": "Nama Lengkap", "suggestedAnswer": "${profile.fullName}"},
    {"question": "Domisili", "suggestedAnswer": "${profile.address}"},
    {"question": "Pendidikan", "suggestedAnswer": "${profile.education}"},
    {"question": "Ringkasan Pengalaman & Keahlian", "suggestedAnswer": "Jawaban ringkas siap tempel"}
  ]
}`;

  const result = await model.generateContent(prompt);
  const parsed = safeJsonParse(result.response.text(), {});
  const mergedScamFlags = [...new Set([...localScam, ...(Array.isArray(parsed.scamFlags) ? parsed.scamFlags : [])])];
  const isScamBlocked = Boolean(parsed.isScamBlocked) || mergedScamFlags.length > 0 || (parsed.scamScore || 0) >= 60;

  return {
    matchScore: isScamBlocked ? 0 : Math.min(100, Math.max(0, Number(parsed.matchScore) || 80)),
    matchReason: parsed.matchReason || 'Sesuai dengan latar belakang Gudang, Logistik, dan Admin.',
    matchedSkills: Array.isArray(parsed.matchedSkills) ? parsed.matchedSkills : ['Manajemen Inventori', 'FEFO', 'Data Entry'],
    missingSkills: Array.isArray(parsed.missingSkills) ? parsed.missingSkills : [],
    scamScore: isScamBlocked ? Math.max(85, Number(parsed.scamScore) || 90) : (Number(parsed.scamScore) || 5),
    scamFlags: mergedScamFlags,
    isScamBlocked,
    recommendedPresetName: parsed.recommendedPresetName || 'Otsuka',
    emailSubject: jobData.mandatorySubjectRule || parsed.emailSubject || `Lamaran Pekerjaan - ${jobData.jobTitle} - ${profile.fullName}`,
    coverLetterBody: parsed.coverLetterBody || `Yth. HRD ${jobData.companyName},\n\nSaya ${profile.fullName} bermaksud melamar posisi ${jobData.jobTitle}.`,
    companySummary: parsed.companySummary || `${jobData.companyName} beroperasi di bidang industri dan distribusi.`,
    fiveKeyJobdesks: Array.isArray(parsed.fiveKeyJobdesks) && parsed.fiveKeyJobdesks.length > 0
      ? parsed.fiveKeyJobdesks.slice(0, 5)
      : ['Kontrol barang masuk & keluar', 'Penerapan stok FEFO/FIFO', 'Input data inventori SAP/Excel', 'Stock Opname berkala', 'Menjaga standar 5R/K3 gudang'],
    technicalGlossary: Array.isArray(parsed.technicalGlossary) ? parsed.technicalGlossary : [],
    formCheatSheet: Array.isArray(parsed.formCheatSheet) ? parsed.formCheatSheet : []
  };
}

// FR-22: AI Semantic Field Mapper untuk Smart Company Website Autofill
async function mapWebFormFields({ fields, profile, cvText }) {
  if (!genAI) {
    return fields.map((f) => {
      const hint = `${f.label || ''} ${f.name || ''} ${f.placeholder || ''}`.toLowerCase();
      let value = '';
      if (hint.includes('nama') || hint.includes('name')) value = profile.fullName;
      else if (hint.includes('email')) value = profile.email;
      else if (hint.includes('hp') || hint.includes('telp') || hint.includes('phone') || hint.includes('wa')) value = profile.phone;
      else if (hint.includes('alamat') || hint.includes('address') || hint.includes('domisili')) value = profile.address;
      else if (hint.includes('pendidikan') || hint.includes('education') || hint.includes('sekolah')) {
        if (Array.isArray(f.options) && f.options.length > 0) {
          const match = f.options.find(o => /sma|smk|slta/i.test(o));
          value = match || f.options[0];
        } else {
          value = profile.education;
        }
      } else if (hint.includes('pengalaman') || hint.includes('experience') || hint.includes('tentang') || hint.includes('motivasi')) {
        value = profile.standardEssays?.motivation || profile.experienceSummary;
      } else if (hint.includes('gaji') || hint.includes('salary')) {
        value = profile.standardEssays?.salaryExpectation || 'UMK';
      }
      return {
        selector: f.selector,
        fieldKey: f.name || f.id || f.label,
        labelHint: f.label || f.placeholder || f.name,
        value
      };
    });
  }

  const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
  const prompt = `Petakan array field formulir website karier berikut ke data kandidat Fachri Rizki Fadillah.
Jika field bertipe select/radio dengan array "options", pilih nilai opsi yang paling mendekati (misal SMKN 1 Cianjur -> "SMA / SMK Sederajat").
Data Kandidat: ${JSON.stringify({
    fullName: profile.fullName,
    email: profile.email,
    phone: profile.phone,
    address: profile.address,
    education: profile.education,
    experienceSummary: profile.experienceSummary,
    essays: profile.standardEssays,
    cvSnippet: (cvText || '').slice(0, 1500)
  })}
Fields DOM: ${JSON.stringify(fields)}
Kembalikan JSON array murni: [{"selector": "...", "fieldKey": "...", "labelHint": "...", "value": "..."}]`;

  const result = await model.generateContent(prompt);
  const mapped = safeJsonParse(result.response.text(), []);
  return Array.isArray(mapped) ? mapped : [];
}

// FR-18: Simulasi Interview HRD AI (5 Pertanyaan & Evaluasi Skor 0-100)
async function generateInterviewQuestions({ companyName, jobTitle }) {
  if (!genAI) {
    return [
      `Ceritakan pengalaman Anda dalam menangani alur barang masuk dan keluar di gudang untuk posisi ${jobTitle} di ${companyName}.`,
      'Bagaimana cara Anda menerapkan metode FEFO dan FIFO agar tidak ada barang kedaluwarsa atau menumpuk?',
      'Pernahkah Anda menemukan selisih saat melakukan Stock Opname? Langkah investigasi apa yang Anda lakukan?',
      'Seberapa mahir Anda menggunakan Microsoft Excel (VLOOKUP, PivotTable) atau sistem SAP/TMS untuk laporan harian?',
      'Bagaimana sikap Anda ketika menghadapi jadwal pengiriman mendadak menjelang akhir jam shift?'
    ];
  }

  const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
  const prompt = `Bertindaklah sebagai HRD ${companyName}. Buat 5 pertanyaan wawancara kerja paling relevan untuk posisi ${jobTitle} bagi kandidat berpengalaman Logistik/Gudang/QC. Kembalikan JSON array string murni: ["q1","q2","q3","q4","q5"].`;
  const result = await model.generateContent(prompt);
  const qs = safeJsonParse(result.response.text(), []);
  return Array.isArray(qs) && qs.length > 0 ? qs.slice(0, 5) : ['Ceritakan pengalaman kerja logistik/gudang Anda.'];
}

async function evaluateInterviewAnswer({ companyName, jobTitle, questionText, userAnswer }) {
  if (!genAI) {
    const wordCount = (userAnswer || '').trim().split(/\s+/).length;
    const score = Math.min(96, Math.max(60, 65 + wordCount));
    return {
      score,
      aiFeedback: 'Jawaban sudah terstruktur dan relevan dengan operasional gudang. Tambahkan metrik kuantitatif (misal akurasi stok 99,8% atau ketepatan pengiriman 95%) agar lebih meyakinkan HRD.'
    };
  }

  const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
  const prompt = `Nilai jawaban kandidat melamar posisi ${jobTitle} di ${companyName}.
Pertanyaan HRD: "${questionText}"
Jawaban Kandidat: "${userAnswer}"
Kembalikan JSON murni: {"score": 0-100, "aiFeedback": "Saran perbaikan konkret 2 kalimat"}`;

  const result = await model.generateContent(prompt);
  const parsed = safeJsonParse(result.response.text(), { score: 82, aiFeedback: 'Jawaban cukup baik, pertahankan struktur STAR.' });
  return {
    score: Math.min(100, Math.max(0, Number(parsed.score) || 80)),
    aiFeedback: parsed.aiFeedback || 'Jawaban baik dan relevan.'
  };
}

// FR-23: Proactive 3D AI Robot Coach Suggestions
function buildProactiveRobotSuggestions({ drafts = [], expenses = [] }) {
  const suggestions = [];
  const expenseMap = new Map(expenses.map(e => [String(e.draftId), e]));

  for (const d of drafts) {
    const job = d.jobId;
    if (!job) continue;
    const exp = expenseMap.get(String(d._id));

    if (job.isScamBlocked) {
      suggestions.push({
        id: `scam-${d._id}`,
        type: 'scam_alert',
        priority: 1,
        draftId: String(d._id),
        text: `Waspada! Lowongan ${job.companyName} terdeteksi meminta biaya admin, tombol kirim sudah kukunci!`,
        actionLabel: 'Lihat Detail Blokir'
      });
      continue;
    }

    if (d.isFollowUpReminded && ['Terkirim', 'Applied via Form', 'Applied via Company Web'].includes(d.status)) {
      suggestions.push({
        id: `followup-${d._id}`,
        type: 'followup_h7',
        priority: 2,
        draftId: String(d._id),
        text: `Ingatkan follow-up H+7 untuk lamaran ${job.jobTitle} di ${job.companyName}.`,
        actionLabel: 'Salin Pesan Follow-Up'
      });
    }

    if (exp && exp.isOver70KmWarning) {
      suggestions.push({
        id: `dist-${d._id}`,
        type: 'distance_warning',
        priority: 3,
        draftId: String(d._id),
        text: `Hati-hati, jarak ke ${job.companyName} (${job.region}) ${exp.distanceKm} km (> 70 km) dari lokasi kamu.`,
        actionLabel: 'Cek Ongkos & Rute'
      });
    }

    if (job.matchScore >= 85 && ['Baru', 'Draf'].includes(d.status)) {
      const skillHighlight = (job.matchedSkills && job.matchedSkills[0]) ? job.matchedSkills[0] : 'FEFO';
      suggestions.push({
        id: `match-${d._id}`,
        type: 'high_match',
        priority: 4,
        draftId: String(d._id),
        text: `Lamaran ${job.companyName} ini ${job.matchScore}% cocok, skill ${skillHighlight} kamu sudah cukup!`,
        actionLabel: 'Buka Draf & Kirim'
      });
    }
  }

  if (suggestions.length === 0) {
    suggestions.push({
      id: 'default-coach',
      type: 'coach_ready',
      priority: 5,
      draftId: null,
      text: 'Halo Fachri! Semua sistem sinkronisasi Web & HP aktif. Siap memindai loker baru hari ini?',
      actionLabel: 'Quick Capture Poster'
    });
  }

  return suggestions.sort((a, b) => a.priority - b.priority);
}

module.exports = {
  TARGET_REGIONS,
  normalizeRegion,
  getDefaultRegionCoords,
  parseJobPosterOrText,
  evaluateJobAndGeneratePack,
  mapWebFormFields,
  generateInterviewQuestions,
  evaluateInterviewAnswer,
  buildProactiveRobotSuggestions
};