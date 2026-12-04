const { randomUUID } = require('node:crypto');
const { json, urlencoded } = require('express');
const { escapeHtml: h, httpError } = require('./site-data');
const visits = require('./admin-visit-data');
const inquiries = require('./admin-inquiries');
const { checkCsrf, registerStaffAuth, staffAccess } = require('./project-auth');
const { can, requirePermission, visitRecorder } = require('./staff-permissions');
const invitations = require('./staff-invitations');
const { listUsers, makeAccountChange } = require('./staff-users');
const { logServerError, responseError } = require('./request-errors');
const { registerCrmRoutes } = require('./crm');
const { registerStaffRecords } = require('./staff-records');
const { renderKpis } = require('./admin-kpis');
const { getPool } = require('./db');

const portal = '/admin';
const visitList = portal + '/visits';
const newVisit = visitList + '/new';
const kpis = portal + '/kpis';
const crm = portal + '/crm';
const users = portal + '/users';
const invite = users + '/invite';
const legacyInvite = portal + '/staff/invite';
const auditLog = portal + '/audit-log';
const canReview = staff => can(staff, 'visits.review');
const canCreate = staff => can(staff, 'visits.create');
const ownOnly = visitRecorder;
const csrf = req => `<input type="hidden" name="csrf" value="${h(req.session.csrf)}">`;
const dateFormat = new Intl.DateTimeFormat('en-SB', { dateStyle: 'medium', timeZone: 'UTC' });
const consentDateFormat = new Intl.DateTimeFormat('en-SB', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Guadalcanal',
});
const consentRoles = { self: 'person shown', guardian: 'parent or guardian', authorized_representative: 'authorized representative' };
const date = value => dateFormat.format(new Date(value + 'T00:00:00Z'));
const badge = value => `<span class="staff-status ${h(value)}">${h(visits.visitStatuses[value])}</span>`;
const auditZones = [
  ['Pacific/Guadalcanal', 'Solomon Islands'], ['America/Denver', 'US Mountain'],
  ['America/Los_Angeles', 'US Pacific'], ['America/Chicago', 'US Central'],
  ['America/New_York', 'US Eastern'], ['UTC', 'UTC'],
];

function auditDate(value, label) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw httpError(400, `Choose a valid ${label} date.`);
  }
  const parsed = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value) {
    throw httpError(400, `Choose a valid ${label} date.`);
  }
  return value;
}

function auditTimezone(value) {
  if (value == null || value === '') return 'Pacific/Guadalcanal';
  if (typeof value !== 'string' || value.length > 80) throw httpError(400, 'Choose a valid time zone.');
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
  } catch {
    throw httpError(400, 'Choose a valid time zone.');
  }
  return value;
}

// Wrap staff tools in the shared portal layout and show navigation according to the current role.
function staffPage(layout, req, title, body, tab, assets = '') {
  const staff = req.staff;
  const tabs = staff ? [
    [portal, 'Home'], [visitList, 'Visits'],
    ...(can(staff, 'university.read') ? [[portal + '/university-projects', 'University Projects']] : []),
    ...(can(staff, 'office.read') ? [[kpis, 'KPIs']] : []),
    ...(can(staff, 'crm.read') ? [[crm, 'CRM']] : []),
    ...(can(staff, 'newsletter.manage') ? [[portal + '/newsletter', 'Newsletter']] : []),
    ...(can(staff, 'content.read') ? [[portal + '/content', 'Website content']] : []),
    ...(can(staff, 'staff.manage') ? [[users, 'Users']] : []),
    ...(can(staff, 'audit.read') ? [[auditLog, 'Audit log']] : []),
  ] : [];
  const navigationLinks = tabs.map(([url, label]) => `<li><a href="${url}"${url === tab ? ' aria-current="page"' : ''}>${label}</a></li>`).join('');
  const navigation = tabs.length ? `<nav class="staff-tabs" aria-label="Staff navigation">
    <ul class="container nav-list staff-desktop-nav">${navigationLinks}</ul>
    <details class="staff-menu container"><summary>Menu</summary>
      <ul class="nav-list">${navigationLinks}
        <li class="staff-menu-signout"><form method="post" action="/admin/logout">${csrf(req)}<button class="button" type="submit">Sign out</button></form></li>
      </ul>
    </details>
  </nav>` : '';
  const header = `<a class="skip-link" href="#main-content">Skip to content</a>
    <header class="site-header staff-header"><div class="container header-layout">
      <a class="brand" href="/" aria-label="SRCA main site"><img src="/assets/srca-full-color.svg" width="370" height="104" alt=""></a>
      <div class="staff-header-account">
        <p>Admin site</p>
        ${staff ? `<form class="staff-desktop-signout" method="post" action="/admin/logout">${csrf(req)}<button class="button" type="submit">Sign out</button></form>` : ''}
      </div>
    </div></header>${navigation}`;
  const footer = '<footer class="site-footer staff-footer"><div class="container"><p>Solomon Rise &amp; Care Association · Staff portal</p><p><a href="/privacy" target="_blank" rel="noopener">Privacy policy</a></p></div></footer>';
  const main = `<main id="main-content" tabindex="-1">
    <section class="hero"><div class="container staff-intro"><h1>${h(title)}</h1></div></section>
    <div class="container staff-content">${body}</div></main>`;
  const values = {
    title: h(title) + ' | SRCA Staff', description: 'SRCA staff portal',
    head: '<meta name="robots" content="noindex, nofollow"><link rel="stylesheet" href="/admin.css">' +
      '<script src="/admin-table-sort.js" defer></script>' + assets,
    header, main, footer,
  };
  return layout.replace('<body>', '<body class="staff-page">')
    .replace('<script src="/site.js" defer></script>', '')
    .replace(/{{(\w+)}}/g, (_, key) => values[key]);
}

