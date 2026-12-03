const { getPool } = require('./db');
const { findOrCreateContact, httpError, input, recordId, transaction } = require('./site-data');
const { recordAudit } = require('./audit-log');

async function opportunities() {
  const { rows } = await getPool().query(`
    SELECT opportunity_id, title, problem, closes_on::text
    FROM public_university_opportunity
    ORDER BY closes_on NULLS LAST, title, opportunity_id
  `);
  return rows;
}

async function fundedProjects() {
  const { rows } = await getPool().query(`
    SELECT title, opportunity_title, university_name, milestone_number
    FROM public_funded_university_project ORDER BY last_release DESC, application_id DESC
  `);
  return rows;
}

async function allOpportunities() {
  const { rows } = await getPool().query('SELECT opportunity_id, title FROM opportunity ORDER BY title, opportunity_id');
  return rows;
}

async function createOpportunity(body) {
  const title = input(body.title, 'open problem title', 140);
  const problem = input(body.problem, 'description', 3000);
  const deadline = dateValue(body.closes, 'closing date');
  await transaction(async client => {
    const { rows: [opportunity] } = await client.query(`
      INSERT INTO opportunity (title, problem, closes_on, status) VALUES ($1, $2, $3, 'open')
      RETURNING opportunity_id
    `, [title, problem, deadline]);
    await client.query(`
      INSERT INTO rubric_criterion (opportunity_id, label, weight, maximum_score)
      SELECT $1, label, weight, maximum_score FROM default_university_rubric
    `, [opportunity.opportunity_id]);
  });
}

async function unconvertedInquiries() {
  const { rows } = await getPool().query(`
    SELECT i.inquiry_id, i.opportunity_id, i.university_name, i.submitted_at::date::text,
           i.message, c.name, c.email_display
    FROM inquiry i JOIN contact c USING (contact_id)
    WHERE i.source_path='/university-projects/apply' AND i.crm_archived_at IS NULL
      AND NOT EXISTS (SELECT FROM application a WHERE a.source_inquiry_id=i.inquiry_id)
    ORDER BY i.submitted_at DESC, i.inquiry_id DESC
  `);
  return rows;
}

async function importInquiry(id, body) {
  const opportunityId = recordId(body.opportunity);
  const teamName = input(body.team, 'team name', 80, false);
  return transaction(async client => {
    const { rows: [inquiry] } = await client.query(`
      SELECT i.*, a.application_id, c.name AS contact_name, c.phone AS contact_phone
      FROM inquiry i LEFT JOIN application a ON a.source_inquiry_id=i.inquiry_id
      JOIN contact c USING (contact_id)
      WHERE i.inquiry_id=$1 AND i.source_path='/university-projects/apply' AND i.crm_archived_at IS NULL
      FOR UPDATE OF i
    `, [id]);
    if (!inquiry) throw httpError(404, 'University inquiry not found.');
    if (inquiry.application_id) return inquiry.application_id;
    const { rows: [existing] } = await client.query(
      'SELECT application_id FROM application WHERE source_inquiry_id=$1', [id]
    );
    if (existing) return existing.application_id;
    const { rows: [opportunity] } = await client.query('SELECT title FROM opportunity WHERE opportunity_id=$1', [opportunityId]);
    if (!opportunity) throw httpError(404, 'Open problem not found.');
    const university = inquiry.university_name;
    const { rows: [team] } = await client.query(`
      INSERT INTO student_team (team_name, university_name, lead_contact_id)
      VALUES ($1, $2, $3) RETURNING team_id
    `, [teamName || university, university, inquiry.contact_id]);
    const { rows: [application] } = await client.query(`
      INSERT INTO application (opportunity_id, team_id, proposal, submitted_at, contact_consent_at,
        source_inquiry_id, applicant_name, applicant_phone)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING application_id
    `, [opportunityId, team.team_id, inquiry.message, inquiry.submitted_at, inquiry.contact_consent_at,
      id, inquiry.contact_name, inquiry.contact_phone]);
    return application.application_id;
  });
}

async function linkApplicantTeams(identity) {
  if (!identity.email) return;
  await getPool().query(`
    INSERT INTO student_team_identity (team_id, identity_provider_subject)
    SELECT t.team_id, $2 FROM student_team t JOIN contact c ON c.contact_id=t.lead_contact_id
    WHERE c.email_normalized=$1
      AND EXISTS (SELECT FROM application a WHERE a.team_id=t.team_id AND a.contact_consent_at IS NOT NULL)
      AND NOT EXISTS (SELECT FROM student_team_identity i WHERE i.team_id=t.team_id)
    ON CONFLICT (team_id) DO NOTHING
  `, [identity.email.toLowerCase(), identity.sub]);
}

