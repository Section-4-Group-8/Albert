const { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } = require('node:crypto');
const session = require('express-session');
const PgStore = require('connect-pg-simple')(session);
const { getPool } = require('./db');
const { httpError } = require('./site-data');
const { can, requirePermission } = require('./staff-permissions');

const boardUrl = '/university-projects';
const fieldAppUrl = '/field/';
const fieldLoginUrl = fieldAppUrl + 'login';
const fieldCallbackPath = fieldAppUrl + 'auth/callback';
const fieldSignedOutUrl = fieldAppUrl + 'signed-out';
const cookieName = 'srca.sid';
const staffCookieName = 'srca.staff.sid';
const fieldCookieName = 'srca.field.sid';
const randomToken = () => randomBytes(32).toString('base64url');
const sessionMiddleware = new Map();
const keysByIssuer = new Map();

function settings(staff = false) {
  const { SRCA_SITE_ORIGIN, SRCA_SESSION_SECRET } = process.env;
  const prefix = staff ? 'STAFF_COGNITO_' : 'COGNITO_';
  const domain = process.env[prefix + 'DOMAIN'];
  const issuer = process.env[prefix + 'ISSUER'];
  const clientId = process.env[prefix + 'CLIENT_ID'];
  const clientSecret = process.env[prefix + 'CLIENT_SECRET'];
  if (!SRCA_SITE_ORIGIN || !domain || !issuer || !clientId || !SRCA_SESSION_SECRET) {
    throw httpError(503, 'Sign-in is temporarily unavailable.');
  }
  const origin = new URL(SRCA_SITE_ORIGIN);
  const localHttp = origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname);
  if ((!localHttp && origin.protocol !== 'https:') || origin.origin !== SRCA_SITE_ORIGIN
      || !/^https:\/\/[^/?#@]+$/.test(domain) || !/^https:\/\/[^/?#@]+\/[\w-]+$/.test(issuer)
      || (staff && (issuer === process.env.COGNITO_ISSUER || domain === process.env.COGNITO_DOMAIN))
      || SRCA_SESSION_SECRET.length < 32) {
    throw httpError(503, 'Sign-in configuration is incomplete.');
  }
  return {
    origin: origin.origin, secure: !localHttp, domain, issuer,
    clientId, clientSecret, sessionSecret: SRCA_SESSION_SECRET,
    callbackUrl: origin.origin + (staff ? '/admin/auth/callback' : '/auth/callback'),
  };
}

// The board, staff portal, and field app use separate session cookies. Staff and field sign-in
// share the staff Cognito configuration.
function sessionFor(req, res, next, staff, name = staff ? staffCookieName : cookieName) {
  const config = settings(staff);
  const cookiePath = name === fieldCookieName ? '/field' : staff ? '/admin' : '/';
  res.set('Cache-Control', 'no-store');
  if (!sessionMiddleware.has(name)) sessionMiddleware.set(name, session({
    name,
    secret: config.sessionSecret,
    store: new PgStore({ pool: getPool(), tableName: 'site_session', schemaName: 'public' }),
    saveUninitialized: false,
    resave: false,
    cookie: { path: cookiePath, httpOnly: true, secure: config.secure, sameSite: 'lax',
      maxAge: name === fieldCookieName ? 12 * 60 * 60 * 1000 : 60 * 60 * 1000 },
    rolling: name === fieldCookieName,
  }));
  return sessionMiddleware.get(name)(req, res, next);
}

const sessions = (req, res, next) => sessionFor(req, res, next, false);
const staffSessions = (req, res, next) => sessionFor(req, res, next, true);
const fieldSessions = (req, res, next) => sessionFor(req, res, next, true, fieldCookieName);
function fieldStaffConfig() {
  const config = settings(true);
  return { ...config, callbackUrl: config.origin + fieldCallbackPath };
}

