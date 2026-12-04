const { json } = require('express');
const { getPool } = require('./db');
const { recordAudit } = require('./audit-log');
const { validVisitJpeg } = require('./admin-visit-data');
const { photoName } = require('./visit-photo-data');
const { uuid } = require('./crm/rules');
const { checkCsrf, staffAccess } = require('./project-auth');
const { can, requirePermission } = require('./staff-permissions');
const { responseError } = require('./request-errors');
const { escapeHtml: h, httpError, input, transaction } = require('./site-data');
const cms = require('./cms-data');

const root = '/admin/content/uploads';
const categories = { 'annual-reports': 'Annual reports', governance: 'Governance documents' };
const assetScripts = '<script src="/photo-upload.js" defer></script><script src="/cms-uploads.js" defer></script>';
const token = req => `<input type="hidden" name="csrf" value="${h(req.session.csrf)}">`;

function decode(value, maxBytes) {
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw httpError(400, 'Choose a file within the upload size limit.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.length > maxBytes) throw httpError(400, 'Choose a file within the upload size limit.');
  return bytes;
}

function pdfBytes(value) {
  const bytes = decode(value, 10 * 1024 * 1024);
  if (!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r|\n)/.test(bytes.subarray(0, 12).toString('latin1')) ||
      !/%%EOF\s*$/.test(bytes.subarray(-2048).toString('latin1'))) {
    throw httpError(400, 'Choose a valid PDF file.');
  }
  return bytes;
}

// Replace or withdraw a stored photo through staff controls so public views can respect the
// current media state.
async function changePhoto(id, body, actor, withdraw) {
  const name = withdraw ? null : photoName(input(body.title, 'photo name', 120));
  const alt = withdraw ? null : input(body.alt, 'photo description', 250);
  const bytes = withdraw ? null : decode(body.file, 250000);
  if (!withdraw && (body.approved !== '1' || !validVisitJpeg(bytes))) {
    throw httpError(400, 'Choose a valid photo and confirm that it may be used on the website.');
  }
  await transaction(async client => {
    const result = withdraw
      ? await client.query(`UPDATE business_photo_upload SET withdrawn_at=now(), media_revision=media_revision+1
          WHERE upload_id=$1 AND media_revision::text=$2 AND withdrawn_at IS NULL`, [id, body.revision])
      : await client.query(`UPDATE business_photo_upload SET photo_name=$3, alt_text=$4, jpeg=$5, media_revision=media_revision+1
          WHERE upload_id=$1 AND media_revision::text=$2 AND withdrawn_at IS NULL`, [id, body.revision, name, alt, bytes]);
    if (!result.rowCount) throw httpError(409, 'This upload changed. Reload and try again.');
    await recordAudit(client, actor, withdraw ? 'crm_photo_withdrawn' : 'crm_photo_replaced', 'business_photo_upload', id);
  });
}

async function renderCrmDocuments(req) {
  const sections = await Promise.all(Object.keys(categories).map(key => cms.readSection('accountability', key)));
  return sections.map(model => {
    const key = model.section.key;
    const title = categories[key];
    const edit = can(req.staff, 'content.edit');
    const documents = model.assets.filter(item => item.item_type === 'document');
    return `<section class="staff-panel staff-stack crm-document-section" aria-labelledby="crm-documents-${key}">
      <h2 id="crm-documents-${key}">${title}</h2>
      <div class="crm-document-steps">
        <section class="crm-document-step" aria-labelledby="crm-document-upload-${key}">
          <p class="crm-document-step-label">Step 1</p>
          <h3 id="crm-document-upload-${key}">${edit ? 'Add or replace a PDF' : 'Available documents'}</h3>
          ${edit ? `<p>Save the PDF as a draft first. It will not appear on the public website until you review and publish it in Step 2.</p>
            <form class="staff-stack" data-upload="pdf" method="post" action="/admin/crm/documents/${key}">
              ${token(req)}<input type="hidden" name="latest" value="${h(model.latestId)}">
              <label class="staff-field">Upload action <select name="replace"><option value="">Add a new document</option>
                ${documents.map(item => `<option value="${h(item.item_id)}" data-title="${h(item.alt_text || '')}">Replace: ${h(item.alt_text || item.storage_key)}</option>`).join('')}</select></label>
              <label class="staff-field">Title shown on the website <input name="title" maxlength="180" placeholder="Enter the public document title" required></label>
              <label class="staff-field">Choose PDF (maximum 10 MB) <input name="file" type="file" accept=".pdf,application/pdf" required></label>
              <p data-upload-error role="alert" hidden></p><div><button class="button">Save PDF as draft</button></div>
            </form>` : `<ul>${documents.filter(item => item.storage_key?.startsWith('accountability-pdf/')).map(item =>
              `<li><a href="/admin/content/uploads/pdf/${h(item.item_id)}">${h(item.alt_text)}</a></li>`).join('')}</ul>`}
        </section>
        <section class="crm-document-step" aria-labelledby="crm-document-publish-${key}">
          <p class="crm-document-step-label">Step 2</p>
          <h3 id="crm-document-publish-${key}">${edit ? 'Review and publish' : 'View website section'}</h3>
          <p>${edit
            ? `Open the ${h(title.toLowerCase())} section to preview your draft and publish it to the public Accountability page.`
            : `Open the ${h(title.toLowerCase())} section to review its published content.`}</p>
          <a class="button" href="/admin/content/accountability/${key}">${edit ? `Review and publish ${h(title.toLowerCase())}` : 'Open section'}</a>
        </section>
      </div>
    </section>`;
  }).join('');
}

