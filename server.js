const express = require('express');
const path = require('node:path');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { loadEnvFile } = require('node:process');
const { getPool } = require('./db');
const { mountCrm } = require('./crm');
const getImpactLocations = require('./impact-locations');
const { profiles, escapeHtml, renderCards, renderProfile } = require('./business-profiles');

const envFile = path.join(__dirname, '.env');
if (existsSync(envFile)) loadEnvFile(envFile);

const app = express();
const port = Number(process.env.PORT || 8080);
const publicDirectory = path.join(__dirname, 'public');

app.get('/accountability.html', (_req, res) => res.redirect('/accountability'));
app.get('/businesses.html', (_req, res) => res.redirect('/businesses'));
app.get('/get-involved.html', (_req, res) => res.redirect('/get-involved'));
app.use(express.static(publicDirectory));

app.get('/about', (_req, res) => {
  res.sendFile(path.join(publicDirectory, 'about.html'));
});

app.get('/work/basic-human-needs', (_req, res) => {
  res.sendFile(path.join(publicDirectory, 'basic-human-needs.html'));
});

app.get('/work/job-creation', (_req, res) => {
  // Accept the existing extensionless file as well as job-creation.html.
  res.type('html').sendFile('job-creation', {
    root: publicDirectory,
    extensions: ['html'],
  });
});

app.get('/work/education', (_req, res) => {
  res.sendFile(path.join(publicDirectory, 'education.html'));
});

function readView(name) {
  return readFileSync(path.join(__dirname, 'views', name + '.html'), 'utf8');
}

const layout = readView('layout');
const header = readView('header');
const footer = readView('footer');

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
        : page === 'business-profile' ? ' aria-current="location"' : '')
      .replace('{{get-involved-current}}', page === 'get-involved' ? ' aria-current="page"' : '')
      .replace('{{university-projects-current}}', page === 'university-projects' ? ' aria-current="page"' : '')
      .replace('{{accountability-current}}', page === 'accountability' ? ' aria-current="page"' : ''),
    main,
    footer: page === 'contact'
      ? footer.replace('<a href="/contact">', '<a href="/contact" aria-current="page">')
      : footer,
  };
  return layout.replace(/{{(\w+)}}/g, (_, key) => values[key]);
}

const homePage = renderPage('home', 'Solomon Rise &amp; Care Association',
  'Solomon Rise &amp; Care Association helps families in the Solomon Islands access education, clean water, safe shelter, and local jobs.');
const impactPage = renderPage('impact', 'Impact map | Solomon Rise &amp; Care Association',
  'Explore examples of SRCA projects and businesses across the Solomon Islands.',
  '  <link rel="stylesheet" href="/impact-map/map.css">\n  <script src="/impact-map/map.js" defer></script>');

const accountabilityPage = renderPage('accountability', 'Accountability | Solomon Rise &amp; Care Association',
  'Learn how SRCA is funded, what its programs support, and what its reporting page will include.',
  '  <link rel="stylesheet" href="/accountability.css">');
const businessAssets = '  <link rel="stylesheet" href="/businesses.css">';
const businessesPage = renderPage('businesses', 'Our businesses and projects | Solomon Rise &amp; Care Association',
  'Explore sample SRCA business and project profiles and their sustainability progress.', businessAssets,
  readView('businesses').replace('{{profileCards}}', renderCards()));
const profileTemplate = readView('business-profile');
const inquiryPage = renderPage('get-involved', 'Get involved | Solomon Rise &amp; Care Association',
  'Send an inquiry to Solomon Rise &amp; Care Association.',
  '  <link rel="stylesheet" href="/get-involved.css">\n  <link rel="stylesheet" href="/inquiry-fields.css">\n  <script src="/inquiry-fields.js" defer></script>\n  <script src="/get-involved.js" defer></script>');

app.get(['/', '/index.html'], (_req, res) => res.send(homePage));
app.get('/impact', (_req, res) => res.send(impactPage));
app.get('/accountability', (_req, res) => res.send(accountabilityPage));
app.get('/businesses', (_req, res) => res.send(businessesPage));
app.get('/businesses/:slug', (req, res) => {
  const profile = profiles.find(item => item.slug === req.params.slug);
  if (!profile) return res.status(404).send('Profile not found.');
  return res.send(renderPage('business-profile', `${escapeHtml(profile.name)} | SRCA`,
    escapeHtml(profile.description), businessAssets, renderProfile(profileTemplate, profile)));
});
app.get('/get-involved', (_req, res) => res.send(inquiryPage));
const projectBoardAssets = '  <link rel="stylesheet" href="/university-projects.css">\n  <script src="/university-projects.js" defer></script>';
const projectBoard = renderPage('university-projects', 'University project board | SRCA',
  'Explore sample challenges and try the student team application workflow.', projectBoardAssets);
const projectReview = renderPage('university-project-review', 'Project application review demo | SRCA',
  'Preview rubric scoring and milestone review for university projects.', projectBoardAssets);
app.get('/university-projects', (_req, res) => res.send(projectBoard));
app.get('/admin/university-projects', (_req, res) => res.send(projectReview));
const workPage = renderPage('work', 'Our work | Solomon Rise &amp; Care Association',
  'Explore SRCA’s work in education, basic human needs, and job creation in the Solomon Islands.',
  '  <link rel="stylesheet" href="/our-work.css">');
app.get('/work', (_req, res) => res.send(workPage));
const contactPage = renderPage('contact', 'Contact | Solomon Rise &amp; Care Association',
  'Find the phone numbers, email address, office address, and postal address for SRCA in Honiara.',
  '  <link rel="stylesheet" href="/contact.css">');
app.get('/contact', (_req, res) => res.send(contactPage));

app.get('/api/impact-locations', async (_req, res) => {
  res.json(await getImpactLocations());
});

app.get('/about', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'about.html'));
});
app.get('/work/basic-human-needs', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'basic-human-needs.html'));
});

async function checkDatabaseConnection() {
  if (!process.env.PGHOST) return;

  try {
    const { rows } = await getPool().query('SELECT current_database() AS database');
    console.log('Connected to PostgreSQL database:', rows[0].database);
  } catch (error) {
    console.error('Database connection failed:', error.code || error.message);
  }
}

function exportPreview(pageName, page) {
  const preview = page
    .replace(/((?:href|src)=")\/(?!\/)([^"]*)"/g, (attribute, prefix, target) => {
      if (target.startsWith('assets/') || ['site.css', 'site.js', pageName + '.css', pageName + '.js'].includes(target)) {
        return prefix + target + '"';
      }
      if (target === pageName) return prefix + pageName + '.html"';
      return prefix + `http://localhost:${port}/${target}"`;
    });
  writeFileSync(path.join(__dirname, 'public', pageName + '.html'),
    preview.replace('<!doctype html>', `<!doctype html>\n<!-- Generated by node server.js --export-${pageName}. Edit views/${pageName}.html. -->`));
}

const startCrm = mountCrm(app, getPool, renderPage);

if (process.argv.includes('--export-accountability')) {
  exportPreview('accountability', accountabilityPage);
} else if (process.argv.includes('--export-businesses')) {
  exportPreview('businesses', businessesPage);
} else if (process.argv.includes('--export-get-involved')) {
  exportPreview('get-involved', inquiryPage);
} else {
  app.listen(port, () => {
    console.log(`SRCA server listening on port ${port}`);
    void checkDatabaseConnection();
    startCrm();
  });
}
