const { escapeHtml, httpError } = require('./site-data');
const { responseError, logServerError } = require('./request-errors');
const { checkCsrf, fieldAccess, fieldAppUrl, fieldLoginUrl, fieldSessions, signOutField } = require('./project-auth');
const { fieldPostOrigin, pendingChallenge, beginFieldSignIn, finishFieldSignIn } = require('./field-auth');
const { requirePermission } = require('./staff-permissions');

const head = [
  '<meta name="theme-color" content="#124b78">',
  '<link rel="manifest" href="/field-app.webmanifest">',
  '<link rel="stylesheet" href="/field-app.css">',
].join('\n');
const verifyUrl = fieldAppUrl + 'verify';
const csrfField = req => `<input type="hidden" name="csrf" value="${escapeHtml(req.session.csrf)}">`;
const button = label => `<button class="button field-app-primary" type="submit">${label}</button>`;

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
  function login(res, message = '', status = 200, notice = '') {
    return fieldPage(res.status(status), {
      heading: 'Field staff sign in',
      description: 'Use the staff email and password from your SRCA account.',
      error: message ? `<p class="field-app-message field-app-error" role="alert">${escapeHtml(message)}</p>` : '',
      actions: `<form method="post" action="${fieldLoginUrl}" class="field-app-form">
        <label for="field-email">Staff email</label>
        <input id="field-email" type="email" name="email" autocomplete="username" maxlength="254" required>
        <label for="field-password">Password</label>
        <input id="field-password" type="password" name="password" autocomplete="current-password" maxlength="256" required>
        ${button('Sign in')}
      </form>`,
      note: notice || 'Sign in while you have an internet connection.',
    });
  }
  function verification(req, res, pending, message = '', status = 200) {
    const choosePassword = pending.name === 'NEW_PASSWORD_REQUIRED';
    return fieldPage(res.status(status), {
      heading: choosePassword ? 'Set your password' : 'Check your email',
      description: choosePassword ? 'Choose a permanent password for your SRCA account.'
        : 'Enter the verification code sent to your staff email.',
      error: message ? `<p class="field-app-message field-app-error" role="alert">${escapeHtml(message)}</p>` : '',
      actions: `<form method="post" action="${verifyUrl}" class="field-app-form">
        ${csrfField(req)}
        ${choosePassword
          ? `<label for="field-new">New password</label>
          <input id="field-new" type="password" name="newPassword" autocomplete="new-password" maxlength="256" required>
          <label for="field-confirm">Confirm password</label>
          <input id="field-confirm" type="password" name="confirmPassword" autocomplete="new-password" maxlength="256" required>`
          : `<label for="field-code">Verification code</label>
          <input id="field-code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" pattern="[0-9]{6,8}" required>`}
        ${button(choosePassword ? 'Set password' : 'Verify and sign in')}
      </form>
      <a class="text-link" href="${fieldLoginUrl}">Start sign-in again</a>`,
    });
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
      description: 'Use your organization’s HTTPS address to sign in.',
    });
  });
  app.get(['/admin/field/', '/admin/field/login'], (_req, res) => res.redirect(fieldAppUrl));
  app.get(fieldLoginUrl, (req, res) => login(res, '', 200, req.query.updated === '1'
    ? 'Your password was updated. Sign in with it to verify your email.' : ''));
  app.post(fieldLoginUrl, fieldPostOrigin, fieldSessions, async (req, res) => {
    await beginFieldSignIn(req);
    res.redirect(303, verifyUrl);
  });
  app.get(verifyUrl, fieldSessions, (req, res) => {
    const pending = pendingChallenge(req);
    return pending ? verification(req, res, pending) : res.redirect(fieldLoginUrl);
  });
  app.post(verifyUrl, fieldPostOrigin, fieldSessions, checkCsrf, async (req, res) => {
    const outcome = await finishFieldSignIn(req);
    const nextPage = { 'signed-in': fieldAppUrl, 'password-updated': fieldLoginUrl + '?updated=1', verify: verifyUrl };
    return res.redirect(303, nextPage[outcome]);
  });
  app.get(fieldAppUrl, fieldAccess, requirePermission('visits.create'), (req, res) => fieldPage(res, {
    heading: 'You’re signed in',
    description: 'Your staff account is connected to SRCA Field.',
    actions: `<form method="post" action="${fieldAppUrl}logout" class="field-app-signout">
        ${csrfField(req)}
        <button class="field-app-secondary" type="submit">Sign out</button>
      </form>`,
  }));
  app.post(fieldAppUrl + 'logout', fieldPostOrigin, fieldSessions, checkCsrf, signOutField);
  app.use('/field', (error, req, res, next) => {
    if (res.headersSent) return next(error);
    const { status, message } = responseError(error);
    if (status >= 500) logServerError(error, 'Field sign-in failed:');
    const pending = pendingChallenge(req);
    if (pending && req.path === '/verify' && [400, 429, 503].includes(status)) {
      return verification(req, res, pending, message, status);
    }
    return login(res, message, status);
  });
}

module.exports = { registerFieldApp };

