// Express entry point for the public site, staff portal, and field app.
const express = require('express');
const path = require('node:path');
const { existsSync, readFileSync } = require('node:fs');
const { loadEnvFile } = require('node:process');
const { getPool } = require('./db');
const { startMail } = require('./crm/mail');
const { startRateLimitCleanup } = require('./crm/rules');
const getImpactLocations = require('./impact-locations');
const { businesses, cards, projectCards, projectProfile, renderProfile, renderProjectProfile } = require('./business-profiles');
const { readUpload } = require('./crm/businesses');
const { renderInquiry, submitPublicInquiry } = require('./inquiries');
<<<<<<< Updated upstream
const { applySections, documents, escapeHtml, fieldResults, httpError, pillarInitiatives, publishedSections, recordId, sectionMarkup } = require('./site-data');
=======
const { applySections, databasePhotos, documents, escapeHtml, fieldResults, httpError, publishedSections, recordId, sectionMarkup } = require('./site-data');
>>>>>>> Stashed changes
const { registerUniversityRoutes } = require('./university-pages');
const { registerAdminRoutes, staffPage } = require('./admin-pages');
const { logServerError, responseError } = require('./request-errors');
const { registerCmsRoutes } = require('./cms-pages');
const { registerAiTriage } = require('./ai-triage-pages');
const { registerAiReplyRoutes } = require('./ai-reply-pages');
const { registerFieldApp } = require('./field-app');
const { registerNewsletterRoutes } = require('./newsletter-pages');
const { startNewsletterMail } = require('./newsletter-mail');
const { parseContact } = require('./contact-content');

const envFile = path.join(__dirname, '.env');
if (existsSync(envFile)) loadEnvFile(envFile);

const app = express();
const port = Number(process.env.PORT || 8080);
const publicDirectory = path.join(__dirname, 'public');
app.disable('x-powered-by');
if (process.env.SRCA_TRUST_PROXY_HOPS) {
  const hops = Number(process.env.SRCA_TRUST_PROXY_HOPS);
  if (!Number.isInteger(hops) || hops < 1) throw new Error('SRCA_TRUST_PROXY_HOPS must be a positive integer.');
  app.set('trust proxy', hops);
}
// Admin visit creation sets its own form size limit because the form can include photos.
const parseForm = express.urlencoded({ extended: false, limit: '48kb' });
const parseNewsletterForm = express.urlencoded({ extended: false, limit: '160kb', parameterLimit: 100 });
app.use((req, res, next) => {
  if (req.method === 'POST' && /^\/admin\/visits\/?$/i.test(req.path)) return next();
  if (req.method === 'POST' && /^\/admin\/newsletter\/(?:generate|[a-f0-9-]{36}\/save)\/?$/i.test(req.path)) {
    return parseNewsletterForm(req, res, next);
  }
  return parseForm(req, res, next);
});

const canonicalPages = {
  accountability: '/accountability', businesses: '/businesses', 'get-involved': '/get-involved',
  privacy: '/privacy', about: '/about', education: '/work/education', 'job-creation': '/work/job-creation',
  'basic-human-needs': '/work/basic-human-needs',
};
for (const [name, route] of Object.entries(canonicalPages)) {
  app.get('/' + name + '.html', (_req, res) => res.redirect(route));
}
app.use(express.static(publicDirectory));

function readView(name) {
  return readFileSync(path.join(__dirname, 'views', name + '.html'), 'utf8');
}

const layout = readView('layout');
const headerLinks = readView('header-links').trimEnd();
const header = readView('header').replace('{{headerLinks}}', headerLinks);
const footer = readView('footer');
const styles = name => '<link rel="stylesheet" href="/' + name + '.css">';
const script = name => '<script src="/' + name + '.js" defer></script>';
function renderPage(page, title, description, head = '', main = readView(page)) {
  const values = {
    title,
    description,
    head,
    header: header
      .replace('{{home-current}}', page === 'home' ? ' aria-current="page"' : '')
      .replace('<a href="/work">', page === 'work' ? '<a href="/work" aria-current="page">' : '<a href="/work">')
      .replace('{{impact-current}}', page === 'impact' ? ' aria-current="page"' : '')
      .replace('{{businesses-current}}', page === 'businesses' ? ' aria-current="page"'
        : ['business-profile', 'project-profile'].includes(page) ? ' aria-current="location"' : '')
      .replace('{{get-involved-current}}', page === 'get-involved' ? ' aria-current="page"' : '')
      .replace('{{university-projects-current}}', page === 'university-projects' ? ' aria-current="page"' : '')
      .replace('{{accountability-current}}', page === 'accountability' ? ' aria-current="page"' : ''),
    main,
    footer: ['contact', 'privacy'].includes(page)
      ? footer.replace(`<a href="/${page}">`, `<a href="/${page}" aria-current="page">`)
      : footer,
  };
  return layout.replace(/{{(\w+)}}/g, (_, key) => values[key]);
}

