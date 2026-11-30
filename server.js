const express = require('express');
const path = require('node:path');

const app = express();
const port = Number(process.env.PORT || 8080);

app.use(express.static(path.join(__dirname, 'public')));

app.listen(port, () => {
  console.log(`SRCA server listening on port ${port}`);
});
app.get('/about', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'about.html'));
});
app.get('/work/basic-human-needs', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'basic-human-needs.html'));
});