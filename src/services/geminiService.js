const { GoogleGenerativeAI } = require('@google/generative-ai');

function hasValidGeminiApiKey() {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  return key.startsWith('AIza') && key.length >= 30;
}

const genAI = hasValidGeminiApiKey()
  ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY.trim())
  : null;

const TARGET_REGIONS = ['Cianjur', 'Karawang', 'Cikarang', 'Cikampek', 'Sukabumi', 'Parung Kuda'];

// Daftar model Gemini Flash / Multimodal aktif di Google AI Studio API
const ACTIVE_GEMINI_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
];

function getResolvedModelList() {
  const envModel = (process.env.GEMINI_MODEL || '').trim();
  const isRetiredOrInvalid = /1\.0|1\.5|3\.5|3\.6|3\.8|4-hydrogen|argon/i.test(envModel);
  if (envModel && !isRetiredOrInvalid) {
    return [envModel, ...ACTIVE_GEMINI_MODELS.filter(m => m !== envModel)];
  }
  return ACTIVE_GEMINI_MODELS;
}

// Helper pemanggil Gemini API dengan timeout & auto-fallback antar model aktif
async function generateContentWithFallback(parts, generationConfig = null) {
  if (!genAI) {
    throw new Error('GEMINI_API_KEY belum valid (pastikan diawali AIzaSy...).');
  }

  const models = getResolvedModelList();
  let lastError = null;

  for (const modelName of models) {
    try {
      const modelOptions = generationConfig
        ? { model: modelName, generationConfig }
        : { model: modelName };
      const model = genAI.getGenerativeModel(modelOptions);
      const result = await model.generateContent(parts, { timeout: 25000 });
      return result.response.text();
    } catch (err) {
      lastError = err;
      const msg = String(err?.message || '');

      // Jika model tidak mendukung generationConfig tertentu (400), coba ulang tanpa generationConfig
      if (generationConfig && msg.includes('400') && !/API_KEY_INVALID|API key not valid/i.test(msg)) {
        try {
          const plainModel = genAI.getGenerativeModel({ model: modelName });
          const retryResult = await plainModel.generateContent(parts, { timeout: 25000 });
          return retryResult.response.text();
        } catch (retryErr) {
          lastError = retryErr;
        }
      }

      // Lanjut ke model cadangan jika 404 (not found), 429 (rate limit), 503 (overloaded), atau timeout
      if (/404|not found|deprecated|429|quota|503|overloaded|abort|timeout/i.test(msg)) {
        console.warn(`[Gemini Fallback] Model ${modelName} gagal (${msg.slice(0, 90)}), mencoba model berikutnya...`);
        continue;
      }

      throw err;
    }
  }

  throw lastError || new Error('Seluruh model Gemini Flash gagal merespons.');
}

// Normalisasi daerah lokal otomatis (FR-01 & FR-04)
function normalizeRegion(rawText = '') {
  const text = String(rawText || '').toLowerCase();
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
  const lower = String(text || '').toLowerCase();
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
    const cleaned = String(rawText || '').replace(/```json/gi, '').replace(/```/g, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch (_) {
      const firstObj = cleaned.indexOf('{');
      const lastObj = cleaned.lastIndexOf('}');
      const firstArr = cleaned.indexOf('[');
      const lastArr = cleaned.lastIndexOf(']');

      if (firstArr !== -1 && lastArr > firstArr && (firstObj === -1 || firstArr < firstObj)) {
        return JSON.parse(cleaned.slice(firstArr, lastArr + 1));
      }
      if (firstObj !== -1 && lastObj > firstObj) {
        return JSON.parse(cleaned.slice(firstObj, lastObj + 1));
      }
      return fallback;
    }
  } catch (e) {
    return fallback;
  }
}

function buildLocalFallbackParsedJob({ rawText, sourceUrl, localFlags }) {
  const text = String(rawText || '');
  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const region = normalizeRegion(`${text} ${sourceUrl || ''}`);
  return {
    companyName: 'Perusahaan Target (Cek Manual)',
    jobTitle: 'Staff Gudang & Logistik',
    rawLocation: region,
    region,
    applicationType: emailMatch ? 'EMAIL' : ((sourceUrl || '').includes('forms.') ? 'EXTERNAL_FORM' : 'EMAIL'),
    targetEmail: emailMatch ? emailMatch[0] : '',
    applicationUrl: sourceUrl || '',
    mandatorySubjectRule: '',
    employmentType: 'Fulltime',
    salaryRange: 'Kompetitif',
    qualifications: ['Min. SMA/SMK Sederajat', 'Memahami sistem FEFO/FIFO & SAP', 'Teliti & siap kerja shift'],
    rawDescription: text || 'Lowongan diimpor melalui Quick Capture. Silakan lengkapi detail perusahaan jika diperlukan.',
    scamFlags: localFlags
  };
}

