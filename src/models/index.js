const mongoose = require('mongoose');
const { Schema } = mongoose;

// 1. OwnerAuth (FR-24: Kredensial tunggal pemilik + Refresh Token Mobile/Bookmarklet + Lockout)
const ownerAuthSchema = new Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true },
  lastLoginAt: { type: Date },
  failedAttempts: { type: Number, default: 0 },
  lockUntil: { type: Date, default: null },
  refreshTokens: [{
    token: String,
    deviceName: String,
    platform: { type: String, enum: ['mobile_app', 'bookmarklet', 'web_pwa'], default: 'mobile_app' },
    createdAt: { type: Date, default: Date.now },
    expiresAt: Date
  }]
}, { timestamps: true });

// 2. CandidateProfile (Profil lengkap, activeOrigin dinamis FR-19, targetRegions, & isEcoMode FR-20)
const candidateProfileSchema = new Schema({
  fullName: { type: String, required: true },
  email: { type: String, required: true },
  phone: { type: String, required: true },
  address: { type: String, required: true },
  education: { type: String },
  skills: [{ type: String }],
  experienceSummary: { type: String },
  homeCoordinates: {
    lat: { type: Number, default: -6.7335 },
    lng: { type: Number, default: 107.0414 },
    label: { type: String, default: 'Cipanas, Cianjur' }
  },
  activeOrigin: {
    mode: { type: String, enum: ['saved_home', 'live_gps', 'custom_pin'], default: 'saved_home' },
    lat: { type: Number, default: -6.7335 },
    lng: { type: Number, default: 107.0414 },
    label: { type: String, default: 'Cipanas, Cianjur' },
    updatedAt: { type: Date, default: Date.now }
  },
  targetRegions: [{ type: String }],
  targetRoles: [{ type: String }],
  standardEssays: {
    motivation: String,
    salaryExpectation: String,
    availability: String
  },
  isEcoMode: { type: Boolean, default: false }
}, { timestamps: true });

// 3. DocumentAsset (FR-02: Gudang PDF individu + extractedText hasil pdf-parse + GridFS ID)
const documentAssetSchema = new Schema({
  docType: {
    type: String,
    enum: ['CV', 'KTP', 'IJAZAH', 'TRANSKRIP', 'SERTIFIKAT', 'PAKLARING', 'LAINNYA'],
    required: true
  },
  title: { type: String, required: true },
  originalFilename: { type: String, required: true },
  gridFsFileId: { type: Schema.Types.ObjectId, required: true },
  sizeBytes: { type: Number, required: true },
  extractedText: { type: String, default: '' }
}, { timestamps: true });

// 4. DocumentBundlePreset (FR-03: Preset perusahaan Otsuka, Novell, Cika Surya <= 2MB)
const documentBundlePresetSchema = new Schema({
  presetName: { type: String, required: true, unique: true },
  targetCompanyKeyword: { type: String, default: '' },
  description: { type: String },
  mergeOrder: [{ type: String }],
  assetIds: [{ type: Schema.Types.ObjectId, ref: 'DocumentAsset' }],
  mergedGridFsFileId: { type: Schema.Types.ObjectId, default: null },
  mergedFilename: { type: String, default: '' },
  mergedSizeBytes: { type: Number, default: 0 },
  lastCompiledAt: { type: Date }
}, { timestamps: true });

