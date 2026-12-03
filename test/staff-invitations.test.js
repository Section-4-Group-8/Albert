const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cognitoFailureCode, makeInviter } = require('../staff-invitations');

const subject = '33333333-3333-4333-8333-333333333333';
const email = 'new.staff@example.test';
const username = 'cognito-generated-username';
const form = { email: ' New.Staff@example.test ', role: 'field_staff' };

function fixture({ deliveryFails = false, createCollision = false, status = 'FORCE_CHANGE_PASSWORD' } = {}) {
  let record;
  const calls = [];
  const audits = [];
  const attributes = [{ Name: 'sub', Value: subject }, { Name: 'email', Value: email }];
  const profile = { Username: username, Enabled: true, UserStatus: status };
  let credential;
  const emails = [];
  const provider = async (command, target, args = [], input) => {
    calls.push([command, target, args]);
    if (command === 'admin-get-user') return { ...profile, UserAttributes: attributes };
    if (command === 'admin-set-user-password') {
      assert.equal(target, username);
      assert.equal(input.Permanent, false);
      credential = input.Password;
      return {};
    }
    if (command === 'admin-update-user-attributes') return {};
    if (createCollision) return null;
    return { User: { ...profile, Attributes: attributes } };
  };
  const deliver = async message => {
    assert.equal(record?.identity_provider_subject, subject, 'commit the staff record before sending');
    assert.equal(message.password, credential);
    assert.equal(message.role, record.role);
    if (deliveryFails) throw new Error('Test delivery failure');
    emails.push({ email: message.email, role: message.role });
  };
  const transact = async work => {
    const changes = { ...record };
    const pendingAudits = [];
    const result = await work({
      async query(sql, params) {
        if (sql.includes('pg_advisory_xact_lock')) return {};
        if (sql.includes('LEFT JOIN public.staff_invitation')) return { rows: record ? [record] : [] };
        if (sql.includes('INSERT INTO public.staff_user')) {
          assert.deepEqual(params, [subject, email, form.role]);
          Object.assign(changes, { staff_id: '25', identity_provider_subject: params[0], active: true, role: params[2] });
          return { rows: [{ staff_id: changes.staff_id }] };
        }
        if (sql.includes('INSERT INTO public.staff_invitation')) changes.cognito_username = params[1];
        else if (sql.includes('UPDATE public.staff_invitation')) changes.sent_at = 'sent';
        else if (sql.includes('INSERT INTO public.audit_event')) pendingAudits.push(params);
        else assert.fail('Unexpected query: ' + sql);
      },
    });
    record = changes;
    audits.push(...pendingAudits);
    return result;
  };
  return {
    invite: makeInviter({ transact, provider, deliver }), calls, audits, emails,
    get record() { return record; },
    restoreDelivery() { deliveryFails = false; },
  };
}

process.env.STAFF_INVITATIONS_ENABLED = 'true';

test('classifies structured, enhanced, and legacy CLI failures without logging raw details', () => {
  assert.equal(cognitoFailureCode({ stderr: JSON.stringify({
    Code: 'AccessDeniedException', Message: 'Private ARN and email',
  }), code: 254 }), 'ACCESS_DENIED_EXCEPTION');
  assert.equal(cognitoFailureCode({
    stderr: 'aws: [ERROR]: An error occurred (UsernameExistsException) when calling the AdminCreateUser operation: private address',
  }), 'USERNAME_EXISTS_EXCEPTION');
  assert.equal(cognitoFailureCode({
    stderr: 'An error occurred (CodeDeliveryFailureException) when calling the AdminCreateUser operation: private address',
  }), 'CODE_DELIVERY_FAILURE');
  assert.equal(cognitoFailureCode({ stderr: 'similar but unsafe content', code: 255 }), 'CLI_EXIT_255');
  assert.equal(cognitoFailureCode({ stderr: 'aws: [ERROR]: Unable to locate credentials', code: 253 }), 'CLI_NO_CREDENTIALS');
  assert.equal(cognitoFailureCode({ killed: true }), 'CLI_TIMEOUT');
  assert.equal(cognitoFailureCode({ code: 'ENOENT' }), 'ENOENT');
});

test('provisions the selected role before delivering a forced-change password through SES', async () => {
  const flow = fixture();
  assert.equal(await flow.invite(form, '1'), 'sent');
  assert.deepEqual(flow.calls.map(call => call[0]), [
    'admin-create-user', 'admin-get-user', 'admin-set-user-password', 'admin-update-user-attributes',
  ]);
  assert.equal(flow.calls[0][1], email);
  assert.ok(flow.calls[0][2].includes('SUPPRESS'));
  assert.equal(flow.calls[1][1], username);
  assert.deepEqual(flow.emails, [{ email, role: 'field_staff' }]);
  assert.deepEqual(flow.audits.map(row => row[2]), ['staff_invitation_prepared', 'staff_invitation_sent']);
  assert.equal(await flow.invite(form, '1'), 'already-sent');
  assert.equal(flow.calls.length, 4);
});

test('a delivery error can be retried without granting a different role or creating another user', async () => {
  const flow = fixture({ deliveryFails: true });
  await assert.rejects(flow.invite(form, '1'), /delivery failure/);
  assert.equal(flow.record.role, 'field_staff');
  assert.equal(flow.record.sent_at, undefined);
  await assert.rejects(flow.invite({ ...form, role: 'admin' }, '1'), { status: 409 });
  flow.restoreDelivery();
  assert.equal(await flow.invite(form, '1'), 'sent');
  assert.equal(flow.calls.filter(call => call[2].includes('SUPPRESS')).length, 1);
});

test('validates input and only recovers an existing Cognito profile pending password setup', async () => {
  const blocked = fixture({ createCollision: true, status: 'CONFIRMED' });
  await assert.rejects(blocked.invite({ ...form, role: 'unknown' }, '1'), { status: 400 });
  await assert.rejects(blocked.invite({ ...form, email: '--profile' }, '1'), { status: 400 });
  assert.equal(blocked.calls.length, 0);
  await assert.rejects(blocked.invite(form, '1'), { status: 409 });
  assert.equal(blocked.record, undefined);
  const pending = fixture({ createCollision: true });
  assert.equal(await pending.invite(form, '1'), 'sent');
});
