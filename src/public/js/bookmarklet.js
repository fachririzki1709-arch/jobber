(async function runJobberSmartWebAutofill() {
  const currentScript = document.currentScript || document.querySelector('script[data-jobber-api]');
  const apiBase = (currentScript && currentScript.dataset.jobberApi) || 'http://localhost:3000';

  // 1. Client-Side DOM Scanner: Pindai seluruh elemen form aktif
  const elements = Array.from(document.querySelectorAll('input, textarea, select'))
    .filter((el) => el.type !== 'hidden' && !el.disabled && el.offsetParent !== null);

  const scannedFields = elements.map((el, idx) => {
    const selector = el.id
      ? `#${CSS.escape(el.id)}`
      : el.name
        ? `${el.tagName.toLowerCase()}[name="${el.name}"]`
        : `${el.tagName.toLowerCase()}:nth-of-type(${idx + 1})`;

    let labelText = '';
    if (el.id) {
      const lbl = document.querySelector(`label[for="${el.id}"]`);
      if (lbl) labelText = lbl.innerText.trim();
    }
    if (!labelText && el.closest('label')) {
      labelText = el.closest('label').innerText.trim();
    }

    const options = el.tagName === 'SELECT'
      ? Array.from(el.options).map(o => o.text.trim()).filter(Boolean)
      : [];

    return {
      selector,
      tag: el.tagName.toLowerCase(),
      type: el.type || 'text',
      id: el.id || '',
      name: el.name || '',
      placeholder: el.placeholder || '',
      label: labelText,
      options
    };
  });

  // 2. Kirim ke AI Semantic Field Mapper (/api/v1/autofill/map)
  const response = await fetch(`${apiBase}/api/v1/autofill/map`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      domain: window.location.hostname,
      fields: scannedFields
    })
  });

  const result = await response.json();
  if (!result.success) {
    alert(`Jobber Autofill: ${result.message || 'Pastikan Anda sudah login di Jobber.'}`);
    return;
  }

  // 3. Native Event Autofill Injection (Kompatibel React, Vue & Laravel Livewire)
  const nativeInputSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  const nativeTextAreaSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;

  for (const mapItem of result.mappings) {
    if (!mapItem.value) continue;
    const target = document.querySelector(mapItem.selector);
    if (!target) continue;

    if (target.tagName === 'SELECT') {
      const opt = Array.from(target.options).find(o =>
        o.text.toLowerCase().includes(mapItem.value.toLowerCase()) ||
        o.value.toLowerCase() === mapItem.value.toLowerCase()
      );
      if (opt) target.value = opt.value;
    } else if (target.tagName === 'TEXTAREA' && nativeTextAreaSetter) {
      nativeTextAreaSetter.call(target, mapItem.value);
    } else if (nativeInputSetter) {
      nativeInputSetter.call(target, mapItem.value);
    } else {
      target.value = mapItem.value;
    }

    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    target.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  // 4. Sorot kotak <input type="file"> & unduh bundel PDF preset perusahaan otomatis
  const fileInputs = document.querySelectorAll('input[type="file"]');
  if (fileInputs.length > 0 && result.recommendedPreset) {
    fileInputs.forEach((fi) => {
      fi.style.outline = '3px solid #4F46E5';
      fi.style.backgroundColor = '#EEF2FF';
      fi.style.padding = '8px';
      fi.style.borderRadius = '10px';
    });

    const a = document.createElement('a');
    a.href = `${apiBase}${result.recommendedPreset.downloadUrl}`;
    a.download = result.recommendedPreset.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();

    alert(`Jobber Smart Autofill selesai! File "${result.recommendedPreset.filename}" telah diunduh — silakan pilih file tersebut pada kotak upload yang disorot ungu.`);
  } else {
    alert('Jobber Smart Autofill selesai mengisi kolom formulir! Silakan periksa kembali sebelum menekan Submit.');
  }
})();