// 5. JobListing (FR-01, FR-04, FR-07, FR-11, FR-22, FR-23)
const jobListingSchema = new Schema({
  companyName: { type: String, required: true },
  jobTitle: { type: String, required: true },
  region: {
    type: String,
    enum: ['Cianjur', 'Karawang', 'Cikarang', 'Cikampek', 'Sukabumi', 'Parung Kuda', 'Lainnya'],
    default: 'Lainnya'
  },
  rawLocation: { type: String, default: '' },
  destinationCoordinates: {
    lat: { type: Number, default: null },
    lng: { type: Number, default: null }
  },
  employmentType: { type: String, default: 'Fulltime' },
  salaryRange: { type: String, default: 'Kompetitif' },
  deadlineText: { type: String, default: 'Segera' },
  applicationType: {
    type: String,
    enum: ['EMAIL', 'EXTERNAL_FORM', 'COMPANY_WEB'],
    default: 'EMAIL'
  },
  targetEmail: { type: String, default: '' },
  applicationUrl: { type: String, default: '' },
  sourceUrl: { type: String, default: '' },
  sourcePlatform: { type: String, default: 'Quick Capture' },
  rawDescription: { type: String, default: '' },
  qualifications: [{ type: String }],
  mandatorySubjectRule: { type: String, default: '' },
  matchScore: { type: Number, default: 0, min: 0, max: 100 },
  matchReason: { type: String, default: '' },
  matchedSkills: [{ type: String }],
  missingSkills: [{ type: String }],
  scamScore: { type: Number, default: 0, min: 0, max: 100 },
  scamFlags: [{ type: String }],
  isScamBlocked: { type: Boolean, default: false },
  recommendedPresetName: { type: String, default: 'Otsuka' },
  isSaved: { type: Boolean, default: false }
}, { timestamps: true });

jobListingSchema.index({ companyName: 1, jobTitle: 1 });

// 6. ApplicationDraft (FR-05, FR-06, FR-08, FR-09, FR-15, FR-16, FR-22)
const applicationDraftSchema = new Schema({
  jobId: { type: Schema.Types.ObjectId, ref: 'JobListing', required: true },
  presetId: { type: Schema.Types.ObjectId, ref: 'DocumentBundlePreset', default: null },
  emailSubject: { type: String, default: '' },
  coverLetterBody: { type: String, default: '' },
  formCheatSheet: [{
    question: String,
    suggestedAnswer: String
  }],
  status: {
    type: String,
    enum: [
      'Baru',
      'Draf',
      'Queued_Email',
      'Terkirim',
      'Applied via Form',
      'Applied via Company Web',
      'Interview',
      'Diterima',
      'Ditolak',
      'Ghosted'
    ],
    default: 'Draf'
  },
  queuedForSendAt: { type: Date, default: null },
  sentAt: { type: Date, default: null },
  followUpDueAt: { type: Date, default: null },
  isFollowUpReminded: { type: Boolean, default: false },
  interviewSchedule: {
    dateTime: { type: Date, default: null },
    locationOrLink: { type: String, default: '' },
    prepNotes: { type: String, default: '' }
  }
}, { timestamps: true });

// 7. CompanyProfile (FR-10: Profil singkat perusahaan untuk gerbang belajar)
const companyProfileSchema = new Schema({
  companyName: { type: String, required: true, unique: true },
  industry: { type: String, default: 'Manufaktur & Distribusi' },
  summary: { type: String, default: '' },
  productsOrServices: { type: String, default: '' }
}, { timestamps: true });

// 8. JobdeskLearning (FR-10: 5 Jobdesk utama + glosarium FEFO, SAP, CPOB + centang Saya Paham)
const jobdeskLearningSchema = new Schema({
  draftId: { type: Schema.Types.ObjectId, ref: 'ApplicationDraft', required: true, unique: true },
  companySummary: { type: String, default: '' },
  fiveKeyJobdesks: [{ type: String }],
  technicalGlossary: [{
    term: String,
    definition: String
  }],
  isUnderstood: { type: Boolean, default: false },
  understoodAt: { type: Date, default: null }
}, { timestamps: true });

// 9. JobPortal (FR-14: Portal agregator & portal dinamis lokal)
const jobPortalSchema = new Schema({
  name: { type: String, required: true },
  url: { type: String, required: true },
  regionTag: { type: String, default: 'Semua' },
  isPaid: { type: Boolean, default: false },
  isBuiltIn: { type: Boolean, default: false },
  lastScannedAt: { type: Date, default: null }
}, { timestamps: true });

// 10. BlacklistCompany (FR-11: Pemblokiran otomatis perusahaan/kontak scam)
const blacklistCompanySchema = new Schema({
  companyName: { type: String, required: true },
  contactEmailOrPhone: { type: String, default: '' },
  reason: { type: String, required: true },
  scamScore: { type: Number, default: 100 }
}, { timestamps: true });