function contactInfo(content) {
  const info = parseContact(content);
  if (!info) return null;
  const email = `<a href="mailto:${escapeHtml(info.email)}">${escapeHtml(info.email)}</a>`;
  const phones = info.phones.map(phone => `<a href="tel:${escapeHtml(phone.replace(/[^\d+]/g, ''))}">${escapeHtml(phone)}</a>`);
  const address = lines => lines.map(escapeHtml).join('<br>');
  return { email, phones, office: address(info.officeAddress), mail: address(info.postalAddress) };
}

// Use the same renderer for public pages and CMS previews so editors see the actual page layout.
async function editorialPage(slug, html, { results = false, pillar = null, contact = false, preview } = {}) {
  try {
    const pillarLabels = slug === 'work' || slug === 'home' ? getPool().query('SELECT pillar_code, label FROM pillar') : { rows: [] };
    const [sections, resultContent, labels, contactSections, initiativeContent] = await Promise.all([
      preview ? new Map(preview.sections) : publishedSections(slug),
      results ? fieldResults(pillar) : '',
      pillarLabels,
      contact && slug !== 'contact' ? publishedSections('contact') : null,
      pillar ? pillarInitiatives(pillar) : '',
    ]);
    const shared = (contactSections ?? sections).get('public-contact');
    const info = shared ? contactInfo(shared.content) : null;
    const renderers = { 'annual-reports': documents, governance: documents };
    if (slug === 'work') {
      for (const [key, id] of Object.entries({
        education: 'work-education-description', 'basic-human-needs': 'work-needs-description',
        'job-creation': 'work-jobs-description',
      })) renderers[key] = section => `<div id="${id}">${sectionMarkup(section)}</div>`;
    }
    if (info) {
      renderers['public-contact'] = () => `<div><dt>Email</dt><dd>${info.email}</dd></div>
        <div><dt>Phone</dt>${info.phones.map(phone => `<dd>${phone}</dd>`).join('')}</div>`;
      renderers['office-address'] = () => info.office;
      renderers['postal-address'] = () => info.mail;
      renderers['about-contact'] = () => `<address class="profile-address">${info.office}</address>
        <address class="profile-address">${info.mail}</address>
        <p>${info.email}</p><p>${info.phones.join(' or ')}</p>`;
      for (const key of Object.keys(renderers).filter(key => key.endsWith('-address') || key === 'about-contact')) sections.set(key, shared);
    } else {
      sections.delete('public-contact');
      sections.delete('office-address');
      sections.delete('postal-address');
      sections.delete('about-contact');
    }
    const pillarNames = new Map(labels.rows.map(row => [row.pillar_code, row.label]));
    const withEditorial = applySections(html, sections, renderers, preview?.decorate);
<<<<<<< Updated upstream
    return withEditorial.replace('<!--field-results-->', () => resultContent)
      .replace('<!--pillar-initiatives-->', () => initiativeContent)
=======
    const withPhotos = await databasePhotos(withEditorial, slug);
    return withPhotos.replace('<!--field-results-->', () => resultContent)
>>>>>>> Stashed changes
      .replace(/<!--pillar:(\w+)-->(.*?)<!--\/pillar-->/g, (_, code, original) => (
        pillarNames.has(code) ? escapeHtml(pillarNames.get(code)) : original
      ));
  } catch (error) {
    // Public pages can fall back to bundled copy. Preview errors need to reach the editor.
    if (preview) throw error;
    logServerError(error, 'Published content temporarily unavailable:');
    return html;
  }
}

