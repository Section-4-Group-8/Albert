const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeAccountChange } = require('../staff-users');

function fixture({ providerSubject = 'target-sub', disableFails = false, mailFails = false } = {}) {
  const calls = [];
  let account = { staff_id: '2', role: 'editor', active: true, email_normalized: 'staff@example.test',
    identity_provider_subject: 'target-sub', cognito_username: 'target' };
  let cutoff = false;
  let sent;
  let password;
  const transact = async work => {
    let next = { ...account };
    let nextCutoff = cutoff;
    const result = await work({ async query(sql, values) {
      if (sql.includes('pg_advisory_xact_lock')) return {};
      if (sql.includes("role='admin'")) return { rows: [{ staff_id: '1' }] };
      if (sql.includes('FOR UPDATE OF s')) return { rows: [next] };
      if (sql.includes('SET role')) next.role = values[1];
      else if (sql.includes('SET active=false')) next.active = false;
      else if (sql.includes('SET credentials_reset_at')) nextCutoff = true;
      else if (sql.includes('INSERT INTO public.audit_event')) calls.push(values[1]);
      else assert.fail(sql);
      return {};
    } });
    account = next;
    cutoff = nextCutoff;
    return result;
  };
  const provider = async (command, username, _options, input) => {
    assert.equal(username, 'target');
    calls.push(command);
    if (command === 'admin-get-user') return { Username: 'target', Enabled: true, UserAttributes: [
      { Name: 'sub', Value: providerSubject }, { Name: 'email', Value: account.email_normalized },
      { Name: 'email_verified', Value: 'true' },
    ] };
    if (command === 'admin-set-user-password') {
      assert.equal(input.Permanent, false);
      password = input.Password;
    }
    if (command === 'admin-disable-user' && disableFails) throw new Error('provider offline');
    return {};
  };
  const deliver = async message => {
    assert.equal(message.password, password);
    assert.equal(message.recovery, true);
    if (mailFails) throw new Error('mail offline');
    sent = message.email;
  };
  return {
    calls, get active() { return account.active; }, get role() { return account.role; },
    get cutoff() { return cutoff; }, get sent() { return sent; },
    change: (body, actor = '1') => makeAccountChange('2', body, actor, { transact, provider, deliver }),
  };
}

test('an admin can change a role, and cannot revoke their own admin access', async () => {
  const flow = fixture();
  assert.equal(await flow.change({ action: 'role', role: 'viewer' }), 'role');
  assert.equal(flow.role, 'viewer');
  await assert.rejects(flow.change({ action: 'delete', confirm: '1' }, '2'), { status: 400 });
  assert.equal(flow.active, true);
});

test('deletion revokes SRCA access even when Cognito needs to be retried', async () => {
  const flow = fixture({ disableFails: true });
  assert.equal(await flow.change({ action: 'delete', confirm: '1' }), 'disable-pending');
  assert.equal(flow.active, false);
  assert.ok(flow.calls.includes('admin-disable-user'));
});

test('recovery requires the linked Cognito identity and commits revocation even if SES fails', async () => {
  const mismatched = fixture({ providerSubject: 'unlinked' });
  await assert.rejects(mismatched.change({ action: 'recover', confirm: '1' }), { status: 409 });
  assert.equal(mismatched.cutoff, false);
  assert.deepEqual(mismatched.calls, ['admin-get-user']);
  const offline = fixture({ mailFails: true });
  await assert.rejects(offline.change({ action: 'recover', confirm: '1' }), /mail offline/);
  assert.equal(offline.cutoff, true);
  const flow = fixture();
  assert.equal(await flow.change({ action: 'recover', confirm: '1' }), 'recover');
  assert.equal(flow.sent, 'staff@example.test');
  assert.deepEqual(flow.calls.slice(0, 3), ['admin-get-user', 'admin-user-global-sign-out', 'admin-set-user-password']);
});