// FR-01: Ekstrak Poster Loker (Gambar / Teks / URL) via Gemini Flash Vision
async function parseJobPosterOrText({ imageBuffer, mimeType, rawText, sourceUrl }) {
  const localFlags = quickScamCheck(rawText || '');

  if (!genAI) {
    return buildLocalFallbackParsedJob({ rawText, sourceUrl, localFlags });
  }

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

  try {
    const responseText = await generateContentWithFallback(parts, {
      responseMimeType: 'application/json'
    });
    const parsed = safeJsonParse(responseText, {});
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
  } catch (err) {
    console.warn('[Gemini OCR] Fallback ke parser lokal:', err.message);
    return buildLocalFallbackParsedJob({ rawText, sourceUrl, localFlags });
  }
}

// Ekstrak beberapa lowongan kerja sekaligus dari HTML / RSS Feed Portal Loker
async function extractMultipleJobsFromPortalHtml({ portalName, regionTag, sourceUrl, contentText }) {
  if (!contentText || contentText.trim().length < 80 || !genAI) return [];

  const prompt = `Anda adalah parser lowongan kerja untuk kandidat di Jawa Barat (target wilayah: Cianjur, Karawang, Cikarang, Cikampek, Sukabumi, Parung Kuda; target posisi: Staff Gudang, Logistik, Admin, Warehouse, Quality Control, Operator, IT Support).
Dari potongan teks/RSS halaman portal "${portalName}" (${sourceUrl}) berikut, ekstrak maksimal 5 lowongan kerja nyata yang paling relevan menjadi JSON array murni tanpa markdown.
Abaikan teks menu navigasi, iklan, atau artikel tips kerja. Jika tidak ada lowongan valid, kembalikan [].

Format wajib JSON array:
[
  {
    "companyName": "Nama Perusahaan (jangan isi 'Perusahaan Tanpa Nama' jika tidak jelas, lewati saja)",
    "jobTitle": "Nama Posisi Lowongan",
    "rawLocation": "Kota/Kawasan penempatan",
    "region": "Pilih satu: Cianjur | Karawang | Cikarang | Cikampek | Sukabumi | Parung Kuda | Lainnya",
    "applicationType": "EMAIL | EXTERNAL_FORM | COMPANY_WEB",
    "targetEmail": "email HRD jika tertulis, kosong jika tidak",
    "applicationUrl": "URL detail lowongan jika ada, atau '${sourceUrl}'",
    "mandatorySubjectRule": "Aturan subjek email jika ada, kosong jika tidak",
    "employmentType": "Fulltime / Kontrak / Part Time",
    "salaryRange": "Gaji jika tertulis atau Kompetitif",
    "qualifications": ["syarat 1", "syarat 2"],
    "rawDescription": "Ringkasan deskripsi lowongan",
    "scamFlags": []
  }
]

Konten Portal:
${contentText.slice(0, 7500)}`;

  try {
    const responseText = await generateContentWithFallback(prompt, {
      responseMimeType: 'application/json'
    });
    const parsedList = safeJsonParse(responseText, []);
    if (!Array.isArray(parsedList)) return [];

    return parsedList
      .filter(item => item && item.companyName && item.jobTitle && !/tanpa nama|unknown/i.test(item.companyName))
      .slice(0, 5)
      .map(item => {
        const region = TARGET_REGIONS.includes(item.region)
          ? item.region
          : (TARGET_REGIONS.includes(regionTag) ? regionTag : normalizeRegion(`${item.rawLocation || ''} ${item.jobTitle || ''}`));

        return {
          companyName: String(item.companyName).trim(),
          jobTitle: String(item.jobTitle).trim(),
          rawLocation: item.rawLocation || region,
          region,
          applicationType: ['EMAIL', 'EXTERNAL_FORM', 'COMPANY_WEB'].includes(item.applicationType)
            ? item.applicationType
            : (item.targetEmail ? 'EMAIL' : 'COMPANY_WEB'),
          targetEmail: String(item.targetEmail || '').trim(),
          applicationUrl: String(item.applicationUrl || sourceUrl || '').trim(),
          mandatorySubjectRule: String(item.mandatorySubjectRule || '').trim(),
          employmentType: item.employmentType || 'Fulltime',
          salaryRange: item.salaryRange || 'Kompetitif',
          qualifications: Array.isArray(item.qualifications) ? item.qualifications : [],
          rawDescription: item.rawDescription || '',
          scamFlags: Array.isArray(item.scamFlags) ? item.scamFlags : []
        };
      });
  } catch (err) {
    console.warn(`[Gemini Portal Extract] Gagal ekstrak dari ${portalName}:`, err.message);
    return [];
  }
}

