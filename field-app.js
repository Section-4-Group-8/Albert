const { escapeHtml } = require('./site-data');
const { fieldAccess, fieldAppUrl, fieldLoginUrl } = require('./project-auth');
const { requirePermission } = require('./staff-permissions');

const head = [
  '<meta name="theme-color" content="#124b78">',
  '<link rel="manifest" href="/field-app.webmanifest">',
  '<link rel="stylesheet" href="/field-app.css">',
].join('\n');

function registerFieldApp(app, { readView, renderPage }) {
  const view = readView('field-app');
  function fieldPage(res, values) {
    const body = view.replace(/{{(\w+)}}/g, (_, key) => values[key]);
    return res.send(renderPage('field-app', 'SRCA Field | Solomon Rise &amp; Care Association',
      'Field staff sign-in for Solomon Rise &amp; Care Association.', head, body));
  }

  app.get('/field', (_req, res) => res.redirect(fieldAppUrl));
  app.get(fieldLoginUrl, (_req, res) => fieldPage(res, {
    heading: 'Field staff sign in',
    description: 'Use your staff email, password, and the code sent to your inbox.',
    actions: '<a class="button field-app-primary" href="/admin/auth/start?app=field">Continue to sign in</a>',
    note: 'Sign in while you have an internet connection.',
  }));
  app.get(fieldAppUrl, fieldAccess, requirePermission('visits.create'), (req, res) => fieldPage(res, {
    heading: 'You’re signed in',
    description: 'Your staff account is connected to SRCA Field.',
    actions: `<a class="button field-app-primary" href="/admin/visits">Open staff visits</a>
      <form method="post" action="/admin/logout" class="field-app-signout">
        <input type="hidden" name="app" value="field">
        <input type="hidden" name="csrf" value="${escapeHtml(req.session.csrf)}">
        <button class="field-app-secondary" type="submit">Sign out</button>
      </form>`,
    note: '',
  }));
}

module.exports = { registerFieldApp };

