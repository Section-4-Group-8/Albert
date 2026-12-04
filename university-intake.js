const { createHash, randomUUID } = require('node:crypto');
const { rateLimit } = require('./crm/rules');
const { checkPublicFormOrigin } = require('./inquiries');
const { escapeHtml: h, findOrCreateContact, httpError, input, recordId, transaction } = require('./site-data');

const applyPath = '/university-projects/apply';
const submissionPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function renderApplication(template, projects, form = {}, error = '') {
  const value = key => typeof form[key] === 'string' ? form[key] : '';
  const replacements = {
    submissionKey: submissionPattern.test(value('submission')) ? h(value('submission')) : randomUUID(),
    noOpenProblems: projects.length ? '' : '<p>No open problems are accepting applications right now.</p>',
    fieldsUnavailable: projects.length ? '' : ' disabled hidden',
    formError: error ? `<p class="project-inquiry-error" role="alert">${h(error)}</p>` : '',
    projectOptions: projects.map(project => `<option value="${h(project.opportunity_id)}"${String(project.opportunity_id) === value('opportunity') ? ' selected' : ''}>${h(project.title)}</option>`).join(''),
    consentChecked: form.consent === 'yes' ? ' checked' : '',
  };
  for (const key of ['name', 'email', 'phone', 'team', 'organization', 'message']) replacements[key] = h(value(key));
  return template.replace(/{{(\w+)}}/g, (_, key) => replacements[key] ?? '');
}

function applicationReceipt(fields, project, id) {
  return [
    'Solomon Rise & Care Association received your university project application. Staff will review it and contact you about next steps.',
    '',
    'Application reference: ' + id,
    'Project: ' + project,
    'Team: ' + fields.team,
    'University: ' + fields.university,
    'Team lead: ' + fields.name,
    'Email: ' + fields.email,
    ...(fields.phone ? ['Phone: ' + fields.phone] : []),
    'Permission to contact you about this application: Yes',
    '',
    'Your proposal',
    fields.proposal,
  ].join('\n');
}

// Handle applications from the public form and queue the applicant's receipt with the saved
// application.
async function submitPublicApplication(req) {
  checkPublicFormOrigin(req);
  const body = req.body ?? {};
  if (body.website) return;
  if (typeof body.submission !== 'string' || !submissionPattern.test(body.submission)) {
    throw httpError(400, 'Reload the application form before submitting.');
  }
  if (body.consent !== 'yes') throw httpError(400, 'Confirm that SRCA may contact you about this application.');
  if (!body.opportunity) throw httpError(400, 'Choose an open problem.');
  const key = body.submission.toLowerCase();
  const fields = {
    opportunity: recordId(body.opportunity),
    team: input(body.team, 'team name', 80),
    university: input(body.organization, 'university', 160),
    name: input(body.name, 'team lead name', 120),
    email: input(body.email, 'email address', 254),
    phone: input(body.phone, 'phone number', 40, false),
    proposal: input(body.message, 'proposal', 3000).replace(/\r\n?/g, '\n'),
  };
  const email = fields.email.toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Enter a valid email address.');
  const fingerprint = createHash('sha256').update(JSON.stringify({ ...fields, email, form: 'university-application' })).digest('hex');
  return transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 1))', [key]);
    const { rows: [existing] } = await client.query(
      'SELECT request_hash, application_id FROM inquiry_submission WHERE submission_key=$1', [key]
    );
    if (existing) {
      if (existing.request_hash !== fingerprint) throw httpError(409, 'This form was already submitted. Reload it to start another application.');
      return existing.application_id;
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 3))', [fingerprint]);
    await rateLimit(client, 'intake-ip', req.ip || 'unknown', 20, 60);
    await rateLimit(client, 'intake-email', email, 5, 60);
    const { rows: [duplicate] } = await client.query(`SELECT application_id FROM inquiry_submission
      WHERE request_hash=$1 AND application_id IS NOT NULL AND created_at > now()-interval '10 minutes'
      ORDER BY created_at DESC LIMIT 1`, [fingerprint]);
    if (duplicate) {
      await client.query(
        'INSERT INTO inquiry_submission(submission_key,request_hash,application_id) VALUES($1,$2,$3)',
        [key,fingerprint,duplicate.application_id]
      );
      return duplicate.application_id;
    }
    await client.query('SELECT opportunity_id FROM opportunity WHERE opportunity_id=$1 FOR SHARE', [fields.opportunity]);
    const { rows: [project] } = await client.query(
      'SELECT title FROM public_university_opportunity WHERE opportunity_id=$1', [fields.opportunity]
    );
    if (!project) throw httpError(409, 'This problem is no longer accepting applications. Choose another open problem.');
    const contact = await findOrCreateContact(client, fields);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 5))', ['university-team:' + contact]);
    const { rows: [team] } = await client.query(`SELECT team_id FROM student_team
      WHERE lead_contact_id=$1 AND lower(team_name)=lower($2) AND lower(university_name)=lower($3)
      ORDER BY team_id LIMIT 1`, [contact,fields.team,fields.university]);
    const teamId = team?.team_id || (await client.query(`INSERT INTO student_team(team_name,university_name,lead_contact_id)
      VALUES($1,$2,$3) RETURNING team_id`, [fields.team,fields.university,contact])).rows[0].team_id;
    const { rows: [application] } = await client.query(`INSERT INTO application
      (opportunity_id,team_id,proposal,contact_consent_at,applicant_name,applicant_phone)
      SELECT opportunity_id,$2,$3,now(),$4,$5 FROM public_university_opportunity WHERE opportunity_id=$1
      ON CONFLICT (opportunity_id,team_id) DO NOTHING RETURNING application_id`,
    [fields.opportunity,teamId,fields.proposal,fields.name,fields.phone]);
    if (!application) throw httpError(409, 'This project is closed or your team has already applied for it. Contact SRCA for help.');
    const id = application.application_id;
    await client.query(
      'INSERT INTO inquiry_submission(submission_key,request_hash,application_id) VALUES($1,$2,$3)', [key,fingerprint,id]
    );
    await client.query(`INSERT INTO crm_email_outbox(application_id,kind,recipient,receipt_text)
      VALUES($1,'acknowledgment',$2,$3)`, [id,fields.email,applicationReceipt(fields,project.title,id)]);
    return id;
  });
}

module.exports = { applyPath, renderApplication, submitPublicApplication };

