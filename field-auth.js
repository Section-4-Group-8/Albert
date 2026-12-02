const { createHmac, randomBytes } = require('node:crypto');
const { httpError } = require('./site-data');
const { fieldStaffConfig, verifyFieldIdentity, findStaff, sessionCall } = require('./project-auth');
const { can } = require('./staff-permissions');

const emailChallenges = { EMAIL_MFA: 'EMAIL_MFA_CODE', EMAIL_OTP: 'EMAIL_OTP_CODE' };
const newPassword = 'NEW_PASSWORD_REQUIRED';
const challengeTime = 5 * 60 * 1000;

function fieldPostOrigin(req, _res, next) {
  const config = fieldStaffConfig();
  if (req.get('Origin') !== config.origin || (config.secure && !req.secure)) {
    throw httpError(403, 'Open SRCA Field on its secure address and sign in again.');
  }
  next();
}

function credentials(config, username) {
  const values = { USERNAME: username };
  if (config.clientSecret) {
    values.SECRET_HASH = createHmac('sha256', config.clientSecret)
      .update(username + config.clientId).digest('base64');
  }
  return values;
}

async function cognito(config, action, input) {
  const region = /^(?:issuer-)?cognito-idp\.([a-z0-9-]+)\.amazonaws\.com$/.exec(new URL(config.issuer).hostname)?.[1];
  if (!region) throw httpError(503, 'Field sign-in configuration is incomplete.');
  let result;
  let body;
  try {
    result = await fetch(`https://cognito-idp.${region}.amazonaws.com/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-amz-json-1.1',
        'X-Amz-Target': 'AWSCognitoIdentityProviderService.' + action,
      },
      body: JSON.stringify({ ClientId: config.clientId, ...input }),
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    });
    body = await result.json();
  } catch {
    throw httpError(503, 'Field sign-in is temporarily unavailable. Try again in a moment.');
  }
  if (result.ok && body && typeof body === 'object') return body;
  const reason = (typeof body?.__type === 'string' ? body.__type.split('#').pop() : '');
  if (reason === 'CodeMismatchException') throw httpError(400, 'That code did not match. Check your email and try again.');
  if (reason === 'ExpiredCodeException' || (reason === 'NotAuthorizedException' && action !== 'InitiateAuth')) {
    throw httpError(401, 'This sign-in expired. Start again to get a new code.');
  }
  if (reason === 'InvalidPasswordException' || reason === 'PasswordHistoryPolicyViolationException') {
    throw httpError(400, 'Choose a different password that meets the staff password policy.');
  }
  if (['TooManyRequestsException', 'TooManyFailedAttemptsException', 'LimitExceededException'].includes(reason)) {
    throw httpError(429, 'Please wait a few minutes before trying again.');
  }
  if (['NotAuthorizedException', 'UserNotFoundException', 'UserNotConfirmedException',
    'PasswordResetRequiredException'].includes(reason)) {
    throw httpError(401, 'Check your staff email and password. Contact your SRCA administrator if you need help.');
  }
  throw httpError(503, 'Field sign-in is temporarily unavailable. Contact your SRCA administrator if it continues.');
}

function pendingChallenge(req) {
  const pending = req.session?.fieldChallenge;
  return pending?.expires > Date.now() ? pending : null;
}

function formText(value, max) {
  return typeof value === 'string' && value.length <= max ? value : '';
}

function setChallenge(req, result, email, username, expires) {
  const name = result.ChallengeName;
  if (name !== newPassword && !Object.hasOwn(emailChallenges, name)) {
    throw httpError(403, 'SRCA Field requires email verification. Contact your SRCA administrator for help signing in.');
  }
  if (typeof result.Session !== 'string' || result.Session.length < 20 || result.Session.length > 4096) {
    throw httpError(503, 'Field sign-in is temporarily unavailable. Start again.');
  }
  const user = formText(result.ChallengeParameters?.USER_ID_FOR_SRP, 128) ||
    formText(result.ChallengeParameters?.USERNAME, 128) || username;
  const attributes = result.ChallengeParameters?.requiredAttributes;
  let needsEmail = false;
  if (name === newPassword && attributes) {
    let required;
    try { required = JSON.parse(attributes); } catch { required = null; }
    if (!Array.isArray(required) || required.some(attribute => !['email', 'userAttributes.email'].includes(attribute))) {
      throw httpError(403, 'Your staff invitation needs more information. Contact your SRCA administrator.');
    }
    needsEmail = required.length > 0;
  }
  req.session.fieldChallenge = { name, session: result.Session, email, username: user, expires, needsEmail };
}

async function beginFieldSignIn(req) {
  const email = formText(req.body?.email, 254).trim().toLowerCase();
  const password = formText(req.body?.password, 256);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password) {
    throw httpError(400, 'Enter your staff email and password.');
  }
  const config = fieldStaffConfig();
  const result = await cognito(config, 'InitiateAuth', {
    AuthFlow: 'USER_PASSWORD_AUTH',
    AuthParameters: { ...credentials(config, email), PASSWORD: password },
  });
  await sessionCall(req, 'regenerate');
  setChallenge(req, result, email, email, Date.now() + challengeTime);
  req.session.csrf = randomBytes(32).toString('base64url');
  await sessionCall(req, 'save');
}

async function finishFieldSignIn(req) {
  const pending = pendingChallenge(req);
  if (!pending) throw httpError(401, 'This sign-in expired. Start again to get a new code.');
  const config = fieldStaffConfig();
  const answer = credentials(config, pending.username);
  if (pending.name === newPassword) {
    const password = formText(req.body?.newPassword, 256);
    if (!password || password !== req.body?.confirmPassword) {
      throw httpError(400, 'Enter the same new password in both fields.');
    }
    answer.NEW_PASSWORD = password;
    if (pending.needsEmail) answer['userAttributes.email'] = pending.email;
  } else {
    const code = formText(req.body?.code, 16).trim();
    if (!/^\d{6,8}$/.test(code)) throw httpError(400, 'Enter the verification code from your email.');
    answer[emailChallenges[pending.name]] = code;
  }
  const result = await cognito(config, 'RespondToAuthChallenge', {
    ChallengeName: pending.name, Session: pending.session, ChallengeResponses: answer,
  });
  if (result.AuthenticationResult && pending.name === newPassword) {
    await sessionCall(req, 'destroy');
    return 'password-updated';
  }
  if (!result.AuthenticationResult) {
    setChallenge(req, result, pending.email, pending.username, pending.expires);
    await sessionCall(req, 'save');
    return 'verify';
  }

  // Cognito sent this second-factor code to the account's email. This also
  // proves control for invited users whose email_verified flag is still false.
  const identity = await verifyFieldIdentity(result.AuthenticationResult.IdToken);
  if (!identity.email || identity.email.trim().toLowerCase() !== pending.email ||
      !can(await findStaff(identity), 'visits.create')) {
    await sessionCall(req, 'destroy');
    throw httpError(403, 'Use the email on your active SRCA Field invitation.');
  }
  await sessionCall(req, 'regenerate');
  req.session.identity = identity;
  req.session.csrf = randomBytes(32).toString('base64url');
  await sessionCall(req, 'save');
  return 'signed-in';
}

module.exports = { fieldPostOrigin, pendingChallenge, beginFieldSignIn, finishFieldSignIn };

