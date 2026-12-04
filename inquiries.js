const { randomUUID, createHash } = require('node:crypto');
const { getPool } = require('./db');
const crm = require('./crm/inquiries');
const { rateLimit } = require('./crm/rules');
const { subscribe } = require('./newsletter-subscriptions');
const { escapeHtml, findOrCreateContact, httpError, input, recordId, transaction } = require('./site-data');

const universityInquiryPath = '/university-projects/apply';
const submissionPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const requiredMark = '<span class="required-mark" aria-hidden="true">*</span>';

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
  return `<fieldset data-required-selection="${escapeHtml(requiredMessage)}"><legend>${title} ${requiredMark} (required, choose at least one)</legend>${options.map(({ code, label }) =>
    `<label><input type="checkbox" name="${name}" value="${escapeHtml(code)}"> ${escapeHtml(label)}</label>`).join('')}</fieldset>`;
}

async function renderInquiry(template) {
  const { pillars, support, ranges } = await inquiryOptions();
  if (!pillars?.length || !support?.length) throw httpError(503, 'The inquiry form is temporarily unavailable.');
  const replacements = {
    submissionKey: randomUUID(),
    requiredMark,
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

async function renderUniversityInquiry(template, projects, form = {}, error = '') {
  const { pillars } = await inquiryOptions();
  if (!pillars?.length) throw httpError(503, 'The inquiry form is temporarily unavailable.');
  const h = escapeHtml;
  const value = key => typeof form[key] === 'string' ? form[key] : '';
  const selected = [form.pillars || []].flat();
  const replacements = {
    submissionKey: submissionPattern.test(value('submission')) ? h(value('submission')) : randomUUID(),
    formError: error ? `<p class="project-inquiry-error" role="alert">${h(error)}</p>` : '',
    projectOptions: projects.map(project => `<option value="${h(project.opportunity_id)}"${project.opportunity_id === value('opportunity') ? ' selected' : ''}>${h(project.title)}</option>`).join(''),
    inquiryPillars: checkboxGroup('Pillars of interest', 'pillars', pillars, selected),
    consentChecked: form.consent === 'yes' ? ' checked' : '',
  };
  for (const key of ['name', 'email', 'phone', 'organization', 'program', 'country', 'message']) {
    replacements[key] = h(value(key));
  }
  return template.replace(/{{(\w+)}}/g, (_, key) => replacements[key] ?? '');
}

function universityReceipt(details) {
  return [
    'Thank you for contacting Solomon Rise & Care Association. Our team received your university project inquiry and will follow up.',
    '',
    'Copy of your inquiry',
    'Project: ' + (details.project?.title || 'General university project inquiry'),
    'Name: ' + details.name,
    'Email: ' + details.email,
    'University: ' + details.organization,
    ...(details.program ? ['Program: ' + details.program] : []),
    ...(details.phone ? ['Phone: ' + details.phone] : []),
    'Country: ' + details.country,
    'Pillars of interest: ' + details.pillars.join(', '),
    'Permission to contact you about this inquiry: Yes',
    '',
    'Your inquiry',
    details.message,
  ].join('\n');
}

function checkPublicFormOrigin(req, form = 'inquiry') {
  const origin = req.get('Origin');
  const expected = process.env.SRCA_SITE_ORIGIN?.replace(/\/$/, '') || req.protocol + '://' + req.get('Host');
  if (req.get('Sec-Fetch-Site') === 'cross-site' || (origin && origin !== expected)) {
    throw httpError(403, `Submit the ${form} from the SRCA website.`);
  }
}

// Both public inquiry forms use the same request checks and database intake.
async function submitPublicInquiry(req, options) {
  checkPublicFormOrigin(req);
  await saveInquiry(req.body ?? {}, req.ip, options);
}

async function saveInquiry(body, ip, { universityProject = false } = {}) {
  // A filled hidden field is accepted quietly without storing or emailing it.
  if (body.website) return;
  const name = input(body.name, 'name', 120);
  const email = input(body.email, 'email address', 254);
  const phone = input(body.phone, 'phone number', 40, false);
  const organization = input(body.organization, universityProject ? 'university' : 'organization', 160, universityProject);
  const program = universityProject ? input(body.program, 'program', 160, false) : null;
  const opportunityId = universityProject && body.opportunity ? recordId(body.opportunity) : null;
  const message = input(body.message, 'message', universityProject ? 3000 : 2000);
  const country = input(body.country, 'two-letter country code', 2).toUpperCase();
  const type = universityProject ? 'university' : body.type;
  const submission = typeof body.submission === 'string' ? body.submission.toLowerCase() : body.submission;
  if (!['donor', 'university', 'business'].includes(type)) throw httpError(400, 'Choose an inquiry type.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Enter a valid email address.');
  if (!/^[A-Z]{2}$/.test(country) || body.consent !== 'yes') {
    throw httpError(400, 'Enter your country code and confirm that SRCA may contact you.');
  }
  if (typeof submission !== 'string' || !submissionPattern.test(submission)) {
    throw httpError(400, 'Reload the inquiry form before submitting.');
  }
  const pillars = checkboxes(body.pillars, 'pillar');
  const support = universityProject ? ['student_projects'] : checkboxes(body.support, 'support type');
  const giving = type === 'donor' ? input(body.giving, 'giving range', 80, false) : null;

  const sourcePath = universityProject ? universityInquiryPath : '/get-involved';
  const newsletter = !universityProject && body.newsletter === 'yes';
  // Hash only canonical, validated fields. Do not log the fingerprint or payload.
  const requestHash = createHash('sha256').update(JSON.stringify({
    sourcePath, name, email: email.toLowerCase(), phone, organization, program,
    opportunityId, message: message.replace(/\r\n?/g, '\n'), country, type, pillars: [...pillars].sort(),
    support: [...support].sort(), giving, ...(newsletter ? { newsletter } : {}),
  })).digest('hex');
  await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 1))', [submission]);
    const receipt = (await client.query(
      'SELECT request_hash FROM public.inquiry_submission WHERE submission_key=$1', [submission]
    )).rows[0];
    if (receipt) {
      if (receipt.request_hash !== requestHash) throw httpError(409, 'This form was already submitted with different details. Reload the form to send a new inquiry.');
      return;
    }
    // Preserve safe retries of forms accepted before submission receipts existed.
    const legacy = (await client.query(
      'SELECT c.email_normalized,i.source_path,i.message FROM public.inquiry i JOIN public.contact c USING(contact_id) WHERE i.submission_key=$1', [submission]
    )).rows[0];
    if (legacy) {
      if (legacy.email_normalized !== email.toLowerCase() || legacy.source_path !== sourcePath || legacy.message.replace(/\r\n?/g, '\n') !== message.replace(/\r\n?/g, '\n')) {
        throw httpError(409, 'This form was already submitted. Reload the form to send a new inquiry.');
      }
      return;
    }
    // Serialize matching submissions even if two copies of the form generated different
    // submission keys.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 3))', [requestHash]);
    // Keep intake protection active independently of notification delivery.
    await rateLimit(client, 'intake-ip', ip || 'unknown', 20, 60);
    await rateLimit(client, 'intake-email', email.toLowerCase(), 5, 60);
    const duplicate = (await client.query(
      "SELECT i.inquiry_id FROM public.inquiry_submission s JOIN public.inquiry i USING(inquiry_id) WHERE s.request_hash=$1 AND i.submitted_at > now()-interval '10 minutes' AND i.crm_archived_at IS NULL ORDER BY i.submitted_at DESC,i.inquiry_id DESC LIMIT 1", [requestHash]
    )).rows[0];
    if (duplicate) {
      await client.query('INSERT INTO public.inquiry_submission(submission_key,request_hash,inquiry_id) VALUES($1,$2,$3)', [submission,requestHash,duplicate.inquiry_id]);
      return;
    }
    const selected = await client.query(`
      SELECT (SELECT count(*) FROM pillar WHERE pillar_code = ANY($1::text[]))::int AS pillars,
             (SELECT count(*) FROM support_type WHERE support_code = ANY($2::text[]))::int AS support,
             ($3::text IS NULL OR EXISTS (SELECT 1 FROM giving_range WHERE active AND range_code = $3)) AS giving
    `, [pillars, support, giving]);
    if (selected.rows[0].pillars !== pillars.length || selected.rows[0].support !== support.length || !selected.rows[0].giving) {
      throw httpError(400, 'Choose currently available pillar, support, and giving options.');
    }
    let project = null;
    if (opportunityId) {
      const { rows } = await client.query(
        'SELECT opportunity_id, title FROM public_university_opportunity WHERE opportunity_id=$1', [opportunityId]
      );
      project = rows[0];
      if (!project) throw httpError(409, 'This project is no longer accepting inquiries. Choose another project or send a general inquiry.');
    }
    // General inquiries can reuse the contact's CRM record. University project inquiries get
    // their own record.
    const contactId = await findOrCreateContact(client, { name, email, phone });
    await crm.lockContactRecord(client, contactId);
    const existing = universityProject ? null : await crm.latestRecord(client, contactId);
    const crmId = existing?.crm_record_id || (await client.query(
      'INSERT INTO crm_record (organization_name) VALUES ($1) RETURNING crm_record_id', [organization],
    )).rows[0].crm_record_id;
    await client.query('INSERT INTO crm_contact (crm_record_id, contact_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [crmId, contactId]);
    const { rows: [{ inquiry_id: inquiryId }] } = universityProject
      ? await client.query(`INSERT INTO inquiry (contact_id, crm_record_id, inquiry_type, country_code,
          university_name, program_name, message, contact_consent_at, source_path, submission_key, opportunity_id)
        VALUES ($1, $2, 'university', $3, $4, $5, $6, now(), $7, $8, $9) RETURNING inquiry_id
      `, [contactId, crmId, country, organization, program, message, universityInquiryPath, submission, project?.opportunity_id ?? null])
      : await client.query(`
        INSERT INTO inquiry (contact_id, crm_record_id, inquiry_type, country_code, giving_range_code,
            university_name, message, contact_consent_at, source_path, submission_key, newsletter_opt_in)
        VALUES ($1, $2, $3, $4, $5, $6, $7, now(), '/get-involved', $8, $9) RETURNING inquiry_id
      `, [contactId, crmId, type, country, giving, type === 'university' ? organization : null, message, submission, newsletter]);
    if (newsletter) await subscribe(client, email);
    await client.query('INSERT INTO inquiry_pillar SELECT $1, unnest($2::text[])', [inquiryId, pillars]);
    await client.query('INSERT INTO inquiry_support SELECT $1, unnest($2::text[])', [inquiryId, support]);
    await client.query('INSERT INTO public.inquiry_submission(submission_key,request_hash,inquiry_id) VALUES($1,$2,$3)', [submission,requestHash,inquiryId]);
    // Save the receipt in the same transaction as the inquiry so the mail worker only sees
    // committed submissions.
    if (universityProject) {
      const { rows: labels } = await client.query(
        'SELECT label FROM pillar WHERE pillar_code=ANY($1::text[]) ORDER BY label', [pillars]
      );
      const receipt = universityReceipt({ name, email, organization, program, phone, country, message, project,
        pillars: labels.map(row => row.label) });
      await client.query(
        "INSERT INTO public.crm_email_outbox (inquiry_id,kind,recipient,receipt_text) VALUES ($1,'acknowledgment',$2,$3)",
        [inquiryId, email, receipt]
      );
    } else if (process.env.CRM_MAIL_FROM) {
      await client.query(
        "INSERT INTO public.crm_email_outbox (inquiry_id,kind,recipient) VALUES ($1,'acknowledgment',$2)",
        [inquiryId, email.toLowerCase()]
      );
      await crm.queueOwner(client, inquiryId, await crm.selectExistingOwner(client, crmId));
    }
  });
}

module.exports = { checkPublicFormOrigin, renderInquiry, renderUniversityInquiry, saveInquiry, submitPublicInquiry, universityInquiryPath };
