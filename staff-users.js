const { getPool } = require('./db');
const { recordAudit } = require('./audit-log');
const { httpError, recordId, transaction } = require('./site-data');
const staff = require('./staff-invitations');

const lockAccounts = client => client.query("SELECT pg_advisory_xact_lock(hashtext('srca-staff-accounts'))");

async function listUsers() {
  const { rows } = await getPool().query(`
    SELECT s.staff_id, s.email_display, s.role, s.active, s.created_at,
           s.email_normalized, s.identity_provider_subject, i.cognito_username
    FROM staff_user s LEFT JOIN staff_invitation i USING (staff_id)
    ORDER BY s.email_normalized, s.staff_id
  `);
  // Legacy accounts may predate both invitations and the creation-date column.
  const missing = rows.filter(row => !row.created_at && row.active);
  for (let offset = 0; offset < missing.length; offset += 4) {
    await Promise.all(missing.slice(offset, offset + 4).map(async row => {
      try {
        const identity = await linkedIdentity(staff.cognito, row);
        const created = new Date(typeof identity.createdAt === 'number' ? identity.createdAt * 1000 : identity.createdAt);
        if (!Number.isFinite(created.getTime())) return;
        await getPool().query('UPDATE staff_user SET created_at=$2 WHERE staff_id=$1 AND created_at IS NULL', [row.staff_id, created]);
        row.created_at = created;
      } catch {
        // Roster access remains available when the provider has no matching legacy account.
      }
    }));
  }
  return rows;
}

async function linkedIdentity(provider, account) {
  const profile = await provider('admin-get-user', account.cognito_username || account.email_normalized);
  const identity = staff.accountIdentity(profile, account.email_normalized);
  if (account.identity_provider_subject !== identity.subject) {
    throw httpError(409, 'This user does not match the linked Cognito account.');
  }
  return identity;
}

async function makeAccountChange(rawId, body, actorId, { transact = transaction, provider = staff.cognito,
  deliver = staff.sendStaffEmail } = {}) {
  const id = recordId(rawId);
  const { action, role } = body || {};
  if (!['role', 'delete', 'recover'].includes(action)) throw httpError(400, 'Choose an account action.');
  if (action === 'role' && (typeof role !== 'string' || !Object.hasOwn(staff.roles, role))) throw httpError(400, 'Choose a valid staff role.');
  if (action !== 'role' && body.confirm !== '1') throw httpError(400, 'Confirm the account action.');
  if (action === 'recover' && deliver === staff.sendStaffEmail) staff.staffMailSettings();

  const result = await transact(async client => {
    await lockAccounts(client);
    const { rows: [actor] } = await client.query("SELECT staff_id FROM staff_user WHERE staff_id=$1 AND active AND role='admin'", [actorId]);
    if (!actor) throw httpError(403, 'Only a current admin can manage users.');
    const { rows: [account] } = await client.query(`
      SELECT s.staff_id, s.email_normalized, s.identity_provider_subject, s.active, s.role, i.cognito_username
      FROM staff_user s LEFT JOIN staff_invitation i USING (staff_id) WHERE s.staff_id=$1 FOR UPDATE OF s
    `, [id]);
    if (!account) throw httpError(404, 'User not found.');
    if (action !== 'delete' && !account.active) throw httpError(409, 'This user no longer has access.');
    if (action === 'role' && role === account.role) return 'role';
    if (id === String(actorId) && action !== 'recover') {
      throw httpError(400, 'Another admin must change your own role or remove your access.');
    }
    if (action === 'role') {
      await client.query('UPDATE staff_user SET role=$2 WHERE staff_id=$1', [id, role]);
      await recordAudit(client, actorId, 'staff_role_changed', 'staff_user', id, { from: account.role, to: role });
      return 'role';
    }
    // Keep the local staff row for history and revoke its access even if disabling Cognito has to
    // be retried.
    if (action === 'delete') {
      if (account.active) {
        await client.query('UPDATE staff_user SET active=false WHERE staff_id=$1', [id]);
        await recordAudit(client, actorId, 'staff_access_removed', 'staff_user', id, { role: account.role });
      }
      try {
        const identity = await linkedIdentity(provider, account);
        if (identity.enabled) await provider('admin-disable-user', identity.username);
      } catch (error) {
        if (error.status !== 404) return 'disable-pending';
      }
      return 'delete';
    }

    const identity = await linkedIdentity(provider, account);
    if (!identity.enabled) throw httpError(409, 'This account is disabled in Cognito.');
    // Invalidate Cognito sessions and record the cutoff used to reject older app sessions during
    // recovery.
    await provider('admin-user-global-sign-out', identity.username);
    await client.query(`UPDATE staff_user SET credentials_reset_at=date_trunc('second', clock_timestamp()) + interval '1 second'
      WHERE staff_id=$1`, [id]);
    try {
      const password = await staff.setTemporaryPassword(provider, identity);
      await deliver({ email: account.email_normalized, role: account.role, password, recovery: true });
    } catch (error) {
      await recordAudit(client, actorId, 'staff_password_recovery_failed', 'staff_user', id);
      return error;
    }
    await recordAudit(client, actorId, 'staff_password_recovery_sent', 'staff_user', id);
    return 'recover';
  });
  if (result instanceof Error) throw result;
  return result;
}

module.exports = { listUsers, makeAccountChange };