async function applications({ subject = null, id = null } = {}) {
  const { rows } = await getPool().query(`
    SELECT a.application_id, o.title, t.team_name, t.university_name, a.proposal, a.status,
           a.approved_funding_total, a.approved_currency_code, a.opportunity_id, a.public_title,
           a.submitted_at::date::text AS submitted_on, COALESCE(a.applicant_name,c.name) AS lead_name,
           c.email_display, CASE WHEN a.applicant_name IS NOT NULL THEN a.applicant_phone ELSE c.phone END AS phone,
           mail.sent_at AS receipt_sent_at, mail.attempt_count AS receipt_attempt_count
    FROM application a
    JOIN student_team t USING (team_id)
    JOIN opportunity o USING (opportunity_id)
    JOIN contact c ON c.contact_id=t.lead_contact_id
    LEFT JOIN student_team_identity identity USING (team_id)
    LEFT JOIN crm_email_outbox mail USING (application_id)
    WHERE ($1::text IS NULL OR identity.identity_provider_subject = $1)
      AND ($2::bigint IS NULL OR a.application_id = $2)
    ORDER BY a.submitted_at DESC, a.application_id DESC
  `, [subject, id]);
  return rows;
}

async function criteriaFor(client, opportunityId) {
  const { rows } = await client.query(`
    SELECT criterion_id, label, weight, maximum_score
    FROM rubric_criterion WHERE opportunity_id = $1 ORDER BY criterion_id
  `, [opportunityId]);
  return rows;
}

async function reviewScores(id) {
  const { rows } = await getPool().query(`
    SELECT r.application_review_id, s.score, s.note, c.label, c.weight, c.maximum_score
    FROM application_review r
    JOIN criterion_score s USING (application_review_id)
    JOIN rubric_criterion c USING (criterion_id)
    WHERE r.application_id = $1 ORDER BY r.reviewed_at, r.application_review_id, c.criterion_id
  `, [id]);
  return rows;
}

async function milestonesFor(id) {
  const { rows } = await getPool().query(`
    SELECT m.milestone_id, m.milestone_number, m.deliverable, m.due_on::text, m.planned_amount,
           m.currency_code, r.report_id, r.body, r.accepted_at, r.submitted_by, COALESCE(f.released, 0)::text AS released,
           (r.accepted_at IS NOT NULL AND COALESCE(f.released, 0) >= m.planned_amount) AS complete
    FROM milestone m
    LEFT JOIN LATERAL (
      SELECT p.report_id, p.body, p.accepted_at, p.submitted_by FROM progress_report p
      WHERE p.milestone_id = m.milestone_id ORDER BY p.submitted_at DESC, p.report_id DESC LIMIT 1
    ) r ON true
    LEFT JOIN LATERAL (
      SELECT sum(amount) AS released FROM funding_release WHERE milestone_id = m.milestone_id
    ) f ON true
    WHERE m.application_id = $1 ORDER BY m.milestone_number
  `, [id]);
  return rows;
}

async function submitApplication(body, identity) {
  if (!identity.email || identity.email.length > 254) {
    throw httpError(403, 'Verify your sign-in email address before applying.');
  }
  const opportunityId = recordId(body.opportunity);
  const teamName = input(body.team, 'team name', 80);
  const university = input(body.university, 'university', 100);
  const proposal = input(body.proposal, 'proposal', 3000);
  const lead = input(body.lead, 'team lead name', 120);
  return transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 2))', [identity.sub]);
    const existing = await client.query(`
      SELECT t.team_id, a.application_id FROM student_team_identity i
      JOIN student_team t USING (team_id)
      LEFT JOIN application a ON a.team_id = t.team_id AND a.opportunity_id = $4
      WHERE i.identity_provider_subject = $1 AND lower(t.team_name) = lower($2)
        AND lower(t.university_name) = lower($3)
      ORDER BY a.application_id NULLS LAST, t.team_id LIMIT 1
    `, [identity.sub, teamName, university, opportunityId]);
    if (existing.rows[0]?.application_id) return existing.rows[0].application_id;
    let teamId = existing.rows[0]?.team_id;
    if (!teamId) {
      const contact = await findOrCreateContact(client, { name: lead, email: identity.email });
      const { rows: [team] } = await client.query(`
        INSERT INTO student_team (team_name, university_name, lead_contact_id)
        VALUES ($1, $2, $3) RETURNING team_id
      `, [teamName, university, contact]);
      teamId = team.team_id;
      await client.query('INSERT INTO student_team_identity VALUES ($1, $2)', [teamId, identity.sub]);
    }
    const { rows: [application] } = await client.query(`
      INSERT INTO application (opportunity_id, team_id, proposal)
      SELECT opportunity_id, $2, $3 FROM public_university_opportunity WHERE opportunity_id = $1
      RETURNING application_id
    `, [opportunityId, teamId, proposal]);
    if (!application) throw httpError(409, 'This opportunity is closed to new applications.');
    return application.application_id;
  });
}

