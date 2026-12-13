const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const {
  OwnerAuth,
  CandidateProfile,
  JobPortal,
  DocumentBundlePreset
} = require('../models');

let gridFsBucket = null;

async function connectDB() {
  if (!process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI belum diatur pada file .env');
  }
  await mongoose.connect(process.env.MONGODB_URI);
  gridFsBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
    bucketName: 'pdf_assets'
  });
  console.log('[MongoDB Atlas] Terhubung & GridFS bucket "pdf_assets" siap.');
}

function getGridFSBucket() {
  if (!gridFsBucket) {
    gridFsBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
      bucketName: 'pdf_assets'
    });
  }
  return gridFsBucket;
}

// Seed kredensial tunggal pemilik, profil Fachri Rizki Fadillah, portal bawaan, & preset perusahaan
async function seedInitialData() {
  const ownerEmail = (process.env.OWNER_EMAIL || 'fachririzki1709@gmail.com').toLowerCase().trim();
  const ownerPasswordPlain = (process.env.OWNER_PASSWORD || '').trim();
  const ownerPasswordHashEnv = (process.env.OWNER_PASSWORD_HASH || '').trim();

  const existingOwner = await OwnerAuth.findOne({ email: ownerEmail });

  if (!existingOwner) {
    const passwordHash = ownerPasswordPlain
      ? bcrypt.hashSync(ownerPasswordPlain, 12)
      : (ownerPasswordHashEnv || bcrypt.hashSync('JobberFachri2026!', 12));

    await OwnerAuth.create({
      email: ownerEmail,
      passwordHash,
      failedAttempts: 0,
      lockUntil: null,
      refreshTokens: []
    });
    console.log(`[Seed] Akun OwnerAuth diinisialisasi untuk ${ownerEmail}`);
  } else {
    // Sinkronkan otomatis jika OWNER_PASSWORD / OWNER_PASSWORD_HASH diubah di Render atau .env
    let needsUpdate = false;

    if (ownerPasswordPlain && !bcrypt.compareSync(ownerPasswordPlain, existingOwner.passwordHash)) {
      existingOwner.passwordHash = bcrypt.hashSync(ownerPasswordPlain, 12);
      needsUpdate = true;
    } else if (!ownerPasswordPlain && ownerPasswordHashEnv && existingOwner.passwordHash !== ownerPasswordHashEnv) {
      existingOwner.passwordHash = ownerPasswordHashEnv;
      needsUpdate = true;
    }

    if (needsUpdate || (existingOwner.lockUntil && existingOwner.lockUntil <= new Date())) {
      existingOwner.failedAttempts = 0;
      existingOwner.lockUntil = null;
      await existingOwner.save();
      console.log(`[Seed] Kredensial & status kunci OwnerAuth diperbarui untuk ${ownerEmail}`);
    }
  }

  const existingProfile = await CandidateProfile.findOne({ email: ownerEmail });
  if (!existingProfile) {
    await CandidateProfile.create({
      fullName: 'Fachri Rizki Fadillah',
      email: ownerEmail,
      phone: process.env.MY_WA_NUMBER || '6281234567890',
      address: 'Cipanas, Kabupaten Cianjur, Jawa Barat',
      education: 'SMKN 1 Cianjur - Teknik Komputer dan Jaringan',
      skills: [
        'Manajemen Inventori',
        'FEFO & FIFO',
        'SAP & TMS',
        'Warehouse Inbound/Outbound',
        'Quality Control',
        'CPOB & K3 Dasar',
        'Microsoft Excel & Data Entry',
        'Supply Chain & Route Planning'
      ],
      experienceSummary: 'Admin Transport Logistic & Route Planner di PT Cianjur Alam Utama (Wings Group, 2021-2025) mengelola dokumentasi 50+ armada, SAP/TMS, 95% on-time delivery; Quality Control & Inbound/Outbound Coordinator di PT Sindang Asih Makmur (2025-2026).',
      homeCoordinates: {
        lat: -6.7335,
        lng: 107.0414,
        label: 'Cipanas, Cianjur (Domisili Tersimpan)'
      },
      activeOrigin: {
        mode: 'saved_home',
        lat: -6.7335,
        lng: 107.0414,
        label: 'Cipanas, Cianjur',
        updatedAt: new Date()
      },
      targetRegions: ['Cianjur', 'Karawang', 'Cikarang', 'Cikampek', 'Sukabumi', 'Parung Kuda'],
      targetRoles: ['Staff Gudang', 'Logistik', 'Admin'],
      standardEssays: {
        motivation: 'Saya memiliki pengalaman langsung di bidang logistik, administrasi transportasi (SAP/TMS), pengendalian stok FEFO/FIFO, dan quality control sehingga siap berkontribusi menjaga akurasi inventori dan kelancaran distribusi perusahaan.',
        salaryExpectation: 'Sesuai standar UMK wilayah penempatan dan kebijakan perusahaan',
        availability: 'Siap bergabung segera (Immediate)'
      },
      isEcoMode: false
    });
    console.log('[Seed] CandidateProfile Fachri Rizki Fadillah berhasil dibuat.');
  }

  // Seed Portal Agregator & Portal Lokal Default (FR-04 & FR-14)
  const portalCount = await JobPortal.countDocuments();
  if (portalCount === 0) {
    await JobPortal.insertMany([
      { name: 'JobStreet Indonesia', url: 'https://id.jobstreet.com/id/staff-gudang-jobs', regionTag: 'Semua', isPaid: false, isBuiltIn: true },
      { name: 'LinkedIn Jobs', url: 'https://www.linkedin.com/jobs/search/?keywords=Staff%20Gudang%20Logistik&location=West%20Java', regionTag: 'Semua', isPaid: false, isBuiltIn: true },
      { name: 'Glints Indonesia', url: 'https://glints.com/id/opportunities/jobs/explore?keyword=Admin+Logistik', regionTag: 'Semua', isPaid: false, isBuiltIn: true },
      { name: 'Indeed Indonesia', url: 'https://id.indeed.com/jobs?q=Staff+Gudang&l=Jawa+Barat', regionTag: 'Semua', isPaid: false, isBuiltIn: true },
      { name: 'Jooble Indonesia', url: 'https://id.jooble.org/lowongan-kerja-staff-gudang/Jawa-Barat', regionTag: 'Semua', isPaid: false, isBuiltIn: true },
      { name: 'Loker Cianjur', url: 'https://www.lokercianjur.com', regionTag: 'Cianjur', isPaid: false, isBuiltIn: false },
      { name: 'Loker Karawang', url: 'https://www.lokerkarawang.id', regionTag: 'Karawang', isPaid: false, isBuiltIn: false },
      { name: 'Loker Purwasuka', url: 'https://www.lokerpurwasuka.com', regionTag: 'Cikampek', isPaid: false, isBuiltIn: false },
      { name: 'LokerSMI (Sukabumi)', url: 'https://www.lokersmi.com', regionTag: 'Sukabumi', isPaid: false, isBuiltIn: false }
    ]);
  }

  // Seed Preset Dokumen Perusahaan Default (FR-03)
  const presetCount = await DocumentBundlePreset.countDocuments();
  if (presetCount === 0) {
    await DocumentBundlePreset.insertMany([
      {
        presetName: 'Otsuka',
        targetCompanyKeyword: 'otsuka',
        description: 'CV Logistik/Produksi -> Ijazah -> Transkrip Nilai -> KTP -> Paklaring',
        mergeOrder: ['CV', 'IJAZAH', 'TRANSKRIP', 'KTP', 'PAKLARING'],
        assetIds: []
      },
      {
        presetName: 'Novell',
        targetCompanyKeyword: 'novell',
        description: 'CV Admin/Gudang Farmasi -> Ijazah -> Sertifikat K3/CPOB -> KTP -> Paklaring',
        mergeOrder: ['CV', 'IJAZAH', 'SERTIFIKAT', 'KTP', 'PAKLARING'],
        assetIds: []
      },
      {
        presetName: 'Cika Surya',
        targetCompanyKeyword: 'cika surya',
        description: 'CV Staff Gudang -> KTP -> Ijazah -> Paklaring',
        mergeOrder: ['CV', 'KTP', 'IJAZAH', 'PAKLARING'],
        assetIds: []
      }
    ]);
  }
}

module.exports = { connectDB, getGridFSBucket, seedInitialData };