function visitTable(rows, label = 'Visit records', showRecorder = true) {
  return `<div class="staff-table" tabindex="0" role="region" aria-label="${h(label)}">
    <table><thead><tr><th scope="col">Project or business</th><th scope="col">Date</th>
      <th scope="col">Site</th>${showRecorder ? '<th scope="col">Recorded by</th>' : ''}<th scope="col">Status</th></tr></thead>
    <tbody>${rows.map(row => `<tr><td><a href="${visitList}/${h(row.entry_id)}">${h(row.initiative)}</a></td>
      <td><time datetime="${h(row.observed_on)}">${h(date(row.observed_on))}</time></td>
      <td data-sort-value="${h(row.site)}">${h(row.site || '-')}</td>${showRecorder ? `<td>${h(row.recorder)}</td>` : ''}<td>${badge(row.status)}</td></tr>`).join('')}</tbody></table></div>`;
}

function listing(rows, status, showRecorder) {
  const options = Object.entries(visits.visitStatuses).map(([value, label]) =>
    `<option value="${value}"${value === status ? ' selected' : ''}>${label}</option>`).join('');
  const lastId = rows[49]?.entry_id;
  const more = rows.length > 50 ? `<p><a href="${visitList}?${h(new URLSearchParams({ ...(status ? { status } : {}), before: lastId }))}">Next page</a></p>` : '';
  const table = rows.length ? visitTable(rows.slice(0, 50), 'Visit records', showRecorder) : '<p>No visits match this view.</p>';
  return `<form class="staff-actions" action="${visitList}" method="get">
    <div class="staff-field"><label for="visit-status">Status</label><select id="visit-status" name="status">
      <option value="">All statuses</option>${options}</select></div><button class="button" type="submit">Filter</button>
    </form>${table}${more}`;
}

function visitForm(req, options, error) {
  const body = req.body || {};
  const selected = (key, value) => String(body[key]) === String(value) ? ' selected' : '';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Guadalcanal' }).format(new Date());
  if (!options.initiatives.length || !options.pillars.length) {
    return '<p>Add projects or businesses and pillars to the database before logging a visit.</p>';
  }
  return `<form id="staff-visit-form" class="staff-panel staff-stack staff-narrow" method="post" action="${visitList}" data-recorder-id="${h(req.staff.staff_id)}">
    ${error ? `<p class="staff-notice" role="alert">${h(error)}${body.photos ? ' Attach the photos and enter their consent details again.' : ''}</p>` : ''}
    ${csrf(req)}<input type="hidden" name="entry_id" value="${h(visits.isVisitId(body.entry_id) ? body.entry_id : randomUUID())}">
    <div class="staff-field"><label for="initiative">Project or business (required)</label>
      <select id="initiative" name="initiative_id" required><option value="">Select a project or business</option>
        ${options.initiatives.map(row => `<option value="${h(row.initiative_id)}"${selected('initiative_id', row.initiative_id)}>${h(row.name)} (${h(row.initiative_kind)})</option>`).join('')}
      </select></div>
    <div class="staff-field"><label for="observed-on">Visit date (required)</label><input id="observed-on" name="observed_on" type="date" value="${h(body.observed_on || today)}" required></div>
    <div class="staff-field"><label for="site">Site</label><select id="site" name="site_id"><option value="">Select a site</option>
      ${options.sites.map(row => `<option value="${h(row.site_id)}"${selected('site_id', row.site_id)}>${h(row.name)}</option>`).join('')}
    </select></div>
    <fieldset class="staff-field"><legend>Pillars (select at least one)</legend>
      ${options.pillars.map(row => `<label class="staff-check"><input name="pillars" type="checkbox" value="${h(row.pillar_code)}"${[body.pillars].flat().includes(row.pillar_code) ? ' checked' : ''}>${h(row.label)}</label>`).join('')}
    </fieldset>
    <fieldset class="staff-field"><legend>Visit location (required)</legend>
      <div class="staff-grid">${['latitude', 'longitude'].map(label => `<div class="staff-field"><label for="${label}">${label[0].toUpperCase() + label.slice(1)}</label>
        <input id="${label}" name="${label}" type="number" min="${label === 'latitude' ? -90 : -180}" max="${label === 'latitude' ? 90 : 180}" step="0.000001" value="${h(body[label])}" required></div>`).join('')}</div>
      <div class="staff-actions"><button class="button" type="button" id="staff-location" hidden>Use my location</button></div>
      <p aria-live="polite" id="staff-location-status">Allow location access or enter coordinates in decimal degrees.</p>
    </fieldset>
    <div class="staff-field"><label for="visit-note">Visit note</label><textarea id="visit-note" name="note" maxlength="2000" rows="4">${h(body.note)}</textarea></div>
    <div id="staff-photos" class="staff-stack" hidden>
      <div class="staff-field"><label for="visit-photos">Visit photos</label>
        <p id="visit-photos-help">Add up to three photos and record consent for every identifiable person shown. Use a parent or guardian for children.</p>
        <input id="visit-photos" type="file" accept="image/*" multiple aria-describedby="visit-photos-help">
        <div><button id="visit-photos-clear" type="button" class="button" hidden>Remove selected photos</button></div>
      </div><div id="visit-photo-details" class="staff-stack"></div>
      <p id="visit-photo-status" class="staff-notice" role="status" hidden></p>
      <input id="visit-photo-data" type="hidden" name="photos">
    </div>
    <section class="staff-panel staff-stack" aria-labelledby="visit-sync-heading">
      <h2 id="visit-sync-heading">Submission status</h2>
      <p id="visit-sync-message" class="staff-notice" role="status" aria-live="polite">Unsent entries are saved on this device until SRCA confirms receipt. Protect this device; queued photos and consent details remain here until they sync.</p>
      <ul id="visit-sync-list"></ul>
    </section>
    <p class="privacy-notice"><a href="/privacy" target="_blank" rel="noopener">Privacy policy</a> explains how SRCA uses and protects this information.</p>
    <p id="visit-submit-error" class="staff-notice" role="alert" hidden></p>
    <div class="staff-actions"><button class="button" type="submit">Save visit</button><a href="${visitList}">Cancel</a></div>
  </form><script src="/photo-upload.js" defer></script><script src="/admin-visit.js" defer></script><script src="/admin-visit-sync.js" defer></script>`;
}

