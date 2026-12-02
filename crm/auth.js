const { createHash, randomBytes } = require('node:crypto');
const expressSession = require('express-session');
const PgStore = require('connect-pg-simple')(expressSession);
const rules = require('./rules');

function configuration(env) {
  const { CRM_ORIGIN, CRM_COGNITO_DOMAIN, CRM_COGNITO_CLIENT_ID, CRM_SESSION_SECRET } = env;
  if (!CRM_ORIGIN || !CRM_COGNITO_DOMAIN || !CRM_COGNITO_CLIENT_ID || CRM_SESSION_SECRET?.length < 32 || !CRM_SESSION_SECRET) {
    return null;
  }
  const origin = officialOrigin(CRM_ORIGIN, true);
  const domain = officialOrigin(CRM_COGNITO_DOMAIN, false);
  return {
    origin, domain, clientId: CRM_COGNITO_CLIENT_ID, secret: CRM_SESSION_SECRET,
    secure: new URL(origin).protocol === 'https:',
  };
}

function officialOrigin(url, allowLoopback) {
  const parsed = new URL(url);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash ||
      (parsed.protocol !== 'https:' && !(allowLoopback && loopback && parsed.protocol === 'http:'))) {
    throw new Error('CRM origins must be HTTPS origins. Localhost is allowed for development.');
  }
  return parsed.origin;
}

function makeAuth(getPool, config) {
  let sessionMiddleware;
  function session(req, res, next) {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'same-origin' });
    if (!config) return next();
    if (!sessionMiddleware) {
      sessionMiddleware = expressSession({
        store: new PgStore({ pool: getPool(), schemaName: 'srca', tableName: 'crm_session' }),
        name: config.secure ? '__Host-srca-crm' : 'srca-crm-dev',
        secret: config.secret,
        saveUninitialized: false, resave: false,
        cookie: { httpOnly: true, secure: config.secure, sameSite: 'lax', maxAge: 8 * 60 * 60 * 1000 },
      });
    }
    return sessionMiddleware(req, res, next);
  }

  async function begin(req, res) {
    if (!config) rules.fail(503, 'CRM sign-in is not configured yet.');
    if (config.secure && !req.secure) return res.redirect(302, config.origin + '/crm/sign-in');
    await rules.rateLimit(getPool(), 'sign-in', req.ip || 'unknown', 30, 15);
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    req.session.oauth = { state, verifier, time: Date.now() };
    await sessionCall(req.session, 'save');
    const target = new URL('/oauth2/authorize', config.domain);
    target.search = new URLSearchParams({
      response_type: 'code', client_id: config.clientId, redirect_uri: config.origin + '/crm/callback',
      scope: 'openid email', state, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    return res.redirect(302, target.href);
  }

  async function finish(req, res) {
    if (!config) rules.fail(503, 'CRM sign-in is not configured yet.');
    const pending = req.session.oauth;
    delete req.session.oauth;
    await sessionCall(req.session, 'save');
    if (!pending || Date.now() - pending.time > 600000 || pending.state !== req.query.state ||
        typeof req.query.code !== 'string' || req.query.code.length > 4096) {
      rules.fail(400, 'Sign-in expired or was cancelled. Open /crm and start again.');
    }
    const token = await fetch(new URL('/oauth2/token', config.domain), {
      method: 'POST', body: new URLSearchParams({
        grant_type: 'authorization_code', client_id: config.clientId, code: req.query.code,
        redirect_uri: config.origin + '/crm/callback', code_verifier: pending.verifier,
      }),
      redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (!token.ok) rules.fail(401, 'Sign-in could not be verified. Please try again.');
    const { access_token: accessToken } = await token.json();
    if (typeof accessToken !== 'string' || !accessToken) rules.fail(401, 'Sign-in could not be verified.');
    const response = await fetch(new URL('/oauth2/userInfo', config.domain), {
      headers: { Authorization: 'Bearer ' + accessToken }, redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) rules.fail(401, 'Sign-in could not be verified. Please try again.');
    const identity = await response.json();
    if (identity.email_verified !== true && identity.email_verified !== 'true') {
      rules.fail(403, 'Verify your email address before opening the CRM.');
    }
    const address = rules.email(identity.email);
    const subject = 'cognito:' + rules.text(identity.sub, 'Account identifier', 200, true);
    const actor = await rules.transaction(getPool(), async client => {
      const existing = await client.query(
        `SELECT staff_id,email,identity_provider_subject,active FROM srca.staff_user
         WHERE email=$1 OR identity_provider_subject=$2 FOR UPDATE`, [address, subject]
      );
      if (existing.rows.length) {
        const person = existing.rows.find(row => row.email === address);
        if (!person?.active || (person.identity_provider_subject !== subject &&
            person.identity_provider_subject !== 'pending:' + address)) {
          rules.fail(403, 'This account does not have access to the CRM.');
        }
        await client.query('UPDATE srca.staff_user SET identity_provider_subject=$2 WHERE staff_id=$1',
          [person.staff_id, subject]);
        return person.staff_id;
      }
      const { rows } = await client.query(
        `INSERT INTO srca.staff_user (identity_provider_subject,email,role) VALUES ($1,$2,'viewer')
         ON CONFLICT (email) DO NOTHING RETURNING staff_id`, [subject, address]
      );
      if (!rows.length) rules.fail(409, 'Please try signing in again.');
      return rows[0].staff_id;
    });
    await sessionCall(req.session, 'regenerate');
    req.session.actor = actor;
    req.session.csrf = randomBytes(32).toString('base64url');
    await sessionCall(req.session, 'save');
    return res.redirect(303, '/crm');
  }

  async function loadActor(req, _res, next) {
    if (!config) rules.fail(503, 'CRM sign-in is not configured yet.');
    if (!req.session?.actor) rules.fail(401, 'Sign in to open the CRM.');
    const { rows } = await getPool().query(
      'SELECT staff_id,email,role FROM srca.staff_user WHERE staff_id=$1 AND active', [req.session.actor]
    );
    if (!rows.length) rules.fail(403, 'This account no longer has access to the CRM.');
    req.actor = rows[0];
    next();
  }

  function checkCsrf(req, _res, next) {
    if (!['GET','HEAD','OPTIONS'].includes(req.method) &&
        (req.get('Origin') !== config.origin || !req.session.csrf || req.get('X-CSRF-Token') !== req.session.csrf)) {
      rules.fail(403, 'Reload the CRM and try again.');
    }
    next();
  }

  async function logout(req, res) {
    await sessionCall(req.session, 'destroy');
    res.clearCookie(config.secure ? '__Host-srca-crm' : 'srca-crm-dev',
      { path: '/', httpOnly: true, secure: config.secure, sameSite: 'lax' });
    const target = new URL('/logout', config.domain);
    target.search = new URLSearchParams({ client_id: config.clientId, logout_uri: config.origin + '/crm' });
    res.json({ redirect: target.href });
  }
  return { session, begin, finish, loadActor, checkCsrf, logout };
}

function sessionCall(session, method) {
  return new Promise((resolve, reject) => session[method](error => error ? reject(error) : resolve()));
}

module.exports = { configuration, makeAuth };

