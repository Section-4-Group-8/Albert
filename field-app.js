const { escapeHtml } = require('./site-data');
const express = require('express');
const path = require('node:path');
const offline = require('./field-offline-data');
const { responseError, logServerError } = require('./request-errors');
const { checkCsrf, fieldAccess, fieldAppUrl, fieldLoginUrl, fieldSignedOutUrl,
  fieldPostOrigin, registerFieldAuth } = require('./project-auth');
const { can, requirePermission } = require('./staff-permissions');

const head = [
  '<meta name="theme-color" content="#124b78">',
  '<link rel="manifest" href="/field-app.webmanifest">',
  '<link rel="stylesheet" href="/field-app.css">',
].join('\n');
const signInLink = `<a class="button field-app-primary" href="${fieldLoginUrl}">Sign in</a>`;

// Serve the field workspace and its sync API. The client can open its cached shell while offline.
function registerFieldApp(app, { readView, layout }) {
  const view = readView('field-app');
  const shell = layout.replace('<script src="/site.js" defer></script>', '');
  function fieldPage(res, values) {
    const main = view.replace(/{{(\w+)}}/g, (_, key) => values[key] || '');
    const slots = {
      title: 'SRCA Field | Solomon Rise &amp; Care Association',
      description: 'Field staff sign-in for Solomon Rise &amp; Care Association.',
      head, main, header: '', footer: '',
    };
    return res.send(shell.replace(/{{(\w+)}}/g, (_, key) => slots[key]));
  }
  app.use('/field', (req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'none'" });
    if (req.secure || ['localhost', '127.0.0.1', '[::1]'].includes(req.hostname)) return next();
    const production = process.env.SRCA_SITE_ORIGIN;
    if (['GET', 'HEAD'].includes(req.method) && production?.startsWith('https://')) {
      return res.redirect(new URL(production).origin + fieldLoginUrl);
    }
    return fieldPage(res.status(403), {
      heading: 'Open SRCA Field securely',
      description: 'Use the SRCA HTTPS address to sign in.',
    });
  });
  app.get(['/admin/field/', '/admin/field/login'], (_req, res) => res.redirect(fieldAppUrl));
  registerFieldAuth(app);
  app.get(fieldAppUrl + 'verify', (_req, res) => res.redirect(fieldLoginUrl));
  app.get(fieldSignedOutUrl, (_req, res) => fieldPage(res, {
    heading: 'Signed out of SRCA Field', actions: signInLink,
  }));
  const canRecord = requirePermission('visits.create');
  const shellPath = path.join(__dirname, 'public', 'field', 'shell.html');
  app.get([fieldAppUrl, fieldAppUrl + 'new', fieldAppUrl + 'edit'], fieldAccess, canRecord, (_req, res) => {
    res.sendFile(shellPath);
  });

  const json = express.json({ limit: '512kb' });
  const raw = express.raw({ type: 'application/octet-stream', limit: '64kb' });
  const csrfHeader = (req, res, next) => checkCsrf({
    body: { csrf: req.get('X-SRCA-CSRF') },
    session: req.session,
  }, res, next);
  const photoChunkDiagnostics = (req, res, next) => {
    const startedAt = Date.now();
    let recorded = false;
    const record = outcome => {
      if (recorded) return;
      recorded = true;
      console.info('Field photo chunk request:', JSON.stringify({
        outcome,
        photoId: req.params.id,
        part: req.params.part,
        contentLength: Number(req.get('content-length')) || null,
        status: res.statusCode,
        durationMs: Date.now() - startedAt,
      }));
    };
    req.once('aborted', () => record('request_aborted'));
    res.once('finish', () => record('response_complete'));
    res.once('close', () => {
      if (!res.writableEnded) record('response_closed_before_finish');
    });
    next();
  };
  app.get(fieldAppUrl + 'api/session', fieldAccess, canRecord, (req, res) => {
    res.json({ owner: String(req.staff.staff_id), csrf: req.session.csrf, canDelete: can(req.staff, 'field.delete') });
  });
  app.get(fieldAppUrl + 'api/bootstrap', fieldAccess, canRecord, async (req, res) => {
    res.json(await offline.bootstrap(req.staff.staff_id, req.staff.role));
  });
  // Stage photo chunks before the client submits the entry and its photo metadata.
  app.put(fieldAppUrl + 'api/photos/:id/:part', photoChunkDiagnostics, fieldPostOrigin, fieldAccess, canRecord, csrfHeader, raw,
    async (req, res) => {
      const startedAt = Date.now();
      await offline.uploadPart(req.staff.staff_id, req.params.id, req.params.part, req.body);
      console.info('Field photo chunk staged:', JSON.stringify({
        photoId: req.params.id,
        part: req.params.part,
        bytes: Buffer.isBuffer(req.body) ? req.body.length : null,
        stagingMs: Date.now() - startedAt,
      }));
      res.sendStatus(204);
    });
  app.post(fieldAppUrl + 'api/entries', fieldPostOrigin, fieldAccess, canRecord, csrfHeader, json, async (req, res) => {
    res.json(await offline.syncEntry(req.staff, req.body));
  });
  app.delete(fieldAppUrl + 'api/entries/:id', fieldPostOrigin, fieldAccess, requirePermission('field.delete'), csrfHeader, async (req, res) => {
    await offline.deletePendingEntry(req.staff, req.params.id);
    res.sendStatus(204);
  });
  app.use('/field', (error, req, res, next) => {
    if (res.headersSent) return next(error);
    const { status, message } = responseError(error);
    if (status >= 500) logServerError(error, 'Field request failed:');
    if (req.method === 'PUT' && /^\/api\/photos\/[^/]+\/[^/]+$/.test(req.path) && status < 500) {
      console.warn('Field photo chunk rejected:', JSON.stringify({
        status,
        part: req.params.part,
        contentLength: Number(req.get('content-length')) || null,
        contentType: req.get('content-type') || null,
        reason: message,
      }));
    }
    if (req.path.startsWith('/api/')) return res.status(status).json({ error: message });
    return fieldPage(res.status(status), {
      heading: 'SRCA Field',
      error: `<p class="field-app-message field-app-error" role="alert">${escapeHtml(message)}</p>`,
      actions: signInLink,
    });
  });
}

module.exports = { registerFieldApp };

