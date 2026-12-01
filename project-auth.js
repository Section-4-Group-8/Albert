const { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } = require('node:crypto');
const session = require('express-session');
const PgStore = require('connect-pg-simple')(session);
const { getPool } = require('./db');
const { httpError } = require('./site-data');

const boardUrl = '/university-projects';
const reviewUrl = '/admin/university-projects';
const cookieName = 'srca.sid';
const randomToken = () => randomBytes(32).toString('base64url');
let sessionMiddleware;
let keys;

function settings() {
  const { SRCA_SITE_ORIGIN, COGNITO_DOMAIN, COGNITO_ISSUER, COGNITO_CLIENT_ID, COGNITO_CLIENT_SECRET, SRCA_SESSION_SECRET } = process.env;
  if (!SRCA_SITE_ORIGIN || !COGNITO_DOMAIN || !COGNITO_ISSUER || !COGNITO_CLIENT_ID || !SRCA_SESSION_SECRET) {
    throw httpError(503, 'Sign-in is temporarily unavailable.');
  }
  const origin = new URL(SRCA_SITE_ORIGIN);
  const localHttp = origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname);
  if ((!localHttp && origin.protocol !== 'https:') || origin.origin !== SRCA_SITE_ORIGIN
      || !/^https:\/\/[^/?#@]+$/.test(COGNITO_DOMAIN) || !/^https:\/\/[^/?#@]+\/[\w-]+$/.test(COGNITO_ISSUER)
      || SRCA_SESSION_SECRET.length < 32) {
    throw httpError(503, 'Sign-in configuration is incomplete.');
  }
  return {
    origin: origin.origin, secure: !localHttp, domain: COGNITO_DOMAIN, issuer: COGNITO_ISSUER,
    clientId: COGNITO_CLIENT_ID, clientSecret: COGNITO_CLIENT_SECRET, sessionSecret: SRCA_SESSION_SECRET,
    callbackUrl: origin.origin + '/auth/callback',
  };
}

function sessions(req, res, next) {
  const config = settings();
  res.set('Cache-Control', 'no-store');
  sessionMiddleware ??= session({
    name: cookieName,
    secret: config.sessionSecret,
    store: new PgStore({ pool: getPool(), tableName: 'site_session', schemaName: 'public' }),
    saveUninitialized: false,
    resave: false,
    cookie: { httpOnly: true, secure: config.secure, sameSite: 'lax', maxAge: 60 * 60 * 1000 },
  });
  return sessionMiddleware(req, res, next);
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
      || !sameToken(claims.nonce, nonce) || typeof claims.sub !== 'string' || !claims.sub) {
    throw httpError(401, 'Sign-in could not be verified.');
  }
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
  }
  const key = keys.byId.get(header.kid);
  if (!key || !verify('RSA-SHA256', Buffer.from(parts.slice(0, 2).join('.')), key, Buffer.from(parts[2], 'base64url'))) {
    throw httpError(401, 'Sign-in could not be verified.');
  }
  return {
    sub: claims.sub,
    exp: claims.exp,
    email: claims.email_verified === true && typeof claims.email === 'string' ? claims.email : null,
  };
}

async function start(req, res, destination) {
  const config = settings();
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
  res.redirect(url.href);
}

async function callback(req, res) {
  const pending = req.session.login;
  if (!pending || pending.expires <= Date.now() || !sameToken(req.query.state, pending.state)
      || typeof req.query.code !== 'string') {
    throw httpError(401, 'Sign-in expired or was canceled. Start sign-in again.');
  }
  delete req.session.login;
  await sessionCall(req, 'save');
  const config = settings();
  const body = new URLSearchParams({
    grant_type: 'authorization_code', code: req.query.code, code_verifier: pending.verifier,
    redirect_uri: config.callbackUrl, client_id: config.clientId,
  });
  if (config.clientSecret) body.set('client_secret', config.clientSecret);
  const response = await fetch(config.domain + '/oauth2/token', {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw httpError(401, 'Sign-in could not be completed. Start sign-in again.');
  const { id_token: token } = await response.json();
  const identity = await checkIdToken(token, pending.nonce, config);
  await sessionCall(req, 'regenerate');
  req.session.identity = identity;
  req.session.csrf = randomToken();
  await sessionCall(req, 'save');
  res.redirect(pending.destination);
}

function signedIn(req, res, next) {
  const identity = req.session.identity;
  if (!identity || identity.exp * 1000 <= Date.now()) {
    if (req.method === 'GET') {
      if (req.path.startsWith('/admin')) return res.redirect('/staff/login');
      const params = new URLSearchParams();
      if (typeof req.query.opportunity === 'string') params.set('opportunity', req.query.opportunity);
      return res.redirect('/university-projects/sign-in' + (params.size ? '?' + params : ''));
    }
    throw httpError(401, 'Sign in again and retry your change.');
  }
  req.identity = identity;
  next();
}

async function staffOnly(req, _res, next) {
  const { rows: [staff] } = await getPool().query(`
    SELECT staff_id FROM staff_user
    WHERE identity_provider_subject = $1 AND active AND role IN ('admin', 'editor')
  `, [req.identity.sub]);
  if (!staff) throw httpError(403, 'A reviewer account is required to access this page.');
  req.staffId = staff.staff_id;
  next();
}

function checkCsrf(req, _res, next) {
  if (!sameToken(req.body?.csrf, req.session.csrf)) throw httpError(403, 'Reload the form before submitting.');
  next();
}

function registerAuth(app) {
  app.get('/university-projects/sign-in', sessions, (req, res) => {
    const selected = typeof req.query.opportunity === 'string' && /^[1-9]\d{0,18}$/.test(req.query.opportunity)
      ? '?opportunity=' + req.query.opportunity : '';
    return start(req, res, boardUrl + '/team' + selected);
  });
  app.get('/staff/login', sessions, (req, res) => start(req, res, reviewUrl));
  app.get('/auth/callback', sessions, callback);
  app.post('/auth/logout', sessions, signedIn, checkCsrf, async (req, res) => {
    const config = settings();
    await sessionCall(req, 'destroy');
    res.clearCookie(cookieName, { secure: config.secure, httpOnly: true, sameSite: 'lax' });
    const url = new URL('/logout', config.domain);
    url.search = new URLSearchParams({ client_id: config.clientId, logout_uri: config.origin + boardUrl }).toString();
    res.redirect(303, url.href);
  });
}

module.exports = { checkCsrf, registerAuth, sessions, signedIn, staffOnly };