function registerCmsUploads(app, send) {
  const access = [staffAccess, requirePermission('content.edit')];
  const readUploads = [staffAccess, requirePermission('content.read')];
  const preview = root + '/pdf';
  const jsonWrite = handler => async (req, res) => {
    try {
      res.json({ location: await handler(req) });
    } catch (error) {
      const { status, message } = responseError(error);
      if (status >= 500) throw error;
      res.status(status).json({ error: message });
    }
  };
  app.get(root, ...readUploads, async (req, res) => {
    const search = input(req.query.q, 'photo name', 120, false) || '';
    const offset = req.query.offset ? Number(req.query.offset) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) throw httpError(400, 'Invalid page.');
    const photos = await getPool().query(`SELECT upload_id, photo_name, withdrawn_at FROM business_photo_upload
      WHERE strpos(lower(photo_name), lower($1))>0 ORDER BY photo_name, upload_id LIMIT 51 OFFSET $2`, [search, offset]);
    const page = next => `${root}?${h(new URLSearchParams({ q: search, offset: next }))}#crm-uploads`;
    send(req, res, 'Manage CRM photo uploads', `<p><a href="/admin/content">Back to Website content</a></p>
      <section class="staff-panel staff-stack" id="crm-uploads"><h2>CRM photo uploads</h2>
      <form class="staff-actions" method="get" action="${root}#crm-uploads">
        <label class="staff-field">Photo name <input name="q" value="${h(search)}" maxlength="120"></label><button class="button">Search</button></form>
      ${photos.rows.length ? `<ul>${photos.rows.slice(0, 50).map(photo => `<li><a href="${root}/photos/${h(photo.upload_id)}">
        ${h(photo.photo_name)}</a>${photo.withdrawn_at ? ' · Withdrawn' : ''}</li>`).join('')}</ul>` : '<p>No matching uploads.</p>'}
      <p>${offset ? `<a href="${page(Math.max(0, offset - 50))}">Previous page</a>` : ''}
      ${photos.rows.length > 50 ? `<a href="${page(offset + 50)}">Next page</a>` : ''}</p></section>`);
  });

  app.get(root + '/photos/:id', ...readUploads, async (req, res) => {
    const id = uuid(req.params.id);
    const { rows: [item] } = await getPool().query(`SELECT photo_name, alt_text, withdrawn_at, media_revision
      FROM business_photo_upload WHERE upload_id=$1`, [id]);
    if (!item) throw httpError(404, 'Photo not found.');
    if (!can(req.staff, 'content.edit')) {
      return send(req, res, item.photo_name, `<p><a href="${root}#crm-uploads">Back to CRM photo uploads</a></p>
        ${item.withdrawn_at ? '<p>This photo has been withdrawn.</p>' :
          `<img class="staff-photo" src="${root}/photos/${id}/image" alt="${h(item.alt_text)}">
          <p>${h(item.alt_text)}</p>`}`);
    }
    const fields = token(req) + `<input type="hidden" name="revision" value="${h(item.media_revision)}">`;
    send(req, res, item.photo_name, `<p><a href="${root}#crm-uploads">Back to CRM photo uploads</a></p>
      ${req.query.saved === '1' ? '<p class="staff-notice" role="status">Changes saved.</p>' : ''}
      ${item.withdrawn_at ? '<p>This photo has been withdrawn.</p>' : `
      <section class="staff-panel staff-stack"><h2>Replace photo</h2>
        <img class="staff-photo" src="${root}/photos/${id}/image" alt="${h(item.alt_text)}">
        <p>Replacement updates this upload everywhere it is attached.</p>
        <form class="staff-stack" data-upload="photo" method="post" action="${root}/photos/${id}/replace">
          ${fields}<label class="staff-field">Photo name <input name="title" maxlength="120" required value="${h(item.photo_name)}"></label>
          <label class="staff-field">Photo description <input name="alt" maxlength="250" required value="${h(item.alt_text)}"></label>
          <label class="staff-field">Replacement image <input type="file" name="file" accept="image/*" required></label>
          <label><input type="checkbox" name="approved" value="1" required> I have permission to publish this photo and the consent of any identifiable people.</label>
          <p data-upload-error role="alert" hidden></p><div><button class="button">Replace photo</button></div>
        </form></section>
        ${can(req.staff, 'photos.withdraw') ? `<section class="staff-panel staff-stack"><h2>Withdraw photo</h2>
          <p>Withdrawal removes this upload everywhere it is attached.</p>
          <form method="post" action="${root}/photos/${id}/withdraw">${fields}
            <label><input type="checkbox" name="confirm" value="1" required> Confirm withdrawal</label>
            <button class="button">Withdraw photo</button></form></section>` : ''}`}`);
  });
  app.get(root + '/photos/:id/image', ...readUploads, async (req, res) => {
    const { rows: [row] } = await getPool().query('SELECT jpeg FROM business_photo_upload WHERE upload_id=$1 AND withdrawn_at IS NULL',
      [uuid(req.params.id)]);
    if (!row) throw httpError(404, 'Photo not found.');
    res.set('X-Content-Type-Options', 'nosniff').type('image/jpeg').send(row.jpeg);
  });
  app.post(root + '/photos/:id/replace', ...access, json({ limit: '370kb' }), checkCsrf, jsonWrite(async req => {
    const id = uuid(req.params.id);
    await changePhoto(id, req.body, req.staffId, false);
    return `${root}/photos/${id}?saved=1`;
  }));
  app.post(root + '/photos/:id/withdraw', staffAccess, requirePermission('photos.withdraw'), checkCsrf, async (req, res) => {
    if (req.body.confirm !== '1') throw httpError(400, 'Confirm withdrawal before continuing.');
    const id = uuid(req.params.id);
    await changePhoto(id, req.body, req.staffId, true);
    res.redirect(303, `${root}/photos/${id}?saved=1`);
  });
  app.get(preview + '/:id', staffAccess, requirePermission('content.read'), (req, res) => sendPdf(req, res, false));
  app.get('/media/accountability/:id', (req, res) => sendPdf(req, res, true));
  app.post(['/admin/crm/documents/:key', preview + '/:key'], ...access, json({ limit: '14mb' }), checkCsrf, jsonWrite(async req => {
    const { key } = req.params;
    const result = await cms.saveAccountabilityPdf(key, req.body, pdfBytes(req.body.file), req.staffId);
    return `/admin/content/accountability/${key}?saved=1&version=${result.version}`;
  }));
}

// Use the public publication check for public URLs. Staff preview can retrieve an unpublished
// PDF.
async function sendPdf(req, res, published) {
  const id = uuid(req.params.id);
  const { rows: [row] } = await getPool().query(`SELECT pdf FROM accountability_pdf d WHERE item_id=$1
    ${published ? `AND EXISTS (SELECT FROM public_section_asset a JOIN public_section_version v USING (version_id)
      WHERE a.item_id=d.item_id AND v.slug='accountability' AND v.section_key IN ('annual-reports','governance'))` : ''}`, [id]);
  if (!row) throw httpError(404, 'Document not found.');
  res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'" })
    .attachment('srca-document.pdf').type('application/pdf').send(row.pdf);
}

module.exports = { registerCmsUploads, assetScripts, renderCrmDocuments };
