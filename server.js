const express = require('express');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const getImpactLocations = require('./impact-locations');

const app = express();
const port = Number(process.env.PORT || 8080);
const publicDirectory = path.join(__dirname, 'public');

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

function renderPage(page, title, description, head = '') {
  const values = {
    title,
    description,
    head,
    header: header
      .replace('{{home-current}}', page === 'home' ? ' aria-current="page"' : '')
      .replace('{{impact-current}}', page === 'impact' ? ' aria-current="page"' : ''),
    main: readView(page),
    footer,
  };
  return layout.replace(/{{(\w+)}}/g, (_, key) => values[key]);
}

const homePage = renderPage('home', 'Solomon Rise &amp; Care Association',
  'Solomon Rise &amp; Care Association helps families in the Solomon Islands access education, clean water, safe shelter, and local jobs.');
const impactPage = renderPage('impact', 'Impact map | Solomon Rise &amp; Care Association',
  'Explore examples of SRCA projects and businesses across the Solomon Islands.',
  '  <link rel="stylesheet" href="/impact-map/map.css">\n  <script src="/impact-map/map.js" defer></script>');

app.get(['/', '/index.html'], (_req, res) => res.send(homePage));
app.get('/impact', (_req, res) => res.send(impactPage));

app.get('/api/impact-locations', async (_req, res) => {
  res.json(await getImpactLocations());
});

app.listen(port, () => {
  console.log(`SRCA server listening on port ${port}`);
});
