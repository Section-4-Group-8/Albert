const { Router, json } = require('express');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { getPool } = require('../db');
const { checkCsrf, staffAccess } = require('../project-auth');
const { can, requirePermission } = require('../staff-permissions');
const { logServerError, responseError } = require('../request-errors');
const visits = require('../admin-visit-data');
const { projectsForCrm } = require('../university-data');
const inquiries = require('./inquiries');
const businesses = require('./businesses');
const rules = require('./rules');
const { listManagedRecords, manageRecords } = require('../staff-records');
const { renderCrmDocuments } = require('../cms-uploads');

const body = readFileSync(path.join(__dirname, '../views/crm.html'), 'utf8');
const assets = `
  <link rel="stylesheet" href="/inquiry-fields.css">
  <link rel="stylesheet" href="/crm.css">
  <script src="/inquiry-fields.js" defer></script>
  <script src="/photo-upload.js" defer></script>
  <script src="/crm-businesses.js" defer></script>
  <script src="/cms-uploads.js" defer></script>
  <script src="/crm.js" defer></script>`;
const pageSize = 25;
const readCrm = requirePermission('crm.read');
const editCrm = requirePermission('crm.manage');
const deleteCrm = requirePermission('crm.delete');
const privateDetails = req => can(req.staff, 'inquiries.read');

// Strip fields that require private-data access before returning CRM results to a restricted
// role.
function redactInquiry(item) {
  const { inquiry_id, inquiry_type, submitted_at, status, needs_response, pillars, supports, opportunity_title, university_project } = item;
  return { inquiry_id, name: 'Inquiry #' + inquiry_id, inquiry_type, submitted_at, status, needs_response, pillars,
    supports, opportunity_title, university_project };
}

function redactVisit(row) {
  const { recorder, consents, consent_count, consent_review_complete, ...visible } = row;
  return visible;
}
const management = requirePermission('records.manage');
const regularJson = json({ limit: '28kb' });
const profileJson = json({ limit: '1050kb' });

function pageOffset(page) {
  const value = page === undefined ? 1 : Number(page);
  if (!Number.isInteger(value) || value < 1 || value > 100000) rules.fail(400, 'Invalid page.');
  return (value - 1) * pageSize;
}

function sendPage(res, rows) {
  res.json({ items: rows.slice(0, pageSize), more: rows.length > pageSize });
}

function checkApiCsrf(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  req.body = { ...req.body, csrf: req.get('X-CSRF-Token') };
  return checkCsrf(req, res, next);
}

