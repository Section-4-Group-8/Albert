(() => {
  async function encodedPdf(file) {
    if (file.size > 10 * 1024 * 1024) throw new Error('Choose a PDF no larger than 10 MB.');
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read the PDF.'));
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.readAsDataURL(file);
    });
  }

  document.addEventListener('change', event => {
    const select = event.target.closest('form[data-upload="pdf"] select[name="replace"]');
    if (!select) return;
    const title = select.form.elements.namedItem('title');
    if (title) title.value = select.selectedOptions[0]?.dataset.title || '';
  });

  document.addEventListener('submit', async event => {
    const form = event.target.closest('form[data-upload]');
    if (!form) return;
    event.preventDefault();
    const error = form.querySelector('[data-upload-error]');
    const button = form.querySelector('button[type="submit"], button:not([type])');
    error.hidden = true;
    button.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(form));
      data.file = form.dataset.upload === 'photo'
        ? await window.srcaPhotoUpload.compressedJpeg(data.file) : await encodedPdf(data.file);
      const response = await fetch(form.action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.location) throw new Error(result.error || 'The upload could not be saved. Reload the page and try again.');
      if (form.dataset.upload === 'pdf') {
        document.dispatchEvent(new CustomEvent('crm-document-saved'));
      } else {
        window.location.assign(result.location);
      }
    } catch (issue) {
      error.textContent = issue.message;
      error.hidden = false;
    } finally {
      button.disabled = false;
    }
  });
})();