function metricFacts(visit) {
  return [
    ['People served', visit.people_served], ['Employees', visit.employees], ['Hours', visit.hours],
    ['Monthly revenue (SBD)', visit.monthly_revenue], ['Reporting month', visit.reporting_month?.slice(0,7)],
  ].filter(([, value]) => value != null);
}

function overdueInquiries(rows) {
  if (!rows.length) return '<p>No inquiries are past the five-business-day response window.</p>';
  return `<div class="staff-table" tabindex="0" role="region" aria-label="Inquiries awaiting a staff response">
    <table><thead><tr><th scope="col">Contact</th><th scope="col">Type</th><th scope="col">Received</th>
      <th scope="col">Response due</th><th scope="col">Assigned to</th></tr></thead><tbody>
      ${rows.map(row => `<tr><td data-sort-value="${h(row.name)}">${h(row.name)}<br><span>${h(row.email)}</span>${row.organization_name ? `<br>${h(row.organization_name)}` : ''}</td>
        <td>${h(row.inquiry_type.replaceAll('_', ' '))}</td>
        <td><time datetime="${h(row.received_on)}">${h(date(row.received_on))}</time></td>
        <td><time datetime="${h(row.due_on)}">${h(date(row.due_on))}</time></td>
        <td>${h(row.owner_email || 'Unassigned')}</td></tr>`).join('')}
    </tbody></table></div>`;
}

function signedEvidence(record) {
  if (!record.field_signature) return '';
  const signature = record.field_signature;
  const evidence = signature.method === 'drawn'
    ? `<canvas width="240" height="85" data-field-signature="${h(JSON.stringify(signature.strokes))}" aria-label="Handwritten signature"></canvas>`
    : `<p>Signed: ${h(signature.name)}</p>`;
  return `<p>${h(record.consent_statement)}</p>${evidence}`;
}

