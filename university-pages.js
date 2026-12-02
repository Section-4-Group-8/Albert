const { getPool } = require('./db');
const { checkCsrf, registerAuth, sessions, signedIn, staffAccess } = require('./project-auth');
const { can, requirePermission } = require('./staff-permissions');
const { responseError } = require('./request-errors');
const { renderUniversityInquiry, submitPublicInquiry, universityInquiryPath } = require('./inquiries');
const { displayDate, escapeHtml: h, httpError, paragraphs, recordId } = require('./site-data');
const {
  acceptReport, applications, criteriaFor, milestonesFor, opportunities, recordRelease, recordReview, reviewScores,
  saveReport, submitApplication,
} = require('./university-data');

const board = '/university-projects';
const admin = '/admin/university-projects';
const team = board + '/team';
const styles = '<link rel="stylesheet" href="/university-projects.css">';
const inquiryStyles = styles + '<link rel="stylesheet" href="/get-involved.css">';
const scripts = styles + '<script src="/university-projects.js" defer></script>';
const statusLabel = { submitted: 'Submitted', approved: 'Approved', rejected: 'Declined', withdrawn: 'Withdrawn' };
const money = (amount, currency) => h(currency.trim()) + ' ' + h(new Intl.NumberFormat('en', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format(Number(amount)));

function hidden(name, value) {
  return `<input type="hidden" name="${name}" value="${h(value)}">`;
}

function form(action, csrf, body, button) {
  return `<form class="project-form" method="post" action="${action}">
    ${hidden('csrf', csrf)}${body}<button class="button" type="submit">${button}</button>
  </form>`;
}

function opportunityCards(records) {
  if (!records.length) return '<p>There are no open problems right now.</p>';
  return `<div class="project-grid">${records.map(item => `<article class="pillar">
    <h3>${h(item.title)}</h3>${paragraphs(item.problem)}
    ${item.closes_on ? `<p>Apply by ${displayDate(item.closes_on)}</p>` : ''}
    <a class="button project-apply" href="${universityInquiryPath}?opportunity=${h(item.opportunity_id)}" aria-label="Apply for ${h(item.title)}">Apply</a>
  </article>`).join('')}</div>`;
}

function applicationForm(records, req) {
  if (!records.length) return '<p>There are no open opportunities accepting applications.</p>';
  if (!req.identity.email) return '<p>Verify your email address with your sign-in provider before applying.</p>';
  const options = records.map(item => `<option value="${item.opportunity_id}"${item.opportunity_id === req.query.opportunity ? ' selected' : ''}>${h(item.title)}</option>`).join('');
  return form(team + '/applications', req.session.csrf, `
    <label>Open problem <select name="opportunity" required>
      <option value="">Choose a project</option>${options}</select></label>
    <label>Team name <input name="team" required maxlength="80"></label>
    <label>University <input name="university" required maxlength="100"></label>
    <label>Team lead name <input name="lead" required maxlength="120" autocomplete="name"></label>
    <p>Team lead email <strong>${h(req.identity.email)}</strong></p>
    <label>Proposal <textarea name="proposal" required maxlength="3000" rows="5"></textarea></label>
    <p>Include the community need, local constraints, a budget estimate, and how you would measure results.</p>`,
  'Submit application');
}

function applicationList(records, prefix) {
  if (!records.length) return '<p>No applications yet.</p>';
  return records.map(item => `<article class="project-record">
    <h3><a href="${prefix}/${item.application_id}">${h(item.team_name)} – ${h(item.title)}</a></h3>
    <p>${h(item.university_name)} · ${statusLabel[item.status]}</p>
  </article>`).join('');
}

function reviewForm(id, criteria, csrf) {
  if (!criteria.length) return '<p>A rubric needs to be published for this opportunity before it can be reviewed.</p>';
  const fields = criteria.map(criterion => `<label>${h(criterion.label)} (maximum ${h(criterion.maximum_score)}, weight ${h(criterion.weight)})
    <input name="score-${criterion.criterion_id}" type="number" min="0" max="${h(criterion.maximum_score)}" step="0.01" required></label>
    <label>Reviewer note (optional)<textarea name="note-${criterion.criterion_id}" maxlength="1000" rows="2"></textarea></label>`).join('');
  const milestoneFields = `<fieldset><legend>Milestone</legend>
    <label>Deliverable <input name="milestoneDeliverable" maxlength="500" data-required></label>
    <label>Due date (optional) <input type="date" name="milestoneDue"></label>
    <label>Planned amount <input type="number" name="milestoneAmount" min="0" max="999999999999.99" step="0.01" data-required></label>
  </fieldset>`;
  return form(`${admin}/${id}/review`, csrf, `<h2>Rubric and decision</h2>${fields}
    <label>Decision <select name="decision" data-review-decision required>
      <option value="">Choose a decision</option><option value="approved">Approve</option><option value="rejected">Decline</option>
    </select></label>
    <fieldset data-approval><legend>Funding and milestones for approval</legend>
      <label>Approved funding <input type="number" name="budget" min="0" max="999999999999.99" step="0.01" data-required></label>
      <label>Currency code <input name="currency" maxlength="3" pattern="[A-Za-z]{3}" value="SBD" data-required></label>
      <div data-milestone-list>${milestoneFields}</div>
      <template data-milestone-template>${milestoneFields}</template>
      <button class="button" type="button" data-add-milestone>Add milestone</button>
      <button class="button" type="button" data-remove-milestone>Remove last milestone</button>
    </fieldset>`, 'Save review and decision');
}

function scoreMarkup(scores) {
  const reviews = Map.groupBy(scores, item => item.application_review_id);
  return [...reviews.values()].map(items => {
    const weight = items.reduce((sum, item) => sum + Number(item.weight), 0);
    const total = items.reduce((sum, item) => sum + (Number(item.score) / Number(item.maximum_score)) * Number(item.weight), 0);
    return `<details><summary>Weighted rubric score ${(total * 100 / weight).toFixed(1)}%</summary>
      <ul>${items.map(item => `<li>${h(item.label)} – ${h(item.score)} / ${h(item.maximum_score)}${paragraphs(item.note)}</li>`).join('')}</ul>
    </details>`;
  }).join('');
}

function milestoneMarkup(items, id, csrf, reviewing, mayManage = reviewing) {
  if (!items.length) return '<p>Milestones have yet to be scheduled.</p>';
  let ready = true;
  return `<ol class="project-milestones">${items.map(item => {
    let actions = '';
    const route = `${reviewing ? admin : team + '/applications'}/${id}/milestones/${item.milestone_id}`;
    if (ready && !item.complete) {
      if (!reviewing && !item.report_id) {
        actions = form(route + '/report', csrf,
          '<label>Progress, results, and next steps <textarea name="report" maxlength="3000" rows="4" required></textarea></label>',
          'Submit progress report');
      } else if (reviewing && mayManage && item.report_id && !item.accepted_at) {
        actions = form(route + '/accept', csrf, hidden('reportId', item.report_id), 'Accept report');
      } else if (reviewing && mayManage && item.accepted_at) {
        actions = form(route + '/release', csrf, hidden('released', item.released) +
          '<label>Amount already paid <input type="number" name="amount" min="0.01" max="999999999999.99" step="0.01" required></label>',
        'Record funding release');
      }
    }
    const status = item.complete ? 'Complete' : item.accepted_at ? 'Report accepted'
      : item.report_id ? 'Report awaiting review' : ready ? 'Ready for progress report' : 'Pending earlier milestones';
    ready = ready && item.complete;
    return `<li><h3>${h(item.deliverable)}</h3>
      <p>${status}${item.due_on ? ' · Due ' + displayDate(item.due_on) : ''}</p>
      <p>Planned ${money(item.planned_amount, item.currency_code)} · Released ${money(item.released, item.currency_code)}</p>
      ${item.report_id ? `<details><summary>Read progress report</summary>${paragraphs(item.body)}</details>` : ''}
      ${actions}</li>`;
  }).join('')}</ol>`;
}

function registerUniversityRoutes(app, { readView, renderPage }) {
  registerAuth(app);
  function send(res, title, body, assets = styles) {
    return res.send(renderPage('university-projects', h(title) + ' | SRCA', h(title), assets, body));
  }

  app.get(board, async (_req, res) => {
    const cards = opportunityCards(await opportunities());
    const body = readView('university-projects').replace('{{opportunities}}', () => cards)
      .replace('{{receiptNotice}}', process.env.CRM_MAIL_FROM ? 'SRCA sends you a copy of your inquiry. ' : '');
    send(res, 'University project board', body);
  });

  async function sendInquiry(res, values = {}, error = '', status = 200) {
    const open = await opportunities();
    const notice = error || (values.opportunity && !open.some(item => item.opportunity_id === values.opportunity)
      ? 'That project is no longer accepting inquiries. Choose another project or send a general inquiry.' : '');
    const body = await renderUniversityInquiry(readView('university-inquiry'), open, values, notice);
    return send(res.status(status).set('Cache-Control', 'no-store'), 'University project inquiry', body, inquiryStyles);
  }

  app.get(universityInquiryPath, (req, res) => sendInquiry(res, {
    opportunity: typeof req.query.opportunity === 'string' ? req.query.opportunity : '',
  }));
  app.post(universityInquiryPath, async (req, res) => {
    try {
      await submitPublicInquiry(req, { universityProject: true });
      return res.redirect(303, universityInquiryPath + '/received');
    } catch (error) {
      const { status, message } = responseError(error);
      if (![400, 404, 409].includes(status)) throw error;
      return sendInquiry(res, req.body ?? {}, message, status);
    }
  });
  app.get(universityInquiryPath + '/received', (_req, res) => {
    send(res.set('Cache-Control', 'no-store'), 'University inquiry received', `<main id="main-content" class="project-board" tabindex="-1">
      <section class="container section-spacing"><h1>Inquiry received</h1>
        <p>A member of the SRCA team will review your inquiry and follow up using the email address you provided.</p>
        ${process.env.CRM_MAIL_FROM ? '<p>A copy of your submission will be sent to that address.</p>' : ''}
        <p><a href="${board}">Back to university projects</a></p></section></main>`);
  });

  app.get(team, sessions, signedIn, async (req, res) => {
    const [records, open] = await Promise.all([applications({ subject: req.identity.sub }), opportunities()]);
    send(res, 'Your university projects', `<main id="main-content" class="project-board" tabindex="-1">
      <section class="container section-spacing"><h1>Your university projects</h1>
        <p><a href="${board}">University project board</a></p>
        ${form('/auth/logout', req.session.csrf, '', 'Sign out')}
        <h2>Your applications</h2><div id="project-records">${applicationList(records, team + '/applications')}</div>
      </section>
      <section class="container section-spacing" id="apply"><h2>Apply for a university project</h2>${applicationForm(open, req)}</section>
    </main>`);
  });

  app.post(team + '/applications', sessions, signedIn, checkCsrf, async (req, res) => {
    const id = await submitApplication(req.body, req.identity);
    res.redirect(303, team + '/applications/' + id);
  });

  app.get(admin, staffAccess, requirePermission('university.read'), async (req, res) => {
    const records = applicationList(await applications(), admin);
    send(res, 'University project review', readView('university-project-review')
      .replace('{{universityInquiryQueue}}', () => can(req.staff, 'crm.manage')
        ? '<p><a href="/admin/crm?type=university#inquiries">Review university inquiries in CRM</a></p>' : '')
      .replace('{{applicationRecords}}', () => records)
      .replace('{{signOut}}', () => form('/admin/logout', req.session.csrf, '', 'Sign out')));
  });

  async function detail(req, res, reviewing) {
    const id = recordId(req.params.id);
    const [item] = await applications({ id, subject: reviewing ? null : req.identity.sub });
    if (!item) throw httpError(404, 'Application not found.');
    const [milestones, scores, criteria] = await Promise.all([
      item.status === 'approved' ? milestonesFor(id) : [],
      reviewing ? reviewScores(id) : [],
      reviewing && can(req.staff, 'university.manage') && item.status === 'submitted' ? criteriaFor(getPool(), item.opportunity_id) : [],
    ]);
    send(res, item.title, `<main id="main-content" class="project-board" tabindex="-1">
      <section class="container section-spacing">
        <p><a href="${reviewing ? admin : team}">${reviewing ? 'Back to application queue' : 'Back to your projects'}</a></p>
        <h1>${h(item.title)}</h1><p>${h(item.team_name)} · ${h(item.university_name)} · ${statusLabel[item.status]}</p>
        <h2>Proposal</h2>${paragraphs(item.proposal)}${scoreMarkup(scores)}
        ${reviewing && can(req.staff, 'university.manage') && item.status === 'submitted' ? reviewForm(id, criteria, req.session.csrf) : ''}
        ${item.status === 'approved' ? `<h2>Milestones</h2>
          <p>Approved funding ${money(item.approved_funding_total, item.approved_currency_code)}</p>
          ${milestoneMarkup(milestones, id, req.session.csrf, reviewing, can(req.staff, 'university.manage'))}` : ''}
      </section>
    </main>`, scripts);
  }

  app.get(team + '/applications/:id', sessions, signedIn, (req, res) => detail(req, res, false));
  app.get(admin + '/:id', staffAccess, requirePermission('university.read'), (req, res) => detail(req, res, true));
  app.post(admin + '/:id/review', staffAccess, requirePermission('university.manage'), checkCsrf, async (req, res) => {
    const id = recordId(req.params.id);
    await recordReview(id, req.staffId, req.body);
    res.redirect(303, admin + '/' + id);
  });
  app.post(team + '/applications/:id/milestones/:milestone/report', sessions, signedIn, checkCsrf, async (req, res) => {
    const id = recordId(req.params.id);
    await saveReport(id, recordId(req.params.milestone), req.identity.sub, req.body);
    res.redirect(303, team + '/applications/' + id);
  });
  for (const [action, handler] of [['accept', acceptReport], ['release', recordRelease]]) {
    app.post(`${admin}/:id/milestones/:milestone/${action}`, staffAccess, requirePermission('university.manage'), checkCsrf, async (req, res) => {
      const id = recordId(req.params.id);
      await handler(id, recordId(req.params.milestone), req.staffId, req.body);
      res.redirect(303, admin + '/' + id);
    });
  }
}

module.exports = { registerUniversityRoutes };