function buildLocalEvaluationPack({ jobData, safeProfile, localScam }) {
  const isScam = localScam.length > 0;
  const score = isScam ? 15 : 88;
  const companyLower = String(jobData.companyName || '').toLowerCase();
  const recommendedPresetName = companyLower.includes('novell')
    ? 'Novell'
    : companyLower.includes('cika')
      ? 'Cika Surya'
      : 'Otsuka';

  return {
    matchScore: score,
    matchReason: isScam
      ? 'Diblokir otomatis karena terdeteksi indikasi pungutan biaya admin.'
      : `Pengalaman logistik, SAP/TMS, dan kontrol stok FEFO sesuai untuk ${jobData.jobTitle} di ${jobData.companyName}.`,
    matchedSkills: ['Manajemen Inventori', 'FEFO & FIFO', 'SAP & TMS', 'Data Entry'],
    missingSkills: [],
    scamScore: isScam ? 95 : 5,
    scamFlags: localScam,
    isScamBlocked: isScam,
    recommendedPresetName,
    emailSubject: jobData.mandatorySubjectRule || `Lamaran Pekerjaan - ${jobData.jobTitle} - ${safeProfile.fullName}`,
    coverLetterBody: `Yth. Bapak/Ibu HRD ${jobData.companyName},\n\nDengan hormat,\nSaya yang bertanda tangan di bawah ini, ${safeProfile.fullName}, bermaksud mengajukan lamaran pekerjaan untuk posisi ${jobData.jobTitle} di ${jobData.companyName}.\n\nSaya memiliki pengalaman kerja di bidang administrasi transportasi logistik (SAP/TMS) di PT Cianjur Alam Utama (Wings Group) serta Quality Control & Inbound/Outbound di PT Sindang Asih Makmur, terbiasa mengelola akurasi stok (FEFO/FIFO), dokumen pengiriman, dan standar operasional gudang.\n\nSebagai bahan pertimbangan, saya lampirkan bundel dokumen lengkap (CV, KTP, Ijazah, Transkrip, Sertifikat, dan Paklaring) dalam 1 file PDF terkompresi.\n\nHormat saya,\n${safeProfile.fullName}\n${safeProfile.phone}`,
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
      { question: 'Nama Lengkap', suggestedAnswer: safeProfile.fullName },
      { question: 'Email Aktif', suggestedAnswer: safeProfile.email },
      { question: 'Nomor WhatsApp', suggestedAnswer: safeProfile.phone },
      { question: 'Domisili Saat Ini', suggestedAnswer: safeProfile.address },
      { question: 'Pendidikan Terakhir', suggestedAnswer: safeProfile.education },
      { question: 'Pengalaman Relevan', suggestedAnswer: safeProfile.experienceSummary },
      { question: 'Motivasi Melamar', suggestedAnswer: safeProfile.standardEssays?.motivation || '' }
    ]
  };
}

