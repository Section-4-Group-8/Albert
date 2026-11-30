const express = require('express');
const path = require('node:path');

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

app.listen(port, () => {
  console.log(`SRCA server listening on port ${port}`);
});
