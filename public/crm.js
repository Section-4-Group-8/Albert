(() => {
  const { choices, esc, options, checks, attach, read } = window.srcaFields;
  const node = id => document.getElementById('crm-' + id);
  const resultPanel = node('results');
  const filters = node('filters');
  const dialog = node('dialog');
  const dialogBody = node('dialog-body');
  const sections = {
    inquiries: { title: 'Inquiries', description: 'Review new requests, assign owners, and follow up.' },
    visits: { title: 'Field visits', description: 'Track visits and their review status.' },
    photos: { title: 'Field photos', description: 'Browse private visit photos and their consent records.' },
  };
  const permissionTabs = { admin: ['inquiries', 'visits', 'photos'], editor: ['visits', 'photos'], viewer: ['inquiries'] };
  let actor;
  let staffOptions = [];
  let initiatives = [];
  let section;
  let rows = [];
  let page = 1;
  let generation = 0;
  let query = new URLSearchParams();

  const isAdmin = () => actor.role === 'admin';
  const dateLabel = value => value ? new Intl.DateTimeFormat('en', {
    dateStyle: 'medium', timeZone: value.length === 10 ? 'UTC' : 'Pacific/Guadalcanal',
  }).format(new Date(value)) : '';
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Guadalcanal' }).format(new Date());
  const pillarNames = values => (values || []).map(code => choices.pillars[code]).filter(Boolean).join(', ');
  const staffNames = () => Object.fromEntries(staffOptions.map(person => [person.staff_id, person.email]));
  const visitLocation = record => record.location_name || [record.latitude, record.longitude].filter(value => value != null).join(', ');
  const action = (label, command, record, extra = '') =>
    `<button type="button" class="crm-secondary ${extra}" data-command="${command}" data-record="${esc(record)}">${esc(label)}</button>`;
  const badge = (status, statuses) => `<span class="crm-pill" data-state="${esc(status)}">${esc(statuses[status] || status)}</span>`;
  const textField = (name, label, value = '', attrs = '') =>
    `<label>${esc(label)}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
  const selectField = (name, label, values, selected, placeholder) =>
    `<label>${esc(label)}<select name="${name}">${options(values, selected, placeholder)}</select></label>`;
  const formFooter = label => `<p data-form-error role="alert"></p><div><button class="button" type="submit">${label}</button></div>`;

  async function request(path, method = 'GET', body) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['X-CSRF-Token'] = actor.csrf;
    const response = await fetch('/api/crm' + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = response.status === 204 ? null : await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data?.error || 'The request could not be completed.'), { status: response.status });
    return data;
  }

  function setNotice(message) {
    node('notice').textContent = message || '';
  }

  async function loadOptions() {
    if (actor.role === 'viewer') return;
    const current = await request('/options');
    staffOptions = current.staff;
    initiatives = current.initiatives;
  }

  async function start() {
    try {
      actor = await request('/me');
      const roleName = { admin: 'Admin', editor: 'Field editor', viewer: 'Viewer' }[actor.role];
      node('role').textContent = roleName;
      node('email').textContent = actor.email;
      node('sign-out').hidden = false;
      node('intro').textContent = actor.role === 'viewer' ? 'Check the status of inquiries you sent to SRCA.'
        : 'Manage community relationships and field activity.';
      await loadOptions();
      node('workspace').hidden = false;
      node('tabs').innerHTML = permissionTabs[actor.role].map(name =>
        `<a class="crm-tab" href="#${name}" data-tab="${name}">${name === 'inquiries' && actor.role === 'viewer' ? 'My inquiries' : sections[name].title}</a>`
      ).join('');
      window.addEventListener('hashchange', showTab);
      showTab();
    } catch (error) {
      setNotice('');
      node('login').hidden = false;
      if (error.status !== 401) {
        node('login-copy').textContent = error.message;
        node('login-action').hidden = error.status !== 403;
      }
    }
  }

  function showTab() {
    const requested = location.hash.slice(1);
    const allowed = permissionTabs[actor.role];
    const next = allowed.includes(requested) ? requested : allowed[0];
    if (next === section) return;
    section = next;
    page = 1;
    query = new URLSearchParams();
    setNotice('');
    for (const link of node('tabs').children) {
      if (link.dataset.tab === section) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    node('title').textContent = actor.role === 'viewer' ? 'My inquiries' : sections[section].title;
    node('description').textContent = actor.role === 'viewer' ? 'Inquiries submitted with your verified email address.'
      : sections[section].description;
    const buttons = [];
    if (section === 'inquiries' && isAdmin()) {
      buttons.push(action('Add inquiry', 'new-inquiry', ''));
      buttons.push('<a class="crm-secondary" id="crm-export" href="/api/crm/inquiries/export">Export CSV</a>');
    }
    if (section === 'visits') buttons.push(action('Add visit', 'new-visit', ''));
    if (section === 'photos') buttons.push(action('Upload photo', 'new-photo', ''));
    node('actions').innerHTML = buttons.join('');
    buildFilters();
    void loadResults();
  }

  function buildFilters() {
    filters.hidden = !isAdmin();
    if (!isAdmin()) return;
    const inquiry = section === 'inquiries';
    const fields = [
      ...(inquiry ? [selectField('type', 'Type', choices.types, '', 'All types')] : []),
      selectField('status', 'Status', inquiry ? choices.status : choices.review, '', 'All statuses'),
      selectField('pillar', 'Pillar', choices.pillars, '', 'All pillars'),
      selectField(inquiry ? 'owner' : 'rep', inquiry ? 'Owner' : 'Field rep',
        inquiry ? { ...staffNames(), unassigned: 'Unassigned' } : staffNames(), '', 'All staff'),
      textField('location', 'Location', '', 'maxlength="80"'),
      textField('from', 'From', '', 'type="date"'),
      textField('to', 'To', '', 'type="date"'),
      ...(inquiry ? [selectField('overdue', 'Response', { yes: 'Overdue' }, '', 'All inquiries')] : []),
    ];
    filters.innerHTML = fields.join('') +
      '<div class="crm-filter-actions"><button type="submit" class="button">Apply filters</button>' +
      action('Clear', 'clear', '') + '</div>';
  }

  filters.addEventListener('submit', event => {
    event.preventDefault();
    query = new URLSearchParams([...new FormData(filters)].filter(([, value]) => value));
    page = 1;
    void loadResults();
  });

  async function loadResults() {
    const current = ++generation;
    const currentSection = section;
    const parameters = new URLSearchParams(query);
    parameters.set('page', page);
    const exportLink = node('export');
    if (exportLink) exportLink.href = '/api/crm/inquiries/export?' + query;
    resultPanel.innerHTML = '<p class="crm-empty">Loading records…</p>';
    node('pagination').hidden = true;
    try {
      const data = await request('/' + currentSection + '?' + parameters);
      if (current !== generation) return;
      rows = data.items;
      if (!rows.length && page > 1) {
        page -= 1;
        void loadResults();
        return;
      }
      resultPanel.innerHTML = rows.length ? renderRows(currentSection, rows) : emptyMessage(currentSection);
      node('pagination').hidden = !data.more && page === 1;
      node('pagination').innerHTML = (page > 1 ? action('Previous', 'previous', '') : '') +
        `<span>Page ${page}</span>` + (data.more ? action('Next', 'next', '') : '');
    } catch (error) {
      if (current === generation) resultPanel.innerHTML = `<p class="crm-empty">${esc(error.message)}</p>`;
    }
  }

  function emptyMessage(current) {
    const message = query.size ? 'No records match these filters.' :
      current === 'inquiries' ? (isAdmin() ? 'No inquiries yet.' : 'You haven’t submitted an inquiry with this email.')
        : current === 'visits' ? 'No field visits have been recorded here.' : 'No photos have been uploaded here.';
    return `<p class="crm-empty">${message}` +
      (actor.role === 'viewer' ? ' <a href="/get-involved#inquiry-form">Send an inquiry</a>.' : '') + '</p>';
  }

  function table(headings, items) {
    return `<div class="crm-table-wrap"><table class="crm-table"><thead><tr>${headings.map(heading =>
      `<th scope="col">${heading}</th>`).join('')}</tr></thead><tbody>${items.join('')}</tbody></table></div>`;
  }

  function renderRows(current, entries) {
    if (current === 'photos') return photoCards(entries);
    if (current === 'visits') return table(['Visit', 'Date', 'Field rep', 'Status', 'Actions'], entries.map(item => `
      <tr><td data-label="Record"><div><span class="crm-name">${esc(item.project)}</span><p class="crm-meta">${esc(visitLocation(item))}</p></div></td>
      <td data-label="Visit date">${dateLabel(item.observed_on)}</td><td data-label="Field rep">${esc(item.recorder)}</td><td data-label="Status"><div>${badge(item.status, choices.review)}</div></td>
      <td data-label="Actions"><div class="crm-row-actions">${action('Edit', 'edit-visit', item.entry_id)}
        ${action('Add photo', 'visit-photo', item.entry_id)}
        ${isAdmin() ? action('Delete', 'delete-visit', item.entry_id, 'crm-danger') : ''}</div></td></tr>`));
    if (!isAdmin()) return `<div class="crm-cards">${entries.map(item => `
      <article class="crm-card"><div class="crm-card-body">
        ${badge(item.status, choices.status)}<h3>${esc(choices.types[item.inquiry_type])} inquiry</h3>
        <p class="crm-meta">Sent ${dateLabel(item.submitted_at)}</p>
        <p class="crm-meta">${esc(pillarNames(item.pillars))}</p>
        <details><summary>View message</summary><p class="crm-message">${esc(item.message)}</p></details>
      </div></article>`).join('')}</div>`;
    return table(['Contact', 'Type and pillar', 'Status', 'Owner', 'Received', 'Actions'], entries.map(item => `
      <tr><td data-label="Record"><div><span class="crm-name">${esc(item.name)}</span><p class="crm-meta">${esc(item.organization_name || item.email)}</p></div></td>
      <td data-label="Type"><div>${esc(choices.types[item.inquiry_type])}<p class="crm-meta">${esc(pillarNames(item.pillars))}</p></div></td>
      <td data-label="Status"><div>${badge(item.status, choices.status)}${item.needs_response ? '<br><span class="crm-pill" data-state="overdue">Response overdue</span>' : ''}</div></td>
      <td data-label="Owner">${esc(item.owner_email || 'Unassigned')}</td><td data-label="Received">${dateLabel(item.submitted_at)}</td>
      <td data-label="Actions">${action('Open', 'edit-inquiry', item.inquiry_id)}</td></tr>`));
  }

  function photoCards(photos) {
    return `<div class="crm-cards">${photos.map(photo => `
      <article class="crm-card">
        ${photo.has_file
          ? `<img loading="lazy" src="/api/crm/photos/${esc(photo.item_id)}/file" alt="${esc(photo.alt_text)}">`
          : '<div class="crm-image-placeholder">Image file unavailable</div>'}
        <div class="crm-card-body"><h3>${esc(photo.alt_text)}</h3>
          <p class="crm-meta">${esc(photo.project)} · ${dateLabel(photo.observed_on)}</p>
          <p class="crm-meta">${esc(photo.recorder)}</p>
          <p>${photo.consent_count ? String(photo.consent_count) + (photo.consent_count === 1 ? " consent record" : " consent records") : (photo.consent_review_complete ? 'Consent reviewed' : 'Private photo')}</p>
          <div class="crm-row-actions">
            ${photo.has_file ? action('View', 'view-photo', photo.item_id) : ''}
            ${isAdmin() ? action('Edit', 'edit-photo', photo.item_id) + action('Delete', 'delete-photo', photo.item_id, 'crm-danger') : ''}
          </div>
        </div>
      </article>`).join('')}</div>`;
  }

  function showDialog(title, body) {
    node('dialog-title').textContent = title;
    dialogBody.innerHTML = body;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }

  function bind(form, perform) {
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const submit = event.submitter;
      if (submit) submit.disabled = true;
      const errorBox = form.querySelector('[data-form-error]');
      errorBox.textContent = '';
      try { await perform(); }
      catch (error) { errorBox.textContent = error.message; }
      finally { if (submit) submit.disabled = false; }
    });
  }

  function saved(message) {
    dialog.close();
    setNotice(message);
    void loadResults();
  }

  async function editInquiry(inquiryId) {
    const item = inquiryId ? await request('/inquiries/' + inquiryId) : {};
    const path = '/inquiries' + (inquiryId ? '/' + inquiryId : '');
    const contact = item.contacts?.find(person => person.contact_id === item.contact_id);
    const owner = selectField('ownerId', 'Owner', staffNames(), item.owner_id, 'Unassigned');
    const meta = inquiryId ? `<p class="crm-meta">Received ${dateLabel(item.submitted_at)} · Response target ${dateLabel(item.due_on)}</p>` : '';
    showDialog(inquiryId ? 'Inquiry from ' + item.name : 'Add inquiry',
      `${meta}<form id="crm-edit-inquiry"><div class="fields-grid">
        ${owner}${inquiryId ? selectField('status', 'Status', choices.status, item.status) : ''}</div>
        <div data-inquiry-fields class="field-stack"></div>
        ${inquiryId ? '<label class="field-check"><input type="checkbox" name="responded">Record that staff replied</label>' : ''}
        ${formFooter('Save inquiry')}
      </form>${inquiryId ? subrecords(item) : ''}`);
    const form = node('edit-inquiry');
    attach(form.querySelector('[data-inquiry-fields]'), { ...item, organization_role: contact?.organization_role }, Boolean(inquiryId));
    bind(form, async () => {
      const data = read(form, Boolean(inquiryId));
      data.responded = new FormData(form).has('responded');
      await request(path, inquiryId ? 'PATCH' : 'POST', data);
      saved('Inquiry saved.');
    });
    if (inquiryId) bindSubrecords(item, path);
  }

  function subrecords(item) {
    const notes = item.notes.map(note => `<div class="crm-subrecord"><form data-note="${esc(note.note_id)}">
      <label class="crm-meta">${esc(note.author)} · ${dateLabel(note.created_at)}
        <textarea name="body" rows="2" required maxlength="3000">${esc(note.body)}</textarea></label>
      ${formFooter('Save note')}</form>${action('Delete note', 'delete-note', note.note_id, 'crm-danger')}</div>`).join('');
    const secondary = item.contacts.filter(contact => !contact.primary_contact).map(contact => `
      <div class="crm-subrecord"><form data-contact="${esc(contact.contact_id)}">
      <p class="crm-meta">${esc(contact.email)}</p><div class="fields-grid">
        ${textField('name', 'Name', contact.name, 'maxlength="120" required')}
        ${textField('phone', 'Phone', contact.phone, 'maxlength="40"')}
        ${textField('organizationRole', 'Organization role', contact.organization_role, 'maxlength="100"')}
      </div>${formFooter('Save contact')}</form>
      ${action('Remove contact', 'delete-contact', contact.contact_id, 'crm-danger')}</div>`).join('');
    return `<section><h3>Staff notes</h3>${notes}<form data-note="">
      <label>New note<textarea name="body" rows="2" required maxlength="3000"></textarea></label>${formFooter('Add note')}</form></section>
      <section><h3>Additional contacts</h3>${secondary}<form data-contact=""><div class="fields-grid">
        ${textField('name', 'Name', '', 'maxlength="120" required')}
        ${textField('email', 'Email address', '', 'type="email" maxlength="254" required')}
        ${textField('phone', 'Phone', '', 'maxlength="40"')}
        ${textField('organizationRole', 'Organization role', '', 'maxlength="100"')}
      </div>${formFooter('Add contact')}</form></section>
      <section data-active-inquiry="${esc(item.inquiry_id)}">
        ${action('Delete inquiry', 'delete-inquiry', item.inquiry_id, 'crm-danger')}
      </section>`;
  }

  function bindSubrecords(item, path) {
    for (const form of dialogBody.querySelectorAll('[data-note],[data-contact]')) {
      const isNote = Object.hasOwn(form.dataset, 'note');
      const id = isNote ? form.dataset.note : form.dataset.contact;
      const url = path + (isNote ? '/notes' : '/contacts') + (id ? '/' + id : '');
      bind(form, async () => {
        await request(url, id ? 'PATCH' : 'POST', Object.fromEntries(new FormData(form)));
        await editInquiry(item.inquiry_id);
      });
    }
  }

  function editVisit(visit) {
    const existing = Boolean(visit);
    const entry = visit || {};
    const choicesById = Object.fromEntries(initiatives.map(source => [
      source.initiative_id, source.name + ' (' + source.initiative_kind + ')',
    ]));
    if (isAdmin()) choicesById.new = 'Add a project or business';
    const location = entry.location_name || '';
    showDialog(existing ? 'Edit field visit' : 'Record a field visit', `<form id="crm-visit-form">
      <div class="fields-grid">${selectField('initiativeId', 'Project or business', choicesById, entry.initiative_id, 'Choose one')}
        ${textField('date', 'Visit date', entry.observed_on || today(), 'type="date" required')}
      </div>
      ${isAdmin() ? `<div class="fields-grid" data-new-initiative hidden>
        ${selectField('initiativeKind', 'Type', { project: 'Project', business: 'Business' }, 'project')}
        ${textField('initiativeName', 'Name', '', 'maxlength="140"')}</div>` : ''}
      <div class="fields-grid">
        ${textField('location', 'Location or community', location, 'maxlength="140" required')}
        ${isAdmin() && !existing ? selectField('recorderId', 'Field rep', staffNames(), '', 'Myself') : ''}
        ${textField('latitude', 'Latitude', entry.latitude, 'type="number" min="-90" max="90" step="any" required')}
        ${textField('longitude', 'Longitude', entry.longitude, 'type="number" min="-180" max="180" step="any" required')}
      </div>
      <div>${action('Use current location', 'gps', '')}</div>
      <fieldset class="inline-choice"><legend>Pillars</legend>${checks(choices.pillars, 'pillars', entry.pillars)}</fieldset>
      <label>Visit notes<textarea name="note" maxlength="4000" rows="4">${esc(entry.note)}</textarea></label>
      ${isAdmin() ? selectField('status', 'Review status', choices.review, entry.status || 'pending') : ''}
      ${formFooter('Save visit')}</form>`);
    const form = node('visit-form');
    const select = form.elements.namedItem('initiativeId');
    select.required = true;
    select.addEventListener('change', () => {
      const newFields = form.querySelector('[data-new-initiative]');
      if (newFields) newFields.hidden = select.value !== 'new';
    });
    bind(form, async () => {
      const fields = new FormData(form);
      const data = Object.fromEntries(fields);
      data.pillars = fields.getAll('pillars');
      data.revisionId = entry.revision_id;
      await request('/visits' + (existing ? '/' + visit.entry_id : ''), existing ? 'PATCH' : 'POST', data);
      await loadOptions();
      saved('Visit saved.');
    });
  }

  async function editPhoto(visitId) {
    const visitChoices = {};
    if (visitId) {
      const item = rows.find(value => value.entry_id === visitId);
      visitChoices[visitId] = item.project + ' · ' + dateLabel(item.observed_on);
    } else {
      for (let n = 1, more = true; more; n += 1) {
        const visits = await request('/visits?page=' + n);
        for (const item of visits.items) visitChoices[item.entry_id] = item.project + ' · ' + dateLabel(item.observed_on);
        more = visits.more;
      }
    }
    if (!Object.keys(visitChoices).length) throw new Error('Record a visit before uploading a photo.');
    showDialog('Upload a private photo', `<form id="crm-photo-form">
      ${selectField('visitId', 'Visit', visitChoices, visitId, 'Choose a visit')}
      <label>Photo<input type="file" name="image" accept="image/jpeg,image/png,image/webp" required></label>
      ${textField('alt', 'Photo description', '', 'maxlength="250" required')}
      ${selectField('people', 'Recognizable people', { none: 'No recognizable people',
        consent: 'Everyone shown has given consent' }, '', 'Choose one')}
      <div data-consents hidden><h3>Consent records</h3><p class="crm-meta">Add a record for every recognizable person. For a child, enter their guardian’s name.</p>
        <div data-consent-list></div>${action('Add person', 'consent', '')}
      </div>
      ${formFooter('Upload photo')}</form>`);
    const form = node('photo-form');
    form.elements.namedItem('visitId').required = true;
    const people = form.elements.namedItem('people');
    people.required = true;
    people.addEventListener('change', () => {
      const group = form.querySelector('[data-consents]');
      group.hidden = people.value !== 'consent';
      if (!group.hidden && !group.querySelector('[data-person]')) addConsent();
      group.querySelectorAll('input').forEach(input => { input.disabled = group.hidden; });
    });
    bind(form, async () => {
      const fields = new FormData(form);
      const peopleMode = fields.get('people');
      const consents = peopleMode === 'consent' ? [...form.querySelectorAll('[data-person]')].map(person => ({
        subject: person.querySelector('[name="subject"]').value,
        guardian: person.querySelector('[name="guardian"]').checked,
        giver: person.querySelector('[name="giver"]').value,
        date: person.querySelector('[name="granted"]').value,
      })) : [];
      await request('/photos', 'POST', {
        visitId: fields.get('visitId'), alt: fields.get('alt'), people: peopleMode,
        image: await resizedWebp(fields.get('image')), consents,
      });
      saved('Photo uploaded.');
    });
  }

  function addConsent() {
    const list = dialogBody.querySelector('[data-consent-list]');
    if (list.children.length >= 20) return;
    list.insertAdjacentHTML('beforeend', `<div data-person class="crm-subrecord">
      <div class="fields-grid">${textField('subject', 'Person shown', '', 'maxlength="180" required')}
        ${textField('granted', 'Consent date', today(), 'type="date" required')}
        ${textField('giver', 'Guardian name', '', 'maxlength="180"')}</div>
      <label class="field-check"><input type="checkbox" name="guardian">Guardian consent</label>
      ${action('Remove person', 'remove-consent', '')}</div>`);
  }

  async function resizedWebp(file) {
    if (!file?.size || file.size > 25000000) throw new Error('Choose a photo under 25 MB.');
    const bitmap = await createImageBitmap(file);
    try {
      const factor = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * factor));
      canvas.height = Math.max(1, Math.round(bitmap.height * factor));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL('image/webp', .83);
      if (!image.startsWith('data:image/webp;base64,') || image.length > 2796227) {
        throw new Error('Choose a smaller photo or a browser that supports WebP.');
      }
      return image.split(',')[1];
    } finally {
      bitmap.close();
    }
  }

  function getGps() {
    const form = node('visit-form');
    const message = form.querySelector('[data-form-error]');
    if (!navigator.geolocation) {
      message.textContent = 'Location is unavailable. Enter the coordinates manually.';
      return;
    }
    message.textContent = 'Getting your location…';
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      form.elements.namedItem('latitude').value = coords.latitude.toFixed(6);
      form.elements.namedItem('longitude').value = coords.longitude.toFixed(6);
      message.textContent = '';
    }, () => {
      message.textContent = 'Could not get your location. Enter coordinates manually.';
    }, { timeout: 10000 });
  }

  async function onCommand(button) {
    const command = button.dataset.command;
    const ref = button.dataset.record;
    const row = rows.find(value => [value.entry_id, value.item_id, value.inquiry_id].includes(ref));
    if (command === 'clear') {
      buildFilters();
      query = new URLSearchParams();
      page = 1;
      await loadResults();
    } else if (command === 'previous' || command === 'next') {
      page += command === 'next' ? 1 : -1;
      await loadResults();
    } else if (command === 'edit-inquiry' || command === 'new-inquiry') {
      await editInquiry(ref);
    } else if (command === 'new-visit' || command === 'edit-visit') {
      editVisit(row);
    } else if (command === 'gps') {
      getGps();
    } else if (command === 'new-photo' || command === 'visit-photo') {
      await editPhoto(ref);
    } else if (command === 'view-photo') {
      showDialog('Visit photo', `<img class="crm-full-image" src="/api/crm/photos/${esc(ref)}/file" alt="${esc(row.alt_text)}">`);
    } else if (command === 'edit-photo') {
      showDialog('Edit photo description', `<form id="crm-photo-caption">
        ${textField('alt', 'Photo description', row.alt_text, 'maxlength="250" required')}${formFooter('Save photo')}</form>`);
      const form = node('photo-caption');
      bind(form, async () => {
        await request('/photos/' + ref, 'PATCH', Object.fromEntries(new FormData(form)));
        saved('Photo saved.');
      });
    } else if (command === 'consent') {
      addConsent();
    } else if (command === 'remove-consent') {
      button.closest('[data-person]').remove();
    } else if (command === 'delete-note' || command === 'delete-contact') {
      const inquiryId = dialogBody.querySelector('[data-active-inquiry]').dataset.activeInquiry;
      const collection = command === 'delete-note' ? 'notes' : 'contacts';
      if (!window.confirm(command === 'delete-note' ? 'Delete this note?' : 'Remove this contact from the record?')) return;
      await request('/inquiries/' + inquiryId + '/' + collection + '/' + ref, 'DELETE');
      await editInquiry(inquiryId);
    } else if (['delete-inquiry', 'delete-visit', 'delete-photo'].includes(command)) {
      const collection = { 'delete-inquiry': 'inquiries', 'delete-visit': 'visits', 'delete-photo': 'photos' }[command];
      const message = command === 'delete-visit' ? 'Delete this visit and hide its photos?' : 'Delete this record?';
      if (!window.confirm(message)) return;
      await request('/' + collection + '/' + ref, 'DELETE');
      saved('Record deleted.');
    }
  }

  document.querySelector('.crm').addEventListener('click', async event => {
    const button = event.target.closest('[data-command]');
    if (!button) return;
    try { await onCommand(button); }
    catch (error) {
      if (dialog.open) {
        const report = dialog.querySelector('[data-form-error]');
        if (report) report.textContent = error.message;
        else setNotice(error.message);
      } else setNotice(error.message);
    }
  });
  node('dialog-close').addEventListener('click', () => dialog.close());
  node('sign-out').addEventListener('click', async () => {
    try { location.assign((await request('/sign-out', 'POST')).redirect); }
    catch (error) { setNotice(error.message); }
  });
  void start();
})();