// FR-07, FR-08, FR-10, FR-11: Evaluasi Kecocokan (>75), Anti-Scam, Surat Lamaran & 5 Jobdesk Learning Gate
async function evaluateJobAndGeneratePack({ jobData, profile, cvText, isEcoMode = false }) {
  const combinedText = `${jobData.companyName} ${jobData.jobTitle} ${jobData.rawDescription} ${(jobData.qualifications || []).join(' ')}`;
  const localScam = quickScamCheck(combinedText);

  const safeProfile = profile || {
    fullName: 'Fachri Rizki Fadillah',
    email: 'fachririzki1709@gmail.com',
    phone: '6281234567890',
    address: 'Cipanas, Kabupaten Cianjur, Jawa Barat',
    education: 'SMKN 1 Cianjur - Teknik Komputer dan Jaringan',
    skills: ['Manajemen Inventori', 'FEFO & FIFO', 'SAP & TMS', 'Warehouse Inbound/Outbound', 'Quality Control'],
    experienceSummary: 'Admin Transport Logistic & Route Planner di PT Cianjur Alam Utama (Wings Group) dan Quality Control & Inbound/Outbound Coordinator di PT Sindang Asih Makmur.',
    standardEssays: {
      motivation: 'Saya memiliki pengalaman langsung di bidang logistik, administrasi transportasi (SAP/TMS), pengendalian stok FEFO/FIFO, dan quality control.'
    }
  };

  if (!genAI) {
    return buildLocalEvaluationPack({ jobData, safeProfile, localScam });
  }

  const cvContext = isEcoMode ? (cvText || '').slice(0, 1200) : (cvText || '').slice(0, 3500);

  const prompt = `Anda adalah asisten rekrutmen & anti-scam pribadi untuk ${safeProfile.fullName}.
Evaluasi lowongan berikut terhadap profil kandidat dan kembalikan JSON murni:
Profil Kandidat:
- Nama: ${safeProfile.fullName}
- Pendidikan: ${safeProfile.education}
- Keahlian: ${(safeProfile.skills || []).join(', ')}
- Ringkasan Pengalaman: ${safeProfile.experienceSummary}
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
  "recommendedPresetName": "Pilih salah satu saja: Otsuka atau Novell atau Cika Surya",
  "emailSubject": "Patuhi mandatorySubjectRule 100% jika ada, atau 'Lamaran Pekerjaan - ${jobData.jobTitle} - ${safeProfile.fullName}'",
  "coverLetterBody": "Surat lamaran bahasa Indonesia profesional, natural, menyebut lampiran PDF lengkap",
  "companySummary": "Profil singkat bidang industri perusahaan",
  "fiveKeyJobdesks": ["Jobdesk 1", "Jobdesk 2", "Jobdesk 3", "Jobdesk 4", "Jobdesk 5"],
  "technicalGlossary": [
    {"term": "FEFO", "definition": "Arti singkat"},
    {"term": "SAP", "definition": "Arti singkat"},
    {"term": "CPOB", "definition": "Arti singkat"}
  ],
  "formCheatSheet": [
    {"question": "Nama Lengkap", "suggestedAnswer": "${safeProfile.fullName}"},
    {"question": "Domisili", "suggestedAnswer": "${safeProfile.address}"},
    {"question": "Pendidikan", "suggestedAnswer": "${safeProfile.education}"},
    {"question": "Ringkasan Pengalaman & Keahlian", "suggestedAnswer": "Jawaban ringkas siap tempel"}
  ]
}`;

  try {
    const responseText = await generateContentWithFallback(prompt, {
      responseMimeType: 'application/json'
    });
    const parsed = safeJsonParse(responseText, {});
    const mergedScamFlags = [...new Set([...localScam, ...(Array.isArray(parsed.scamFlags) ? parsed.scamFlags : [])])];
    const isScamBlocked = Boolean(parsed.isScamBlocked) || mergedScamFlags.length > 0 || (parsed.scamScore || 0) >= 60;

    let cleanPreset = String(parsed.recommendedPresetName || 'Otsuka').split('|')[0].trim();
    if (!cleanPreset) cleanPreset = 'Otsuka';

    return {
      matchScore: isScamBlocked ? 0 : Math.min(100, Math.max(0, Number(parsed.matchScore) || 80)),
      matchReason: parsed.matchReason || 'Sesuai dengan latar belakang Gudang, Logistik, dan Admin.',
      matchedSkills: Array.isArray(parsed.matchedSkills) ? parsed.matchedSkills : ['Manajemen Inventori', 'FEFO', 'Data Entry'],
      missingSkills: Array.isArray(parsed.missingSkills) ? parsed.missingSkills : [],
      scamScore: isScamBlocked ? Math.max(85, Number(parsed.scamScore) || 90) : (Number(parsed.scamScore) || 5),
      scamFlags: mergedScamFlags,
      isScamBlocked,
      recommendedPresetName: cleanPreset,
      emailSubject: jobData.mandatorySubjectRule || parsed.emailSubject || `Lamaran Pekerjaan - ${jobData.jobTitle} - ${safeProfile.fullName}`,
      coverLetterBody: parsed.coverLetterBody || `Yth. HRD ${jobData.companyName},\n\nSaya ${safeProfile.fullName} bermaksud melamar posisi ${jobData.jobTitle}.`,
      companySummary: parsed.companySummary || `${jobData.companyName} beroperasi di bidang industri dan distribusi.`,
      fiveKeyJobdesks: Array.isArray(parsed.fiveKeyJobdesks) && parsed.fiveKeyJobdesks.length > 0
        ? parsed.fiveKeyJobdesks.slice(0, 5)
        : ['Kontrol barang masuk & keluar', 'Penerapan stok FEFO/FIFO', 'Input data inventori SAP/Excel', 'Stock Opname berkala', 'Menjaga standar 5R/K3 gudang'],
      technicalGlossary: Array.isArray(parsed.technicalGlossary) ? parsed.technicalGlossary : [],
      formCheatSheet: Array.isArray(parsed.formCheatSheet) ? parsed.formCheatSheet : []
    };
  } catch (err) {
    console.warn('[Gemini Eval] Fallback ke evaluasi lokal:', err.message);
    return buildLocalEvaluationPack({ jobData, safeProfile, localScam });
  }
}