function decimal(value, name, integerDigits = 12) {
  const pattern = new RegExp(`^\\d{1,${integerDigits}}(?:\\.\\d{1,2})?$`);
  if (typeof value !== 'string' || !pattern.test(value)) throw httpError(400, `Enter a valid ${name}.`);
  return value;
}

function dateValue(value, label) {
  const due = input(value, label, 10, false);
  if (!due) return null;
  const parsed = new Date(due + 'T00:00:00Z');
  if (!/^\d{4}-\d\d-\d\d$/.test(due) || due.startsWith('0000') || !Number.isFinite(+parsed)
      || parsed.toISOString().slice(0, 10) !== due) throw httpError(400, 'Enter a valid ' + label + '.');
  return due;
}

function milestonesFrom(body) {
  const { milestoneDeliverable, milestoneDue, milestoneAmount } = body;
  if (![milestoneDeliverable, milestoneDue, milestoneAmount].every(items => Array.isArray(items) && items.length === 3)) {
    throw httpError(400, 'Enter exactly three milestones.');
  }
  return milestoneDeliverable.map((value, index) => ({
    deliverable: input(value, 'milestone deliverable', 500),
    due: dateValue(milestoneDue[index], 'milestone due date'),
    amount: decimal(milestoneAmount[index], 'milestone amount'),
  }));
}

function totalBudget(milestones) {
  const cents = milestones.reduce((sum, { amount }) => {
    const [whole, fractional = ''] = amount.split('.');
    return sum + BigInt(whole) * 100n + BigInt(fractional.padEnd(2, '0'));
  }, 0n);
  if (cents > 99999999999999n) throw httpError(400, 'The total approved funding is too large.');
  return (cents / 100n) + '.' + String(cents % 100n).padStart(2, '0');
}

async function lockSubmitted(client, id, expectedReview) {
  const { rows: [application] } = await client.query(
    'SELECT opportunity_id, status FROM application WHERE application_id=$1 FOR UPDATE', [id]
  );
  if (!application) throw httpError(404, 'Application not found.');
  if (application.status !== 'submitted') throw httpError(409, 'A decision has already been recorded.');
  const { rows: [review] } = await client.query(`
    SELECT application_review_id FROM application_review WHERE application_id=$1
    ORDER BY reviewed_at DESC, application_review_id DESC LIMIT 1
  `, [id]);
  const latestReview = review?.application_review_id || '0';
  if (latestReview !== expectedReview) throw httpError(409, 'Another reviewer saved scores. Reload this application before continuing.');
  return { ...application, latestReview };
}

async function scoreApplication(id, staffId, body) {
  await transaction(async client => {
    const application = await lockSubmitted(client, id, body.latestReview);
    const criteria = await criteriaFor(client, application.opportunity_id);
    if (!criteria.length) throw httpError(409, 'Set up the opportunity rubric before reviewing applications.');
    const scores = criteria.map(criterion => {
      const score = decimal(body['score-' + criterion.criterion_id], 'rubric score', 6);
      if (Number(score) > Number(criterion.maximum_score)) throw httpError(400, 'A score exceeds its rubric maximum.');
      return {
        id: criterion.criterion_id, score,
        note: input(body['note-' + criterion.criterion_id], 'rubric note', 1000, false),
      };
    });
    const { rows: [review] } = await client.query(`
      INSERT INTO application_review (application_id, reviewer_id) VALUES ($1, $2) RETURNING application_review_id
    `, [id, staffId]);
    for (const { id: criterionId, score, note } of scores) {
      await client.query(`
        INSERT INTO criterion_score (application_review_id, criterion_id, score, note) VALUES ($1, $2, $3, $4)
      `, [review.application_review_id, criterionId, score, note]);
    }
  });
}

