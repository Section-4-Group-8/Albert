const express = require('express');
const { configuration, makeAuth } = require('./auth');
const { startMail } = require('./mail');
const inquiries = require('./inquiries');
const field = require('./field');
const rules = require('./rules');

function mountCrm(app, getPool, renderPage) {
  const config = configuration(process.env);
  const proxyHops = process.env.CRM_TRUST_PROXY;
  if (proxyHops === '1' || proxyHops === '2') app.set('trust proxy', Number(proxyHops));
  const auth = makeAuth(getPool, config);
  const page = express.Router();
  const api = express.Router();
  page.use(auth.session);
  page.get('/', (_req, res) => {
    res.send(renderPage('crm', 'CRM | Solomon Rise &amp; Care Association',
      'Review inquiries and field activity.',
      '  <link rel="stylesheet" href="/inquiry-fields.css">\n  <link rel="stylesheet" href="/crm.css">\n  <script src="/inquiry-fields.js" defer></script>\n  <script src="/crm.js" defer></script>'));
  });
  page.get('/sign-in', auth.begin);
  page.get('/callback', auth.finish);
  page.use(errors);
  app.use('/crm', page);

  app.post('/api/inquiries', express.json({ limit: '18kb' }), async (req, res, next) => {
    try {
      if (req.get('Sec-Fetch-Site') === 'cross-site' ||
          (config && req.get('Origin') && req.get('Origin') !== config.origin)) {
        rules.fail(403, 'Open the inquiry form on the SRCA website to submit.');
      }
      const input = req.body || {};
      const pool = getPool();
      await rules.rateLimit(pool, 'intake-ip', req.ip || 'unknown', 20, 60);
      if (input.website) return res.status(202).json({ received: true });
      const values = rules.inquiry(input);
      await rules.rateLimit(pool, 'intake-email', values.email, 5, 60);
      await inquiries.create(pool, values);
      return res.status(201).json({ received: true });
    } catch (error) {
      return next(error);
    }
  }, errors);

  api.use(auth.session, auth.loadActor, auth.checkCsrf);
  const admin = requireRole('admin');
  const staff = requireRole('admin', 'editor');
  const readers = requireRole('admin', 'viewer');
  const smallJson = express.json({ limit: '28kb' });

  api.get('/me', (req, res) => res.json({ role: req.actor.role, email: req.actor.email, csrf: req.session.csrf }));
  api.post('/sign-out', auth.logout);
  api.get('/options', staff, async (req, res) => {
    const pool = getPool();
    const result = await pool.query(
      'SELECT initiative_id, name, initiative_kind FROM srca.initiative ORDER BY name, initiative_id'
    );
    const staffList = req.actor.role === 'admin' ? await pool.query(
      "SELECT staff_id,email FROM srca.staff_user WHERE role IN ('admin','editor') AND active ORDER BY email"
    ) : { rows: [] };
    res.json({ initiatives: result.rows, staff: staffList.rows });
  });

  api.get('/inquiries', readers, async (req, res) => {
    const offset = pageOffset(req.query.page);
    sendPage(res, await inquiries.list(getPool(), req.query, req.actor, 26, offset));
  });
  api.get('/inquiries/export', admin, async (req, res) => {
    const items = await inquiries.list(getPool(), req.query, req.actor);
    res.attachment('srca-inquiries.csv').type('text/csv; charset=utf-8').send('\uFEFF' + inquiries.csv(items));
  });
  api.post('/inquiries', admin, smallJson, async (req, res) => {
    const body = req.body || {};
    const inquiryId = await inquiries.create(getPool(), rules.inquiry(body), { source: '/crm', ownerId: body.ownerId });
    res.status(201).json({ id: inquiryId });
  });
  api.get('/inquiries/:id', admin, async (req, res) => {
    res.json(await inquiries.detail(getPool(), rules.id(req.params.id)));
  });
  api.patch('/inquiries/:id', admin, smallJson, async (req, res) => {
    await inquiries.update(getPool(), rules.id(req.params.id), req.body || {}, req.actor);
    res.sendStatus(204);
  });
  api.delete('/inquiries/:id', admin, async (req, res) => {
    await inquiries.archive(getPool(), rules.id(req.params.id));
    res.sendStatus(204);
  });

  const note = async (req, res) => {
    await inquiries.changeNote(getPool(), rules.id(req.params.id),
      req.params.note ? rules.id(req.params.note) : null, req.method, req.body || {}, req.actor);
    res.sendStatus(204);
  };
  api.post('/inquiries/:id/notes', admin, smallJson, note);
  api.patch('/inquiries/:id/notes/:note', admin, smallJson, note);
  api.delete('/inquiries/:id/notes/:note', admin, note);
  const contact = async (req, res) => {
    await inquiries.changeContact(getPool(), rules.id(req.params.id),
      req.params.contact ? rules.id(req.params.contact) : null, req.method, req.body || {});
    res.sendStatus(204);
  };
  api.post('/inquiries/:id/contacts', admin, smallJson, contact);
  api.patch('/inquiries/:id/contacts/:contact', admin, smallJson, contact);
  api.delete('/inquiries/:id/contacts/:contact', admin, contact);

  api.get('/visits', staff, async (req, res) => {
    sendPage(res, await field.visits(getPool(), req.query, req.actor, 26, pageOffset(req.query.page)));
  });
  api.post('/visits', staff, smallJson, async (req, res) => {
    res.status(201).json({ id: await field.writeVisit(getPool(), req.body || {}, req.actor) });
  });
  api.patch('/visits/:id', staff, smallJson, async (req, res) => {
    await field.writeVisit(getPool(), req.body || {}, req.actor, rules.uuid(req.params.id));
    res.sendStatus(204);
  });
  api.delete('/visits/:id', admin, async (req, res) => {
    await field.archiveVisit(getPool(), rules.uuid(req.params.id), req.actor);
    res.sendStatus(204);
  });
  api.get('/photos', staff, async (req, res) => {
    sendPage(res, await field.photos(getPool(), req.query, req.actor, 26, pageOffset(req.query.page)));
  });
  api.post('/photos', staff, express.json({ limit: '3mb' }), async (req, res) => {
    res.status(201).json({ id: await field.upload(getPool(), req.body || {}, req.actor) });
  });
  api.get('/photos/:id/file', staff, async (req, res) => {
    const bytes = await field.photoFile(getPool(), rules.uuid(req.params.id), req.actor);
    res.set({ 'Content-Type': 'image/webp', 'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin' }).send(bytes);
  });
  api.patch('/photos/:id', admin, smallJson, async (req, res) => {
    await field.changePhoto(getPool(), rules.uuid(req.params.id), req.method, req.body || {});
    res.sendStatus(204);
  });
  api.delete('/photos/:id', admin, async (req, res) => {
    await field.changePhoto(getPool(), rules.uuid(req.params.id), req.method);
    res.sendStatus(204);
  });
  api.use((_req, _res, next) => next(Object.assign(new Error('Page not found.'), { status: 404 })));
  api.use(errors);
  app.use('/api/crm', api);

  return () => {
    startMail(getPool, process.env);
    if (process.env.PGHOST && !process.env.CRM_MAIL_FROM) {
      const clock = setInterval(() => {
        Promise.resolve().then(() => getPool().query('DELETE FROM srca.crm_request_limit WHERE expires_at < now()'))
          .catch(error => console.error('CRM rate limit cleanup failed:', error.code || error.name));
      }, 3600000);
      clock.unref();
    }
  };
}

function requireRole(...roles) {
  return (req, _res, next) => {
    if (!roles.includes(req.actor.role)) rules.fail(403, 'You do not have access to this section.');
    next();
  };
}

function pageOffset(page) {
  const value = page === undefined ? 1 : Number(page);
  if (!Number.isInteger(value) || value < 1 || value > 100000) rules.fail(400, 'Invalid page.');
  return (value - 1) * 25;
}

function sendPage(res, rows) {
  return res.json({ items: rows.slice(0, 25), more: rows.length > 25 });
}

function errors(error, req, res, _next) {
  const status = typeof error.status === 'number' && error.status >= 400 && error.status < 600 ? error.status : 500;
  if (status >= 500) console.error('CRM request failed:', error.code || error.name, req.method);
  if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
  const message = status === 413 ? 'This submission is too large.' :
    status === 500 ? 'The CRM could not finish that request. Try again later.' : error.message;
  if (req.originalUrl.startsWith('/api/')) return res.status(status).json({ error: message });
  return res.status(status).type('text/plain').send(message);
}

module.exports = { mountCrm };