function mapFieldsLocally(fields, safeProfile) {
  return (fields || []).map((f) => {
    const hint = `${f.label || ''} ${f.name || ''} ${f.placeholder || ''}`.toLowerCase();
    let value = '';
    if (hint.includes('nama') || hint.includes('name')) value = safeProfile.fullName;
    else if (hint.includes('email')) value = safeProfile.email;
    else if (hint.includes('hp') || hint.includes('telp') || hint.includes('phone') || hint.includes('wa')) value = safeProfile.phone;
    else if (hint.includes('alamat') || hint.includes('address') || hint.includes('domisili')) value = safeProfile.address;
    else if (hint.includes('pendidikan') || hint.includes('education') || hint.includes('sekolah')) {
      if (Array.isArray(f.options) && f.options.length > 0) {
        const match = f.options.find(o => /sma|smk|slta/i.test(o));
        value = match || f.options[0];
      } else {
        value = safeProfile.education;
      }
    } else if (hint.includes('pengalaman') || hint.includes('experience') || hint.includes('tentang') || hint.includes('motivasi')) {
      value = safeProfile.standardEssays?.motivation || safeProfile.experienceSummary;
    } else if (hint.includes('gaji') || hint.includes('salary')) {
      value = safeProfile.standardEssays?.salaryExpectation || 'UMK';
    }
    return {
      selector: f.selector,
      fieldKey: f.name || f.id || f.label,
      labelHint: f.label || f.placeholder || f.name,
      value
    };
  });
}

// FR-22: AI Semantic Field Mapper untuk Smart Company Website Autofill
async function mapWebFormFields({ fields, profile, cvText }) {
  const safeProfile = profile || {
    fullName: 'Fachri Rizki Fadillah',
    email: 'fachririzki1709@gmail.com',
    phone: '6281234567890',
    address: 'Cipanas, Kabupaten Cianjur, Jawa Barat',
    education: 'SMKN 1 Cianjur - Teknik Komputer dan Jaringan',
    experienceSummary: 'Admin Transport Logistic & Route Planner; Quality Control & Inbound/Outbound Coordinator',
    standardEssays: {}
  };

  if (!genAI) {
    return mapFieldsLocally(fields, safeProfile);
  }

  const prompt = `Petakan array field formulir website karier berikut ke data kandidat Fachri Rizki Fadillah.
Jika field bertipe select/radio dengan array "options", pilih nilai opsi yang paling mendekati (misal SMKN 1 Cianjur -> "SMA / SMK Sederajat").
Data Kandidat: ${JSON.stringify({
    fullName: safeProfile.fullName,
    email: safeProfile.email,
    phone: safeProfile.phone,
    address: safeProfile.address,
    education: safeProfile.education,
    experienceSummary: safeProfile.experienceSummary,
    essays: safeProfile.standardEssays,
    cvSnippet: (cvText || '').slice(0, 1500)
  })}
Fields DOM: ${JSON.stringify(fields)}
Kembalikan JSON array murni: [{"selector": "...", "fieldKey": "...", "labelHint": "...", "value": "..."}]`;

  try {
    const responseText = await generateContentWithFallback(prompt, {
      responseMimeType: 'application/json'
    });
    const mapped = safeJsonParse(responseText, []);
    return Array.isArray(mapped) && mapped.length > 0 ? mapped : mapFieldsLocally(fields, safeProfile);
  } catch (err) {
    console.warn('[Gemini Autofill] Fallback ke mapping lokal:', err.message);
    return mapFieldsLocally(fields, safeProfile);
  }
}

