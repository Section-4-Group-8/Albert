const { escapeHtml: h, mediaUrl } = require('./site-data');

const assets = '<link rel="stylesheet" href="/cms-media.css"><script defer src="/cms-media.js"></script>';

function mediaOptions(library, selectedIds, photosOnly) {
  const selected = new Set(selectedIds);
  const seen = new Set();
  const options = [];
  let checkedCount = 0;
  const ordered = [...library].sort((a, b) => Number(selected.has(b.item_id)) - Number(selected.has(a.item_id)));
  for (const item of ordered) {
    const checked = selected.has(item.item_id);
    const photo = item.item_type === 'photo';
    if (photosOnly && !photo) continue;
    const local = item.storage_key?.startsWith('visit-photo/');
    const url = photo && item.cleared && (!local || item.public_photo) ? mediaUrl(item.storage_key) : null;
    const available = item.cleared && (!photo || Boolean(url));
    if (!available && !checked) continue;
    const key = url && (item.photo_hash || url);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    if (checked) checkedCount++;
    const name = item.photo_name || (!local && photo && item.storage_key?.split('/').at(-1)) ||
      item.alt_text || item.story_text?.slice(0, 100) || item.item_id;
    options.push(`<label class="cms-media-option" data-media-option>
      <input type="checkbox" name="assets" value="${h(item.item_id)}"${checked ? ' checked' : url ? ' disabled' : ''}>
      ${url ? `<img data-photo-preview src="${h(url)}" alt="" width="64" height="48" loading="lazy" referrerpolicy="no-referrer">` : ''}
      <span>${h(name)} <small>${h(item.item_type)}<span data-preview-unavailable${available ? ' hidden' : ''}> · unavailable</span></small></span>
    </label>`);
  }
  return { html: options.join('') + `<p data-no-media${options.length ? ' hidden' : ''}>No approved media is available yet.</p>`,
    checkedCount };
}

module.exports = { assets, mediaOptions };
