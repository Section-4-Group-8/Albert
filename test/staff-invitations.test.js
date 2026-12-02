const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeInviter } = require('../staff-invitations');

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
  const provider = async (command, target, args = []) => {
    calls.push([command, target, args]);
    if (command === 'admin-get-user') return { ...profile, UserAttributes: attributes };
    if (args.includes('RESEND')) {
      assert.equal(record?.identity_provider_subject, subject, 'commit the staff record before sending');
      if (deliveryFails) throw new Error('Test delivery failure');
    } else if (createCollision) return null;
    return { User: { ...profile, Attributes: attributes } };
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
    invite: makeInviter({ transact, provider }), calls, audits,
    get record() { return record; },
    restoreDelivery() { deliveryFails = false; },
  };
}

process.env.STAFF_INVITATIONS_ENABLED = 'true';

test('provisions and audits the selected staff role before asking Cognito to email', async () => {
  const flow = fixture();
  assert.equal(await flow.invite(form, '1'), 'sent');
  assert.deepEqual(flow.calls.map(call => call[0]), ['admin-create-user', 'admin-get-user', 'admin-create-user']);
  assert.equal(flow.calls[0][1], email);
  assert.ok(flow.calls[0][2].includes('SUPPRESS'));
  assert.deepEqual(flow.calls.at(-1), ['admin-create-user', username, [
    '--user-attributes', JSON.stringify([{ Name: 'email', Value: email }]),
    '--message-action', 'RESEND', '--desired-delivery-mediums', 'EMAIL',
  ]]);
  assert.deepEqual(flow.audits.map(row => row[2]), ['staff_invitation_prepared', 'staff_invitation_sent']);
  assert.equal(await flow.invite(form, '1'), 'already-sent');
  assert.equal(flow.calls.length, 3);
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
  await assert.rejects(blocked.invite({ ...form, role: 'editor' }, '1'), { status: 400 });
  await assert.rejects(blocked.invite({ ...form, email: '--profile' }, '1'), { status: 400 });
  assert.equal(blocked.calls.length, 0);
  await assert.rejects(blocked.invite(form, '1'), { status: 409 });
  assert.equal(blocked.record, undefined);
  const pending = fixture({ createCollision: true });
  assert.equal(await pending.invite(form, '1'), 'sent');
});
