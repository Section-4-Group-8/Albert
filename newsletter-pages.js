const { getPool } = require('./db');
const { checkPublicFormOrigin } = require('./inquiries');
const { staffPage } = require('./admin-pages');
const { staffAccess, checkCsrf } = require('./project-auth');
const { requirePermission } = require('./staff-permissions');
const { escapeHtml: h, paragraphs, httpError } = require('./site-data');
const { uuid } = require('./crm/rules');
const { config: aiConfig } = require('./ai-triage');
const drafts = require('./newsletter-drafts');
const { mailConfig } = require('./newsletter-mail');
const { subscribeFromHomepage, unsubscribe } = require('./newsletter-subscriptions');

const portal = '/admin/newsletter';
const css = '<link rel="stylesheet" href="/newsletter.css">';
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${h(value)}">`;
const csrf = req => hidden('csrf', req.session.csrf);

function photoChoices(photos, selected = []) {
  if (!photos.length) return '<p>No approved visit photos are available.</p>';
  return `<fieldset><legend>Photos for the newsletter (choose up to ${drafts.maxPhotos})</legend>
    <div class="newsletter-photos">${photos.map(photo => `<label>
      <img src="${drafts.photoPath(photo.item_id)}" alt="" loading="lazy" width="180" height="120">
      <span><input type="checkbox" name="photo" value="${photo.item_id}"${selected.includes(photo.item_id) ? ' checked' : ''}> ${h(photo.alt_text)}</span>
    </label>`).join('')}</div></fieldset>`;
}

