const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { httpError, logServerError } = require('./request-errors');
const { transaction } = require('./site-data');

const run = promisify(execFile);
const roles = Object.freeze({ admin: 'Admin', field_staff: 'Staff', viewer: 'Viewer' });
const isEnabled = () => process.env.STAFF_INVITATIONS_ENABLED === 'true';

function poolSettings() {
  const issuer = process.env.STAFF_COGNITO_ISSUER;
  const match = /^https:\/\/(?:issuer-)?cognito-idp\.([a-z0-9-]+)\.amazonaws\.com\/([a-z0-9-]+_[a-zA-Z0-9]+)$/.exec(issuer || '');
  if (!match || !match[2].startsWith(match[1] + '_') || issuer === process.env.COGNITO_ISSUER) {
    throw httpError(503, 'Configure the staff Cognito user pool before sending invitations.');
  }
  return { region: match[1], poolId: match[2] };
}

function cognitoFailureCode(error) {
  const stderr = typeof error.stderr === 'string' ? error.stderr.trim() : '';
  let awsCode;
  if (stderr.startsWith('{')) {
    try {
      awsCode = JSON.parse(stderr)?.Code;
    } catch {
      // Fall back to the process status if the CLI did not return valid JSON.
    }
  }
  if (typeof awsCode !== 'string') {
    awsCode = /^(?:aws: \[ERROR\]:\s*)?An error occurred \(([A-Za-z][A-Za-z0-9_]{0,79})\)/m.exec(stderr)?.[1];
  }
  if (typeof awsCode === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(awsCode)) {
    const code = awsCode.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
    return (code.length <= 30 ? code : code.replace(/_EXCEPTION$/, '')).slice(0, 30);
  }
  if (error.killed) return 'CLI_TIMEOUT';
  if (error instanceof SyntaxError) return 'CLI_INVALID_RESPONSE';
  if (/^(?:aws: \[ERROR\]:\s*)?Unable to locate credentials\b/m.test(stderr)) return 'CLI_NO_CREDENTIALS';
  if (/^(?:aws: \[ERROR\]:\s*)?Could not connect to the endpoint URL\b/m.test(stderr)) return 'CLI_ENDPOINT_UNREACHABLE';
  if (typeof error.code === 'string' && /^[A-Z0-9_]{1,30}$/.test(error.code)) return error.code;
  return Number.isInteger(error.code) ? 'CLI_EXIT_' + error.code : 'CLI_UNKNOWN_FAILURE';
}

async function cognito(command, username, options = []) {
  const { region, poolId } = poolSettings();
  try {
    const { stdout } = await run('aws', ['cognito-idp', command, '--region', region, '--user-pool-id', poolId,
      '--username', username, ...options, '--output', 'json'], {
      timeout: 10000, maxBuffer: 65536, windowsHide: true,
      env: { ...process.env, AWS_MAX_ATTEMPTS: '1', AWS_PAGER: '', AWS_CLI_ERROR_FORMAT: 'json' },
    });
    return stdout.trim() ? JSON.parse(stdout) : {};
  } catch (error) {
    const code = cognitoFailureCode(error);
    if (code === 'USERNAME_EXISTS_EXCEPTION' && command === 'admin-create-user' && !options.includes('RESEND')) return null;
    const operation = options.includes('RESEND') ? 'admin-create-user/resend' : command;
    logServerError({ code }, 'Staff invitation provider failed (' + operation + '):');
    throw httpError(503, 'Cognito could not complete the invitation. Check the staff pool, email delivery, and Beanstalk permissions, then try again.');
  }
}

function pendingIdentity(response, email) {
  const profile = response?.User ?? response;
  const attributes = profile?.Attributes ?? profile?.UserAttributes ?? [];
  const subject = attributes.find(attribute => attribute.Name === 'sub')?.Value;
  const address = attributes.find(attribute => attribute.Name === 'email')?.Value;
  if (profile?.UserStatus !== 'FORCE_CHANGE_PASSWORD' || profile.Enabled !== true || !profile.Username
      || !subject || address?.trim().toLowerCase() !== email) {
    throw httpError(409, 'This email already belongs to a Cognito account that cannot be invited here. Check the staff user pool.');
  }
  return { subject, username: profile.Username };
}

