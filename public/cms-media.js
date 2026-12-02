(() => {
  function showPreview(image) {
    const option = image.closest('[data-media-option]');
    if (!option || !image.naturalWidth) return;
    image.dataset.previewReady = '';
    option.querySelector('input').disabled = false;
  }

  function hideBrokenPreview(image) {
    const option = image.closest('[data-media-option]');
    if (!option) return;
    image.hidden = true;
    option.querySelector('[data-preview-unavailable]').hidden = false;
    const checkbox = option.querySelector('input');
    const options = option.closest('[data-media-options]');
    const update = () => {
      option.hidden = !checkbox.checked;
      options.querySelector('[data-no-media]').hidden = Boolean(options.querySelector('[data-media-option]:not([hidden])'));
    };
    checkbox.addEventListener('change', update);
    update();
  }

  document.addEventListener('error', event => {
    if (event.target.matches?.('[data-photo-preview]')) hideBrokenPreview(event.target);
  }, true);
  document.addEventListener('load', event => {
    if (event.target.matches?.('[data-photo-preview]')) showPreview(event.target);
  }, true);
  for (const image of document.querySelectorAll('[data-photo-preview]')) {
    if (!image.complete) continue;
    if (image.naturalWidth) showPreview(image);
    else hideBrokenPreview(image);
  }
})();