function sameToken(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string' || actual.length !== expected.length) return false;
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

function sessionCall(req, method) {
  return new Promise((resolve, reject) => req.session[method](error => error ? reject(error) : resolve()));
}

async function checkIdToken(token, nonce, config) {
  if (typeof token !== 'string') throw httpError(401, 'Sign-in could not be verified.');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) {
    throw httpError(401, 'Sign-in could not be verified.');
  }
  let header;
  let claims;
  try {
    [header, claims] = parts.slice(0, 2).map(part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')));
  } catch {
    throw httpError(401, 'Sign-in could not be verified.');
  }
  const now = Math.floor(Date.now() / 1000);
  if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string'
      || claims.iss !== config.issuer || claims.aud !== config.clientId || claims.token_use !== 'id'
      || !Number.isInteger(claims.exp) || claims.exp <= now || !Number.isInteger(claims.iat) || claims.iat > now + 60
      || (claims.nbf != null && (!Number.isInteger(claims.nbf) || claims.nbf > now))
      || (nonce && !sameToken(claims.nonce, nonce)) || typeof claims.sub !== 'string' || !claims.sub) {
    throw httpError(401, 'Sign-in could not be verified.');
  }
  let keys = keysByIssuer.get(config.issuer);
  if (!keys || keys.expires < Date.now() || (!keys.byId.has(header.kid) && keys.refreshAfter < Date.now())) {
    const response = await fetch(config.issuer + '/.well-known/jwks.json', {
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw httpError(503, 'Sign-in verification is temporarily unavailable.');
    const { keys: jwks } = await response.json();
    keys = {
      byId: new Map(jwks.filter(key => key.kty === 'RSA' && key.alg === 'RS256' && key.use === 'sig')
        .map(key => [key.kid, createPublicKey({ key, format: 'jwk' })])),
      expires: Date.now() + 60 * 60 * 1000,
      refreshAfter: Date.now() + 30 * 1000,
    };
    keysByIssuer.set(config.issuer, keys);
  }
  const key = keys.byId.get(header.kid);
  if (!key || !verify('RSA-SHA256', Buffer.from(parts.slice(0, 2).join('.')), key, Buffer.from(parts[2], 'base64url'))) {
    throw httpError(401, 'Sign-in could not be verified.');
  }
  return {
    sub: claims.sub,
    exp: claims.exp,
    authenticatedAt: claims.auth_time,
    email: claims.email_verified === true && typeof claims.email === 'string' ? claims.email : null,
  };
}

// Save the OAuth state, nonce, and PKCE verifier before sending the browser to Cognito.
async function start(req, res, destination, config, promptForLogin = false) {
  const pending = { state: randomToken(), nonce: randomToken(), verifier: randomToken(), destination, expires: Date.now() + 600000 };
  req.session.login = pending;
  await sessionCall(req, 'save');
  const url = new URL('/oauth2/authorize', config.domain);
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.callbackUrl, response_type: 'code',
    scope: 'openid email', state: pending.state, nonce: pending.nonce,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'),
  }).toString();
  if (promptForLogin) url.searchParams.set('prompt', 'login');
  res.redirect(url.href);
}

