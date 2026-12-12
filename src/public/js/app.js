// ============================================================================
// 0. MOBILE ONBOARDING SPLASH & OFFLINE CACHE (FR-21)
// ============================================================================
(function initMobileSplashAndOfflineCache() {
  if (window.innerWidth < 1024 && !sessionStorage.getItem('jobber_splash_seen')) {
    const splash = document.getElementById('mobileOnboardingSplash');
    if (splash) splash.classList.remove('hidden');
  }

  if (navigator.onLine) {
    fetch('/api/v1/sync/state')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (data && data.success) {
          localStorage.setItem('jobber_offline_snapshot', JSON.stringify(data));
        }
      })
      .catch(() => {});
  }

  window.addEventListener('offline', () => {
    const lbl = document.getElementById('syncStatusLabel');
    const dot = document.getElementById('syncDotIndicator');
    if (lbl) lbl.textContent = 'Offline Cache';
    if (dot) dot.classList.replace('bg-emerald-500', 'bg-amber-500');
  });

  window.addEventListener('online', () => {
    const lbl = document.getElementById('syncStatusLabel');
    const dot = document.getElementById('syncDotIndicator');
    if (lbl) lbl.textContent = 'Sync';
    if (dot) dot.classList.replace('bg-amber-500', 'bg-emerald-500');
    flushOfflineQueue();
  });
})();

function dismissMobileSplash() {
  sessionStorage.setItem('jobber_splash_seen', '1');
  document.getElementById('mobileOnboardingSplash')?.classList.add('hidden');
}

async function flushOfflineQueue() {
  const queue = JSON.parse(localStorage.getItem('jobber_offline_actions') || '[]');
  if (queue.length === 0) return;
  for (const action of queue) {
    try {
      await fetch(action.url, {
        method: action.method || 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action.body)
      });
    } catch (e) {}
  }
  localStorage.removeItem('jobber_offline_actions');
  window.location.reload();
}

// FR-01: Dukung tempel tangkapan layar poster langsung dengan Ctrl+V di Web
window.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      const file = item.getAsFile();
      const input = document.getElementById('posterImageInput');
      if (file && input) {
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;
        openQuickCaptureModal();
      }
      break;
    }
  }
});

// ============================================================================
// 1. REAL-TIME SOCKET.IO SYNC HUB CLIENT (FR-21)
// ============================================================================
const socket = typeof io !== 'undefined'
  ? io({ auth: { platform: window.innerWidth < 1024 ? 'web_mobile' : 'web_desktop' } })
  : null;

if (socket) {
  socket.on('connect', () => {
    const dot = document.getElementById('syncDotIndicator');
    if (dot) dot.classList.replace('bg-red-500', 'bg-emerald-500');
  });

  socket.on('disconnect', () => {
    const dot = document.getElementById('syncDotIndicator');
    if (dot) dot.classList.replace('bg-emerald-500', 'bg-red-500');
  });

  socket.on('sync:new_job_draft', () => window.location.reload());
  socket.on('sync:draft_updated', () => window.location.reload());
  socket.on('sync:location_updated', (origin) => {
    const lbl = document.getElementById('desktopOriginLabel');
    if (lbl && origin.label) lbl.textContent = origin.label;
    window.location.reload();
  });
  socket.on('sync:eco_mode_updated', ({ isEcoMode }) => {
    const txt = document.getElementById('ecoModeStatusText');
    if (txt) txt.textContent = isEcoMode ? 'ON' : 'OFF';
  });
  socket.on('sync:robot_suggestion', (suggestion) => {
    window.__ROBOT_SUGGESTIONS__ = [suggestion, ...(window.__ROBOT_SUGGESTIONS__ || [])];
    if (window.JobberRobot && typeof window.JobberRobot.speak === 'function') {
      window.JobberRobot.speak(
        'Notifikasi AI Baru',
        'Saran Real-Time ✨',
        suggestion.text,
        suggestion.actionLabel || 'Lihat Detail',
        suggestion.draftId || 'draft-1',
        'excited'
      );
    }
  });
}

// ============================================================================
// 2. HELPER ASISTEN ROBOT & INLINE MOBILE CHAT
// ============================================================================
function handleInlineAiAsk() {
  const input = document.getElementById('mobileInlineChatInput');
  const reply = document.getElementById('mobileInlineRobotMsg');
  if (!input || !reply || !input.value.trim()) return;
  const q = input.value.trim();
  input.value = '';
  reply.textContent = `Siap Fachri! Memproses "${q}" — gunakan tombol Scan di bawah jika ingin mengekstrak poster loker baru.`;
}