async function recordReview(id, staffId, body) {
  const decision = body.decision;
  if (!['approved', 'rejected'].includes(decision)) throw httpError(400, 'Choose a review decision.');
  const approved = decision === 'approved';
  const publicTitle = approved ? input(body.publicTitle, 'public project name', 140, false) : null;
  const currency = approved ? input(body.currency, 'currency code', 3).toUpperCase() : null;
  if (approved && !/^[A-Z]{3}$/.test(currency)) throw httpError(400, 'Enter a three-letter currency code.');
  const milestones = approved ? milestonesFrom(body) : [];
  const budget = approved ? totalBudget(milestones) : null;

  await transaction(async client => {
    const { latestReview } = await lockSubmitted(client, id, body.latestReview);
    if (latestReview === '0') throw httpError(409, 'Save a rubric review before recording a decision.');
    await client.query(`
      UPDATE application SET status = $2, approved_funding_total = $3, approved_currency_code = $4,
        decided_by = $5, decided_at = now(), public_title = $6 WHERE application_id = $1
    `, [id, decision, budget, currency, staffId, publicTitle]);
    for (const [index, milestone] of milestones.entries()) {
      await client.query(`
        INSERT INTO milestone (application_id, milestone_number, deliverable, due_on, planned_amount, currency_code)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [id, index + 1, milestone.deliverable, milestone.due, milestone.amount, currency]);
    }
    await recordAudit(client, staffId, 'university_application_reviewed', 'application', id, {
      decision,
      approved_amount: approved ? budget : null,
      currency,
      rubric_criteria_count: scores.length,
      milestones_created: milestones.length,
    });
  });
}

async function lockMilestone(client, id, milestoneId, subject = null) {
  const { rows: [application] } = await client.query(`
    SELECT a.status FROM application a LEFT JOIN student_team_identity identity USING (team_id)
    WHERE a.application_id = $1 AND ($2::text IS NULL OR identity.identity_provider_subject = $2)
    FOR UPDATE OF a
  `, [id, subject]);
  if (!application) throw httpError(404, 'Application not found.');
  if (application.status !== 'approved') throw httpError(409, 'Milestones become available after approval.');
  const { rows: [milestone] } = await client.query(`
    SELECT m.milestone_id,
      NOT EXISTS (
        SELECT 1 FROM milestone earlier WHERE earlier.application_id = m.application_id
          AND earlier.milestone_number < m.milestone_number
          AND (NOT EXISTS (SELECT 1 FROM progress_report p WHERE p.milestone_id = earlier.milestone_id AND p.accepted_at IS NOT NULL)
            OR earlier.planned_amount > (SELECT COALESCE(sum(amount), 0) FROM funding_release f WHERE f.milestone_id = earlier.milestone_id))
      ) AS ready
    FROM milestone m WHERE m.application_id = $1 AND m.milestone_id = $2
  `, [id, milestoneId]);
  if (!milestone) throw httpError(404, 'Milestone not found.');
  if (!milestone.ready) throw httpError(409, 'Finish earlier milestones before updating this one.');
  return milestone;
}

async function saveReport(id, milestoneId, subject, body, staffId = null) {
  const report = input(body.report, 'progress report', 3000);
  await transaction(async client => {
    await lockMilestone(client, id, milestoneId, subject);
    const { rowCount } = await client.query(`
      INSERT INTO progress_report (milestone_id, body, submitted_by)
      SELECT $1, $2, $3 WHERE NOT EXISTS (SELECT 1 FROM progress_report WHERE milestone_id = $1)
    `, [milestoneId, report, staffId]);
    if (!rowCount) throw httpError(409, 'A report has already been submitted for this milestone.');
  });
}

async function acceptReport(id, milestoneId, staffId, body) {
  const reportId = recordId(body.reportId);
  await transaction(async client => {
    await lockMilestone(client, id, milestoneId);
    const { rowCount } = await client.query(`
      UPDATE progress_report SET accepted_by = $3, accepted_at = now()
      WHERE report_id = $1 AND milestone_id = $2 AND accepted_at IS NULL
    `, [reportId, milestoneId, staffId]);
    if (!rowCount) throw httpError(409, 'This report was already accepted or is no longer available.');
    await recordAudit(client, staffId, 'university_report_accepted', 'progress_report', reportId,
      { application_id: id, milestone_id: milestoneId });
  });
}

async function recordRelease(id, milestoneId, staffId, body) {
  const amount = decimal(body.amount, 'release amount');
  const expected = decimal(body.released, 'previously released amount');
  if (Number(amount) <= 0) throw httpError(400, 'Enter a release amount greater than zero.');
  await transaction(async client => {
    await lockMilestone(client, id, milestoneId);
    const { rowCount, rows } = await client.query(`
      INSERT INTO funding_release (milestone_id, released_by, amount)
      SELECT $1, $2, $3::numeric
      WHERE (SELECT COALESCE(sum(amount), 0) FROM funding_release WHERE milestone_id = $1) = $4::numeric
        AND EXISTS (SELECT 1 FROM progress_report WHERE milestone_id = $1 AND accepted_at IS NOT NULL)
      RETURNING release_id
    `, [milestoneId, staffId, amount, expected]);
    if (!rowCount) throw httpError(409, 'Accept the report or reload the updated release balance before continuing.');
    await recordAudit(client, staffId, 'university_funding_released', 'funding_release', rows[0].release_id,
      { application_id: id, milestone_id: milestoneId, amount });
  });
}

module.exports = {
  acceptReport, allOpportunities, applications, createOpportunity, criteriaFor, fundedProjects,
  importInquiry, linkApplicantTeams, milestonesFor, opportunities, recordRelease, recordReview,
  reviewScores, saveReport, scoreApplication, submitApplication, unconvertedInquiries,
};
