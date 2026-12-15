const { GoogleGenerativeAI } = require('@google/generative-ai');
const mongoose = require('mongoose');
const {
  CandidateProfile,
  DocumentAsset,
  JobListing,
  ApplicationDraft
} = require('../models');
const { downloadBufferFromGridFS } = require('./pdfService');

// Pastikan field hasil scan AI tersimpan di Mongoose meskipun strict mode aktif
function ensureDynamicSchemas() {
  if (CandidateProfile && CandidateProfile.schema) {
    CandidateProfile.schema.add({
      aiScannedCategories: { type: [String], default: [] },
      aiScannedSkills: { type: [String], default: [] },
      aiScannedRoles: { type: [String], default: [] },
      aiPortfolioHighlights: { type: [String], default: [] },
      lastDocumentScanAt: { type: Date, default: null },
      scannedDocsSummary: { type: String, default: '' }
    });
  }
  if (JobListing && JobListing.schema) {
    JobListing.schema.add({
      matchedCategory: { type: String, default: '' },
      portfolioMatchNote: { type: String, default: '' }
    });
  }
}
ensureDynamicSchemas();

function hasValidGeminiApiKey() {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  return (key.startsWith('AIza') || key.startsWith('AQ.')) && key.length >= 30;
}

const genAI = hasValidGeminiApiKey()
  ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY.trim())
  : null;

const TARGET_REGIONS = ['Cianjur', 'Karawang', 'Cikarang', 'Cikampek', 'Sukabumi', 'Parung Kuda'];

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

function normalizePartsForRest(parts) {
  const arr = Array.isArray(parts) ? parts : [parts];
  return arr.map((p) => {
    if (typeof p === 'string') return { text: p };
    if (p && typeof p === 'object') return p;
    return { text: String(p || '') };
  });
}

// Endpoint REST untuk API key format AQ. (Vertex AI Express Mode)
async function callVertexExpressEndpoint(modelName, parts, generationConfig = null) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const url = `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: [{ role: 'user', parts: normalizePartsForRest(parts) }]
  };
  if (generationConfig) {
    body.generationConfig = generationConfig;
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`VertexExpress HTTP ${res.status}: ${errText.slice(0, 120)}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Respon kosong dari Vertex AI Express.');
  return text;
}