// ============================================================================
// 3. FILTER DAERAH (FR-06) & NAVIGASI SECTION/HALAMAN
// ============================================================================
let activeRegionFilter = 'Semua';

function selectRegionFilter(region, btnEl) {
  activeRegionFilter = region;
  document.querySelectorAll('.region-chip').forEach((chip) => {
    chip.className = 'region-chip shrink-0 px-3.5 py-1.5 rounded-full text-xs font-semibold transition bg-white/90 text-slate-600 border border-slate-200/80 hover:border-indigo-300';
  });
  if (btnEl) {
    btnEl.className = 'region-chip shrink-0 px-3.5 py-1.5 rounded-full text-xs font-semibold transition bg-indigo-600 text-white shadow-sm';
  }
  filterJobCards();
}

function filterJobCards(overrideQuery) {
  const deskQ = document.getElementById('desktopSearchInput')?.value || '';
  const query = (overrideQuery !== undefined ? overrideQuery : deskQ).toLowerCase().trim();

  document.querySelectorAll('.job-card-item').forEach((card) => {
    const cardRegion = card.getAttribute('data-region') || 'Lainnya';
    const cardSearch = card.getAttribute('data-search') || '';
    const regionMatch = activeRegionFilter === 'Semua' || cardRegion === activeRegionFilter;
    const textMatch = !query || cardSearch.includes(query);
    card.style.display = (regionMatch && textMatch) ? 'block' : 'none';
  });
}

function switchMobileSegment(segment, btnEl) {
  document.querySelectorAll('.mobile-seg-btn').forEach((b) => {
    b.className = 'mobile-seg-btn py-2 rounded-xl text-xs font-semibold text-slate-600';
  });
  if (btnEl) {
    btnEl.className = 'mobile-seg-btn py-2 rounded-xl text-xs font-bold bg-indigo-600 text-white shadow-sm';
  }

  document.querySelectorAll('.job-card-item').forEach((card) => {
    const status = card.getAttribute('data-status') || '';
    if (segment === 'untukmu') card.style.display = 'block';
    else if (segment === 'dilamar') {
      const applied = ['Queued_Email', 'Terkirim', 'Applied via Form', 'Applied via Company Web', 'Interview', 'Diterima'].includes(status);
      card.style.display = applied ? 'block' : 'none';
    } else {
      card.style.display = status === 'Draf' ? 'block' : 'none';
    }
  });
}

function switchWorkspaceSection(sectionId, btnEl) {
  const normalizedId = sectionId.startsWith('section-') ? sectionId : 'section-' + sectionId;
  const target = document.getElementById(normalizedId);
  if (!target) return;

  document.querySelectorAll('.workspace-section').forEach((sec) => sec.classList.add('hidden'));
  target.classList.remove('hidden');

  /* Perbarui status tombol aktif di Sidebar Desktop */
  const sideButtons = document.querySelectorAll('.nav-side-btn[data-section-target]');
  if (sideButtons.length > 0) {
    sideButtons.forEach((btn) => {
      btn.className = 'nav-side-btn w-full flex items-center justify-between px-3.5 py-2.5 rounded-2xl text-xs font-semibold text-slate-600 hover:bg-indigo-50/80 transition';
    });
    const activeSideBtn = (btnEl && btnEl.classList.contains('nav-side-btn'))
      ? btnEl
      : document.querySelector(`.nav-side-btn[data-section-target="${normalizedId}"]`);
    if (activeSideBtn) {
      activeSideBtn.className = 'nav-side-btn w-full flex items-center justify-between px-3.5 py-2.5 rounded-2xl text-xs font-bold btn-brand-gradient';
    }
  }

  /* Perbarui status tombol aktif di Bottom Navigation Mobile */
  const mobileButtons = document.querySelectorAll('.mobile-nav-btn[data-section-target]');
  if (mobileButtons.length > 0) {
    mobileButtons.forEach((btn) => {
      btn.classList.remove('text-indigo-600', 'font-bold');
      btn.classList.add('text-slate-500', 'font-semibold');
    });
    const activeMobBtn = document.querySelector(`.mobile-nav-btn[data-section-target="${normalizedId}"]`);
    if (activeMobBtn) {
      activeMobBtn.classList.remove('text-slate-500', 'font-semibold');
      activeMobBtn.classList.add('text-indigo-600', 'font-bold');
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const initialTab = window.__INITIAL_ACTIVE_TAB__;
  if (initialTab && initialTab !== 'dashboard') {
    const targetId = initialTab.startsWith('section-') ? initialTab : 'section-' + initialTab;
    if (document.getElementById(targetId)) {
      switchWorkspaceSection(targetId);
    }
  }
});

// ============================================================================
// 4. MODAL DETAIL PEKERJAAN, LEARNING GATE, INTERVIEW & AUTOFILL
// ============================================================================
function openModal(id) { document.getElementById(id)?.classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id)?.classList.add('hidden'); }
function openQuickCaptureModal() { openModal('quickCaptureModal'); }
function openOriginModal() { openModal('originModal'); }