const editorialSources = {
  home: { title: 'Solomon Rise &amp; Care Association', description: 'Solomon Rise &amp; Care Association helps families in the Solomon Islands access education, clean water, safe shelter, and local jobs.', results: true },
  work: { title: 'Our work | Solomon Rise &amp; Care Association', description: 'Explore the three pillars of SRCA’s work in the Solomon Islands.', css: 'our-work' },
  contact: { title: 'Contact | Solomon Rise &amp; Care Association', description: 'Find the phone numbers, email, and addresses for SRCA in Honiara.', css: 'contact', contact: true },
  accountability: { title: 'Accountability | Solomon Rise &amp; Care Association', description: 'Learn how SRCA is funded and how it reports to donors and authorities.', css: 'accountability', results: true },
  about: { standalone: true, contact: true },
  education: { standalone: true, results: true, pillar: 'education' },
  'basic-human-needs': { standalone: true, results: true, pillar: 'basic_human_needs' },
  'job-creation': { standalone: true, results: true, pillar: 'job_creation' },
};
for (const [slug, source] of Object.entries(editorialSources)) {
  source.template = source.standalone
    ? readFileSync(path.join(publicDirectory, slug + '.html'), 'utf8').replace('{{headerLinks}}', headerLinks)
    : readView(slug);
}

async function renderEditorial(slug, preview) {
  const source = editorialSources[slug];
  if (!source) throw httpError(404, 'Page not found.');
  const body = await editorialPage(slug, source.template, { ...source, preview });
  if (source.standalone) return body;
  if (slug === 'home') {
    return renderPage(slug, source.title, source.description, styles('newsletter') + script('newsletter'),
      body.replace('<!--newsletter-signup-->', () => readView('newsletter-signup')));
  }
  return renderPage(slug, source.title, source.description, source.css ? styles(source.css) : '', body);
}

async function renderCmsPage(page, preview) {
  if (!page.business) return renderEditorial(page.slug, preview);
  const [live] = await businesses(page.business.initiative_id);
  const profile = live || page.business;
  const body = await renderProfile(readView('business-profile'), profile, preview);
  return renderPage('business-profile', escapeHtml(profile.name) + ' | SRCA', escapeHtml(profile.description), styles('businesses'), body);
}

app.get(['/', '/index.html'], async (_req, res) => res.send(await renderEditorial('home')));

// The field alias lets its service worker keep this public policy available offline.
app.get(['/privacy', '/field/privacy'], (_req, res) => {
  res.send(renderPage('privacy', 'Privacy policy | Solomon Rise &amp; Care Association',
    'How SRCA collects, uses, and protects information, including forms, photos, and AI.', styles('privacy')));
});

app.get('/impact', (_req, res) => {
  res.send(renderPage('impact', 'Impact map | Solomon Rise &amp; Care Association',
    'Explore SRCA projects and businesses across the Solomon Islands.', styles('impact-map/map') + script('impact-map/map')));
});
app.get('/api/impact-locations', async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await getImpactLocations());
});
app.get('/media/business-photos/:id', async (req, res) => {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(req.params.id)) {
    throw httpError(404, 'Photo not found.');
  }
  const jpeg = await readUpload(req.params.id, true);
  res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).type('image/jpeg').send(jpeg);
});
app.get('/media/site-photos/:id', async (req, res) => {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(req.params.id)) {
    throw httpError(404, 'Photo not found.');
  }
  const { rows: [photo] } = await getPool().query(`SELECT jpeg FROM site_photo_asset
    WHERE photo_id = $1 AND publication_consent_confirmed AND consent_confirmed_on IS NOT NULL
      AND withdrawn_at IS NULL`, [req.params.id]);
  if (!photo) throw httpError(404, 'Photo not found.');
  res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).type('image/jpeg').send(photo.jpeg);
});

app.get('/accountability', async (_req, res) => res.send(await renderEditorial('accountability')));

