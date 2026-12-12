(function () {
  /* ==========================================================================
     1. AUTO-INJECT GLOBAL MOTION CSS (AGAR SELALU AKTIF DI SEMUA HALAMAN)
     ========================================================================== */
  const GLOBAL_MOTION_CSS = `
    :root {
      --jb-spring: cubic-bezier(0.16, 1, 0.3, 1);
      --jb-bounce: cubic-bezier(0.34, 1.56, 0.64, 1);
    }

    @keyframes jbPageSweepIn {
      from { opacity: 0; transform: translateY(18px) scale(0.985); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }

    @keyframes jbFeatureSlideIn {
      from { opacity: 0; transform: translateX(18px) scale(0.99); }
      to { opacity: 1; transform: translateX(0) scale(1); }
    }

    @keyframes jbModalSpringIn {
      from { opacity: 0; transform: translateY(24px) scale(0.92); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }

    @keyframes jbCardCascade {
      from { opacity: 0; transform: translateY(18px) scale(0.98); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }

    .jb-anim-page { animation: jbPageSweepIn 0.55s var(--jb-spring) both; }
    .jb-anim-feature { animation: jbFeatureSlideIn 0.44s var(--jb-spring) both; }
    .jb-anim-modal { animation: jbModalSpringIn 0.4s var(--jb-bounce) both; }
    .jb-anim-card {
      animation: jbCardCascade 0.48s var(--jb-spring) both;
      animation-delay: calc(var(--jb-idx, 0) * 55ms);
    }

    .bento-solid-card,
    .bento-glass-panel {
      position: relative;
      transition: transform 0.25s var(--jb-spring), box-shadow 0.28s ease, border-color 0.28s ease;
      will-change: transform;
    }

    .bento-solid-card:hover,
    .bento-glass-panel:hover {
      box-shadow: 0 18px 36px -10px rgba(79, 70, 229, 0.16);
      border-color: rgba(129, 140, 248, 0.55);
    }

    button, a.rounded-full, a.rounded-xl, a.rounded-2xl {
      transition: transform 0.18s var(--jb-spring), box-shadow 0.2s ease, background-color 0.2s ease, filter 0.2s ease;
    }
    button:active, a.rounded-full:active {
      transform: scale(0.96);
    }
  `;

  function injectGlobalMotionStyles() {
    if (document.getElementById('jobber-universal-motion-css')) return;
    const style = document.createElement('style');
    style.id = 'jobber-universal-motion-css';
    style.textContent = GLOBAL_MOTION_CSS;
    document.head.appendChild(style);
  }

  function triggerAnim(el, className) {
    if (!el) return;
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
    el.addEventListener('animationend', function () {
      el.classList.remove(className);
    }, { once: true });
  }

  function animateCardsInside(root) {
    if (!root) return;
    const cards = root.querySelectorAll('.bento-solid-card, .bento-glass-panel, article');
    cards.forEach((card, i) => {
      if (i < 24) {
        card.style.setProperty('--jb-idx', i);
        triggerAnim(card, 'jb-anim-card');
      }
    });
  }

  /* ==========================================================================
     2. ANIMASI ANGKA METRIK (COUNT-UP) & 3D TILT PADA KARTU BENTO
     ========================================================================== */
  function animateMetricNumbers() {
    const candidates = document.querySelectorAll('h2, h3, .text-2xl, .text-3xl');
    candidates.forEach((el) => {
      if (el.children.length > 0) return;
      const raw = (el.textContent || '').trim();
      const match = raw.match(/^(\d+)(%?)$/);
      if (!match) return;

      const target = parseInt(match[1], 10);
      const suffix = match[2] || '';
      if (target <= 1 || target > 9999) return;

      const duration = 850;
      const startTime = performance.now();

      function tick(now) {
        const progress = Math.min(1, (now - startTime) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        el.textContent = Math.round(target * eased) + suffix;
        if (progress < 1) requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });
  }

  function initInteractiveBentoCards() {
    document.addEventListener('mousemove', (e) => {
      const card = e.target.closest('.bento-solid-card, .bento-stat-hover');
      if (!card || window.innerWidth < 1024) return;
      const rect = card.getBoundingClientRect();
      if (rect.height > 420) return;

      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const rx = ((y - rect.height / 2) / (rect.height / 2)) * -3.5;
      const ry = ((x - rect.width / 2) / (rect.width / 2)) * 3.5;
      card.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateY(-4px)`;
    });

    document.addEventListener('mouseout', (e) => {
      const card = e.target.closest('.bento-solid-card, .bento-stat-hover');
      if (card) {
        card.style.transform = '';
      }
    });
  }

  /* ==========================================================================
     3. TRANSISI HALAMAN, TAB & MODAL SEKALI JALAN (TANPA MUTATION OBSERVER LOOP)
     ========================================================================== */
  function initWorkspaceTransitions() {
    const main = document.querySelector('main') || document.body;
    triggerAnim(main, 'jb-anim-page');
    animateCardsInside(main);

    if (typeof window.switchWorkspaceSection === 'function' && !window.switchWorkspaceSection.__motionHooked) {
      const origSwitch = window.switchWorkspaceSection;
      window.switchWorkspaceSection = function (sectionId, btnEl) {
        origSwitch.apply(this, arguments);
        const normalizedId = String(sectionId).startsWith('section-') ? sectionId : 'section-' + sectionId;
        const target = document.getElementById(normalizedId);
        if (target) {
          triggerAnim(target, 'jb-anim-feature');
          animateCardsInside(target);
          notifyRobotFromContext(normalizedId);
        }
      };
      window.switchWorkspaceSection.__motionHooked = true;
    }

    if (typeof window.openModal === 'function' && !window.openModal.__motionHooked) {
      const origOpenModal = window.openModal;
      window.openModal = function (id) {
        origOpenModal.apply(this, arguments);
        const modal = document.getElementById(id);
        if (modal) {
          const innerBox = modal.firstElementChild || modal;
          triggerAnim(innerBox, 'jb-anim-modal');
          notifyRobotFromContext(id);
        }
      };
      window.openModal.__motionHooked = true;
    }

    document.addEventListener('click', (e) => {
      const trigger = e.target.closest('button, [role="tab"], [data-tab], [data-region], [data-filter]');
      if (!trigger || trigger.closest('#jobberRobotWidget')) return;

      const labelText = [trigger.id, trigger.dataset.tab, trigger.dataset.region, trigger.textContent].filter(Boolean).join(' ');
      notifyRobotFromContext(labelText);

      if (trigger.classList.contains('region-chip') || trigger.classList.contains('mobile-seg-btn')) {
        const visibleSection = document.querySelector('section:not(.hidden), main');
        if (visibleSection) animateCardsInside(visibleSection);
      }
    });
  }

  /* ==========================================================================
     4. OTAK INTERAKTIF 3D AI ROBOT (EKSPRESI, HEAD-TRACKING & SARAN PINTAR)
     ========================================================================== */
  const CONTEXT_TIPS = [
    {
      keys: ['dokumen', 'preset', 'vault', 'pdf'],
      expr: 'happy',
      badge: 'Tips Dokumen & Preset',
      title: 'Bundel PDF Siap ATS 📄',
      msg: 'Pastikan ukuran bundel PDF terkompresi <= 2 MB dan sudah memuat Sertifikat BNSP serta Paklaring terbaru!'
    },
    {
      keys: ['interview', 'simulasi', 'wawancara', 'hrd'],
      expr: 'excited',
      badge: 'Coach Interview HRD',
      title: 'Mode Latihan Wawancara 🎯',
      msg: 'Gunakan metode STAR: sebutkan pencapaian 95% On-Time Delivery dan efisiensi rute 15% saat menjawab pertanyaan HRD.'
    },
    {
      keys: ['riwayat', 'evaluasi', 'penolakan', 'history'],
      expr: 'thinking',
      badge: 'Evaluasi Karier AI',
      title: 'Analisis Pola Lamaran 📊',
      msg: 'Perhatikan jarak tempuh > 70 km dan catatan evaluasi agar lamaran berikutnya semakin tepat sasaran.'
    },
    {
      keys: ['portal', 'loker', 'jobstreet'],
      expr: 'happy',
      badge: 'Radar Portal Loker',
      title: 'Jelajah Lowongan Kerja 🌐',
      msg: 'Gunakan Smart Bookmarklet di portal loker agar poster/deskripsi otomatis diekstrak ke draf lamaran!'
    },
    {
      keys: ['capture', 'poster', 'scan', 'ocr'],
      expr: 'excited',
      badge: 'Vision OCR Scanner',
      title: 'Siap Memindai Poster 🔍',
      msg: 'Unggah poster loker; AI akan otomatis mendeteksi email HRD, kecocokan skill, dan proteksi anti-scam.'
    },
    {
      keys: ['origin', 'lokasi', 'gps', 'jarak', 'cipanas'],
      expr: 'wink',
      badge: 'Kalkulator Jarak & Ongkos',
      title: 'Titik Berangkat Aktif 📍',
      msg: 'Jarak dan estimasi bensin dihitung otomatis dari titik berangkat aktifmu. Radius <= 70 km ditandai hijau!'
    }
  ];

  function getGreetingByHour(name) {
    const h = new Date().getHours();
    if (h < 11) return `Selamat pagi, ${name}! ☀️`;
    if (h < 15) return `Selamat siang, ${name}! 👋`;
    if (h < 18) return `Selamat sore, ${name}! ✨`;
    return `Selamat malam, ${name}! 🌙`;
  }

  function init3DRobotController() {
    const widget = document.getElementById('jobberRobotWidget');
    if (!widget) return null;

    const ownerName = widget.dataset.ownerName || 'Fachri';
    let suggestions = [];
    try {
      suggestions = JSON.parse(widget.dataset.suggestions || '[]');
    } catch (_) {
      suggestions = [];
    }

    let idx = 0;
    let currentDraftId = suggestions[0] ? suggestions[0].draftId : 'draft-1';
    let bubbleOpen = true;

    const bubble = document.getElementById('robotSpeechBubble');
    const badgeEl = document.getElementById('robotBadgeLabel');
    const titleEl = document.getElementById('robotGreetingTitle');
    const msgEl = document.getElementById('robotMessageText');
    const actionBtn = document.getElementById('robotPrimaryActionBtn');
    const bodyWrap = document.getElementById('robotBodyWrapper');
    const rightArm = document.getElementById('widgetRobotRightArm');
    const headGroup = document.getElementById('widgetRobotHeadGroup');
    const eyesGroup = document.getElementById('widgetRobotEyes');
    const unreadDot = document.getElementById('robotUnreadDot');
    const voiceWave = document.getElementById('robotVoiceWave');

    function setExpression(mode) {
      const exprIds = {
        normal: 'faceExprNormal',
        happy: 'faceExprHappy',
        wink: 'faceExprWink',
        thinking: 'faceExprThinking'
      };
      const targetKey = mode === 'excited' ? 'happy' : (exprIds[mode] ? mode : 'normal');
      Object.keys(exprIds).forEach((key) => {
        const el = document.getElementById(exprIds[key]);
        if (el) el.classList.toggle('hidden', key !== targetKey);
      });
    }

    document.addEventListener('mousemove', (e) => {
      const nx = Math.max(-1, Math.min(1, (e.clientX / window.innerWidth - 0.5) * 2));
      const ny = Math.max(-1, Math.min(1, (e.clientY / window.innerHeight - 0.5) * 2));

      if (headGroup) {
        headGroup.style.transform = `translate(${(nx * 2.5).toFixed(1)}px, ${(ny * 2).toFixed(1)}px) rotate(${(nx * 4.5).toFixed(1)}deg)`;
      }
      if (eyesGroup) {
        eyesGroup.style.transform = `translate(${(nx * 3.8).toFixed(1)}px, ${(ny * 2.6).toFixed(1)}px)`;
      }
    });

    function animateGesture(expression) {
      setExpression(expression || 'happy');
      if (rightArm) {
        rightArm.classList.remove('jb-arm-wave');
        void rightArm.offsetWidth;
        rightArm.classList.add('jb-arm-wave');
      }
      if (bodyWrap) {
        bodyWrap.classList.remove('jb-jump-now');
        void bodyWrap.offsetWidth;
        bodyWrap.classList.add('jb-jump-now');
      }
      if (voiceWave) {
        voiceWave.style.opacity = '1';
        setTimeout(() => {
          if (voiceWave) voiceWave.style.opacity = '0.35';
        }, 2400);
      }
      setTimeout(() => setExpression('normal'), 3200);
    }

    function toggleBubble(forceOpen) {
      bubbleOpen = typeof forceOpen === 'boolean' ? forceOpen : !bubbleOpen;
      if (!bubble) return;
      if (bubbleOpen) {
        bubble.classList.remove('hidden');
        triggerAnim(bubble, 'jb-bubble-anim');
        if (unreadDot) unreadDot.classList.add('hidden');
      } else {
        bubble.classList.add('hidden');
        if (unreadDot) unreadDot.classList.remove('hidden');
      }
    }

    function speak(badge, title, message, actionLabel, draftId, expression) {
      if (badgeEl && badge) badgeEl.textContent = badge;
      if (titleEl && title) titleEl.textContent = title;
      if (msgEl && message) msgEl.textContent = message;
      if (actionBtn && actionLabel) actionBtn.textContent = actionLabel;
      if (draftId) currentDraftId = draftId;
      toggleBubble(true);
      animateGesture(expression || 'happy');
    }

    function waveAndGreet() {
      speak(
        'Sapaan AI • Siap Membantu',
        getGreetingByHour(ownerName),
        'Semua draf lamaran, bundel PDF <= 2 MB, dan pengingat follow-up H+7 siap dipantau. Klik Saran untuk peluang tertinggi!',
        'Cek Otsuka 95%',
        'draft-1',
        'happy'
      );
    }

    function nextSuggestion() {
      if (!suggestions.length) return;
      idx = (idx + 1) % suggestions.length;
      const item = suggestions[idx];
      speak(
        `Rekomendasi AI (${idx + 1}/${suggestions.length})`,
        `Saran Cerdas untuk ${ownerName}`,
        item.text,
        item.actionLabel || 'Buka Draf',
        item.draftId || 'draft-1',
        idx === 0 ? 'excited' : 'wink'
      );
    }

    function triggerPrimaryAction() {
      if (typeof window.switchWorkspaceSection === 'function') {
        window.switchWorkspaceSection('section-dashboard');
      }
      const card = document.querySelector(`[data-draft-id="${currentDraftId}"]`);
      if (card) {
        const rawPayload = card.getAttribute('data-draft-payload');
        if (rawPayload && typeof window.openExecutionModal === 'function') {
          try {
            window.openExecutionModal(JSON.parse(rawPayload));
            animateGesture('wink');
            return;
          } catch (_) {}
        }
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        triggerAnim(card, 'jb-anim-modal');
        animateGesture('wink');
      } else {
        nextSuggestion();
      }
    }

    function handleAvatarClick() {
      if (!bubbleOpen) {
        waveAndGreet();
      } else {
        nextSuggestion();
      }
    }

    const askForm = document.getElementById('robotQuickAskForm');
    const askInput = document.getElementById('robotQuickAskInput');
    if (askForm && askInput) {
      askForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const question = askInput.value.trim();
        if (!question) return;
        askInput.value = '';
        speak('AI Sedang Berpikir...', `Pertanyaan ${ownerName}`, 'Menganalisis kecocokan CV, jarak, dan jadwal follow-up...', 'Tunggu...', null, 'thinking');

        try {
          const res = await fetch('/api/v1/robot/ask', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ question })
          });
          const data = await res.json();
          speak(
            'Jawaban 3D AI Co-Pilot',
            `Untuk ${ownerName} 💡`,
            data.reply || 'Lamaran PT Amerta Indah Otsuka punya kecocokan tertinggi (95%) dengan pengalaman FEFO kamu.',
            data.actionLabel || 'Cek Otsuka',
            data.draftId || 'draft-1',
            'happy'
          );
        } catch (_) {
          speak(
            'Saran Karier AI',
            `Untuk ${ownerName} 💡`,
            'Pastikan 5 jobdesk Learning Gate sudah dicentang dan bundel PDF terkompresi <= 2 MB sebelum mengirim.',
            'Saran Lain',
            'draft-1',
            'wink'
          );
        }
      });
    }

    if (titleEl) titleEl.textContent = getGreetingByHour(ownerName);
    setTimeout(() => animateGesture('happy'), 600);

    return {
      toggleBubble,
      speak,
      waveAndGreet,
      nextSuggestion,
      triggerPrimaryAction,
      handleAvatarClick,
      setExpression
    };
  }

  function notifyRobotFromContext(rawText) {
    if (!window.JobberRobot || !rawText) return;
    const lower = String(rawText).toLowerCase();
    const hit = CONTEXT_TIPS.find((t) => t.keys.some((k) => lower.includes(k)));
    if (hit) {
      window.JobberRobot.speak(hit.badge, hit.title, hit.msg, 'Saran Berikutnya', null, hit.expr);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    injectGlobalMotionStyles();
    window.JobberRobot = init3DRobotController();
    initWorkspaceTransitions();
    initInteractiveBentoCards();
    animateMetricNumbers();
  });
})();