function openExecutionModal({ draft, job, learn, exp }) {
  const body = document.getElementById('executionModalBody');
  if (!body || !draft || !job) return;
  const isUnderstood = Boolean(learn?.isUnderstood);
  const presetId = draft.presetId?._id || draft.presetId || '';
  const schedDate = draft.interviewSchedule?.dateTime
    ? new Date(draft.interviewSchedule.dateTime).toISOString().slice(0, 16)
    : '';

  body.innerHTML = `
    <div class="flex items-center justify-between pb-3">
      <button type="button" onclick="closeModal('executionModal')" class="text-sm font-bold text-slate-600 hover:text-slate-900">
        ← Kembali
      </button>
      <span class="text-sm font-extrabold text-slate-900">Detail Pekerjaan</span>
      <button type="button" onclick="closeModal('executionModal')" class="text-slate-400 hover:text-slate-700 text-lg">✕</button>
    </div>

    <div class="rounded-3xl p-4 sm:p-5 text-white shadow-lg" style="background: var(--bg-banner-gradient);">
      <div class="flex items-center gap-3.5">
        <div class="w-14 h-14 rounded-2xl bg-white/20 flex items-center justify-center text-3xl shrink-0">🤖</div>
        <div>
          <span class="inline-block px-3 py-0.5 rounded-full bg-white text-indigo-700 text-[11px] font-extrabold">
            ${job.matchScore}% Match • Sangat Cocok
          </span>
          <h3 class="text-lg font-extrabold mt-1 leading-snug">${job.jobTitle}</h3>
          <p class="text-xs text-indigo-100">${job.companyName} • ${job.region}</p>
        </div>
      </div>

      <div class="flex flex-wrap gap-2 mt-3.5 text-[11px] font-semibold">
        <span class="px-3 py-1 rounded-full bg-white/15">🕒 ${job.employmentType}</span>
        <span class="px-3 py-1 rounded-full bg-white/15">💰 ${job.salaryRange}</span>
        ${exp ? `<span class="px-3 py-1 rounded-full bg-white/15">🛵 ${exp.distanceKm} km (~Rp ${exp.estimatedFuelCostIdr.toLocaleString('id-ID')} PP)</span>` : ''}
      </div>
    </div>

    <div class="mt-4 space-y-2.5">
      <div class="flex items-center justify-between text-xs font-extrabold text-slate-900">
        <span>Kecocokan AI</span>
        <span class="text-indigo-600 tabular-nums">${job.matchScore}%</span>
      </div>
      <div class="w-full h-2.5 rounded-full bg-indigo-100 overflow-hidden">
        <div class="h-full rounded-full btn-brand-gradient" style="width: ${job.matchScore}%;"></div>
      </div>
      <div class="p-3 rounded-2xl bg-slate-50 border border-slate-200/80 text-xs text-slate-700">
        <strong class="text-slate-900 block mb-0.5">AI Ringkasan Kecocokan</strong>
        ${job.matchReason || 'Profil dan pengalaman gudang/logistik kamu sangat sesuai untuk posisi ini.'}
      </div>
    </div>

    <div class="mt-4 p-4 rounded-2xl bg-indigo-50/70 border border-indigo-100 space-y-2">
      <p class="text-xs font-extrabold text-indigo-900">📘 Tanggung Jawab & 5 Jobdesk Learning Gate (FR-10)</p>
      <p class="text-xs text-slate-700">${learn?.companySummary || ''}</p>
      <ul class="list-disc pl-5 text-xs text-slate-700 space-y-1">
        ${(learn?.fiveKeyJobdesks || []).map(item => `<li>${item}</li>`).join('')}
      </ul>
      <div class="flex flex-wrap gap-1.5 pt-1">
        ${(learn?.technicalGlossary || []).map(g => `<span class="px-2.5 py-1 rounded-lg bg-white border border-indigo-100 text-[11px] text-slate-700"><strong>${g.term}:</strong> ${g.definition}</span>`).join('')}
      </div>
      <label class="flex items-center gap-2 pt-2 cursor-pointer text-xs font-bold text-indigo-900">
        <input type="checkbox" id="learningUnderstandChk" ${isUnderstood ? 'checked' : ''}
               onchange="acknowledgeLearning('${draft._id}', this.checked)"
               class="w-4 h-4 accent-indigo-600 rounded" />
        <span>Saya Paham 5 Jobdesk & Istilah Teknis di atas (Wajib sebelum kirim)</span>
      </label>
    </div>

    <div class="mt-4 p-4 rounded-2xl bg-purple-50/60 border border-purple-100 space-y-2.5">
      <p class="text-xs font-extrabold text-purple-950">🗓️ Follow-Up & Interview Prep Panel (FR-12)</p>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input type="datetime-local" id="interviewDateTimeInput" value="${schedDate}"
               class="px-3 py-2 rounded-xl border border-purple-200 text-xs bg-white" />
        <input type="text" id="interviewLocationLinkInput" value="${(draft.interviewSchedule?.locationOrLink || '').replace(/"/g, '&quot;')}"
               placeholder="Lokasi Pabrik / Tautan Zoom / Google Meet..."
               class="px-3 py-2 rounded-xl border border-purple-200 text-xs bg-white" />
      </div>
      <textarea id="interviewPrepNotesInput" rows="2"
                placeholder="Contekan jawaban wawancara / catatan persiapan HRD..."
                class="w-full px-3 py-2 rounded-xl border border-purple-200 text-xs bg-white">${draft.interviewSchedule?.prepNotes || 'Siap jelaskan pengalaman SAP/TMS di Wings Group & kontrol stok FEFO/QC di PT Sindang Asih Makmur.'}</textarea>
      <button type="button" onclick="saveInterviewSchedule('${draft._id}')"
              class="px-4 py-1.5 rounded-full bg-purple-700 text-white text-[11px] font-bold">
        💾 Simpan Jadwal Wawancara (Status -> Interview)
      </button>
    </div>

    ${job.applicationType === 'EMAIL' ? `
      <div class="mt-4 space-y-3">
        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1">Subjek Email (Patuhi Format Wajib FR-08)</label>
          <input type="text" id="execEmailSubject" value="${(draft.emailSubject || '').replace(/"/g, '&quot;')}"
                 class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold" />
        </div>
        <div>
          <label class="block text-xs font-bold text-slate-700 mb-1">Badan Surat Lamaran</label>
          <textarea id="execCoverLetter" rows="5" class="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs">${draft.coverLetterBody || ''}</textarea>
        </div>
        <div class="flex flex-wrap gap-2.5 pt-1">
          ${presetId ? `<a href="/api/v1/presets/${presetId}/download" class="px-5 py-2.5 rounded-full border border-slate-300 text-slate-800 text-xs font-bold">⬇️ Unduh PDF</a>` : ''}
          <button type="button" id="execSendEmailBtn" onclick="submitEmailApplication('${draft._id}')"
                  ${!isUnderstood ? 'disabled' : ''}
                  class="flex-1 py-2.5 rounded-full btn-brand-gradient text-xs font-bold disabled:opacity-40">
            Lamar Sekarang 🚀 (Antrean Email)
          </button>
        </div>
      </div>
    ` : `
      <div class="mt-4 space-y-3">
        <p class="text-xs font-extrabold text-slate-900">📋 Contekan Jawaban Siap Salin (1-Click Copy)</p>
        <div class="space-y-2 max-h-48 overflow-y-auto pr-1">
          ${(draft.formCheatSheet || []).map(item => `
            <div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <p class="text-[11px] font-bold text-slate-500">${item.question}</p>
                <p class="text-xs font-semibold text-slate-900 truncate">${item.suggestedAnswer}</p>
              </div>
              <button type="button" onclick="navigator.clipboard.writeText('${(item.suggestedAnswer || '').replace(/'/g, "\\'")}'); alert('Tersalin!');"
                      class="shrink-0 px-2.5 py-1 rounded-lg bg-indigo-100 text-indigo-700 text-[11px] font-bold">
                Salin
              </button>
            </div>
          `).join('')}
        </div>

        <div class="flex flex-wrap gap-2 pt-2">
          ${presetId ? `<a href="/api/v1/presets/${presetId}/download" class="px-4 py-2.5 rounded-full border border-slate-300 text-slate-800 text-xs font-bold">⬇️ PDF Preset</a>` : ''}
          ${job.applicationUrl ? `<a href="${job.applicationUrl}" target="_blank" rel="noopener" class="px-4 py-2.5 rounded-full bg-indigo-100 text-indigo-800 text-xs font-bold">🔗 Buka Form/Web</a>` : ''}
          <button type="button" onclick="markExternalSubmitted('${draft._id}', '${job.applicationType}')"
                  class="flex-1 py-2.5 rounded-full btn-brand-gradient text-xs font-bold">
            ✅ Saya Sudah Submit (${job.applicationType === 'COMPANY_WEB' ? 'Applied via Company Web' : 'Applied via Form'})
          </button>
        </div>
      </div>
    `}
  `;

  openModal('executionModal');
}

