const { randomUUID } = require('node:crypto');
const { getPool } = require('./db');
const crm = require('./crm/inquiries');
const { rateLimit } = require('./crm/rules');
const { escapeHtml, findOrCreateContact, httpError, input, transaction } = require('./site-data');

async function inquiryOptions() {
  const { rows: [options] } = await getPool().query(`
    SELECT
      (SELECT jsonb_agg(p ORDER BY p.label) FROM (SELECT pillar_code AS code, label FROM pillar) p) AS pillars,
      (SELECT jsonb_agg(s ORDER BY s.label) FROM (SELECT support_code AS code, label FROM support_type) s) AS support,
      (SELECT jsonb_agg(g ORDER BY g.display_order) FROM
        (SELECT range_code AS code, label, display_order FROM giving_range WHERE active) g) AS ranges
  `);
  return options;
}

function checkboxGroup(title, name, options, requiredMessage) {
  return `<fieldset data-required-selection="${escapeHtml(requiredMessage)}"><legend>${title} (choose at least one)</legend>${options.map(({ code, label }) =>
    `<label><input type="checkbox" name="${name}" value="${escapeHtml(code)}"> ${escapeHtml(label)}</label>`).join('')}</fieldset>`;
}

async function renderInquiry(template) {
  const { pillars, support, ranges } = await inquiryOptions();
  if (!pillars?.length || !support?.length) throw httpError(503, 'The inquiry form is temporarily unavailable.');
  const replacements = {
    submissionKey: randomUUID(),
    inquiryPillars: checkboxGroup('Pillars of interest', 'pillars', pillars, 'Choose at least one pillar of interest.'),
    inquirySupport: checkboxGroup('Ways to support or work with SRCA', 'support', support,
      'Choose at least one way to support or work with SRCA.'),
    givingRange: ranges?.length ? `<div id="giving-range" hidden><label for="inquiry-giving">Estimated giving range (optional)</label>
      <select id="inquiry-giving" name="giving" disabled><option value="">Choose a range</option>
      ${ranges.map(({ code, label }) => `<option value="${escapeHtml(code)}">${escapeHtml(label)}</option>`).join('')}
      </select></div>` : '',
  };
  return template.replace(/{{(\w+)}}/g, (_, key) => replacements[key] ?? '');
}

function checkboxes(value, name) {
  const choices = Array.isArray(value) ? value : [value];
  if (!choices.length || choices.length > 25 || choices.some(choice => typeof choice !== 'string' || !choice.trim() || choice.length > 80)) {
    throw httpError(400, `Choose at least one ${name}.`);
  }
  return [...new Set(choices)];
}

async function saveInquiry(body, ip) {
  const name = input(body.name, 'name', 120);
  const email = input(body.email, 'email address', 254);
  const phone = input(body.phone, 'phone number', 40, false);
  const organization = input(body.organization, 'organization', 160, false);
  const message = input(body.message, 'message', 2000);
  const country = input(body.country, 'two-letter country code', 2).toUpperCase();
  const type = body.type;
  const submission = body.submission;
  if (!['donor', 'university', 'business'].includes(type)) throw httpError(400, 'Choose an inquiry type.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Enter a valid email address.');
  if (!/^[A-Z]{2}$/.test(country) || body.consent !== 'yes') {
    throw httpError(400, 'Enter your country code and confirm that SRCA may contact you.');
  }
  if (typeof submission !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(submission)) {
    throw httpError(400, 'Reload the inquiry form before submitting.');
  }
  const pillars = checkboxes(body.pillars, 'pillar');
  const support = checkboxes(body.support, 'support type');
  const giving = type === 'donor' ? input(body.giving, 'giving range', 80, false) : null;

  await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 1))', [submission]);
    if ((await client.query('SELECT 1 FROM inquiry WHERE submission_key = $1', [submission])).rowCount) return;
    if (process.env.CRM_MAIL_FROM) {
      await rateLimit(client, 'intake-ip', ip || 'unknown', 20, 60);
      await rateLimit(client, 'intake-email', email.toLowerCase(), 5, 60);
    }
    const selected = await client.query(`
      SELECT (SELECT count(*) FROM pillar WHERE pillar_code = ANY($1::text[]))::int AS pillars,
             (SELECT count(*) FROM support_type WHERE support_code = ANY($2::text[]))::int AS support,
             ($3::text IS NULL OR EXISTS (SELECT 1 FROM giving_range WHERE active AND range_code = $3)) AS giving
    `, [pillars, support, giving]);
    if (selected.rows[0].pillars !== pillars.length || selected.rows[0].support !== support.length || !selected.rows[0].giving) {
      throw httpError(400, 'Choose currently available pillar, support, and giving options.');
    }
    const contactId = await findOrCreateContact(client, { name, email, phone });
    await crm.lockContactRecord(client, contactId);
    const existing = await crm.latestRecord(client, contactId);
    const crmId = existing?.crm_record_id || (await client.query(
      'INSERT INTO crm_record (organization_name) VALUES ($1) RETURNING crm_record_id', [organization],
    )).rows[0].crm_record_id;
    await client.query('INSERT INTO crm_contact (crm_record_id, contact_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [crmId, contactId]);
    const { rows: [{ inquiry_id: inquiryId }] } = await client.query(`
      INSERT INTO inquiry (contact_id, crm_record_id, inquiry_type, country_code, giving_range_code,
          university_name, message, contact_consent_at, source_path, submission_key)
      VALUES ($1, $2, $3, $4, $5, $6, $7, now(), '/get-involved', $8) RETURNING inquiry_id
    `, [contactId, crmId, type, country, giving, type === 'university' ? organization : null, message, submission]);
    await client.query('INSERT INTO inquiry_pillar SELECT $1, unnest($2::text[])', [inquiryId, pillars]);
    await client.query('INSERT INTO inquiry_support SELECT $1, unnest($2::text[])', [inquiryId, support]);
    if (process.env.CRM_MAIL_FROM) {
      await client.query(
        "INSERT INTO public.crm_email_outbox (inquiry_id,kind,recipient) VALUES ($1,'acknowledgment',$2)",
        [inquiryId, email.toLowerCase()]
      );
      await crm.queueOwner(client, inquiryId, await crm.selectExistingOwner(client, crmId));
    }
  });
}

module.exports = { renderInquiry, saveInquiry };