app.get('/businesses', async (_req, res) => {
  const [businessesHtml, projectsHtml] = await Promise.all([cards(), projectCards()]);
  const body = readView('businesses')
    .replace('{{businessCards}}', () => businessesHtml
      ? `<ul class="profiles-grid" aria-label="Businesses">${businessesHtml}</ul>`
      : '<p>No businesses have been published yet.</p>')
    .replace('{{projectCards}}', () => projectsHtml
      ? `<ul class="profiles-grid" aria-label="Projects">${projectsHtml}</ul>`
      : '<p>No projects have been published yet.</p>');
  res.send(renderPage('businesses', 'Businesses and projects | Solomon Rise &amp; Care Association',
    'Explore SRCA businesses and published projects across the Solomon Islands.', styles('businesses'), body));
});
app.get('/businesses/:id', async (req, res) => {
  const [profile] = await businesses(recordId(req.params.id));
  if (!profile) throw httpError(404, 'Business profile not found.');
  const body = await renderProfile(readView('business-profile'), profile);
  res.send(renderPage('business-profile', `${escapeHtml(profile.name)} | SRCA`,
    escapeHtml(profile.description), styles('businesses'), body));
});

app.get('/projects/:id', async (req, res) => {
  const project = await projectProfile(recordId(req.params.id));
  if (!project) throw httpError(404, 'Project profile not found.');
  const body = renderProjectProfile(readView('project-profile'), project);
  res.send(renderPage('project-profile', `${escapeHtml(project.name)} | SRCA`,
    escapeHtml(project.description), styles('businesses'), body));
});

app.get('/get-involved', async (_req, res) => {
  const body = await renderInquiry(readView('get-involved'));
  res.set('Cache-Control', 'no-store').send(renderPage('get-involved', 'Get involved | Solomon Rise &amp; Care Association',
    'Contact SRCA as a donor, university, or business.', styles('get-involved') + script('get-involved'), body));
});
app.post('/get-involved', async (req, res) => {
  await submitPublicInquiry(req);
  res.redirect(303, '/get-involved/received');
});
app.get('/get-involved/received', (_req, res) => {
  res.send(renderPage('get-involved', 'Inquiry received | SRCA', 'SRCA has received your inquiry.', '',
    '<main id="main-content" class="container section-spacing"><h1>Inquiry received</h1><p>SRCA can contact you using the details you provided.</p><p><a href="/">Return home</a></p></main>'));
});

app.get('/work', async (_req, res) => res.send(await renderEditorial('work')));
app.get('/contact', async (_req, res) => res.send(await renderEditorial('contact')));
for (const slug of ['about', 'education', 'basic-human-needs', 'job-creation']) {
  app.get(canonicalPages[slug], async (_req, res) => res.send(await renderEditorial(slug)));
}

registerAdminRoutes(app, layout);
registerFieldApp(app, { readView, layout });
registerCmsRoutes(app, layout, renderCmsPage);
registerAiTriage(app, layout);
registerAiReplyRoutes(app, layout);
registerUniversityRoutes(app, { readView, renderPage, layout });
registerNewsletterRoutes(app, { readView, renderPage, layout });

// Register the 404 and error handlers after every route so they can catch unmatched requests and
// route failures.
app.use((_req, _res, next) => next(httpError(404, 'Page not found.')));

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const { status, message } = responseError(error);
  if (status >= 500) logServerError(error, 'Site request failed:');
  if (error?.retryAfter) res.set('Retry-After', String(error.retryAfter));
  res.set('Cache-Control', 'no-store').status(status);
  if (/^\/api(?:\/|$)/i.test(req.path)) return res.json({ error: message });
  if (/^\/admin(?:\/|$)/i.test(req.path)) return res.send(staffPage(layout, req, 'Request could not be completed',
    `<p>${escapeHtml(message)}</p><p><a href="/admin">Return to the staff portal</a></p>`));
  return res.send(renderPage('error', 'SRCA', 'SRCA request status', '',
    `<main id="main-content" class="container section-spacing"><h1>${status === 503 ? 'Temporarily unavailable' : 'Request could not be completed'}</h1>
      <p>${escapeHtml(message)}</p><p><a href="/">Return home</a></p></main>`));
});

if (require.main === module) {
  startRateLimitCleanup(getPool);
  startMail(getPool, process.env);
  startNewsletterMail();
  app.listen(port, () => console.log(`SRCA server listening on port ${port}`));
}
module.exports = app;