// 11. InterviewSession (FR-18: Latihan Interview HRD AI 5 pertanyaan + skor 0-100)
const interviewSessionSchema = new Schema({
  draftId: { type: Schema.Types.ObjectId, ref: 'ApplicationDraft', default: null },
  companyName: { type: String, required: true },
  jobTitle: { type: String, required: true },
  questions: [{
    questionNumber: Number,
    questionText: String,
    userAnswer: { type: String, default: '' },
    score: { type: Number, default: 0 },
    aiFeedback: { type: String, default: '' }
  }],
  overallScore: { type: Number, default: 0 }
}, { timestamps: true });

// 12. ApplicationExpense (FR-19 & FR-20: Kalkulator jarak/ongkos dinamis + History evaluasi penolakan)
const applicationExpenseSchema = new Schema({
  draftId: { type: Schema.Types.ObjectId, ref: 'ApplicationDraft', required: true, unique: true },
  originMode: { type: String, enum: ['saved_home', 'live_gps', 'custom_pin'], default: 'saved_home' },
  originCoordinates: {
    lat: Number,
    lng: Number,
    label: String
  },
  destinationLabel: { type: String },
  distanceKm: { type: Number, default: 0 },
  estimatedMinutes: { type: Number, default: 0 },
  estimatedFuelCostIdr: { type: Number, default: 0 },
  isOver70KmWarning: { type: Boolean, default: false },
  rejectionReason: { type: String, default: '' },
  evaluationNotes: { type: String, default: '' }
}, { timestamps: true });

// 13. DeviceSyncSession (FR-17, FR-21 & FR-24: Sesi perangkat aktif Web & Mobile + FCM Token)
const deviceSyncSessionSchema = new Schema({
  deviceId: { type: String, required: true, unique: true },
  deviceName: { type: String, default: 'Perangkat Pemilik' },
  platform: { type: String, enum: ['web_desktop', 'web_mobile', 'mobile_app'], default: 'web_desktop' },
  fcmPushToken: { type: String, default: '' },
  lastKnownCoordinates: {
    lat: Number,
    lng: Number
  },
  isOnline: { type: Boolean, default: true },
  lastSyncedAt: { type: Date, default: Date.now }
}, { timestamps: true });

// 14. WebAutofillSession (FR-22 & FR-20: Cache pemetaan selector per domain perusahaan)
const webAutofillSessionSchema = new Schema({
  domain: { type: String, required: true, unique: true, lowercase: true },
  companyName: { type: String, default: '' },
  fieldMappings: [{
    fieldKey: String,
    labelHint: String,
    selector: String,
    mappedProfileKey: String,
    defaultValue: String
  }],
  hitCount: { type: Number, default: 1 }
}, { timestamps: true });

module.exports = {
  OwnerAuth: mongoose.model('OwnerAuth', ownerAuthSchema),
  CandidateProfile: mongoose.model('CandidateProfile', candidateProfileSchema),
  DocumentAsset: mongoose.model('DocumentAsset', documentAssetSchema),
  DocumentBundlePreset: mongoose.model('DocumentBundlePreset', documentBundlePresetSchema),
  JobListing: mongoose.model('JobListing', jobListingSchema),
  ApplicationDraft: mongoose.model('ApplicationDraft', applicationDraftSchema),
  CompanyProfile: mongoose.model('CompanyProfile', companyProfileSchema),
  JobdeskLearning: mongoose.model('JobdeskLearning', jobdeskLearningSchema),
  JobPortal: mongoose.model('JobPortal', jobPortalSchema),
  BlacklistCompany: mongoose.model('BlacklistCompany', blacklistCompanySchema),
  InterviewSession: mongoose.model('InterviewSession', interviewSessionSchema),
  ApplicationExpense: mongoose.model('ApplicationExpense', applicationExpenseSchema),
  DeviceSyncSession: mongoose.model('DeviceSyncSession', deviceSyncSessionSchema),
  WebAutofillSession: mongoose.model('WebAutofillSession', webAutofillSessionSchema)
};