// Show incoming offline revisions alongside the current revision so a reviewer can choose which
// one to keep.
function conflictReview(req, visit) {
  if (!canReview(req.staff) || !visit.conflicts?.length) return '';
  return `<section class="staff-panel staff-stack"><h2>Conflicting offline edits</h2>
    <p>Compare the current and incoming versions side by side. Choose which version to keep; the other stays in the record history.</p>
    ${visit.conflicts.map(item => {
      const facts = version => [
        ['Date',date(version.observed_on)], ['Recorded by',version.recorder], ['Site',version.site || '—'],
        ['Pillars',version.pillars.join(', ')], ['Coordinates',`${version.latitude}, ${version.longitude}`],
        ['Note',version.note || '—'], ...metricFacts(version),
      ];
      const factList = values => `<dl class="staff-facts">${values.map(([label,value]) => `<div><dt>${h(label)}</dt><dd>${h(value)}</dd></div>`).join('')}</dl>`;
      const photoLinks = photos => photos.length
        ? `<div class="conflict-photos"><strong>Photos</strong>${photos.map(photo => `<a href="${portal}/photos/${h(photo.id)}">${h(photo.alt || 'View photo')}</a>`).join('')}</div>`
        : '<p class="conflict-no-photos">No photos attached</p>';
      return `<article class="conflict-pair" aria-label="Compare conflicting versions">
        <div class="conflict-columns">
          <section class="conflict-version"><h3>Current version</h3>
            ${factList(facts(visit))}${photoLinks(visit.photos.map(photo => ({ id:photo.item_id,alt:photo.alt_text })))}
          </section>
          <section class="conflict-version"><h3>Incoming version</h3>
            ${factList(facts(item))}${photoLinks(item.photos)}
          </section>
        </div>
        <form class="staff-actions" method="post" action="${visitList}/${h(visit.entry_id)}/conflict">
          ${csrf(req)}<input type="hidden" name="revision" value="${h(item.revision_id)}">
          <button class="button" type="submit" name="keep" value="current">Keep current version</button>
          <button class="button" type="submit" name="keep" value="incoming">Use incoming version</button>
        </form>
      </article>`;
    }).join('')}
  </section>`;
}