// ============================================================================
// 5. AKSI API KLIEN (QUICK CAPTURE, LEARNING GATE, INTERVIEW, GPS, LOGOUT ALL)
// ============================================================================
document.getElementById('quickCaptureForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('quickCaptureSubmitBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Memproses OCR & AI Matching...';

  try {
    const fd = new FormData(e.target);
    const res = await fetch('/api/v1/jobs/quick-capture', { method: 'POST', body: fd });
    const data = await res.json();
    if (!data.success) throw new Error(data.message);
    window.location.reload();
  } catch (err) {
    alert(err.message);
    btn.disabled = false;
    btn.textContent = '✨ Ekstrak OCR, Cek Anti-Scam & Hitung Kecocokan';
  }
});

async function acknowledgeLearning(draftId, isUnderstood) {
  const payload = { isUnderstood };
  if (!navigator.onLine) {
    const q = JSON.parse(localStorage.getItem('jobber_offline_actions') || '[]');
    q.push({ url: `/api/v1/drafts/${draftId}/learning-ack`, method: 'POST', body: payload });
    localStorage.setItem('jobber_offline_actions', JSON.stringify(q));
  } else {
    await fetch(`/api/v1/drafts/${draftId}/learning-ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  }
  const sendBtn = document.getElementById('execSendEmailBtn');
  if (sendBtn) sendBtn.disabled = !isUnderstood;
}

async function saveInterviewSchedule(draftId) {
  const res = await fetch(`/api/v1/drafts/${draftId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status: 'Interview',
      interviewSchedule: {
        dateTime: document.getElementById('interviewDateTimeInput')?.value || null,
        locationOrLink: document.getElementById('interviewLocationLinkInput')?.value || '',
        prepNotes: document.getElementById('interviewPrepNotesInput')?.value || ''
      }
    })
  });
  const data = await res.json();
  if (data.success) {
    alert('Jadwal wawancara berhasil disimpan & tersinkron ke seluruh perangkat!');
    window.location.reload();
  }
}

