(() => {
  const { esc } = window.srcaFields;
  const { compressedJpeg } = window.srcaPhotoUpload;

  function photoChoice(photo, selected) {
    return `<label class="crm-photo-choice">
      <input type="checkbox" name="photos" value="${esc(photo.key)}"${selected ? ' checked' : ''}>
      <img src="${esc(photo.url)}" alt="" width="64" height="48" loading="lazy" referrerpolicy="no-referrer">
      <span>${esc(photo.name)}</span>
    </label>`;
  }

  function profileFields(item, textField, type) {
    const business = type === 'businesses';
    const label = business ? 'Business' : 'Project';
    const progress = business ? 'sustainability_progress' : 'progress';
    return `<div class="fields-grid">
      ${textField('name', label + ' name', item.name, 'required maxlength="160"')}
      ${textField('started_on', 'Start date', item.started_on, 'required type="date"')}
    </div>
    <label>${label} description<textarea name="description" rows="4" maxlength="6000" required>${esc(item.description)}</textarea></label>
    <label>${business ? 'Sustainability progress' : 'Project progress'}<textarea name="${progress}" rows="3" maxlength="6000">${esc(item[progress])}</textarea></label>
    <fieldset class="crm-business-location"><legend>Impact map location</legend>
      ${textField('map_place', 'Location name', item.map_place, 'maxlength="180"')}
      <div class="fields-grid">
        ${textField('map_latitude', 'Latitude', item.map_latitude, 'type="number" min="-90" max="90" step="0.000001"')}
        ${textField('map_longitude', 'Longitude', item.map_longitude, 'type="number" min="-180" max="180" step="0.000001"')}
      </div>
    </fieldset>
    <label class="field-check"><input type="checkbox" name="crm_published"${item.crm_published ? ' checked' : ''}>${business ? 'Publish this business through CRM' : 'Publish this project on the Impact Map'}</label>
    ${!item.is_public ? '' : business
      ? `<p class="crm-meta"><a href="/businesses/${esc(item.initiative_id)}">View public profile</a>${item.crm_published ? '' : ' · Published through visit review or Website content'}</p>`
      : `<p class="crm-meta"><a href="/impact">View Impact Map</a>${item.crm_published ? '' : ' · Published through visit review'}</p>`}`;
  }

  async function edit(type, id, { request, showDialog, textField, formFooter, bind, saved }) {
    const label = type === 'businesses' ? 'Business' : 'Project';
    const path = '/' + type + (id ? '/' + id : '');
    const item = id ? await request(path) : { photos: [] };
    showDialog(id ? item.name : 'Add ' + label.toLowerCase(), `<form id="crm-profile-form">
      ${profileFields(item, textField, type)}
      <section><h3>${label} photos</h3>
        <div data-business-photos class="crm-photo-picker">${item.photos.map(photo => photoChoice(photo, true)).join('')}</div>
        <div class="crm-row-actions"><button class="crm-secondary" type="button" data-more-photos>Browse uploaded photos</button>
          <p class="crm-meta" data-library-status role="status"></p></div>
        <label>Upload photos<input type="file" data-new-photos multiple accept="image/jpeg,image/png,image/webp"></label>
        <p class="crm-meta">Select up to 3 new photos per save.</p>
        <div data-upload-fields class="field-stack"></div>
        <label class="field-check" data-photo-rights hidden><input type="checkbox" name="photoRights">
          I have permission to publish these photos and the consent of any identifiable people.</label>
      </section>${formFooter('Save ' + label.toLowerCase())}</form>`);
    const form = document.getElementById('crm-profile-form');
    const list = form.querySelector('[data-business-photos]');
    const more = form.querySelector('[data-more-photos]');
    const libraryStatus = form.querySelector('[data-library-status]');
    const shown = new Set(item.photos.map(photo => photo.key));
    let page = 1;
    more.addEventListener('click', async () => {
      more.disabled = true;
      libraryStatus.textContent = 'Loading photos.';
      try {
        const data = await request('/business-photos?page=' + page);
        for (const photo of data.items) {
          if (!photo.url || shown.has(photo.key)) continue;
          shown.add(photo.key);
          list.insertAdjacentHTML('beforeend', photoChoice(photo, false));
        }
        more.hidden = !data.more;
        more.textContent = 'Load more photos';
        libraryStatus.textContent = shown.size ? '' : 'No approved photos are available.';
        page += 1;
      } catch (error) {
        libraryStatus.textContent = error.message;
      } finally {
        more.disabled = false;
      }
    });
    list.addEventListener('error', event => {
      if (event.target.tagName === 'IMG') event.target.hidden = true;
    }, true);

    const input = form.querySelector('[data-new-photos]');
    const uploadFields = form.querySelector('[data-upload-fields]');
    const rights = form.elements.photoRights;
    input.addEventListener('change', () => {
      const files = Array.from(input.files);
      const tooMany = files.length > 3;
      input.setCustomValidity(tooMany ? 'Choose up to 3 photos.' : '');
      if (tooMany) input.reportValidity();
      uploadFields.innerHTML = tooMany ? '' : files.map((file, index) => `<div class="fields-grid">
        ${textField(`photoName${index}`, `Photo ${index + 1} name`, file.name.slice(0, 120), 'required maxlength="120"')}
        ${textField(`photoAlt${index}`, 'Photo description', '', 'required maxlength="250"')}
      </div>`).join('');
      rights.closest('label').hidden = tooMany || !files.length;
      rights.required = !tooMany && files.length > 0;
      rights.checked = false;
    });
    bind(form, async () => {
      const fields = new FormData(form);
      const uploads = await Promise.all(Array.from(input.files, async (file, index) => ({
        name: fields.get(`photoName${index}`), alt: fields.get(`photoAlt${index}`), jpeg: await compressedJpeg(file),
      })));
      const data = Object.fromEntries(['name', 'started_on', 'description', type === 'businesses' ? 'sustainability_progress' : 'progress',
        'map_place', 'map_latitude', 'map_longitude'].map(name => [name, fields.get(name)]));
      await request(path, id ? 'PATCH' : 'POST', {
        ...data, revision: item.revision, crm_published: fields.has('crm_published'), photos: fields.getAll('photos'),
        photoRights: fields.has('photoRights'), uploads,
      });
      saved(label + ' saved.');
    });
  }

  window.srcaCrmProfiles = { edit };
})();