// FR-18: Simulasi Interview HRD AI (5 Pertanyaan & Evaluasi Skor 0-100)
async function generateInterviewQuestions({ companyName, jobTitle }) {
  const fallbackQuestions = [
    `Ceritakan pengalaman Anda dalam menangani alur barang masuk dan keluar di gudang untuk posisi ${jobTitle} di ${companyName}.`,
    'Bagaimana cara Anda menerapkan metode FEFO dan FIFO agar tidak ada barang kedaluwarsa atau menumpuk?',
    'Pernahkah Anda menemukan selisih saat melakukan Stock Opname? Langkah investigasi apa yang Anda lakukan?',
    'Seberapa mahir Anda menggunakan Microsoft Excel (VLOOKUP, PivotTable) atau sistem SAP/TMS untuk laporan harian?',
    'Bagaimana sikap Anda ketika menghadapi jadwal pengiriman mendadak menjelang akhir jam shift?'
  ];

  if (!genAI) {
    return fallbackQuestions;
  }

  try {
    const prompt = `Bertindaklah sebagai HRD ${companyName}. Buat 5 pertanyaan wawancara kerja paling relevan untuk posisi ${jobTitle} bagi kandidat berpengalaman Logistik/Gudang/QC. Kembalikan JSON array string murni: ["q1","q2","q3","q4","q5"].`;
    const responseText = await generateContentWithFallback(prompt, {
      responseMimeType: 'application/json'
    });
    const qs = safeJsonParse(responseText, []);
    return Array.isArray(qs) && qs.length > 0 ? qs.slice(0, 5) : fallbackQuestions;
  } catch (err) {
    console.warn('[Gemini Interview] Fallback pertanyaan lokal:', err.message);
    return fallbackQuestions;
  }
}

async function evaluateInterviewAnswer({ companyName, jobTitle, questionText, userAnswer }) {
  const fallbackEval = () => {
    const wordCount = (userAnswer || '').trim().split(/\s+/).filter(Boolean).length;
    const score = Math.min(96, Math.max(60, 65 + wordCount));
    return {
      score,
      aiFeedback: 'Jawaban sudah terstruktur dan relevan dengan operasional gudang. Tambahkan metrik kuantitatif (misal akurasi stok 99,8% atau ketepatan pengiriman 95%) agar lebih meyakinkan HRD.'
    };
  };

  if (!genAI) {
    return fallbackEval();
  }

  try {
    const prompt = `Nilai jawaban kandidat melamar posisi ${jobTitle} di ${companyName}.
Pertanyaan HRD: "${questionText}"
Jawaban Kandidat: "${userAnswer}"
Kembalikan JSON murni: {"score": 0-100, "aiFeedback": "Saran perbaikan konkret 2 kalimat"}`;

    const responseText = await generateContentWithFallback(prompt, {
      responseMimeType: 'application/json'
    });
    const parsed = safeJsonParse(responseText, { score: 82, aiFeedback: 'Jawaban cukup baik, pertahankan struktur STAR.' });
    return {
      score: Math.min(100, Math.max(0, Number(parsed.score) || 80)),
      aiFeedback: parsed.aiFeedback || 'Jawaban baik dan relevan.'
    };
  } catch (err) {
    console.warn('[Gemini Interview Eval] Fallback penilaian lokal:', err.message);
    return fallbackEval();
  }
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
  ACTIVE_GEMINI_MODELS,
  generateContentWithFallback,
  normalizeRegion,
  getDefaultRegionCoords,
  parseJobPosterOrText,
  extractMultipleJobsFromPortalHtml,
  evaluateJobAndGeneratePack,
  mapWebFormFields,
  generateInterviewQuestions,
  evaluateInterviewAnswer,
  buildProactiveRobotSuggestions
};