async function callback(req, res, config, permission, keepRefreshToken = false) {
  const pending = req.session.login;
  if (!pending || pending.expires <= Date.now() || !sameToken(req.query.state, pending.state)
      || typeof req.query.code !== 'string') {
    throw httpError(401, 'Sign-in expired or was canceled. Start sign-in again.');
  }
  delete req.session.login;
  await sessionCall(req, 'save');
  const body = new URLSearchParams({
    grant_type: 'authorization_code', code: req.query.code, code_verifier: pending.verifier,
    redirect_uri: config.callbackUrl, client_id: config.clientId,
  });
  if (config.clientSecret) body.set('client_secret', config.clientSecret);
  const response = await fetch(config.domain + '/oauth2/token', {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw httpError(401, 'Sign-in could not be completed. Start sign-in again.');
  const tokens = await response.json();
  const identity = await checkIdToken(tokens.id_token, pending.nonce, config);
  if (permission) {
    const account = await findStaff(identity);
    if (!can(account, permission)) throw httpError(403, 'Use a verified email on an active staff invitation.');
  }
  // Start a fresh session after confirming the identity and any required staff permission.
  await sessionCall(req, 'regenerate');
  req.session.identity = identity;
  if (keepRefreshToken && typeof tokens.refresh_token === 'string') {
    req.session.refreshToken = tokens.refresh_token;
  }
  req.session.csrf = randomToken();
  await sessionCall(req, 'save');
  res.redirect(pending.destination);
}

function signedIn(req, res, next) {
  const identity = req.session.identity;
  if (!identity || !Number.isInteger(identity.exp) || identity.exp * 1000 <= Date.now()) {
    if (req.method === 'GET') {
      const params = new URLSearchParams();
      if (typeof req.query.opportunity === 'string') params.set('opportunity', req.query.opportunity);
      return res.redirect('/university-projects/sign-in' + (params.size ? '?' + params : ''));
    }
    throw httpError(401, 'Sign in again and retry your change.');
  }
  req.identity = identity;
  next();
}

// Read the current staff role and account status on protected requests so changes take effect on
// existing sessions.
async function findStaff(identity) {
  if (!identity?.email) return null;
  const { rows: [staff] } = await getPool().query(`
    SELECT staff_id, role FROM staff_user
    WHERE identity_provider_subject = $1 AND email_normalized = $2 AND active
      AND (credentials_reset_at IS NULL OR to_timestamp($3::double precision) >= credentials_reset_at)
  `, [identity.sub, identity.email.trim().toLowerCase(), Number.isInteger(identity.authenticatedAt) ? identity.authenticatedAt : null]);
  return staff;
}

async function staffSignedIn(req, res, next, loginUrl, permission) {
  const identity = req.session.identity;
  if (!identity || !Number.isInteger(identity.exp) || identity.exp * 1000 <= Date.now()) {
    if (req.method === 'GET' || req.method === 'HEAD') return res.redirect(loginUrl);
    throw httpError(401, 'Sign in again and retry your change.');
  }
  const staff = await findStaff(identity);
  if (!can(staff, permission)) throw httpError(403, 'Your staff account does not have access to this area.');
  req.staff = staff;
  req.staffId = staff.staff_id;
  next();
}

const adminOnly = requirePermission('staff.manage');

// Refresh the field identity before it expires so a queued upload can continue under the same
// account.
async function refreshFieldIdentity(req) {
  const current = req.session.identity;
  if (current?.exp * 1000 > Date.now() + 60_000) return;
  const refreshToken = req.session.refreshToken;
  if (!refreshToken) throw httpError(401, 'Reconnect and sign in again to sync field entries.');
  const config = fieldStaffConfig();
  const body = new URLSearchParams({
    grant_type: 'refresh_token', client_id: config.clientId, refresh_token: refreshToken,
  });
  if (config.clientSecret) body.set('client_secret', config.clientSecret);
  let response;
  try {
    response = await fetch(config.domain + '/oauth2/token', {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw httpError(503, 'Connection unavailable. Field entries remain saved on this phone.');
  }
  if (!response.ok) throw httpError(401, 'Reconnect and sign in again to sync field entries.');
  const tokens = await response.json();
  const identity = await checkIdToken(tokens.id_token, null, config);
  if (!current?.sub || identity.sub !== current.sub) {
    throw httpError(401, 'Reconnect and sign in again to sync field entries.');
  }
  req.session.identity = identity;
  if (typeof tokens.refresh_token === 'string') req.session.refreshToken = tokens.refresh_token;
  await sessionCall(req, 'save');
}

function staffAccessFor(loginUrl, permission, name = staffCookieName, loadSession = staffSessions, beforeAuthorize = null) {
  return (req, res, next) => {
    if (!req.headers.cookie?.split(';').some(cookie => cookie.trimStart().startsWith(name + '='))) {
      if (req.method === 'GET' || req.method === 'HEAD') return res.redirect(loginUrl);
      throw httpError(401, 'Sign in again and retry your change.');
    }
    return loadSession(req, res, error => {
      if (error) return next(error);
      Promise.resolve(beforeAuthorize?.(req))
        .then(() => staffSignedIn(req, res, next, loginUrl, permission)).catch(next);
    });
  };
}

const staffAccess = staffAccessFor('/admin/login', 'portal.read');
const fieldAccess = staffAccessFor(fieldLoginUrl, 'field.access', fieldCookieName, fieldSessions, refreshFieldIdentity);

function checkCsrf(req, _res, next) {
  if (!sameToken(req.body?.csrf, req.session.csrf)) throw httpError(403, 'Reload the form before submitting.');
  next();
}

function registerAuth(app) {
  app.get('/university-projects/sign-in', sessions, (req, res) => {
    const selected = typeof req.query.opportunity === 'string' && /^[1-9]\d{0,18}$/.test(req.query.opportunity)
      ? '?opportunity=' + req.query.opportunity : '';
    return start(req, res, boardUrl + '/team' + selected, settings());
  });
  app.get('/auth/callback', sessions, (req, res) => callback(req, res, settings()));
  app.post('/auth/logout', sessions, signedIn, checkCsrf, async (req, res) => {
    const config = settings();
    await sessionCall(req, 'destroy');
    res.clearCookie(cookieName, { secure: config.secure, httpOnly: true, sameSite: 'lax' });
    const url = new URL('/logout', config.domain);
    url.search = new URLSearchParams({ client_id: config.clientId, logout_uri: config.origin + boardUrl }).toString();
    res.redirect(303, url.href);
  });
}

function registerStaffAuth(app) {
  app.get('/staff/login', (_req, res) => res.redirect('/admin/login'));
  app.get('/admin/auth/start', (req, res, next) => {
    if (req.query.app === 'field') return res.redirect(fieldLoginUrl);
    next();
  }, staffSessions, (req, res) => start(req, res, '/admin', settings(true), true));
  app.get('/admin/auth/callback', staffSessions, (req, res) => callback(req, res, settings(true), 'portal.read'));
  app.post('/admin/logout', staffSessions, checkCsrf, async (req, res) => {
    const config = settings(true);
    await sessionCall(req, 'destroy');
    res.clearCookie(staffCookieName, { path: '/admin', secure: config.secure, httpOnly: true, sameSite: 'lax' });
    const url = new URL('/logout', config.domain);
    const destination = '/admin/login';
    url.search = new URLSearchParams({ client_id: config.clientId, logout_uri: config.origin + destination }).toString();
    res.redirect(303, url.href);
  });
}

function fieldPostOrigin(req, _res, next) {
  const config = fieldStaffConfig();
  if (req.get('Origin') !== config.origin || (config.secure && !req.secure)) {
    throw httpError(403, 'Open SRCA Field on its secure address and sign in again.');
  }
  next();
}

function registerFieldAuth(app) {
  app.get(fieldLoginUrl, fieldSessions, (req, res) => start(req, res, fieldAppUrl, fieldStaffConfig(), true));
  app.get(fieldCallbackPath, fieldSessions, (req, res) => callback(req, res, fieldStaffConfig(), 'field.access', true));
  app.post(fieldAppUrl + 'logout', fieldPostOrigin, fieldSessions, checkCsrf, async (req, res) => {
    const config = fieldStaffConfig();
    await sessionCall(req, 'destroy');
    res.clearCookie(fieldCookieName, { path: '/field', secure: config.secure, httpOnly: true, sameSite: 'lax' });
    const url = new URL('/logout', config.domain);
    url.search = new URLSearchParams({ client_id: config.clientId, logout_uri: config.origin + fieldSignedOutUrl }).toString();
    // Older installed workspaces expect a same-origin redirect after sign-out.
    if (req.get('Accept') !== 'application/json') return res.redirect(303, fieldSignedOutUrl);
    // The workspace clears its offline account before navigating to Cognito.
    return res.json({ url: url.href });
  });
}

module.exports = {
  adminOnly, checkCsrf, registerAuth, registerStaffAuth, sessions, signedIn, staffAccess,
  fieldAccess, fieldAppUrl, fieldLoginUrl, fieldSignedOutUrl, fieldPostOrigin, registerFieldAuth,
};