// Mount the staff CRM workspace and its API, which checks permissions for each operation.
function registerCrmRoutes(app, route, send) {
  app.get(route, staffAccess, readCrm, (req, res) => send(req, res, body, assets));
  const api = Router();
  api.use(staffAccess, readCrm);
  api.get('/me', (req, res) => res.json({
    email: req.session.identity.email, csrf: req.session.csrf, role: req.staff.role,
    canEdit: can(req.staff, 'crm.manage'), canDelete: can(req.staff, 'crm.delete'), canExport: can(req.staff, 'crm.export'),
    canCreateVisits: can(req.staff, 'visits.create'),
  }));
  api.get('/documents', requirePermission('content.read'), async (req, res) => {
    res.json({ html: await renderCrmDocuments(req) });
  });
  api.get('/records/:type', requirePermission('records.read'), async (req, res) => {
    sendPage(res, await listManagedRecords(req.params.type, req.query, pageSize + 1, pageOffset(req.query.page), privateDetails(req)));
  });
  api.post('/records/:type', management, regularJson, checkApiCsrf, async (req, res) => {
    await manageRecords(req.params.type, req.body, req.staff);
    res.sendStatus(204);
  });
  api.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    return editCrm(req, res, next);
  }, (req, res, next) => {
    const writesProfile = /^(POST|PATCH)$/.test(req.method) && /^\/(?:businesses|projects)(?:\/\d+)?\/?$/i.test(req.path);
    return (writesProfile ? profileJson : regularJson)(req, res, next);
  }, checkApiCsrf);
  api.get('/options', async (req, res) => {
    const pool = getPool();
    const [staff, ranges] = await Promise.all([
      privateDetails(req) ? pool.query(`SELECT staff_id, email_display AS email, role, active
        FROM public.staff_user
        WHERE role IN ('admin', 'editor', 'field_staff')
           OR EXISTS (SELECT FROM public.field_entry WHERE recorder_id=staff_id)
           OR EXISTS (SELECT FROM public.crm_record WHERE owner_id=staff_id)
        ORDER BY email_display, staff_id`) : { rows: [] },
      pool.query(`SELECT range_code AS code, label FROM public.giving_range WHERE active ORDER BY display_order`),
    ]);
    res.json({ staff: staff.rows, ranges: ranges.rows });
  });
  api.get('/inquiries', async (req, res) => {
    if (!privateDetails(req) && req.query.owner) rules.fail(403, 'Inquiry owner details are restricted.');
    const items = await inquiries.list(getPool(), req.query, pageSize + 1, pageOffset(req.query.page));
    sendPage(res, privateDetails(req) ? items : items.map(redactInquiry));
  });
  api.get('/university-projects', async (req, res) => {
    const status = req.query.status
      ? rules.choice(req.query.status, ['submitted', 'approved', 'rejected', 'withdrawn'], 'status')
      : null;
    sendPage(res, await projectsForCrm(status, pageSize + 1, pageOffset(req.query.page)));
  });
  api.get('/inquiries/export', requirePermission('crm.export'), async (req, res) => {
    const items = await inquiries.list(getPool(), req.query);
    await getPool().query(`INSERT INTO public.audit_event
      (actor_id, action, resource_type, resource_key, change_detail)
      VALUES ($1, 'crm_inquiries_exported', 'crm_export', 'csv', $2::jsonb)`,
    [req.staff.staff_id, { row_count: items.length,
      filter_keys: Object.keys(req.query).filter(key => key !== 'page').sort() }]);
    res.attachment('srca-inquiries.csv').type('text/csv; charset=utf-8').send('\uFEFF' + inquiries.csv(items));
  });
  api.post('/inquiries', async (req, res) => {
    const id = await inquiries.create(getPool(), rules.inquiry(req.body), req.body.ownerId, req.staff);
    res.status(201).json({ id });
  });
  api.get('/inquiries/:id', async (req, res) => {
    const item = await inquiries.detail(getPool(), rules.id(req.params.id));
    res.json(privateDetails(req) ? item : redactInquiry(item));
  });
  api.patch('/inquiries/:id', async (req, res) => {
    await inquiries.update(getPool(), rules.id(req.params.id), req.body, req.staff);
    res.sendStatus(204);
  });
  api.delete('/inquiries/:id', deleteCrm, async (req, res) => {
    await inquiries.archive(getPool(), rules.id(req.params.id), req.staff);
    res.sendStatus(204);
  });

  const note = async (req, res) => {
    await inquiries.changeNote(getPool(), rules.id(req.params.id),
      req.params.note ? rules.id(req.params.note) : null, req.method, req.body, req.staff);
    res.sendStatus(204);
  };
  api.post('/inquiries/:id/notes', note);
  api.patch('/inquiries/:id/notes/:note', note);
  api.delete('/inquiries/:id/notes/:note', deleteCrm, note);
  const contact = async (req, res) => {
    await inquiries.changeContact(getPool(), rules.id(req.params.id),
      req.params.contact ? rules.id(req.params.contact) : null, req.method, req.body, req.staff);
    res.sendStatus(204);
  };
  api.post('/inquiries/:id/contacts', contact);
  api.patch('/inquiries/:id/contacts/:contact', contact);
  api.delete('/inquiries/:id/contacts/:contact', deleteCrm, contact);

  for (const [path, records] of [['/businesses', businesses], ['/projects', businesses.projects]]) {
    api.get(path, async (req, res) => {
      sendPage(res, await records.list(pageSize + 1, pageOffset(req.query.page)));
    });
    api.get(path + '/:id', async (req, res) => {
      res.json(await records.detail(rules.id(req.params.id)));
    });
    api.post(path, async (req, res) => {
      res.status(201).json({ id: await records.save(null, req.body, req.staff.staff_id) });
    });
    api.patch(path + '/:id', async (req, res) => {
      await records.save(rules.id(req.params.id), req.body, req.staff.staff_id);
      res.sendStatus(204);
    });
  }
  api.get('/business-photos', async (req, res) => {
    sendPage(res, await businesses.library(pageSize + 1, pageOffset(req.query.page)));
  });
  api.get('/business-photos/:id', async (req, res) => {
    const jpeg = await businesses.readUpload(rules.uuid(req.params.id));
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).type('image/jpeg').send(jpeg);
  });

  for (const [section, photos] of [['/visits', false], ['/photos', true]]) {
    api.get(section, async (req, res) => {
      const offset = pageOffset(req.query.page);
      const query = req.query;
      if (!privateDetails(req) && query.rep) rules.fail(403, 'Recorder details are restricted.');
      const filters = {
        recorder: query.rep ? rules.id(query.rep) : null,
        status: query.status ? rules.choice(query.status, Object.keys(visits.visitStatuses), 'status') : null,
        pillar: query.pillar ? rules.choice(query.pillar, rules.pillars, 'pillar') : null,
        location: query.location ? rules.text(query.location, 'Location', 80, true) : null,
        after: query.from ? rules.date(query.from) : null,
        before: query.to ? rules.date(query.to) : null,
        initiative: !photos && query.initiative ? rules.id(query.initiative) : null,
      };
      const rows = await visits.browseVisits(filters, photos, pageSize + 1, offset);
      sendPage(res, privateDetails(req) ? rows : rows.map(redactVisit));
    });
  }

  api.use((_req, _res) => rules.fail(404, 'Page not found.'));
  api.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const { status, message } = responseError(error);
    if (status >= 500) logServerError(error, 'CRM request failed:');
    if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
    return res.status(status).json({ error: message });
  });
  app.use(route + '/api', api);
}

module.exports = { registerCrmRoutes };

