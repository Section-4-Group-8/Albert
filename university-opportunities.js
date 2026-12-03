const { getPool } = require('./db');
const { recordAudit } = require('./audit-log');
const { staffAccess, checkCsrf } = require('./project-auth');
const { requirePermission } = require('./staff-permissions');
const { escapeHtml: h, httpError, input, recordId, transaction } = require('./site-data');
const { date } = require('./crm/rules');

function opportunityManagement(admin) {
  return `<p><a href="${admin}/opportunities">Manage posted problems and scoring rubrics</a></p>`;
}

function positiveDecimal(value, label, pattern) {
  if (typeof value !== 'string' || !pattern.test(value) || Number(value) <= 0) {
    throw httpError(400, `Enter a valid ${label} greater than zero.`);
  }
  return value;
}

async function change(id, body, staffId) {
  const action = body.action;
  if (!['edit', 'close', 'reopen', 'rubric-save', 'rubric-remove'].includes(action)) {
    throw httpError(400, 'Choose a valid problem action.');
  }
  await transaction(async client => {
    const { rows: [problem] } = await client.query(`SELECT status, management_revision FROM opportunity
      WHERE opportunity_id=$1 FOR UPDATE`, [id]);
    if (!problem) throw httpError(404, 'Problem not found.');
    if (problem.management_revision !== body.revision) throw httpError(409, 'This problem changed. Reload it and try again.');
    if (action === 'edit') {
      await client.query(`UPDATE opportunity SET title=$2, problem=$3, closes_on=$4 WHERE opportunity_id=$1`,
        [id, input(body.title, 'problem title', 140), input(body.problem, 'description', 3000), body.closes ? date(body.closes) : null]);
    } else if (action === 'close' || action === 'reopen') {
      const deadline = body.closes ? date(body.closes) : null;
      const status = action === 'close' ? 'closed' : 'open';
      const { rowCount } = await client.query(`UPDATE opportunity SET status=$2,
        closes_on=CASE WHEN $2='open' THEN $3::date ELSE closes_on END
        WHERE opportunity_id=$1 AND ($2='closed' OR $3::date IS NULL
          OR $3 >= (now() AT TIME ZONE 'Pacific/Guadalcanal')::date)`, [id, status, deadline]);
      if (!rowCount) throw httpError(400, 'Choose a current or future deadline, or leave it blank to reopen without a deadline.');
    } else {
      let criterion = null;
      if (body.criterion || action === 'rubric-remove') {
        const { rows: [found] } = await client.query(`SELECT criterion_id, label, weight, maximum_score FROM rubric_criterion
          WHERE opportunity_id=$1 AND criterion_id=$2 AND retired_at IS NULL`, [id, recordId(body.criterion)]);
        if (!found) throw httpError(409, 'This criterion is no longer active.');
        criterion = found;
      }
      const values = action === 'rubric-save' ? [
        input(body.label, 'criterion label', 140),
        positiveDecimal(body.weight, 'weight', /^\d{1,4}(?:\.\d{1,4})?$/),
        positiveDecimal(body.maximum, 'maximum score', /^\d{1,6}(?:\.\d{1,2})?$/),
      ] : null;
      if (criterion && values && criterion.label === values[0] && Number(criterion.weight) === Number(values[1])
        && Number(criterion.maximum_score) === Number(values[2])) return;
      if (criterion) await client.query('UPDATE rubric_criterion SET retired_at=now() WHERE criterion_id=$1', [criterion.criterion_id]);
      if (values) {
        const added = await client.query(`INSERT INTO rubric_criterion (opportunity_id, label, weight, maximum_score)
          VALUES ($1,$2,$3,$4) ON CONFLICT (opportunity_id, label) WHERE retired_at IS NULL DO NOTHING`, [id, ...values]);
        if (!added.rowCount) throw httpError(409, 'A criterion already uses that label.');
      }
    }
    await client.query('UPDATE opportunity SET management_revision=management_revision+1 WHERE opportunity_id=$1', [id]);
    await recordAudit(client, staffId, 'university_problem_' + action.replace('-', '_'), 'opportunity', id,
      body.criterion ? { criterion_id: body.criterion } : undefined);
  });
}