async function saveRejectionEvaluation(draftId) {
  const rejectionReason = document.getElementById(`rejReason-${draftId}`)?.value || '';
  const res = await fetch(`/api/v1/drafts/${draftId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rejectionReason })
  });
  const data = await res.json();
  if (data.success) alert('Catatan evaluasi penolakan tersimpan untuk pembelajaran AI!');
}

async function submitEmailApplication(draftId) {
  const res = await fetch(`/api/v1/drafts/${draftId}/send-email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      emailSubject: document.getElementById('execEmailSubject')?.value,
      coverLetterBody: document.getElementById('execCoverLetter')?.value
    })
  });
  const data = await res.json();
  alert(data.message);
  if (data.success) window.location.reload();
}

async function markExternalSubmitted(draftId, channel) {
  const res = await fetch(`/api/v1/drafts/${draftId}/mark-submitted`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel })
  });
  const data = await res.json();
  if (data.success) window.location.reload();
}

async function updateDraftStatus(draftId, status) {
  await fetch(`/api/v1/drafts/${draftId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status })
  });
}

function useLiveGpsOrigin() {
  if (!navigator.geolocation) return alert('Browser tidak mendukung GPS.');
  navigator.geolocation.getCurrentPosition(
    (pos) => setCustomOrigin(pos.coords.latitude, pos.coords.longitude, 'GPS Real-Time Saat Ini', 'live_gps'),
    () => alert('Izin lokasi GPS ditolak.')
  );
}

function submitCustomPinOrigin() {
  const label = document.getElementById('customPinLabel')?.value || 'Pin Lokasi Kustom';
  const lat = parseFloat(document.getElementById('customPinLat')?.value);
  const lng = parseFloat(document.getElementById('customPinLng')?.value);
  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    return alert('Masukkan koordinat Latitude dan Longitude yang valid.');
  }
  setCustomOrigin(lat, lng, label, 'custom_pin');
}

async function setCustomOrigin(lat, lng, label, mode) {
  const res = await fetch('/api/v1/profile/origin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lat, lng, label, mode })
  });
  const data = await res.json();
  if (data.success) window.location.reload();
}

async function toggleEcoMode() {
  const currentlyOn = document.getElementById('ecoModeStatusText')?.textContent === 'ON';
  const res = await fetch('/api/v1/profile/eco-mode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ isEcoMode: !currentlyOn })
  });
  const data = await res.json();
  if (data.success) window.location.reload();
}

document.getElementById('uploadDocForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const res = await fetch('/api/v1/documents/upload', { method: 'POST', body: fd });
  const data = await res.json();
  if (data.success) {
    alert('Dokumen berhasil diunggah & diekstrak!');
    window.location.reload();
  } else {
    alert(data.message);
  }
});

async function compilePreset(presetId) {
  const res = await fetch(`/api/v1/presets/${presetId}/compile`, { method: 'POST' });
  const data = await res.json();
  alert(data.success ? 'Bundel PDF <= 2MB berhasil dikompilasi!' : data.message);
  if (data.success) window.location.reload();
}

document.getElementById('addPortalForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const res = await fetch('/api/v1/portals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.fromEntries(fd.entries()))
  });
  const data = await res.json();
  if (data.success) window.location.reload();
});

async function startInterviewSimulation() {
  const companyName = document.getElementById('interviewCompanyInput').value;
  const jobTitle = document.getElementById('interviewRoleInput').value;
  const area = document.getElementById('interviewQuestionsArea');
  area.innerHTML = '<p class="text-xs text-indigo-600 font-semibold">⏳ Menyiapkan 5 pertanyaan HRD AI...</p>';

  const res = await fetch('/api/v1/interview/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ companyName, jobTitle })
  });
  const data = await res.json();
  if (!data.success) return;

  const session = data.session;
  area.innerHTML = session.questions.map((q, idx) => `
    <div class="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
      <p class="text-xs font-extrabold text-slate-900">Pertanyaan ${q.questionNumber}: ${q.questionText}</p>
      <textarea id="intAns-${idx}" rows="2" placeholder="Ketik atau gunakan voice-to-text keyboard HP..."
                class="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white"></textarea>
      <div class="flex items-center justify-between">
        <button type="button" onclick="submitInterviewAnswer('${session._id}', ${idx})"
                class="px-4 py-1.5 rounded-full btn-brand-gradient text-[11px] font-bold">
          Nilai Jawaban AI
        </button>
        <span id="intScore-${idx}" class="text-xs font-extrabold text-indigo-700"></span>
      </div>
      <p id="intFeedback-${idx}" class="text-[11px] text-slate-600"></p>
    </div>
  `).join('');
}

async function submitInterviewAnswer(sessionId, idx) {
  const userAnswer = document.getElementById(`intAns-${idx}`).value;
  const res = await fetch(`/api/v1/interview/${sessionId}/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ questionIndex: idx, userAnswer })
  });
  const data = await res.json();
  if (data.success) {
    const q = data.session.questions[idx];
    document.getElementById(`intScore-${idx}`).textContent = `Skor: ${q.score}/100`;
    document.getElementById(`intFeedback-${idx}`).textContent = `💡 ${q.aiFeedback}`;
  }
}

function copySmartBookmarklet() {
  const origin = window.location.origin;
  const code = `javascript:(function(){var s=document.createElement('script');s.src='${origin}/public/js/bookmarklet.js?v='+Date.now();s.dataset.jobberApi='${origin}';document.body.appendChild(s);})();`;
  navigator.clipboard.writeText(code);
  alert('Kode Smart Bookmarklet Jobber berhasil disalin! Buat bookmark baru di browser dan tempel pada kolom URL.');
}

async function logoutOwner() {
  const res = await fetch('/logout', { method: 'POST' });
  const data = await res.json();
  window.location.href = data.redirectTo || '/login';
}

async function logoutAllDevices() {
  if (!confirm('Cabut seluruh sesi aktif di Web & Mobile App sekarang?')) return;
  await fetch('/api/v1/auth/logout-all', { method: 'POST' });
  window.location.href = '/login';
}