function registerNewsletterRoutes(app, { layout, readView, renderPage }) {
  function publicPage(res, title, body) {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' })
      .send(renderPage('newsletter', title + ' | SRCA', 'Solomon Rise &amp; Care Association newsletter', css,
        `<main id="main-content" class="container section-spacing newsletter-public"><h1>${title}</h1>${body}</main>`));
  }

  app.get('/newsletter/signup', (_req, res) => publicPage(res, 'Join our newsletter', readView('newsletter-signup')));
  app.post('/newsletter/signup', async (req, res) => {
    checkPublicFormOrigin(req, 'newsletter form');
    await subscribeFromHomepage(req.body || {}, req.ip);
    res.redirect(303, '/newsletter/thanks');
  });
  app.get('/newsletter/thanks', (_req, res) => publicPage(res, 'Thanks for signing up',
    '<p>Check your inbox for a welcome email if this is a new subscription.</p><p><a href="/">Return home</a></p>'));
  app.get('/newsletter/unsubscribe/:token', (req, res) => {
    const token = uuid(req.params.token);
    publicPage(res, 'Unsubscribe from the SRCA newsletter', `<form method="post" action="/newsletter/unsubscribe/${token}">
      <button class="button" type="submit">Unsubscribe</button></form>`);
  });
  app.post('/newsletter/unsubscribe/:token', async (req, res) => {
    await unsubscribe(uuid(req.params.token));
    if (req.body?.['List-Unsubscribe'] === 'One-Click') return res.status(204).end();
    return publicPage(res, 'Newsletter subscription ended', '<p>You will no longer receive SRCA newsletters at this address.</p><p><a href="/">Return home</a></p>');
  });

  const manage = requirePermission('newsletter.manage');
  function page(req, res, body) {
    res.set('Cache-Control', 'no-store').send(staffPage(layout, req, 'Newsletter', body, portal, css));
  }

  app.get(portal, staffAccess, manage, async (req, res) => {
    const pool = getPool();
    const [{ rows: list }, { rows: [subscribers] }] = await Promise.all([
      pool.query(`SELECT draft_id, subject, starts_on::text, ends_on::text, queued_at
        FROM public.newsletter_draft ORDER BY created_at DESC, draft_id DESC`),
      pool.query('SELECT count(*) AS count FROM public.newsletter_subscriber WHERE unsubscribed_at IS NULL'),
    ]);
    page(req, res, `<section class="staff-panel newsletter-stack">
      <h2>Draft a newsletter</h2><p>Active subscribers: ${subscribers.count}</p>
      ${!aiConfig().enabled ? '<p>Gemini drafting is unavailable until staff AI is configured.</p>' : ''}
      ${!mailConfig() ? '<p>Email delivery needs a configured SES sender and site URL.</p>' : ''}
      <form method="get" action="${portal}/sources" class="newsletter-range">
        <label>Start date <input type="date" name="start" required></label>
        <label>End date <input type="date" name="end" required></label>
        <button class="button" type="submit">Review visit sources</button>
      </form>
    </section><section class="staff-panel"><h2>Newsletters</h2>
      ${list.length ? `<ul class="newsletter-stack">${list.map(item => `<li><a href="${portal}/${item.draft_id}">${h(item.subject)}</a>
        <span> · ${item.starts_on} to ${item.ends_on} · ${item.queued_at ? 'Queued for delivery' : 'Draft'}</span></li>`).join('')}</ul>` : '<p>No newsletter drafts yet.</p>'}
    </section>`);
  });

  app.get(portal + '/sources', staffAccess, manage, async (req, res) => {
    const dates = drafts.period(req.query);
    const { visits, photos } = await drafts.sources(dates);
    const [start, end] = dates;
    page(req, res, `<p><a href="${portal}">Back to newsletters</a></p>
      <section class="staff-panel newsletter-stack"><h2>Review visits from ${start} to ${end}</h2>
      ${visits.length ? `<p>Review the facts and excerpts Gemini will use. Copy any relevant details from the staff notes into the excerpts and remove identifying information. Gemini uses captions for the selected photos. The photos themselves appear in the newsletter.</p>
        <form method="post" action="${portal}/generate" class="newsletter-stack">
        ${csrf(req)}${hidden('start', start)}${hidden('end', end)}
        ${visits.map(visit => `<article class="newsletter-visit newsletter-stack">
          ${hidden('source', visit.revision_id)}
          <h3>${h(visit.name)} · ${visit.observed_on}</h3>
          <p>${h(visit.place)}${visit.pillars.length ? ' · ' + h(visit.pillars.join(', ')) : ''}
          ${visit.people_served == null ? '' : ' · People served: ' + h(visit.people_served)}
          ${visit.employees == null ? '' : ' · Employees: ' + h(visit.employees)}</p>
          ${visit.note ? `<details><summary>Staff note</summary><p class="newsletter-note">${h(visit.note)}</p></details>` : ''}
          <label>Excerpt for Gemini <textarea name="excerpt_${visit.revision_id}" rows="3" maxlength="600">${h(visit.story_text?.slice(0, 600))}</textarea></label>
        </article>`).join('')}
        ${photoChoices(photos)}
        <label><input type="checkbox" name="reviewed" value="yes" required> I reviewed the excerpts and captions for privacy and accuracy.</label>
        <button class="button" type="submit"${aiConfig().enabled ? '' : ' disabled'}>Generate draft with Gemini</button>
        </form>` : '<p>No published visits were found in this period.</p>'}
      </section>`);
  });

  app.post(portal + '/generate', staffAccess, manage, checkCsrf, async (req, res) => {
    const id = await drafts.generate(req.body, req.staff.staff_id);
    res.redirect(303, portal + '/' + id);
  });

  app.get(portal + '/:id', staffAccess, manage, async (req, res) => {
    const id = uuid(req.params.id);
    const pool = getPool();
    const draft = await drafts.getDraft(pool, id);
    const photos = await drafts.loadPhotos(pool, draft.queued_at ? draft.photo_ids : draft.available_photo_ids);
    const included = photos.filter(photo => draft.photo_ids.includes(photo.item_id));
    const missing = included.length < draft.photo_ids.length;
    const formFields = csrf(req) + hidden('revision', draft.revision);
    const path = portal + '/' + id;
    let controls;
    if (draft.queued_at) {
      const { rows: counts } = await pool.query('SELECT status, count(*) FROM public.newsletter_delivery WHERE draft_id=$1 GROUP BY status', [id]);
      const statuses = Object.fromEntries(counts.map(row => [row.status, row.count]));
      controls = `<section class="staff-panel"><h2>Delivery status</h2>
        <p>Pending: ${statuses.pending ?? 0} · Accepted by SES: ${statuses.sent ?? 0} · Unsubscribed: ${statuses.skipped ?? 0}
        · Failed: ${statuses.failed ?? 0} · Acceptance unknown: ${statuses.uncertain ?? 0}</p></section>`;
    } else {
      controls = `<section class="staff-panel newsletter-stack"><h2>Edit draft</h2>
        <form method="post" action="${path}/save" class="newsletter-stack">${formFields}
          <label>Subject <input name="subject" maxlength="120" required value="${h(draft.subject)}"></label>
          <label>Newsletter text <textarea name="body" rows="14" maxlength="8000" required>${h(draft.body)}</textarea></label>
          ${photoChoices(photos, draft.photo_ids)}
          <button class="button" type="submit">Save draft</button>
        </form></section>`;
    }
    page(req, res, `<p><a href="${portal}">Back to newsletters</a></p>
      <p>Visit period: ${draft.starts_on} to ${draft.ends_on}</p>
      ${controls}
      <section class="staff-panel newsletter-stack"><h2>Saved newsletter preview</h2>
        <h3>${h(draft.subject)}</h3><div class="newsletter-note">${paragraphs(draft.body)}</div>
        ${included.length ? `<div class="newsletter-photos">${included.map(photo => `<figure><img src="${drafts.photoPath(photo.item_id)}" alt="" width="180" height="120"><figcaption>${h(photo.alt_text)}</figcaption></figure>`).join('')}</div>` : ''}
        ${missing ? '<p>A selected photo is no longer available.</p>' : ''}
        ${draft.queued_at ? '' : `<form method="post" action="${path}/send" class="newsletter-stack">${formFields}
          <label><input type="checkbox" name="confirm" value="yes" required> Send the saved newsletter to all active subscribers.</label>
          <button class="button" type="submit"${missing || !mailConfig() ? ' disabled' : ''}>Send newsletter</button>
        </form>`}
      </section>`);
  });

  app.post(portal + '/:id/save', staffAccess, manage, checkCsrf, async (req, res) => {
    const id = uuid(req.params.id);
    await drafts.changeDraft(id, req.body, req.staff.staff_id);
    res.redirect(303, portal + '/' + id);
  });
  app.post(portal + '/:id/send', staffAccess, manage, checkCsrf, async (req, res) => {
    if (!mailConfig()) throw httpError(503, 'Newsletter email delivery is not configured.');
    const id = uuid(req.params.id);
    await drafts.changeDraft(id, req.body, req.staff.staff_id, true);
    res.redirect(303, portal + '/' + id);
  });
}

module.exports = { registerNewsletterRoutes };
