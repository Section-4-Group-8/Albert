(() => {
  const { choices, esc, options, attach, read } = window.srcaFields;
  const node = id => document.getElementById('crm-' + id);
  const resultPanel = node('results');
  const filters = node('filters');
  const dialog = node('dialog');
  const dialogBody = node('dialog-body');
  const sections = {
    inquiries: { title: 'Inquiries', description: 'Review new requests, assign owners, and follow up.' },
    visits: { title: 'Field visits', description: 'Track visits and their review status.' },
    'university-projects': { title: 'University Projects', description: 'Review applications, milestone progress, and funding.' },
    documents: { title: 'Website documents', description: 'Upload a PDF as a draft, then review and publish it.' },
    photos: { title: 'Field photos', description: 'Browse private visit photos and their consent records.' },
    businesses: { title: 'Businesses', description: 'Manage business profiles, map locations, and photos.' },
    projects: { title: 'Projects', description: 'Manage field project profiles, map locations, and photos.' },
  };
  const profiles = { businesses: 'Business', projects: 'Project' };
  let actor;
  let staffOptions = [];
  const apiPath = '/admin/crm/api';
  let section;
  let rows = [];
  let page = 1;
  let generation = 0;
  let query = new URLSearchParams();
  const recordTypes = ['inquiries', 'businesses', 'projects', 'visits'];
  const selected = new Map();
  let managing = false;
  let archived = false;
  const managementList = () => recordTypes.includes(section) && archived;
  const recordId = item => item.id ?? item.inquiry_id ?? item.initiative_id ?? item.entry_id;
  const recordLabel = item => {
    if (item.label) return [item.label, item.detail].filter(Boolean).join(' · ');
    if (section === 'inquiries') return [item.name, item.email, dateLabel(item.submitted_at)].filter(Boolean).join(' · ');
    if (section === 'visits') return [item.project, entryKind[item.entry_type], dateLabel(item.observed_on), visitLocation(item), item.recorder]
      .filter(Boolean).join(' · ');
    return item.name;
  };

  const dateLabel = value => value ? new Intl.DateTimeFormat('en', {
    dateStyle: 'medium', timeZone: value.length === 10 ? 'UTC' : 'Pacific/Guadalcanal',
  }).format(new Date(value)) : '';
  const tableDate = value => value ? `<time datetime="${esc(value)}">${dateLabel(value)}</time>` : '';
  const pillarNames = values => (values || []).map(code => choices.pillars[code]).filter(Boolean).join(', ');
  const staffNames = (owners = false, selected) => Object.fromEntries(staffOptions
    .filter(person => !owners || (person.active && ['admin', 'editor'].includes(person.role)) || person.staff_id === selected)
    .map(person => [person.staff_id, person.email]));
  const entryKind = { visit: 'Visit', people_served: 'People served', business_metrics: 'Business metrics' };
  const universityStatuses = { submitted: 'Submitted', approved: 'Approved', rejected: 'Declined', withdrawn: 'Withdrawn' };
  const fundingFormat = new Intl.NumberFormat('en-SB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const funding = (amount, currency) => esc(currency) + ' ' + fundingFormat.format(Number(amount));
  const projectLabel = item => item.opportunity_title || (item.university_project ? 'General university project inquiry' : '');
  const visitLocation = record => record.location_name || [record.latitude, record.longitude].filter(value => value != null).join(', ');
  const action = (label, command, record, extra = '') =>
    `<button type="button" class="crm-secondary ${extra}" data-command="${command}" data-record="${esc(record)}">${esc(label)}</button>`;
  const badge = (status, statuses) => `<span class="crm-pill" data-state="${esc(status)}">${esc(statuses[status] || status)}</span>`;
  const textField = (name, label, value = '', attrs = '') =>
    `<label>${esc(label)}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
  const selectField = (name, label, values, selected, placeholder) =>
    `<label>${esc(label)}<select name="${name}">${options(values, selected, placeholder)}</select></label>`;
  const formFooter = label => `<p><a href="/privacy" target="_blank" rel="noopener">Privacy policy</a></p><p data-form-error role="alert"></p><div><button class="button" type="submit">${label}</button></div>`;

  async function request(path, method = 'GET', body) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['X-CSRF-Token'] = actor.csrf;
    const response = await fetch(apiPath + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.redirected) throw new Error('Your staff session ended. Sign in at /admin/login and reopen CRM.');
    const data = response.status === 204 ? null : await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data?.error || 'The request could not be completed.'), { status: response.status });
    return data;
  }

  function setNotice(message) {
    node('notice').textContent = message || '';
  }

  async function start() {
    try {
      actor = await request('/me');
      node('role').textContent = ({ admin: 'Admin', editor: 'Editor', viewer: 'Viewer' })[actor.role];
      node('email').textContent = actor.email;
      const current = await request('/options');
      staffOptions = current.staff;
      choices.giving = Object.fromEntries(current.ranges.map(range => [range.code, range.label]));
      node('workspace').hidden = false;
      node('tabs').innerHTML = Object.entries(sections).map(([name, section]) =>
        `<a class="crm-tab" href="#${name}" data-tab="${name}">${section.title}</a>`
      ).join('');
      window.addEventListener('hashchange', showTab);
      showTab();
    } catch (error) {
      setNotice(error.message);
    }
  }

  function showTab() {
    const requested = location.hash.slice(1);
    const allowed = Object.hasOwn(sections, requested);
    const next = allowed ? requested : 'inquiries';
    if (next === section) return;
    const initialQuery = !section ? new URLSearchParams(location.search) : new URLSearchParams();
    managing = recordTypes.includes(next) && initialQuery.get('manage') === '1';
    archived = managing && initialQuery.get('archived') === '1';
    selected.clear();
    const initialType = initialQuery.get('type');
    const initialStatus = initialQuery.get('status');
    section = next;
    page = 1;
    query = new URLSearchParams();
    if (next === 'inquiries' && !managementList()) {
      if (Object.hasOwn(choices.types, initialType)) query.set('type', initialType);
      if (Object.hasOwn({ ...choices.status, overdue: 'Response overdue' }, initialStatus)) query.set('status', initialStatus);
    }
    setNotice('');
    for (const link of node('tabs').children) {
      if (link.dataset.tab === section) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    node('title').textContent = sections[section].title;
    node('description').textContent = sections[section].description;
    renderActions();
    buildFilters();
    void loadResults();
  }

  function renderActions() {
    node('actions').innerHTML = !actor.canEdit || section === 'documents' ? ''
      : section === 'inquiries'
      ? action('Add inquiry', 'new-inquiry', '') + (actor.canExport ? `<a class="crm-secondary" id="crm-export" href="${apiPath}/inquiries/export">Export CSV</a>` : '')
      : Object.hasOwn(profiles, section) ? action('Add ' + profiles[section].toLowerCase(), 'new-profile', '')
      : section === 'visits' ? (actor.canCreateVisits ? '<a class="button" href="/admin/visits/new">Add visit</a>' : '')
      : section === 'university-projects' ? `<a class="crm-secondary" href="/admin/university-projects">Open university project review</a>
        ${actor.role === 'admin' ? '<a class="crm-secondary" href="/admin/university-projects/opportunities">Manage posted problems</a>' : ''}`
      : '<a class="crm-secondary" href="/admin/visits">Open visit review</a>';
    if (recordTypes.includes(section)) {
      const label = actor.canEdit ? (managing ? 'Done managing' : 'Manage records') : (managing ? 'Done viewing history' : 'View archived records');
      node('actions').insertAdjacentHTML('beforeend', action(label, 'manage-records', ''));
    }
    renderManagement();
  }

  function renderManagement() {
    const bar = node('management');
    bar.hidden = !managing;
    if (!managing) return;
    bar.querySelector('[data-selected]').hidden = !actor.canEdit;
    bar.querySelector('[data-selected]').textContent = selected.size + ' selected';
    bar.querySelector('[data-command="merge-records"]').hidden = archived || !actor.canEdit;
    bar.querySelector('[data-command="merge-records"]').disabled = selected.size !== 2;
    bar.querySelector('[data-command="archive-records"]').hidden = archived || !actor.canDelete;
    bar.querySelector('[data-command="archive-records"]').disabled = !selected.size;
    bar.querySelector('[data-command="restore-records"]').hidden = !archived || !actor.canEdit;
    bar.querySelector('[data-command="restore-records"]').disabled = !selected.size;
    bar.querySelector('[data-record-scope]').value = archived ? 'archived' : 'active';
  }

  function buildFilters() {
    if (managementList()) {
      filters.hidden = false;
      filters.innerHTML = textField('q', 'Search by name or ID', query.get('q') || '', 'maxlength="160"') +
        '<div class="crm-filter-actions"><button type="submit" class="button">Search</button></div>';
      return;
    }
    if (section === 'documents' || Object.hasOwn(profiles, section)) {
      filters.hidden = true;
      filters.replaceChildren();
      return;
    }
    filters.hidden = false;
    const inquiry = section === 'inquiries';
    const fields = section === 'university-projects'
      ? [selectField('status', 'Status', universityStatuses, query.get('status'), 'All statuses')]
      : [
      ...(inquiry ? [selectField('type', 'Type', choices.types, query.get('type'), 'All types')] : []),
      selectField('status', 'Status', inquiry ? { ...choices.status, overdue: 'Response overdue' } : choices.review,
        query.get('status'), 'All statuses'),
      selectField('pillar', 'Pillar', choices.pillars, '', 'All pillars'),
      ...(actor.canEdit ? [selectField(inquiry ? 'owner' : 'rep', inquiry ? 'Owner' : 'Field rep',
        inquiry ? { ...staffNames(true), unassigned: 'Unassigned' } : staffNames(), '', 'All staff')] : []),
      textField('location', 'Location', '', 'maxlength="80"'),
      textField('from', 'From', '', 'type="date"'),
      textField('to', 'To', '', 'type="date"'),
    ];
    filters.innerHTML = fields.join('') +
      '<div class="crm-filter-actions"><button type="submit" class="button">Apply filters</button>' +
      action('Clear', 'clear', '') + '</div>';
  }

  filters.addEventListener('submit', event => {
    event.preventDefault();
    selected.clear();
    renderManagement();
    query = new URLSearchParams([...new FormData(filters)].filter(([, value]) => value));
    page = 1;
    void loadResults();
  });

  // Share pagination between the main list and record management. Ignore responses for older filters.
  async function loadResults() {
    const current = ++generation;
    const currentSection = section;
    const compact = managementList();
    const parameters = new URLSearchParams(query);
    if (compact && archived) parameters.set('archived', '1');
    parameters.set('page', page);
    const exportLink = node('export');
    if (exportLink) exportLink.href = apiPath + '/inquiries/export?' + query;
    resultPanel.innerHTML = '<p class="crm-empty">Loading records…</p>';
    node('pagination').hidden = true;
    try {
      const path = compact ? '/records/' + currentSection : '/' + currentSection;
      const data = await request(path + '?' + parameters);
      if (current !== generation) return;
      if (currentSection === 'documents') {
        resultPanel.innerHTML = data.html;
        return;
      }
      rows = data.items;
      if (!rows.length && page > 1) {
        page -= 1;
        void loadResults();
        return;
      }
      resultPanel.innerHTML = rows.length
        ? compact ? renderManagedRows(rows) : renderRows(currentSection, rows)
        : emptyMessage(currentSection);
      node('pagination').hidden = !data.more && page === 1;
      node('pagination').innerHTML = (page > 1 ? action('Previous', 'previous', '') : '') +
        `<span>Page ${page}</span>` + (data.more ? action('Next', 'next', '') : '');
    } catch (error) {
      if (current === generation) resultPanel.innerHTML = `<p class="crm-empty">${esc(error.message)}</p>`;
    }
  }

  function emptyMessage(current) {
    const message = archived ? 'No archived or merged records match this view.'
      : query.size ? 'No records match these filters.' : {
      inquiries: 'No inquiries yet.', visits: 'No field visits have been recorded.', photos: 'No visit photos have been uploaded.',
      businesses: 'No businesses yet.', projects: 'No projects yet.', 'university-projects': 'No university project applications yet.',
    }[current];
    return `<p class="crm-empty">${message}</p>`;
  }

  function rowStart(item) {
    if (!managing || !actor.canEdit) return '<tr>';
    const id = recordId(item);
    const control = item.merged_into ? 'Merged' : `<input type="checkbox" data-select-record value="${esc(id)}"
      aria-label="Select ${esc(recordLabel(item))}"${selected.has(id) ? ' checked' : ''}>`;
    return `<tr><td data-label="Select">${control}</td>`;
  }

  function renderManagedRows(entries) {
    return table(['Record', 'Status', 'Actions'], entries.map(item => `${rowStart(item)}
      <td data-label="Record"><div><strong>${esc(recordLabel(item))}</strong>
        <p class="crm-meta crm-business-description">${esc(item.summary)}</p></div></td>
      <td data-label="Status">${item.merged_into ? 'Merged' : item.archived_at ? 'Archived' : 'Active'}</td>
      <td data-label="Actions">${section !== 'inquiries' || actor.canEdit ? `<a class="crm-secondary" href="/admin/records/${section}/${esc(item.id)}">View history</a>` : ''}</td></tr>`), true);
  }

  function table(headings, items, selectable = false) {
    if (selectable && managing && actor.canEdit) headings = ['Select', ...headings];
    return `<div class="crm-table-wrap"><table class="crm-table"><thead><tr>${headings.map(heading =>
      `<th scope="col"${['Actions', 'Select'].includes(heading) ? ' data-no-sort' : ''}>${heading}</th>`).join('')}</tr></thead><tbody>${items.join('')}</tbody></table></div>`;
  }

  function renderRows(current, entries) {
    if (Object.hasOwn(profiles, current)) {
      const label = profiles[current];
      const business = current === 'businesses';
      const metric = business ? 'People employed' : 'Project progress';
      const { count, revenue, reportingMonth } = window.srcaCrmProfiles;
      const metrics = business ? [metric, 'Hours worked', 'Monthly revenue', 'Reporting month'] : [metric, 'Latest people served'];
      return table([label, 'Location', 'Start date', ...metrics, 'Visits logged', 'Last visit', 'Website', 'Actions'], entries.map(item => `
      ${rowStart(item)}<td data-label="${label}" data-sort-value="${esc(item.name)}"><div><span class="crm-name">${esc(item.name)}</span>
      <p class="crm-meta crm-business-description">${esc(item.description)}</p></div></td>
      <td data-label="Location">${esc(item.location || '—')}</td><td data-label="Start date">${tableDate(item.started_on) || '—'}</td>
      <td data-label="${metric}"><div class="${business ? '' : 'crm-business-description'}">${esc((business ? item.employees : item.progress) ?? '-')}</div></td>
      ${business ? `<td data-label="Hours worked" data-sort-value="${esc(item.hours)}">${count(item.hours)}</td>
      <td data-label="Monthly revenue" data-sort-value="${esc(item.monthly_revenue)}">${revenue(item)}</td>
      <td data-label="Reporting month" data-sort-value="${esc(item.reporting_month)}">${reportingMonth(item)}</td>`
        : `<td data-label="Latest people served" data-sort-value="${esc(item.people_served)}">${count(item.people_served)}</td>`}
      <td data-label="Visits logged" data-sort-value="${esc(item.visit_count)}">${count(item.visit_count)}</td>
      <td data-label="Last visit">${tableDate(item.last_visit_on) || '—'}</td>
      <td data-label="Website">${item.is_public ? 'Published' : 'Unpublished'}</td>
      <td data-label="Actions">${action(actor.canEdit ? 'Edit' : 'View', 'edit-profile', item.initiative_id)}
        ${managing || !actor.canEdit ? '' : action('Manage', 'manage-records', item.initiative_id)}</td></tr>`), true);
    }
    if (current === 'university-projects') {
      return table(['Project', 'University', 'Status', 'Milestones', 'Funding', 'Submitted', 'Actions'], entries.map(item => `
        <tr><td data-label="Project"><div><span class="crm-name">${esc(item.title)}</span>
          <p class="crm-meta">${esc([item.team_name, item.title !== item.opportunity_title ? item.opportunity_title : ''].filter(Boolean).join(' · '))}</p></div></td>
        <td data-label="University">${esc(item.university_name)}</td>
        <td data-label="Status"><div>${badge(item.status, universityStatuses)}</div></td>
        <td data-label="Milestones">${esc(item.milestone_count)}</td>
        <td data-label="Funding"><div>${item.approved_currency_code
          ? 'Approved ' + funding(item.approved_funding_total, item.approved_currency_code) +
            '<br>Released ' + funding(item.released, item.approved_currency_code)
          : 'Awaiting approval'}</div></td>
        <td data-label="Submitted">${tableDate(item.submitted_on)}</td>
        <td data-label="Actions"><a class="crm-secondary" href="/admin/university-projects/${esc(item.application_id)}">Open project</a></td></tr>`));
    }
    if (current === 'photos') return photoCards(entries);
    if (current === 'visits') return table(['Record', 'Date', 'Field rep', 'Status', 'Actions'], entries.map(item => `
      ${rowStart(item)}<td data-label="Record" data-sort-value="${esc(item.project)}"><div><span class="crm-name">${esc(item.project)}</span><p class="crm-meta">${esc([entryKind[item.entry_type], visitLocation(item)].filter(Boolean).join(" · "))}</p></div></td>
      <td data-label="Visit date">${tableDate(item.observed_on)}</td><td data-label="Field rep">${esc(item.recorder)}</td><td data-label="Status"><div>${badge(item.status, choices.review)}</div></td>
      <td data-label="Actions"><a class="crm-secondary" href="/admin/visits/${esc(item.entry_id)}">Open visit</a></td></tr>`), true);
    return table(['Contact', 'Type and pillar', 'Status', 'Owner', 'Received', 'Actions'], entries.map(item => `
      ${rowStart(item)}<td data-label="Record" data-sort-value="${esc(item.name)}"><div><span class="crm-name">${esc(item.name)}</span><p class="crm-meta">${esc(item.organization_name || item.email)}</p></div></td>
      <td data-label="Type" data-sort-value="${esc(choices.types[item.inquiry_type])}"><div>${esc(choices.types[item.inquiry_type])}<p class="crm-meta">${esc([projectLabel(item), pillarNames(item.pillars)].filter(Boolean).join(" · "))}</p></div></td>
      <td data-label="Status" data-sort-value="${esc(choices.status[item.status] || item.status)}"><div class="crm-status-stack">${badge(item.status, choices.status)}${item.needs_response ? '<span class="crm-pill" data-state="overdue">Response overdue</span>' : ''}</div></td>
      <td data-label="Owner">${esc(item.owner_email || 'Unassigned')}</td><td data-label="Received">${tableDate(item.submitted_at)}</td>
      <td data-label="Actions">${action('Open', 'edit-inquiry', item.inquiry_id)}</td></tr>`), true);
  }

  function photoCards(photos) {
    return `<div class="crm-cards">${photos.map(photo => `
      <article class="crm-card">
        ${photo.has_file
          ? `<img loading="lazy" src="/admin/photos/${esc(photo.item_id)}" alt="${esc(photo.alt_text)}">`
          : '<div class="crm-image-placeholder">Image file unavailable</div>'}
        <div class="crm-card-body"><h3>${esc(photo.alt_text)}</h3>
          <p class="crm-meta">${esc(photo.project)} · ${dateLabel(photo.observed_on)}</p>
          <p class="crm-meta">${esc(photo.recorder)}</p>
          ${actor.canEdit ? `<p>${photo.consent_count ? String(photo.consent_count) + (photo.consent_count === 1 ? ' consent record' : ' consent records') : (photo.consent_review_complete ? 'Consent reviewed' : 'Private photo')}</p>` : ''}
          <div class="crm-row-actions">
            ${photo.has_file ? action('View', 'view-photo', photo.item_id) : ''}
            <a class="crm-secondary" href="/admin/visits/${esc(photo.entry_id)}">Open visit</a>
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
    if (!actor.canEdit) {
      showDialog(item.name, `<dl class="staff-facts">
        <div><dt>Type</dt><dd>${esc(choices.types[item.inquiry_type])}</dd></div>
        <div><dt>Status</dt><dd>${esc(choices.status[item.status])}</dd></div>
        <div><dt>Received</dt><dd>${tableDate(item.submitted_at)}</dd></div>
        <div><dt>Pillars</dt><dd>${esc(pillarNames(item.pillars))}</dd></div>
      </dl>`);
      return;
    }
    const path = '/inquiries' + (inquiryId ? '/' + inquiryId : '');
    const contact = item.contacts?.find(person => person.contact_id === item.contact_id);
    const owner = selectField('ownerId', 'Owner', staffNames(true, item.owner_id), item.owner_id, 'Unassigned');
    const meta = inquiryId ? `<p class="crm-meta">Received ${dateLabel(item.submitted_at)} · Response target ${dateLabel(item.due_on)}</p>` : '';
    showDialog(inquiryId ? 'Inquiry from ' + item.name : 'Add inquiry',
      `${meta}${projectLabel(item) ? `<p><strong>Project</strong> ${esc(projectLabel(item))}</p>` : ''}
      ${item.university_project && item.email ? `<p><a class="crm-secondary" href="mailto:${esc(encodeURIComponent(item.receipt?.recipient || item.email).replace('%40', '@'))}">Email applicant</a></p>` : ''}
${item.receipt ? `<details><summary>Original university inquiry</summary>
        <p class="crm-meta">${item.receipt.sent_at ? "Email copy sent" : item.receipt.attempt_count >= 8 ? "Email copy failed" : "Email copy queued"}</p>
        <p class="crm-message">${esc(item.receipt.receipt_text)}</p></details>` : ''}
      ${inquiryId ? `<div class="crm-record-actions" aria-label="Inquiry tools">
        <a class="crm-secondary" href="/admin/records/inquiries/${esc(inquiryId)}">View merge history</a>
        ${actor.role === 'admin' ? `<a class="crm-secondary" href="/admin/inquiries/${esc(inquiryId)}/triage">AI classification and staff review</a>
        <a class="crm-secondary" href="/admin/inquiries/${esc(inquiryId)}/replies">AI draft replies for staff review</a>` : ''}
      </div>` : ''}<form id="crm-edit-inquiry"><div class="fields-grid">
        ${owner}${inquiryId ? selectField('status', 'Status', choices.status, item.status) : ''}</div>
        <div data-inquiry-fields class="field-stack"></div>
        ${inquiryId ? item.replied ? '<p class="crm-meta">Staff reply recorded.</p>' : '<label class="field-check"><input type="checkbox" name="responded">Record that staff replied</label>' : ''}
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
      ${formFooter('Save note')}</form>${actor.canDelete ? action('Delete note', 'delete-note', note.note_id, 'crm-danger') : ''}</div>`).join('');
    const secondary = item.contacts.filter(contact => !contact.primary_contact).map(contact => `
      <div class="crm-subrecord"><form data-contact="${esc(contact.contact_id)}">
      <p class="crm-meta">${esc(contact.email)}</p><div class="fields-grid">
        ${textField('name', 'Name', contact.name, 'maxlength="120" required')}
        ${textField('phone', 'Phone', contact.phone, 'maxlength="40"')}
        ${textField('organizationRole', 'Organization role', contact.organization_role, 'maxlength="100"')}
      </div>${formFooter('Save contact')}</form>
      ${actor.canDelete ? action('Remove contact', 'delete-contact', contact.contact_id, 'crm-danger') : ''}</div>`).join('');
    return `<section><h3>Staff notes</h3>${notes}<form data-note="">
      <label>New note<textarea name="body" rows="2" required maxlength="3000"></textarea></label>${formFooter('Add note')}</form></section>
      <section><h3>Additional contacts</h3>${secondary}<form data-contact=""><div class="fields-grid">
        ${textField('name', 'Name', '', 'maxlength="120" required')}
        ${textField('email', 'Email address', '', 'type="email" maxlength="254" required')}
        ${textField('phone', 'Phone', '', 'maxlength="40"')}
        ${textField('organizationRole', 'Organization role', '', 'maxlength="100"')}
      </div>${formFooter('Add contact')}</form></section>
      <section data-active-inquiry="${esc(item.inquiry_id)}">
        ${actor.canDelete ? action('Delete inquiry', 'delete-inquiry', item.inquiry_id, 'crm-danger') : ''}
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

  function toggleManagement(id) {
    managing = !managing;
    selected.clear();
    if (managing && !actor.canEdit) {
      archived = true;
      page = 1;
      query = new URLSearchParams();
      buildFilters();
    }
    if (id) {
      const row = rows.find(item => recordId(item) === id);
      if (row) selected.set(id, recordLabel(row));
    }
    if (archived && !managing) {
      archived = false;
      page = 1;
      query = new URLSearchParams();
      buildFilters();
    }
    renderActions();
    void loadResults();
  }

  function confirmRecords(command) {
    const batch = [...selected];
    const change = { 'merge-records': 'merge', 'archive-records': 'archive', 'restore-records': 'restore' }[command];
    const merge = change === 'merge';
    if (!batch.length || (merge && batch.length !== 2)) return;
    const sectionName = section;
    const label = { merge: 'Merge selected records', archive: 'Delete selected records', restore: 'Restore selected records' }[change];
    const content = merge ? `<p>Choose which record to keep. The other record will move to its merge history.</p>
      <fieldset><legend>Record to keep</legend>${batch.map(([id, name]) =>
        `<label><input type="radio" name="target" value="${esc(id)}" required> ${esc(name)} <span class="crm-meta">(${esc(id)})</span></label>`).join('')}</fieldset>`
      : `<p>${change === 'archive' ? 'Deleted records will move to Archived, where they can be restored.' : 'These records will return to the active list.'}</p>
        <ul>${batch.map(([, name]) => `<li>${esc(name)}</li>`).join('')}</ul>`;
    showDialog(label, `<form>${content}${formFooter(label)}</form>`);
    bind(dialogBody.querySelector('form'), async () => {
      const form = dialogBody.querySelector('form');
      await request('/records/' + sectionName, 'POST', {
        action: change, ids: batch.map(([id]) => id), ...(merge ? { target: new FormData(form).get('target') } : {}),
      });
      selected.clear();
      renderManagement();
      saved({ merge: 'Records merged.', archive: 'Records moved to Archived.', restore: 'Records restored.' }[change]);
    });
  }

  async function onCommand(button) {
    const command = button.dataset.command;
    const ref = button.dataset.record;
    const row = rows.find(value => [value.entry_id, value.item_id, value.inquiry_id].includes(ref));
    if (command === 'manage-records') {
      toggleManagement(ref);
    } else if (['merge-records', 'archive-records', 'restore-records'].includes(command)) {
      confirmRecords(command);
    } else if (command === 'clear') {
      selected.clear();
      renderManagement();
      query = new URLSearchParams();
      buildFilters();
      page = 1;
      await loadResults();
    } else if (command === 'previous' || command === 'next') {
      page += command === 'next' ? 1 : -1;
      await loadResults();
    } else if (command === 'edit-inquiry' || command === 'new-inquiry') {
      await editInquiry(ref);
    } else if (command === 'edit-profile' || command === 'new-profile') {
      await window.srcaCrmProfiles.edit(section, ref, { request, showDialog, textField, formFooter, bind, saved, table, tableDate, choices, readOnly: !actor.canEdit });
    } else if (command === 'view-photo') {
      showDialog('Visit photo', `<img class="crm-full-image" src="/admin/photos/${esc(ref)}" alt="${esc(row.alt_text)}">`);
    } else if (command === 'delete-note' || command === 'delete-contact') {
      const inquiryId = dialogBody.querySelector('[data-active-inquiry]').dataset.activeInquiry;
      const collection = command === 'delete-note' ? 'notes' : 'contacts';
      if (!window.confirm(command === 'delete-note' ? 'Delete this note?' : 'Remove this contact from the record?')) return;
      await request('/inquiries/' + inquiryId + '/' + collection + '/' + ref, 'DELETE');
      await editInquiry(inquiryId);
    } else if (command === 'delete-inquiry') {
      if (!window.confirm('Delete this inquiry?')) return;
      await request('/inquiries/' + ref, 'DELETE');
      saved('Inquiry deleted.');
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
  node('management').addEventListener('change', event => {
    if (!event.target.matches('[data-record-scope]')) return;
    archived = event.target.value === 'archived';
    selected.clear();
    page = 1;
    query = new URLSearchParams();
    renderManagement();
    buildFilters();
    void loadResults();
  });

  resultPanel.addEventListener('change', event => {
    const input = event.target.closest('[data-select-record]');
    if (!input || !actor.canEdit) return;
    if (input.checked && selected.size >= 50) {
      input.checked = false;
      setNotice('Select up to 50 records at a time.');
      return;
    }
    const item = rows.find(row => recordId(row) === input.value);
    if (input.checked && item) selected.set(input.value, recordLabel(item));
    else selected.delete(input.value);
    renderManagement();
  });

  document.addEventListener('crm-document-saved', () => {
    if (section !== 'documents') return;
    setNotice('PDF saved as a draft. Next, choose “Review and publish” in Step 2 to make it public.');
    void loadResults();
  });

  node('dialog-close').addEventListener('click', () => dialog.close());
  void start();
})();

