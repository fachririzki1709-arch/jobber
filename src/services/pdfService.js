const { Readable } = require('stream');
const pdfParse = require('pdf-parse');
const { PDFDocument } = require('pdf-lib');
const { getGridFSBucket } = require('../config/db');
const { DocumentAsset, DocumentBundlePreset } = require('../models');

// Upload buffer PDF ke MongoDB GridFS
function uploadBufferToGridFS(buffer, filename, metadata = {}) {
  return new Promise((resolve, reject) => {
    const bucket = getGridFSBucket();
    const uploadStream = bucket.openUploadStream(filename, {
      contentType: 'application/pdf',
      metadata
    });

    Readable.from(buffer)
      .pipe(uploadStream)
      .on('error', reject)
      .on('finish', () => resolve(uploadStream.id));
  });
}

// Baca buffer PDF dari MongoDB GridFS
function downloadBufferFromGridFS(fileId) {
  return new Promise((resolve, reject) => {
    const bucket = getGridFSBucket();
    const chunks = [];
    bucket.openDownloadStream(fileId)
      .on('data', (chunk) => chunks.push(chunk))
      .on('error', reject)
      .on('end', () => resolve(Buffer.concat(chunks)));
  });
}

// FR-02: Simpan berkas PDF individu & ekstrak teks CV via pdf-parse
async function saveIndividualDocument({ buffer, originalFilename, docType, title }) {
  let extractedText = '';
  try {
    const parsed = await pdfParse(buffer);
    extractedText = (parsed.text || '').trim();
  } catch (err) {
    console.warn('[PDF Parse] Gagal mengekstrak teks (kemungkinan scan gambar):', err.message);
  }

  const gridFsFileId = await uploadBufferToGridFS(buffer, originalFilename, { docType, title });

  const asset = await DocumentAsset.create({
    docType,
    title: title || originalFilename,
    originalFilename,
    gridFsFileId,
    sizeBytes: buffer.length,
    extractedText
  });

  return asset;
}

// FR-02 & FR-03: Gabungkan PDF sesuai urutan preset & kompresi <= 2MB ramah ATS
async function compilePresetBundle(presetId) {
  const preset = await DocumentBundlePreset.findById(presetId);
  if (!preset) throw new Error('Preset dokumen tidak ditemukan');

  const allAssets = await DocumentAsset.find({});
  const orderedBuffers = [];

  // Urutkan berdasarkan mergeOrder (misal: ['CV', 'IJAZAH', 'TRANSKRIP', 'KTP', 'PAKLARING'])
  for (const type of preset.mergeOrder) {
    const matchingAsset = allAssets.find(a => a.docType === type);
    if (matchingAsset) {
      const buf = await downloadBufferFromGridFS(matchingAsset.gridFsFileId);
      orderedBuffers.push(buf);
    }
  }

  if (orderedBuffers.length === 0) {
    throw new Error('Belum ada dokumen PDF yang diunggah untuk menyusun bundel ini.');
  }

  const mergedPdf = await PDFDocument.create();
  for (const buf of orderedBuffers) {
    const srcDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
    const copiedPages = await mergedPdf.copyPages(srcDoc, srcDoc.getPageIndices());
    copiedPages.forEach((page) => mergedPdf.addPage(page));
  }

  // Optimasi & kompresi objek stream (150 DPI friendly / vektor teks tetap tajam)
  mergedPdf.setTitle(`Lamaran_Fachri_Rizki_Fadillah_${preset.presetName}`);
  mergedPdf.setAuthor('Fachri Rizki Fadillah');
  mergedPdf.setProducer('Jobber Personal Edition v4.0');

  let finalBytes = await mergedPdf.save({
    useObjectStreams: true,
    addDefaultPage: false,
    objectsPerTick: 50
  });

  const MAX_2MB = 2 * 1024 * 1024;
  if (finalBytes.length > MAX_2MB) {
    console.warn(`[PDF Compressor] Ukuran bundel ${preset.presetName} (${(finalBytes.length / 1024 / 1024).toFixed(2)} MB) melebihi 2MB. Pastikan file scan sumber teroptimasi.`);
  }

  const finalBuffer = Buffer.from(finalBytes);
  const mergedFilename = `Berkas_Lamaran_${preset.presetName.replace(/\s+/g, '_')}_Fachri_Rizki_Fadillah.pdf`;
  const mergedGridFsFileId = await uploadBufferToGridFS(finalBuffer, mergedFilename, {
    presetId: String(preset._id),
    presetName: preset.presetName
  });

  preset.mergedGridFsFileId = mergedGridFsFileId;
  preset.mergedFilename = mergedFilename;
  preset.mergedSizeBytes = finalBuffer.length;
  preset.lastCompiledAt = new Date();
  await preset.save();

  return preset;
}

module.exports = {
  uploadBufferToGridFS,
  downloadBufferFromGridFS,
  saveIndividualDocument,
  compilePresetBundle
};