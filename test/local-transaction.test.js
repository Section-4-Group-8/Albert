const { test } = require('node:test');
const assert = require('node:assert/strict');

// Opt in explicitly. Fixed local socket/port: this cannot reach the AWS database.
test('local PostgreSQL rolls back partial inquiry writes after a late constraint failure', {
  skip: process.env.SRCA_LOCAL_DB_TEST !== '1',
}, async () => {
  const { Client } = require('pg');
  const client = new Client({ host: '/tmp', port: 5431, database: 'postgres', user: process.env.USER,
    connectionTimeoutMillis: 3000 });
  await client.connect();
  let released = false;
  try {
    // Temporary tables shadow public only in this connection and disappear on
    // disconnect. No existing application tables, rows, or schema are changed.
    await client.query(`
      CREATE TEMP TABLE pillar (pillar_code text PRIMARY KEY);
      CREATE TEMP TABLE support_type (support_code text PRIMARY KEY);
      CREATE TEMP TABLE giving_range (range_code text, active boolean);
      CREATE TEMP TABLE contact (contact_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        name text, email_normalized text UNIQUE, email_display text, phone text);
      CREATE TEMP TABLE crm_record (crm_record_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, organization_name text);
      CREATE TEMP TABLE crm_contact (crm_record_id bigint, contact_id bigint);
      CREATE TEMP TABLE inquiry (inquiry_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        contact_id bigint, crm_record_id bigint, inquiry_type text, country_code text, giving_range_code text,
        university_name text, message text, contact_consent_at timestamptz, source_path text, submission_key uuid UNIQUE,
        crm_archived_at timestamptz, submitted_at timestamptz DEFAULT now());
      CREATE TEMP TABLE inquiry_pillar (inquiry_id bigint, pillar_code text);
      CREATE TEMP TABLE inquiry_support (inquiry_id bigint, support_code text, CONSTRAINT test_late_failure CHECK (false));
      INSERT INTO pillar VALUES ('education'); INSERT INTO support_type VALUES ('mentoring');
    `);
    const wrapped = {
      query: (...args) => client.query(...args),
      release(error) { assert.equal(error, undefined); released = true; },
    };
    require.cache[require.resolve('../db')] = { exports: { getPool: () => ({ connect: async () => wrapped }) } };
    const { saveInquiry } = require('../inquiries');
    const body = { name: 'Fictional rollback test', email: 'rollback@example.test', type: 'donor',
      message: 'Fictional local-only test', country: 'SB', consent: 'yes',
      submission: '12345678-1234-4234-8234-123456789abc', pillars: 'education', support: 'mentoring' };
    await assert.rejects(saveInquiry(body), { code: '23514' });
    assert.equal(released, true);
    for (const name of ['contact', 'crm_record', 'crm_contact', 'inquiry', 'inquiry_pillar', 'inquiry_support']) {
      const result = await client.query('SELECT count(*)::int AS count FROM pg_temp.' + name);
      assert.equal(result.rows[0].count, 0, name + ' retained a partial write');
    }
    await client.query('ALTER TABLE pg_temp.inquiry_support DROP CONSTRAINT test_late_failure');
    await saveInquiry(body);
    await saveInquiry(body); // Retrying the same submission is idempotent.
    for (const name of ['contact', 'crm_record', 'crm_contact', 'inquiry', 'inquiry_pillar', 'inquiry_support']) {
      const result = await client.query('SELECT count(*)::int AS count FROM pg_temp.' + name);
      assert.equal(result.rows[0].count, 1, name + ' did not commit exactly once');
    }
  } finally { await client.end(); }
});
