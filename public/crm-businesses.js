(() => {
  const { esc } = window.srcaFields;
  const { compressedJpeg } = window.srcaPhotoUpload;
  const number = new Intl.NumberFormat('en-SB');
  const currency = new Intl.NumberFormat('en-SB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const month = new Intl.DateTimeFormat('en-SB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const count = value => value == null ? '—' : number.format(Number(value));
  const revenue = item => item.monthly_revenue == null ? '—'
    : `${esc(item.currency_code)} ${currency.format(Number(item.monthly_revenue))}`;
  const reportingMonth = item => item.reporting_month ? month.format(new Date(item.reporting_month)) : '—';

  function activitySummary(item, type, tableDate) {
    const facts = [
      ['Visits logged', count(item.visit_count)],
      ['Last visit', tableDate(item.last_visit_on) || '—'],
      ['Latest people served', count(item.people_served)],
      ['People served record date', tableDate(item.people_served_on) || '—'],
    ];
    if (type === 'businesses') facts.push(
      ['Latest reporting month', reportingMonth(item)],
      ['People employed', count(item.employees)],
      ['Hours worked', count(item.hours)],
      ['Monthly revenue', revenue(item)],
    );
    return `<section aria-labelledby="crm-profile-activity">
      <h3 id="crm-profile-activity">Visits and metrics</h3>
      <dl class="crm-profile-facts">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
      <p class="crm-meta">Visit totals count logged visits. Standalone metric reports appear in the history.</p>
      <details data-activity><summary>Visit and metrics history</summary>
        <p class="crm-meta" data-activity-status role="status"></p>
        <div data-activity-results></div>
        <div class="crm-row-actions">
          <button type="button" class="crm-secondary" data-activity-prev hidden>Previous</button>
          <button type="button" class="crm-secondary" data-activity-next hidden>Next</button>
        </div>
      </details>
    </section>`;
  }

  function bindActivity(section, item, type, { request, table, tableDate, choices }) {
    const details = section.querySelector('[data-activity]');
    const status = details.querySelector('[data-activity-status]');
    const results = details.querySelector('[data-activity-results]');
    const previous = details.querySelector('[data-activity-prev]');
    const next = details.querySelector('[data-activity-next]');
    const business = type === 'businesses';
    let page = 0;
    async function load(target) {
      previous.disabled = next.disabled = true;
      status.textContent = 'Loading visit and metrics history.';
      try {
        const { items, more } = await request('/visits?' + new URLSearchParams({ initiative: item.initiative_id, page: target }));
        const headings = ['Date', 'Type', 'Location', 'Recorded by', 'Status', 'People served'];
        if (business) headings.push('Reporting month', 'People employed', 'Hours worked', 'Monthly revenue');
        headings.push('Actions');
        results.innerHTML = items.length ? table(headings, items.map(entry => {
          const values = [
            tableDate(entry.observed_on),
            esc(({ visit: 'Visit', people_served: 'People served', business_metrics: 'Business metrics' })[entry.entry_type]),
            esc(entry.location_name || [entry.latitude, entry.longitude].filter(value => value != null).join(', ') || '—'),
            esc(entry.recorder),
            esc(choices.review[entry.status]),
            count(entry.people_served),
          ];
          if (business) values.push(reportingMonth(entry), count(entry.employees), count(entry.hours), revenue(entry));
          values.push(`<a href="/admin/visits/${esc(entry.entry_id)}">Open record</a>`);
          return `<tr>${values.map((value, index) => `<td data-label="${headings[index]}">${value}</td>`).join('')}</tr>`;
        })) : '';
        page = target;
        status.textContent = items.length ? `Page ${page}` : 'No visits or metrics recorded.';
        previous.hidden = page === 1;
        next.hidden = !more;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        previous.disabled = next.disabled = false;
      }
    }
    details.addEventListener('toggle', () => { if (details.open && !page && !next.disabled) void load(1); });
    previous.addEventListener('click', () => load(page - 1));
    next.addEventListener('click', () => load(page + 1));
  }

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

  // Business and project editors share form and save behavior, with activity and profile fields
  // chosen by record type.
  async function edit(type, id, helpers) {
    const { request, showDialog, textField, formFooter, bind, saved, tableDate } = helpers;
    const label = type === 'businesses' ? 'Business' : 'Project';
    const path = '/' + type + (id ? '/' + id : '');
    const item = id ? await request(path) : { photos: [] };
    if (helpers.readOnly) {
      showDialog(item.name, `<div class="field-stack" data-profile-readonly>
        ${activitySummary(item, type, tableDate)}
        <dl class="staff-facts">
          <div><dt>Start date</dt><dd>${tableDate(item.started_on) || '-'}</dd></div>
          <div><dt>Map location</dt><dd>${esc(item.map_place || '-')}</dd></div>
          <div><dt>Coordinates</dt><dd>${esc([item.map_latitude, item.map_longitude].filter(value => value != null).join(', ') || '-')}</dd></div>
        </dl>
        <div class="crm-message">${esc(item.description)}</div>
        <p class="crm-message">${esc(item[type === 'businesses' ? 'sustainability_progress' : 'progress'])}</p>
        <div class="crm-photo-picker">${item.photos.map(photo =>
          `<img loading="lazy" src="${esc(photo.url)}" alt="${esc(photo.alt)}">`).join('')}</div>
      </div>`);
      bindActivity(document.querySelector('[data-profile-readonly]'), item, type, helpers);
      return;
    }
    showDialog(id ? item.name : 'Add ' + label.toLowerCase(), `
      ${id ? activitySummary(item, type, tableDate) : ''}
      <form id="crm-profile-form">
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
    if (id) bindActivity(form.parentElement, item, type, helpers);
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

  window.srcaCrmProfiles = { edit, count, revenue, reportingMonth };
})();