async function lockInvitation(client, email) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('staff-invitation:' || $1, 0))", [email]);
  const { rows: [record] } = await client.query(`
    SELECT s.staff_id, s.identity_provider_subject, s.role, s.active, i.cognito_username, i.sent_at
    FROM public.staff_user s LEFT JOIN public.staff_invitation i USING (staff_id)
    WHERE s.email_normalized = $1
  `, [email]);
  return record;
}

function canRetry(record, role) {
  if (!record?.cognito_username || !record.active || record.role !== role) {
    throw httpError(409, 'A staff record already exists for this email. An invitation cannot change its role or status.');
  }
  return !record.sent_at;
}

async function audit(client, actor, staffId, action, role) {
  await client.query(`
    INSERT INTO public.audit_event (actor_id, resource_type, resource_key, action, change_detail)
    VALUES ($1, 'staff_user', $2, $3, $4::jsonb)
  `, [actor, staffId, action, { role }]);
}

function makeInviter({ transact = transaction, provider = cognito } = {}) {
  return async function inviteStaff(body, actor) {
    if (!isEnabled()) throw httpError(503, 'Staff invitations are not enabled on this environment.');
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const role = body?.role;
    if (email.length > 128 || !/^[a-z0-9][a-z0-9.!#$%&'*+\/=?^_`{|}~-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)) {
      throw httpError(400, 'Enter a valid email address.');
    }
    if (typeof role !== 'string' || !Object.hasOwn(roles, role)) throw httpError(400, 'Choose an invitation role.');
    const emailAttribute = ['--user-attributes', JSON.stringify([{ Name: 'email', Value: email }])];

    const shouldSend = await transact(async client => {
      const existing = await lockInvitation(client, email);
      if (existing) return canRetry(existing, role);

      const created = await provider('admin-create-user', email,
        [...emailAttribute, '--message-action', 'SUPPRESS']);
      const identity = pendingIdentity(created ?? await provider('admin-get-user', email), email);
      const { rows: [staff] } = await client.query(`
        INSERT INTO public.staff_user (identity_provider_subject, email_normalized, email_display, role)
        VALUES ($1, $2, $2, $3) RETURNING staff_id
      `, [identity.subject, email, role]);
      await client.query('INSERT INTO public.staff_invitation (staff_id, cognito_username) VALUES ($1, $2)',
        [staff.staff_id, identity.username]);
      await audit(client, actor, staff.staff_id, 'staff_invitation_prepared', role);
      return true;
    });
    if (!shouldSend) return 'already-sent';

    return transact(async client => {
      const record = await lockInvitation(client, email);
      if (!canRetry(record, role)) return 'already-sent';
      const profile = await provider('admin-get-user', record.cognito_username);
      const identity = pendingIdentity(profile, email);
      if (identity.subject !== record.identity_provider_subject) {
        throw httpError(409, 'The staff record no longer matches the Cognito account.');
      }
      // Email-only pools require an email as Username for AdminCreateUser, including RESEND.
      const result = await provider('admin-create-user', email,
        [...emailAttribute, '--message-action', 'RESEND', '--desired-delivery-mediums', 'EMAIL']);
      if (!result?.User) throw httpError(503, 'Cognito did not confirm the invitation. Try again with the same email and role.');
      await client.query('UPDATE public.staff_invitation SET sent_at = clock_timestamp() WHERE staff_id = $1', [record.staff_id]);
      await audit(client, actor, record.staff_id, 'staff_invitation_sent', role);
      return 'sent';
    });
  };
}

module.exports = { cognitoFailureCode, inviteStaff: makeInviter(), isEnabled, makeInviter, roles };