// Helper pemanggil Gemini API dengan timeout & auto-fallback (AI Studio + Vertex Express AQ.)
async function generateContentWithFallback(parts, generationConfig = null) {
  if (!genAI) {
    throw new Error('GEMINI_API_KEY belum diisi atau formatnya tidak valid.');
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const isAqKey = apiKey.startsWith('AQ.');
  const models = getResolvedModelList();
  let lastError = null;

  for (const modelName of models) {
    try {
      const modelOptions = generationConfig
        ? { model: modelName, generationConfig }
        : { model: modelName };
      const model = genAI.getGenerativeModel(modelOptions);
      const result = await model.generateContent(parts, { timeout: 30000 });
      return result.response.text();
    } catch (err) {
      lastError = err;
      const msg = String(err?.message || '');

      if (generationConfig && msg.includes('400') && !/API_KEY_INVALID|API key not valid/i.test(msg)) {
        try {
          const plainModel = genAI.getGenerativeModel({ model: modelName });
          const retryResult = await plainModel.generateContent(parts, { timeout: 30000 });
          return retryResult.response.text();
        } catch (retryErr) {
          lastError = retryErr;
        }
      }

      if (isAqKey) {
        try {
          return await callVertexExpressEndpoint(modelName, parts, generationConfig);
        } catch (vertexErr) {
          lastError = vertexErr;
          console.warn(`[Gemini AQ Fallback] Model ${modelName} gagal (${vertexErr.message.slice(0, 90)})`);
          continue;
        }
      }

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

// ============================================================================
// FITUR BARU: AI SCANNER CV & PORTOFOLIO -> KATEGORI KECOCOKAN OTOMATIS
// ============================================================================
async function scanCandidateDocumentsWithAI({ reevaluateDrafts = false } = {}) {
  const allDocs = await DocumentAsset.find({}).sort({ createdAt: -1 });
  if (allDocs.length === 0) {
    throw new Error('Belum ada dokumen CV atau Portofolio yang diunggah. Unggah PDF terlebih dahulu.');
  }

  // Ambil dokumen terbaru per jenis (utamakan CV & PORTOFOLIO/PORTFOLIO, sertakan SERTIFIKAT & PAKLARING)
  const targetTypes = ['CV', 'PORTOFOLIO', 'PORTFOLIO', 'SERTIFIKAT', 'PAKLARING'];
  const selectedDocs = [];
  for (const t of targetTypes) {
    const found = allDocs.find(d => String(d.docType || '').toUpperCase() === t);
    if (found) selectedDocs.push(found);
  }
  // Jika pengguna mengunggah dengan docType lain namun tetap ingin dipindai
  if (selectedDocs.length === 0) {
    selectedDocs.push(allDocs[0]);
  }

  const textBlocks = [];
  const pdfInlineParts = [];

  for (const doc of selectedDocs) {
    const cleanText = String(doc.extractedText || '').trim();
    if (cleanText.length >= 100) {
      textBlocks.push(`=== DOKUMEN [${doc.docType}]: ${doc.title || doc.originalFilename} ===\n${cleanText.slice(0, 5500)}`);
    } else if (doc.gridFsFileId) {
      // Jika PDF berbasis gambar/Canva sehingga extractedText kosong, kirim file PDF langsung ke Gemini Multimodal
      try {
        const pdfBuf = await downloadBufferFromGridFS(doc.gridFsFileId);
        if (pdfBuf && pdfBuf.length <= 6 * 1024 * 1024) {
          pdfInlineParts.push({
            inlineData: {
              data: pdfBuf.toString('base64'),
              mimeType: 'application/pdf'
            }
          });
          textBlocks.push(`=== DOKUMEN VISUAL PDF [${doc.docType}]: ${doc.title || doc.originalFilename} (Terlampir sebagai PDF) ===`);
        }
      } catch (e) {
        console.warn(`[AI Doc Scanner] Gagal membaca buffer GridFS ${doc.originalFilename}:`, e.message);
      }
    }
  }

  const combinedDocContext = textBlocks.join('\n\n');
  if (!combinedDocContext && pdfInlineParts.length === 0) {
    throw new Error('Isi dokumen CV/Portofolio tidak dapat dibaca. Pastikan file PDF tidak rusak.');
  }

  let scanData = null;

  if (genAI) {
    const prompt = `Anda adalah AI Career & Portfolio Analyzer. Pindai seluruh isi dokumen CV, Portofolio, dan Sertifikat kandidat di bawah ini secara objektif TANPA menggunakan asumsi bawaan apa pun di luar isi dokumen.

Tugas Anda:
1. Identifikasi 3 sampai 6 **Kategori Kecocokan Karier** utama yang benar-benar didukung oleh bukti pengalaman, keahlian, atau proyek portofolio kandidat (contoh format singkat: "Logistik & Supply Chain", "Quality Control", "IT Support & Networking", "Desain Grafis & Multimedia", "Administrasi Operasional", "Full-Stack Web Developer", dll. — sesuaikan 100% dengan isi dokumen).
2. Ekstrak daftar **Keahlian Nyata** (hard skills, software, alat, sertifikasi) yang tertulis di CV & Portofolio.
3. Ekstrak daftar **Posisi/Jabatan Target** yang paling relevan untuk dilamar berdasarkan isi CV & Portofolio.
4. Ekstrak **Sorotan Portofolio / Pencapaian** (proyek aplikasi, desain, analisis data, atau pencapaian kerja terukur dari dokumen).
5. Buat ringkasan pengalaman dan pendidikan terakhir langsung dari isi dokumen.

Kembalikan JSON murni tanpa markdown:
{
  "categories": ["Kategori 1", "Kategori 2", "Kategori 3"],
  "skills": ["Skill 1", "Skill 2", "Skill 3"],
  "targetRoles": ["Posisi 1", "Posisi 2", "Posisi 3"],
  "portfolioHighlights": ["Highlight proyek/karya 1", "Highlight proyek/karya 2"],
  "experienceSummary": "Ringkasan pengalaman kerja & proyek kandidat 2-3 kalimat berdasarkan CV & Portofolio",
  "education": "Pendidikan terakhir sesuai CV",
  "summaryNote": "Penjelasan singkat 1 kalimat mengenai profil & kekuatan utama kandidat dari hasil scan dokumen"
}

Isi Dokumen Kandidat:
${combinedDocContext}`;

    const parts = [prompt, ...pdfInlineParts];
    const responseText = await generateContentWithFallback(parts, {
      responseMimeType: 'application/json'
    });
    scanData = safeJsonParse(responseText, null);
  }

  if (!scanData || !Array.isArray(scanData.categories) || scanData.categories.length === 0) {
    throw new Error('AI gagal mengekstrak kategori dari dokumen. Pastikan GEMINI_API_KEY aktif dan coba lagi.');
  }

  const categories = [...new Set(scanData.categories.map(c => String(c || '').trim()).filter(Boolean))].slice(0, 8);
  const skills = [...new Set((scanData.skills || []).map(s => String(s || '').trim()).filter(Boolean))].slice(0, 25);
  const targetRoles = [...new Set((scanData.targetRoles || []).map(r => String(r || '').trim()).filter(Boolean))].slice(0, 12);
  const portfolioHighlights = [...new Set((scanData.portfolioHighlights || []).map(p => String(p || '').trim()).filter(Boolean))].slice(0, 8);

  let profile = await CandidateProfile.findOne({});
  if (!profile) {
    profile = new CandidateProfile({
      fullName: 'Fachri Rizki Fadillah',
      email: process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com'
    });
  }

  profile.aiScannedCategories = categories;
  profile.aiScannedSkills = skills;
  profile.aiScannedRoles = targetRoles;
  profile.aiPortfolioHighlights = portfolioHighlights;
  profile.skills = skills.length > 0 ? skills : profile.skills;
  if (scanData.experienceSummary) profile.experienceSummary = scanData.experienceSummary;
  if (scanData.education) profile.education = scanData.education;
  profile.lastDocumentScanAt = new Date();
  profile.scannedDocsSummary = scanData.summaryNote || `Dipindai dari ${selectedDocs.map(d => d.docType).join(', ')}`;

  await profile.save();

  // Opsional: hitung ulang kategori & skor kecocokan draf lowongan yang belum terkirim
  let updatedDraftsCount = 0;
  if (reevaluateDrafts) {
    const pendingDrafts = await ApplicationDraft.find({ status: { $in: ['Baru', 'Draf'] } }).populate('jobId');
    const cvDoc = selectedDocs.find(d => String(d.docType).toUpperCase() === 'CV') || selectedDocs[0];
    const portfolioDoc = selectedDocs.find(d => ['PORTOFOLIO', 'PORTFOLIO'].includes(String(d.docType).toUpperCase()));
    const combinedEvalText = [
      cvDoc ? `CV:\n${cvDoc.extractedText}` : '',
      portfolioDoc ? `PORTOFOLIO:\n${portfolioDoc.extractedText}` : ''
    ].filter(Boolean).join('\n\n');

    for (const draft of pendingDrafts) {
      if (!draft.jobId) continue;
      try {
        const evalPack = await evaluateJobAndGeneratePack({
          jobData: draft.jobId,
          profile,
          cvText: combinedEvalText,
          isEcoMode: Boolean(profile.isEcoMode)
        });
        draft.jobId.matchScore = evalPack.matchScore;
        draft.jobId.matchReason = evalPack.matchReason;
        draft.jobId.matchedSkills = evalPack.matchedSkills;
        draft.jobId.missingSkills = evalPack.missingSkills;
        draft.jobId.matchedCategory = evalPack.matchedCategory;
        draft.jobId.portfolioMatchNote = evalPack.portfolioMatchNote;
        await draft.jobId.save();

        if (!draft.jobId.isScamBlocked && evalPack.matchScore > 75 && draft.status === 'Baru') {
          draft.status = 'Draf';
          await draft.save();
        }
        updatedDraftsCount += 1;
      } catch (e) {
        // Lanjut ke draf berikutnya jika satu draf gagal
      }
    }
  }

  return {
    categories,
    skills,
    targetRoles,
    portfolioHighlights,
    experienceSummary: profile.experienceSummary,
    education: profile.education,
    summaryNote: profile.scannedDocsSummary,
    scannedDocuments: selectedDocs.map(d => ({
      id: d._id,
      docType: d.docType,
      title: d.title || d.originalFilename
    })),
    lastDocumentScanAt: profile.lastDocumentScanAt,
    updatedDraftsCount
  };
}

function buildLocalFallbackParsedJob({ rawText, sourceUrl, localFlags }) {
  const text = String(rawText || '');
  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const region = normalizeRegion(`${text} ${sourceUrl || ''}`);
  return {
    companyName: 'Perusahaan Target (Cek Manual)',
    jobTitle: 'Posisi Lowongan Baru',
    rawLocation: region,
    region,
    applicationType: emailMatch ? 'EMAIL' : ((sourceUrl || '').includes('forms.') ? 'EXTERNAL_FORM' : 'EMAIL'),
    targetEmail: emailMatch ? emailMatch[0] : '',
    applicationUrl: sourceUrl || '',
    mandatorySubjectRule: '',
    employmentType: 'Fulltime',
    salaryRange: 'Kompetitif',
    qualifications: [],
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
      jobTitle: parsed.jobTitle || 'Posisi Lowongan',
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

// Ekstrak beberapa lowongan kerja sekaligus dari HTML / RSS Feed Portal Loker (berbasis kategori CV & Portofolio hasil scan AI)
async function extractMultipleJobsFromPortalHtml({ portalName, regionTag, sourceUrl, contentText, profile }) {
  if (!contentText || contentText.trim().length < 80 || !genAI) return [];

  const activeProfile = profile || await CandidateProfile.findOne({});
  const dynamicRoles = (activeProfile?.aiScannedRoles && activeProfile.aiScannedRoles.length > 0)
    ? activeProfile.aiScannedRoles.join(', ')
    : (activeProfile?.aiScannedCategories && activeProfile.aiScannedCategories.length > 0)
      ? activeProfile.aiScannedCategories.join(', ')
      : 'Semua posisi yang relevan dengan CV kandidat';

  const prompt = `Anda adalah parser lowongan kerja untuk kandidat di Jawa Barat (target wilayah: Cianjur, Karawang, Cikarang, Cikampek, Sukabumi, Parung Kuda).
Target posisi & bidang berdasarkan hasil scan CV & Portofolio kandidat: ${dynamicRoles}.
Dari potongan teks/RSS halaman portal "${portalName}" (${sourceUrl}) berikut, ekstrak maksimal 5 lowongan kerja nyata yang paling relevan dengan CV/Portofolio kandidat menjadi JSON array murni tanpa markdown.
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
  const scannedCats = Array.isArray(safeProfile.aiScannedCategories) ? safeProfile.aiScannedCategories : [];
  const scannedSkills = Array.isArray(safeProfile.aiScannedSkills) && safeProfile.aiScannedSkills.length > 0
    ? safeProfile.aiScannedSkills
    : (safeProfile.skills || []);

  // Cocokkan kata kunci lowongan dengan skill hasil scan CV & Portofolio
  const jobTextLower = `${jobData.jobTitle} ${jobData.rawDescription} ${(jobData.qualifications || []).join(' ')}`.toLowerCase();
  const matched = scannedSkills.filter(sk => jobTextLower.includes(String(sk).toLowerCase()));
  const matchedCategory = scannedCats[0] || 'Umum (Unggah & Scan CV untuk Kategori AI)';
  const score = isScam ? 15 : (matched.length > 0 ? Math.min(95, 76 + matched.length * 4) : 78);

  return {
    matchScore: score,
    matchedCategory,
    portfolioMatchNote: (safeProfile.aiPortfolioHighlights && safeProfile.aiPortfolioHighlights[0])
      ? `Relevan dengan portofolio: ${safeProfile.aiPortfolioHighlights[0]}`
      : 'Disarankan melampirkan CV dan Portofolio PDF terbaru.',
    matchReason: isScam
      ? 'Diblokir otomatis karena terdeteksi indikasi pungutan biaya admin.'
      : `Dicocokkan dengan hasil scan dokumen CV & Portofolio (${matchedCategory}).`,
    matchedSkills: matched.length > 0 ? matched.slice(0, 6) : scannedSkills.slice(0, 4),
    missingSkills: [],
    scamScore: isScam ? 95 : 5,
    scamFlags: localScam,
    isScamBlocked: isScam,
    recommendedPresetName: 'Otsuka',
    emailSubject: jobData.mandatorySubjectRule || `Lamaran Pekerjaan - ${jobData.jobTitle} - ${safeProfile.fullName}`,
    coverLetterBody: `Yth. Bapak/Ibu HRD ${jobData.companyName},\n\nDengan hormat,\nSaya yang bertanda tangan di bawah ini, ${safeProfile.fullName}, bermaksud mengajukan lamaran pekerjaan untuk posisi ${jobData.jobTitle} di ${jobData.companyName}.\n\n${safeProfile.experienceSummary || ''}\n\nSebagai bahan pertimbangan, saya lampirkan bundel dokumen lengkap (CV, Portofolio, Ijazah, Sertifikat, dan Paklaring) dalam 1 file PDF terkompresi.\n\nHormat saya,\n${safeProfile.fullName}\n${safeProfile.phone || ''}`,
    companySummary: `${jobData.companyName} membutuhkan kandidat yang kompeten untuk posisi ${jobData.jobTitle}.`,
    fiveKeyJobdesks: [
      `Melaksanakan tugas utama posisi ${jobData.jobTitle} sesuai SOP ${jobData.companyName}.`,
      'Melakukan pencatatan, pelaporan, dan verifikasi data operasional harian secara akurat.',
      'Berkoordinasi aktif dengan tim lintas divisi untuk kelancaran target kerja.',
      'Menjaga kualitas hasil kerja dan melakukan pengecekan mutu secara berkala.',
      'Mematuhi standar keselamatan, kerapian, dan disiplin kerja perusahaan.'
    ],
    technicalGlossary: [],
    formCheatSheet: [
      { question: 'Nama Lengkap', suggestedAnswer: safeProfile.fullName || '' },
      { question: 'Email Aktif', suggestedAnswer: safeProfile.email || '' },
      { question: 'Nomor WhatsApp', suggestedAnswer: safeProfile.phone || '' },
      { question: 'Domisili Saat Ini', suggestedAnswer: safeProfile.address || '' },
      { question: 'Pendidikan Terakhir', suggestedAnswer: safeProfile.education || '' },
      { question: 'Pengalaman & Portofolio', suggestedAnswer: safeProfile.experienceSummary || '' }
    ]
  };
}

// FR-07, FR-08, FR-10, FR-11: Evaluasi Kecocokan murni berdasarkan CV & Portofolio yang diunggah
async function evaluateJobAndGeneratePack({ jobData, profile, cvText, isEcoMode = false }) {
  const combinedText = `${jobData.companyName} ${jobData.jobTitle} ${jobData.rawDescription} ${(jobData.qualifications || []).join(' ')}`;
  const localScam = quickScamCheck(combinedText);

  const dbProfile = profile || await CandidateProfile.findOne({});
  const safeProfile = dbProfile || {
    fullName: 'Fachri Rizki Fadillah',
    email: process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com',
    phone: process.env.MY_WA_NUMBER || '',
    address: 'Cipanas, Kabupaten Cianjur, Jawa Barat',
    education: '',
    skills: [],
    aiScannedCategories: [],
    aiScannedSkills: [],
    aiPortfolioHighlights: [],
    experienceSummary: ''
  };

  // Ambil teks terbaru CV & Portofolio langsung dari DocumentAsset jika cvText belum digabung
  let fullCandidateDocsText = String(cvText || '').trim();
  if (!fullCandidateDocsText) {
    const latestCv = await DocumentAsset.findOne({ docType: 'CV' }).sort({ createdAt: -1 });
    const latestPortfolio = await DocumentAsset.findOne({ docType: { $in: ['PORTOFOLIO', 'PORTFOLIO'] } }).sort({ createdAt: -1 });
    fullCandidateDocsText = [
      latestCv?.extractedText ? `[ISI CV TERBARU]:\n${latestCv.extractedText}` : '',
      latestPortfolio?.extractedText ? `[ISI PORTOFOLIO TERBARU]:\n${latestPortfolio.extractedText}` : ''
    ].filter(Boolean).join('\n\n');
  }

  if (!genAI) {
    return buildLocalEvaluationPack({ jobData, safeProfile, localScam });
  }

  const docContextLimit = isEcoMode ? 1800 : 4800;
  const scannedCategoriesList = Array.isArray(safeProfile.aiScannedCategories) ? safeProfile.aiScannedCategories : [];
  const portfolioHighlightsList = Array.isArray(safeProfile.aiPortfolioHighlights) ? safeProfile.aiPortfolioHighlights : [];

  const prompt = `Anda adalah asisten rekrutmen & anti-scam pribadi untuk ${safeProfile.fullName}.
Evaluasi lowongan berikut HANYA berdasarkan isi dokumen CV, Portofolio, dan profil hasil scan kandidat (JANGAN mengarang pengalaman atau skill yang tidak ada di CV/Portofolio):

Data Hasil Scan CV & Portofolio Kandidat:
- Nama: ${safeProfile.fullName}
- Pendidikan: ${safeProfile.education || 'Sesuai CV'}
- Kategori Karier Hasil Scan CV & Portofolio: ${scannedCategoriesList.length > 0 ? scannedCategoriesList.join(' | ') : 'Tentukan otomatis dari isi CV & Portofolio di bawah'}
- Keahlian Terdeteksi dari Dokumen: ${(safeProfile.aiScannedSkills?.length ? safeProfile.aiScannedSkills : safeProfile.skills || []).join(', ')}
- Sorotan Proyek Portofolio: ${portfolioHighlightsList.join(' ; ') || 'Lihat teks dokumen'}
- Ringkasan Pengalaman: ${safeProfile.experienceSummary || ''}
- Teks Lengkap CV & Portofolio yang Diunggah:
${fullCandidateDocsText.slice(0, docContextLimit)}

Lowongan Target:
- Perusahaan: ${jobData.companyName}
- Posisi: ${jobData.jobTitle}
- Daerah: ${jobData.region} (${jobData.rawLocation})
- Aturan Subjek Wajib: ${jobData.mandatorySubjectRule || 'Tidak ada'}
- Deskripsi & Kualifikasi: ${combinedText}

Kembalikan JSON persis dengan kunci:
{
  "matchScore": 0-100,
  "matchedCategory": "Pilih satu kategori paling cocok dari daftar Kategori Karier Hasil Scan CV & Portofolio di atas (atau buat nama kategori yang akurat sesuai isi CV/Portofolio jika daftar kosong)",
  "portfolioMatchNote": "Sebutkan proyek portofolio atau pengalaman spesifik dari CV yang paling relevan untuk posisi ini",
  "matchReason": "Alasan singkat kecocokan berdasarkan bukti nyata di CV & Portofolio",
  "matchedSkills": ["skill dari CV/Portofolio yang cocok 1", "skill cocok 2"],
  "missingSkills": ["syarat lowongan yang belum tertulis di CV/Portofolio"],
  "scamScore": 0-100,
  "scamFlags": ["alasan jika scam, [] jika aman"],
  "isScamBlocked": true/false (true jika ada biaya admin / penipuan / scamScore >= 60),
  "recommendedPresetName": "Pilih salah satu saja: Otsuka atau Novell atau Cika Surya",
  "emailSubject": "Patuhi mandatorySubjectRule 100% jika ada, atau 'Lamaran Pekerjaan - ${jobData.jobTitle} - ${safeProfile.fullName}'",
  "coverLetterBody": "Surat lamaran bahasa Indonesia profesional yang menonjolkan pengalaman & proyek portofolio relevan dari CV kandidat",
  "companySummary": "Profil singkat bidang industri perusahaan",
  "fiveKeyJobdesks": ["Jobdesk 1", "Jobdesk 2", "Jobdesk 3", "Jobdesk 4", "Jobdesk 5"],
  "technicalGlossary": [
    {"term": "Istilah 1", "definition": "Arti singkat"},
    {"term": "Istilah 2", "definition": "Arti singkat"}
  ],
  "formCheatSheet": [
    {"question": "Nama Lengkap", "suggestedAnswer": "${safeProfile.fullName}"},
    {"question": "Domisili", "suggestedAnswer": "${safeProfile.address || ''}"},
    {"question": "Pendidikan", "suggestedAnswer": "${safeProfile.education || ''}"},
    {"question": "Pengalaman & Portofolio Relevan", "suggestedAnswer": "Jawaban ringkas siap tempel sesuai CV & Portofolio"}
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
      matchedCategory: String(parsed.matchedCategory || scannedCategoriesList[0] || 'Umum').trim(),
      portfolioMatchNote: String(parsed.portfolioMatchNote || '').trim(),
      matchReason: parsed.matchReason || 'Dicocokkan berdasarkan isi CV dan Portofolio yang diunggah.',
      matchedSkills: Array.isArray(parsed.matchedSkills) ? parsed.matchedSkills : [],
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
        : ['Melaksanakan tugas sesuai SOP', 'Pencatatan & pelaporan data', 'Koordinasi operasional tim', 'Kontrol kualitas kerja', 'Kepatuhan standar K3/5R'],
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
    experienceSummary: '',
    standardEssays: {}
  };

  if (!genAI) {
    return mapFieldsLocally(fields, safeProfile);
  }

  const prompt = `Petakan array field formulir website karier berikut ke data kandidat ${safeProfile.fullName}.
Jika field bertipe select/radio dengan array "options", pilih nilai opsi yang paling mendekati.
Data Kandidat: ${JSON.stringify({
    fullName: safeProfile.fullName,
    email: safeProfile.email,
    phone: safeProfile.phone,
    address: safeProfile.address,
    education: safeProfile.education,
    experienceSummary: safeProfile.experienceSummary,
    portfolioHighlights: safeProfile.aiPortfolioHighlights || [],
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
  const profile = await CandidateProfile.findOne({});
  const expContext = profile?.experienceSummary || 'pengalaman kerja dan portofolio kandidat';

  const fallbackQuestions = [
    `Ceritakan pengalaman atau proyek portofolio Anda yang paling relevan untuk posisi ${jobTitle} di ${companyName}.`,
    'Bagaimana cara Anda menjaga ketelitian dan standar kualitas dalam pekerjaan sehari-hari?',
    'Pernahkah Anda menemukan kendala teknis atau selisih data saat bekerja? Bagaimana langkah penyelesaiannya?',
    'Perangkat lunak atau alat kerja apa saja yang paling Anda kuasai untuk mendukung posisi ini?',
    'Bagaimana sikap Anda ketika menghadapi tenggat waktu mendadak atau perubahan prioritas kerja?'
  ];

  if (!genAI) {
    return fallbackQuestions;
  }

  try {
    const prompt = `Bertindaklah sebagai HRD ${companyName}. Buat 5 pertanyaan wawancara kerja paling relevan untuk posisi ${jobTitle} berdasarkan profil kandidat berikut: "${expContext}". Kembalikan JSON array string murni: ["q1","q2","q3","q4","q5"].`;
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
      aiFeedback: 'Jawaban sudah terstruktur dengan baik. Tambahkan contoh hasil nyata atau angka pencapaian dari pengalaman/portofolio Anda agar lebih meyakinkan HRD.'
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
      const catOrSkill = job.matchedCategory || (job.matchedSkills && job.matchedSkills[0]) || 'CV & Portofolio';
      suggestions.push({
        id: `match-${d._id}`,
        type: 'high_match',
        priority: 4,
        draftId: String(d._id),
        text: `Lamaran ${job.companyName} (${catOrSkill}) ${job.matchScore}% cocok dengan CV & Portofolio kamu!`,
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
  scanCandidateDocumentsWithAI,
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