function registerOpportunityManagement(app, admin, send) {
  const root = admin + '/opportunities';
  const access = [staffAccess, requirePermission('university.manage')];
  app.get(root, ...access, async (req, res) => {
    const { rows } = await getPool().query(`SELECT o.opportunity_id, o.title, o.status, o.closes_on::text,
      live.opportunity_id IS NOT NULL AS accepting
      FROM opportunity o LEFT JOIN public_university_opportunity live USING (opportunity_id)
      ORDER BY o.title, o.opportunity_id`);
    send(req, res, 'Manage posted problems', `<p><a href="${admin}">Back to University Projects</a></p>
      <ul>${rows.map(row => `<li><a href="${root}/${h(row.opportunity_id)}">${h(row.title)}</a>
        · ${row.accepting ? 'Accepting applications' : row.status === 'open' ? 'Deadline passed' : h(row.status)}
        ${row.closes_on ? ' · ' + h(row.closes_on) : ''}</li>`).join('')}</ul>
      ${rows.length ? '' : '<p>No problems have been posted yet.</p>'}`);
  });
  app.get(root + '/:id', ...access, async (req, res) => {
    const id = recordId(req.params.id);
    const { rows: [item] } = await getPool().query(`SELECT o.title, o.problem, o.status, o.closes_on::text,
      o.management_revision, live.opportunity_id IS NOT NULL AS accepting
      FROM opportunity o LEFT JOIN public_university_opportunity live USING (opportunity_id) WHERE o.opportunity_id=$1`, [id]);
    if (!item) throw httpError(404, 'Problem not found.');
    const { rows: criteria } = await getPool().query(`SELECT criterion_id, label, weight, maximum_score FROM rubric_criterion
      WHERE opportunity_id=$1 AND retired_at IS NULL ORDER BY criterion_id`, [id]);
    const form = (action, fields, button) => `<form class="project-form" method="post" action="${root}/${id}">
      <input type="hidden" name="csrf" value="${h(req.session.csrf)}">
      <input type="hidden" name="revision" value="${h(item.management_revision)}">
      <input type="hidden" name="action" value="${action}">
      ${fields}<button type="submit" class="button">${button}</button></form>`;
    const deadline = `<label>Application deadline <input type="date" name="closes" value="${h(item.closes_on)}"></label>`;
    const criterionId = criterion => criterion.criterion_id
      ? `<input type="hidden" name="criterion" value="${h(criterion.criterion_id)}">` : '';
    const rubric = (criterion = {}) => form('rubric-save', criterionId(criterion) + `
      <label>Criterion <input name="label" value="${h(criterion.label)}" maxlength="140" required></label>
      <label>Weight <input type="number" name="weight" min="0.0001" max="9999.9999" step="0.0001" value="${h(criterion.weight)}" required></label>
      <label>Maximum score <input type="number" name="maximum" min="0.01" max="999999.99" step="0.01" value="${h(criterion.maximum_score)}" required></label>`,
      criterion.criterion_id ? 'Save criterion' : 'Add criterion');
    send(req, res, item.title, `<p><a href="${root}">All posted problems</a></p>
      ${req.query.saved === '1' ? '<p class="staff-notice" role="status">Changes saved.</p>' : ''}
      <section class="staff-panel staff-stack"><h2>Problem details</h2>
      <p>${item.accepting ? 'Accepting applications' : item.status === 'open' ? 'Deadline passed' : h(item.status)}</p>
      ${form('edit', `<label>Title <input name="title" value="${h(item.title)}" maxlength="140" required></label>
        <label>Description <textarea name="problem" rows="6" maxlength="3000" required>${h(item.problem)}</textarea></label>${deadline}`, 'Save problem')}
      ${item.status === 'open' ? form('close', '', 'Close problem') : ''}
      ${!item.accepting ? form('reopen', deadline, item.status === 'draft' ? 'Open problem' : 'Reopen problem') : ''}
      </section>
      <section class="staff-panel staff-stack"><h2>Scoring rubric</h2>
      <p>Changes apply to future reviews. Saved scores keep the criterion and weight used when the review was recorded.</p>
      ${criteria.map(criterion => `<details class="project-disclosure"><summary>${h(criterion.label)}</summary>
        ${rubric(criterion)}${form('rubric-remove', criterionId(criterion), 'Remove criterion')}</details>`).join('')}
      <details class="project-disclosure"><summary>Add criterion</summary>${rubric()}</details></section>`);
  });
  app.post(root + '/:id', ...access, checkCsrf, async (req, res) => {
    const id = recordId(req.params.id);
    await change(id, req.body, req.staffId);
    res.redirect(303, `${root}/${id}?saved=1`);
  });
}

module.exports = { opportunityManagement, registerOpportunityManagement };