function visitDetails(req, visit) {
  const facts = [
    ['Date', date(visit.observed_on)], ...(can(req.staff, 'inquiries.read') ? [['Recorded by', visit.recorder]] : []), ['Site', visit.site || '—'],
    ['Pillars', visit.pillars.join(', ')], ['Coordinates', `${visit.latitude}, ${visit.longitude}`], ['Note', visit.note || '—'],
    ...metricFacts(visit),
  ];
  const hasConflict = canReview(req.staff) && visit.conflicts?.length;
  return `<p><a href="${visitList}">Back to visits</a>
    ${can(req.staff, 'records.manage') ? ` · <a href="/admin/crm?manage=1${visit.field_archived_at ? '&amp;archived=1' : ''}#visits">Manage record</a>` : ''}</p>
    ${visit.field_archived_at ? '<p class="staff-notice">This visit is archived.</p>' : ''}
    ${hasConflict ? conflictReview(req, visit) : `<section class="staff-panel staff-stack staff-narrow">
      <div class="staff-heading"><h2>Visit details</h2>${badge(visit.status)}</div>
      <dl class="staff-facts">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${h(value)}</dd></div>`).join('')}</dl>
    </section>`}${visit.photos.length ? `<section class="staff-panel staff-stack"><h2>Visit photos</h2>
      <div class="staff-grid">${visit.photos.map(photo => `<div class="staff-stack">
        ${photo.withdrawn ? '<p>Photo withdrawn</p>' : `<img class="staff-photo" loading="lazy" src="${portal}/photos/${h(photo.item_id)}" alt="${h(photo.alt_text)}">`}
        <p>${h(photo.alt_text)}</p>${canReview(req.staff) ? `<p>${photo.identifiable_people_present ? `${h(photo.consents)} consent record(s)` : 'No identifiable people reported'}</p>` : ''}
        ${photo.consentRecords?.length ? `<details><summary>View consent records</summary>
          <ul>${photo.consentRecords.map(record => `<li>${h(record.private_name)}<br>
            Consent from ${h(record.consent_giver_name)} (${h(consentRoles[record.consent_giver_role])})<br>
            ${h(consentDateFormat.format(record.granted_at))} Solomon Islands time${signedEvidence(record)}</li>`).join('')}</ul></details>` : ''}
        ${can(req.staff, 'photos.withdraw') && !photo.withdrawn ? `<form method="post" action="${visitList}/${h(visit.entry_id)}/photos/${h(photo.item_id)}/withdraw">
          ${csrf(req)}<button class="button" type="submit">Withdraw photo</button></form>` : ''}
      </div>`).join('')}</div></section>` : ''}
    ${canReview(req.staff) ? '<script src="/field-signature-review.js" defer></script>' : ''}
    ${canReview(req.staff) && !visit.field_archived_at ? `<form class="staff-panel staff-stack staff-narrow" method="post" action="${visitList}/${h(visit.entry_id)}/review">
      <h2>Review visit</h2>${csrf(req)}
      <p>Approval publishes the visit’s public location and eligible photos. Visit notes and consent records stay private.</p>
      <input type="hidden" name="revision_id" value="${h(visit.revision_id)}">
      <input type="hidden" name="review_id" value="${h(visit.review_id)}">
      <div class="staff-actions"><div class="staff-field"><label for="decision">Review status</label>
        <select id="decision" name="decision">${Object.entries(visits.visitStatuses).map(([value, label]) =>
          `<option value="${value}"${value === visit.status ? ' selected' : ''}>${label}</option>`).join('')}</select></div>
        <button class="button" type="submit">Save status</button></div>
    </form>` : ''}`;
}

function invitationForm(req, error) {
  const { email = '', role = '' } = req.body || {};
  const status = req.query.sent === 'yes' ? 'SES accepted the invitation. The recipient should check their email.'
    : req.query.sent === 'already' ? 'An invitation was already sent for this email and role.' : '';
  return `<section class="staff-panel staff-stack staff-narrow">
    <p><a href="${users}">Back to Users</a></p>
    ${status && !error ? `<p class="staff-notice" role="status">${status}</p>` : ''}
    ${error ? `<p class="staff-notice" role="alert">${h(error)}</p>` : ''}
    ${invitations.isEnabled() ? `<form class="staff-stack" method="post" action="${invite}">
      ${csrf(req)}
      <div class="staff-field"><label for="invite-email">Email address</label>
        <input id="invite-email" type="email" name="email" maxlength="128" value="${h(email)}" required></div>
      <div class="staff-field"><label for="invite-role">Role</label>
        <select id="invite-role" name="role" aria-describedby="invite-role-help" required>
          <option value="">Choose a role</option>
          ${Object.entries(invitations.roles).map(([key, label]) =>
            `<option value="${key}"${role === key ? ' selected' : ''}>${label}</option>`).join('')}
        </select>
        <p id="invite-role-help">Admins manage both apps. Editors edit the admin site. Field Staff use the field app for their own visits. Viewers have read-only admin access.</p>
      </div>
      <p class="privacy-notice"><a href="/privacy" target="_blank" rel="noopener">Privacy policy</a> explains how SRCA uses and protects this information.</p>
      <div><button class="button" type="submit">Send invitation</button></div>
    </form>` : '<p>Staff invitations are disabled in this environment.</p>'}
  </section>`;
}

function usersPage(req, accounts) {
  const messages = {
    role: 'Role updated.',
    delete: 'User access removed.',
    recover: 'SES accepted the password recovery email.',
    'disable-pending': 'SRCA access was removed. Cognito could not be disabled. Use Retry Cognito removal to try again.',
  };
  const notice = Object.hasOwn(messages, req.query.updated) ? messages[req.query.updated] : null;
  const formatDate = new Intl.DateTimeFormat('en-SB', { dateStyle: 'medium', timeZone: 'Pacific/Guadalcanal' });
  const controls = account => {
    const self = account.staff_id === req.staffId;
    const endpoint = `${users}/${h(account.staff_id)}`;
    const actions = [];
    const dialogs = [];
    const addAction = (action, label, submitLabel, fields, warning = '') => {
      const id = `user-${h(account.staff_id)}-${action}`;
      actions.push(`<button type="button" class="button staff-user-secondary" data-user-action="${id}"
        aria-haspopup="dialog" aria-label="${label} for ${h(account.email_display)}">${label}</button>`);
      dialogs.push(`<dialog class="staff-user-dialog" id="${id}" aria-labelledby="${id}-title" aria-describedby="${id}-description">
        <form method="post" action="${endpoint}" class="staff-stack">
          <h2 id="${id}-title">${label}</h2>
          <p id="${id}-description">${h(account.email_display)}</p>
          ${csrf(req)}<input type="hidden" name="action" value="${action}">
          ${warning ? `<p class="staff-notice staff-user-warning">${warning}</p>` : ''}
          ${fields}
          <div class="staff-actions">
            <button type="button" class="button staff-user-secondary" data-user-cancel${warning ? ' autofocus' : ''}>Cancel</button>
            <button type="submit" class="button${action === 'delete' ? ' staff-user-danger' : ''}">${submitLabel}</button>
          </div>
        </form>
      </dialog>`);
    };
    const confirm = label => `<label class="staff-check"><input type="checkbox" name="confirm" value="1" required> ${label}</label>`;
    if (!self && account.active) {
      addAction('role', 'Change role', 'Save role', `<label class="staff-field">New role
        <select name="role" required autofocus>${Object.entries(invitations.roles).map(([key, label]) =>
          `<option value="${key}"${key === account.role ? ' selected' : ''}>${label}</option>`).join('')}</select></label>`);
    }
    if (account.active) {
      addAction('recover', 'Password recovery', 'Send recovery email',
        confirm('I want to reset this user’s password.'),
        'This signs the user out and replaces their current password. They’ll receive a temporary password by email and must change it at their next sign-in.');
    }
    if (!self) {
      const label = account.active ? 'Delete user' : 'Retry Cognito removal';
      addAction('delete', label, label, confirm('I want to remove this user’s access.'),
        'This removes the user’s access to SRCA and disables their sign-in. Their visits and audit history stay on record.');
    }
    return `<div class="staff-user-actions">${actions.join('')}</div>${dialogs.join('')}`;
  };
  return `<div class="staff-actions"><a class="button" href="${invite}">Invite user</a></div>
    <noscript><p>Enable JavaScript to manage existing user accounts.</p></noscript>
    ${notice ? `<p class="staff-notice" role="status">${h(notice)}</p>` : ''}
    <div class="staff-table" tabindex="0" role="region" aria-label="Staff users"><table>
      <thead><tr><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Created</th>
        <th scope="col">Access</th><th scope="col" data-no-sort>Actions</th></tr></thead>
      <tbody>${accounts.map(account => `<tr>
        <td>${h(account.email_display)}${account.staff_id === req.staffId ? ' (you)' : ''}</td>
        <td>${h(invitations.roles[account.role])}</td>
        <td>${account.created_at ? `<time datetime="${h(new Date(account.created_at).toISOString())}">${h(formatDate.format(new Date(account.created_at)))}</time>` : 'Unknown'}</td>
        <td>${account.active ? 'Active' : 'Removed'}</td><td>${controls(account)}</td>
      </tr>`).join('')}</tbody></table></div>`;
}

function registerAdminRoutes(app, layout) {
  app.use(portal, (_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' });
    next();
  });
  registerStaffAuth(app);
  const send = (req, res, title, body, tab) => res.send(staffPage(layout, req, title, body, tab));
  const requireCreator = requirePermission('visits.create');
  const officeOnly = requirePermission('office.read');
  const checkId = value => {
    if (!visits.isVisitId(value)) throw httpError(404, 'Record not found.');
    return value.toLowerCase();
  };
  const createLink = req => canCreate(req.staff) ? `<a class="button" href="${newVisit}">Log a visit</a>` : '';
  const photoResponse = async (res, id, staff) => {
    const buffer = await visits.readPhoto(checkId(id), staff);
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).type('image/jpeg').send(buffer);
  };
  app.get(portal + '/login', (req, res) => send(req, res, 'Staff sign in', `
    <section class="staff-panel staff-stack staff-narrow">
      <p>Sign in with your staff email, password, and the code sent to your inbox.</p>
      <p>New staff can use the temporary password from their invitation to set up their account.</p>
      <div><a class="button" href="/admin/auth/start">Continue to staff sign in</a></div>
    </section>`));
  app.get(portal, staffAccess, async (req, res) => {
    const pending = (await visits.listVisits(ownOnly(req.staff), 'pending', null)).slice(0, 5);
    const showInquiries = can(req.staff, 'inquiries.read');
    let overdue = '';
    if (showInquiries) {
      try {
        const rows = await inquiries.listOverdue(req.staff.role === 'admin' ? null : req.staff.staff_id);
        overdue = overdueInquiries(rows);
      } catch (error) {
        logServerError(error, 'Staff dashboard inquiry summary failed:');
        overdue = '<p>The overdue inquiry summary is temporarily unavailable.</p>';
      }
    }
    send(req, res, 'Staff portal', `<div class="staff-heading"><h2>${ownOnly(req.staff) ? 'My pending visits' : 'Pending visits'}</h2>${createLink(req)}</div>
      <p><a class="button" href="${visitList}?status=pending">View all ${ownOnly(req.staff) ? 'my ' : ''}pending visits</a></p>
      ${pending.length ? visitTable(pending, 'Pending visits', can(req.staff, 'inquiries.read')) : '<p>No visits are awaiting review.</p>'}
      ${showInquiries ? `<section class="staff-stack"><div class="staff-heading"><h2>Inquiries needing a response</h2>${can(req.staff, 'crm.manage') ? `<a href="${crm}?status=overdue">View overdue inquiries in CRM</a>` : ''}</div>
        <p>Flagged when five full business days have passed without a staff reply.</p>${overdue}</section>` : ''}`, portal);
  });
  app.get(portal + '/inquiries', (_req, res) => res.redirect(portal));
  const manageUsers = requirePermission('staff.manage');
  app.get(users, staffAccess, manageUsers, async (req, res) =>
    res.send(staffPage(layout, req, 'Users', usersPage(req, await listUsers()), users,
      '<script src="/staff-users.js" defer></script>')));
  app.get(legacyInvite, staffAccess, manageUsers, (_req, res) => res.redirect(invite));
  app.get(invite, staffAccess, manageUsers, (req, res) =>
    send(req, res, 'Invite user', invitationForm(req), users));
  app.get(auditLog, staffAccess, requirePermission('audit.read'), async (req, res) => {
    const staffId = req.query.staff === undefined || req.query.staff === '' ? null : req.query.staff;
    if (staffId !== null && (typeof staffId !== 'string' || !/^[1-9]\d{0,18}$/.test(staffId)
        || BigInt(staffId) > 9223372036854775807n)) throw httpError(400, 'Choose a valid staff member.');
    const from = auditDate(req.query.from, 'start');
    const to = auditDate(req.query.to, 'end');
    if (from && to && from > to) throw httpError(400, 'The start date must be on or before the end date.');
    const timezone = auditTimezone(req.query.timezone);
    const beforeTime = req.query.beforeTime;
    const beforeId = req.query.before;
    let cursorTime = null;
    if (beforeTime !== undefined || beforeId !== undefined) {
      if (typeof beforeTime !== 'string' || typeof beforeId !== 'string'
          || !/^[1-9]\d{0,18}$/.test(beforeId) || BigInt(beforeId) > 9223372036854775807n
          || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(beforeTime)
          || !Number.isFinite(Date.parse(beforeTime))) throw httpError(400, 'The audit page cursor is invalid.');
      cursorTime = new Date(beforeTime);
    }

    const values = [];
    const clauses = [];
    const bind = value => { values.push(value); return '$' + values.length; };
    if (staffId) clauses.push(`e.actor_id = ${bind(staffId)}::bigint`);
    if (from) clauses.push(`e.occurred_at >= (${bind(from)}::date::timestamp AT TIME ZONE ${bind(timezone)})`);
    if (to) clauses.push(`e.occurred_at < ((${bind(to)}::date + 1)::timestamp AT TIME ZONE ${bind(timezone)})`);
    if (cursorTime) clauses.push(`(e.occurred_at, e.event_id) < (${bind(cursorTime)}::timestamptz, ${bind(beforeId)}::bigint)`);
    const { rows: allEvents } = await getPool().query(`
      SELECT e.event_id, e.occurred_at, e.action, e.resource_type, e.resource_key,
        e.change_detail, s.email_display AS actor
      FROM public.audit_event e JOIN public.staff_user s ON s.staff_id = e.actor_id
      ${clauses.length ? 'WHERE ' + clauses.join(' AND ') : ''}
      ORDER BY e.occurred_at DESC, e.event_id DESC LIMIT 201
    `, values);
    const more = allEvents.length > 200;
    const events = allEvents.slice(0, 200);
    const staffResult = await getPool().query(`
      SELECT s.staff_id, s.email_display
      FROM public.staff_user s
      WHERE EXISTS (SELECT FROM public.audit_event e WHERE e.actor_id = s.staff_id)
      ORDER BY s.email_display, s.staff_id
    `);
    const timezoneOptions = [...auditZones];
    if (!timezoneOptions.some(([zone]) => zone === timezone)) timezoneOptions.unshift([timezone, timezone]);
    const staffOptions = staffResult.rows.map(person => `<option value="${h(person.staff_id)}"${String(person.staff_id) === staffId ? ' selected' : ''}>${h(person.email_display)}</option>`).join('');
    const timeFormat = new Intl.DateTimeFormat('en', {
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      timeZoneName: 'short', timeZone: timezone,
    });
    const rowsHtml = events.map(event => `<tr>
      <td><time datetime="${h(event.occurred_at.toISOString())}" data-audit-time>${h(timeFormat.format(event.occurred_at))}</time></td>
      <td>${h(event.actor)}</td><td>${h(event.action)}</td>
      <td>${h(event.resource_type)} · ${h(event.resource_key)}</td>
      <td>${event.change_detail ? `<code>${h(JSON.stringify(event.change_detail))}</code>` : '—'}</td>
    </tr>`).join('');
    const query = new URLSearchParams();
    if (staffId) query.set('staff', staffId);
    if (from) query.set('from', from);
    if (to) query.set('to', to);
    query.set('timezone', timezone);
    if (more && events.length) {
      const last = events.at(-1);
      query.set('beforeTime', last.occurred_at.toISOString());
      query.set('before', String(last.event_id));
    }
    const timezoneMarkup = timezoneOptions.map(([zone, label]) =>
      `<option value="${h(zone)}"${zone === timezone ? ' selected' : ''}>${h(label)}</option>`).join('');
    const table = events.length ? `<div class="staff-table" tabindex="0" role="region" aria-label="Audit events"><table>
      <thead><tr><th scope="col">Time</th><th scope="col">Staff member</th>
      <th scope="col">Action</th><th scope="col">Record</th><th scope="col">Change details</th></tr></thead>
      <tbody>${rowsHtml}</tbody></table></div>` : '<p>No audit events match those filters.</p>';
    const moreLink = more && events.length ? `<p><a class="button" href="${auditLog}?${h(query.toString())}">Show more records</a></p>` : '';
    const body = `<p>Filter staff actions by person or date. Audit entries avoid copying inquiry messages, note text, or photo data.</p>
      <form class="staff-actions" action="${auditLog}" method="get">
        <div class="staff-field"><label for="audit-staff">Staff member</label><select id="audit-staff" name="staff">
          <option value="">All staff</option>${staffOptions}</select></div>
        <div class="staff-field"><label for="audit-from">From</label><input id="audit-from" name="from" type="date" value="${h(from || '')}"></div>
        <div class="staff-field"><label for="audit-to">To</label><input id="audit-to" name="to" type="date" value="${h(to || '')}"></div>
        <div class="staff-field"><label for="audit-timezone">Display time in</label>
          <select id="audit-timezone" name="timezone" data-audit-timezone data-device-default="${req.query.timezone === undefined ? 'true' : 'false'}">${timezoneMarkup}</select></div>
        <button class="button" type="submit">Apply filters</button><a href="${auditLog}">Clear filters</a>
      </form>
      <p id="audit-timezone-note" aria-live="polite"></p>${table}${moreLink}`;
    res.send(staffPage(layout, req, 'Audit log', body, auditLog, '<script src="/admin-audit-log.js" defer></script>'));
  });
  app.post([invite, legacyInvite], staffAccess, manageUsers, checkCsrf, async (req, res) => {
    try {
      const result = await invitations.inviteStaff(req.body, req.staff.staff_id);
      res.redirect(303, invite + '?sent=' + (result === 'sent' ? 'yes' : 'already'));
    } catch (error) {
      const { status, message } = responseError(error);
      if (status === 500) throw error;
      send(req, res.status(status), 'Invite user', invitationForm(req, message), users);
    }
  });
  app.post(users + '/:id', staffAccess, manageUsers, checkCsrf, async (req, res) => {
    const updated = await makeAccountChange(req.params.id, req.body, req.staffId);
    res.redirect(303, users + '?updated=' + updated);
  });
  app.get(visitList, staffAccess, async (req, res) => {
    const status = typeof req.query.status === 'string' && Object.hasOwn(visits.visitStatuses, req.query.status) ? req.query.status : null;
    const before = req.query.before ? checkId(req.query.before) : null;
    const rows = await visits.listVisits(ownOnly(req.staff), status, before);
    send(req, res, ownOnly(req.staff) ? 'My visits' : 'Visits', `<div class="staff-heading"><h2>Visit records</h2>${createLink(req)}</div>${listing(rows, status, can(req.staff, 'inquiries.read'))}`, visitList);
  });
  app.get(newVisit, staffAccess, requireCreator, async (req, res) => {
    send(req, res, 'Log a visit', visitForm(req, await visits.visitOptions()), visitList);
  });
  app.post(visitList, staffAccess, requireCreator, urlencoded({ extended: false, limit: '2mb' }), checkCsrf, async (req, res) => {
    try {
      const id = await visits.saveVisit(req.body, req.staff.staff_id);
      res.redirect(303, visitList + '/' + id);
    } catch (error) {
      if (error.status !== 400 && error.status !== 404) throw error;
      res.status(400);
      send(req, res, 'Log a visit', visitForm(req, await visits.visitOptions(), error.message), visitList);
    }
  });
  // The admin visit form uses these endpoints to submit its local queue under the current staff
  // session.
  app.get(portal + '/api/visits/session', staffAccess, requireCreator, (req, res) => {
    res.set('Cache-Control', 'no-store').json({
      csrf: req.session.csrf,
      recorderId: String(req.staff.staff_id),
    });
  });
  app.post(portal + '/api/visits/sync', staffAccess, requireCreator, json({ limit: '2mb' }), checkCsrf, async (req, res) => {
    try {
      const id = await visits.saveVisit(req.body || {}, req.staff.staff_id);
      res.set('Cache-Control', 'no-store').json({ entry_id: id, received: true });
    } catch (error) {
      const { status, message } = responseError(error);
      if (status >= 500) throw error;
      res.status(status).json({ error: message });
    }
  });
  app.get(visitList + '/:id', staffAccess, async (req, res) => {
    const visit = await visits.getVisit(checkId(req.params.id), ownOnly(req.staff), canReview(req.staff));
    send(req, res, visit.initiative, visitDetails(req, visit), visitList);
  });
  app.post(visitList + '/:id/conflict', staffAccess, requirePermission('visits.review'), checkCsrf, async (req, res) => {
    const id = checkId(req.params.id);
    await visits.resolveConflict(id, req.body.revision, req.body.keep, req.staff.staff_id);
    res.redirect(303, visitList + '/' + id);
  });
  app.post(visitList + '/:id/review', staffAccess, requirePermission('visits.review'), checkCsrf, async (req, res) => {
    const id = checkId(req.params.id);
    try {
      await visits.reviewVisit(id, req.body, req.staff.staff_id);
      res.redirect(303, visitList + '/' + id);
    } catch (error) {
      if (error.status !== 409) throw error;
      const visit = await visits.getVisit(id, null, true);
      res.status(409);
      send(req, res, visit.initiative, `<p class="staff-notice" role="alert">${h(error.message)}</p>${visitDetails(req, visit)}`, visitList);
    }
  });
  app.get(portal + '/photos/:id', staffAccess, (req, res) => photoResponse(res, req.params.id, { recorderId: ownOnly(req.staff) }));
  app.get('/media/visit-photos/:id', (req, res) => photoResponse(res, req.params.id));
  app.post(visitList + '/:id/photos/:photo/withdraw', staffAccess, requirePermission('photos.withdraw'), checkCsrf, async (req, res) => {
    const id = checkId(req.params.id);
    await visits.withdrawPhoto(id, checkId(req.params.photo), req.staff.staff_id);
    res.redirect(303, visitList + '/' + id);
  });
  app.get(kpis, staffAccess, officeOnly, async (req, res) => {
    const totals = await visits.visitTotals();
    res.send(staffPage(layout, req, 'KPIs', renderKpis(totals), kpis,
      '<script src="/admin-kpis.js" defer></script>'));
  });
  registerStaffRecords(app, (req, res, title, body) => send(req, res, title, body, '/admin/records'));
  registerCrmRoutes(app, crm, (req, res, body, assets) => res.send(staffPage(layout, req, 'CRM', body, crm, assets)));
}

module.exports = { registerAdminRoutes, staffPage };
