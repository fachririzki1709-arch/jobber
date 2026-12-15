const { Readable } = require('stream');
const mongoose = require('mongoose');
const pdfParse = require('pdf-parse');
const { PDFDocument } = require('pdf-lib');
const { getGridFSBucket } = require('../config/db');
const { DocumentAsset, DocumentBundlePreset } = require('../models');

function toObjectId(fileId) {
  if (!fileId) return null;
  if (fileId instanceof mongoose.Types.ObjectId) return fileId;
  if (mongoose.Types.ObjectId.isValid(String(fileId))) {
    return new mongoose.Types.ObjectId(String(fileId));
  }
  return null;
}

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
    const objId = toObjectId(fileId);
    if (!objId) {
      return reject(new Error('ID file GridFS tidak valid.'));
    }

    const bucket = getGridFSBucket();
    const chunks = [];
    bucket.openDownloadStream(objId)
      .on('data', (chunk) => chunks.push(chunk))
      .on('error', reject)
      .on('end', () => resolve(Buffer.concat(chunks)));
  });
}

// Hapus file GridFS lama agar kuota 512MB MongoDB Atlas tidak penuh
async function deleteFileFromGridFS(fileId) {
  try {
    const objId = toObjectId(fileId);
    if (!objId) return;
    const bucket = getGridFSBucket();
    await bucket.delete(objId);
  } catch (err) {
    // Abaikan jika file memang sudah tidak ada di GridFS
  }
}

// FR-02: Simpan berkas PDF individu & ekstrak teks CV via pdf-parse
async function saveIndividualDocument({ buffer, originalFilename, docType, title }) {
  if (!buffer || buffer.length < 5 || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('File yang diunggah bukan dokumen PDF yang valid.');
  }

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

// FR-02 & FR-03: Gabungkan PDF sesuai urutan preset (hemat RAM untuk Render 512MB)
async function compilePresetBundle(presetId) {
  const preset = await DocumentBundlePreset.findById(presetId);
  if (!preset) throw new Error('Preset dokumen tidak ditemukan');

  // Ambil dokumen terbaru untuk setiap jenis dokumen (createdAt: -1)
  const allAssets = await DocumentAsset.find({}).sort({ createdAt: -1 });
  const mergedPdf = await PDFDocument.create();
  let mergedDocCount = 0;

  // Proses satu per satu agar buffer lama langsung dibebaskan dari RAM
  for (const type of preset.mergeOrder) {
    const matchingAsset = allAssets.find(a => a.docType === type);
    if (!matchingAsset || !matchingAsset.gridFsFileId) continue;

    try {
      const buf = await downloadBufferFromGridFS(matchingAsset.gridFsFileId);
      const srcDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
      const copiedPages = await mergedPdf.copyPages(srcDoc, srcDoc.getPageIndices());
      copiedPages.forEach((page) => mergedPdf.addPage(page));
      mergedDocCount += 1;
    } catch (docErr) {
      console.warn(`[PDF Compiler] Melewati dokumen ${type} (${matchingAsset.originalFilename}):`, docErr.message);
    }
  }

  if (mergedDocCount === 0) {
    throw new Error('Belum ada dokumen PDF valid yang tersedia untuk menyusun bundel ini.');
  }

  // Optimasi & kompresi objek stream (150 DPI friendly / vektor teks tetap tajam)
  mergedPdf.setTitle(`Lamaran_Fachri_Rizki_Fadillah_${preset.presetName}`);
  mergedPdf.setAuthor('Fachri Rizki Fadillah');
  mergedPdf.setProducer('Jobber Personal Edition v4.0');

  const finalBytes = await mergedPdf.save({
    useObjectStreams: true,
    addDefaultPage: false,
    objectsPerTick: 50
  });

  const MAX_2MB = 2 * 1024 * 1024;
  if (finalBytes.length > MAX_2MB) {
    console.warn(`[PDF Compressor] Ukuran bundel ${preset.presetName} (${(finalBytes.length / 1024 / 1024).toFixed(2)} MB) melebihi 2MB.`);
  }

  const finalBuffer = Buffer.from(finalBytes);
  const mergedFilename = `Berkas_Lamaran_${preset.presetName.replace(/\s+/g, '_')}_Fachri_Rizki_Fadillah.pdf`;
  const oldGridFsId = preset.mergedGridFsFileId;

  const mergedGridFsFileId = await uploadBufferToGridFS(finalBuffer, mergedFilename, {
    presetId: String(preset._id),
    presetName: preset.presetName
  });

  preset.mergedGridFsFileId = mergedGridFsFileId;
  preset.mergedFilename = mergedFilename;
  preset.mergedSizeBytes = finalBuffer.length;
  preset.lastCompiledAt = new Date();
  await preset.save();

  // Hapus file bundel versi sebelumnya di GridFS setelah yang baru tersimpan aman
  if (oldGridFsId && String(oldGridFsId) !== String(mergedGridFsFileId)) {
    await deleteFileFromGridFS(oldGridFsId);
  }

  return preset;
}

module.exports = {
  uploadBufferToGridFS,
  downloadBufferFromGridFS,
  deleteFileFromGridFS,
  saveIndividualDocument,
  compilePresetBundle
};
