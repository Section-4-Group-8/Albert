const { getPool } = require('./db');
const { staffPage } = require('./admin-pages');
const { checkCsrf, registerAuth, sessions, signedIn, staffAccess } = require('./project-auth');
const { can, requirePermission } = require('./staff-permissions');
const { logServerError, responseError } = require('./request-errors');
const { displayDate, escapeHtml: h, httpError, paragraphs, recordId } = require('./site-data');
const { applyPath, renderApplication, submitPublicApplication } = require('./university-intake');
const {
  acceptReport, addMilestone, allOpportunities, applications, createOpportunity, criteriaFor, editMilestone, fundedProjects,
  importInquiry, linkApplicantTeams, milestonesFor, opportunities, recordRelease, recordReview,
  reviewScores, saveReport, scoreApplication, submitApplication, unconvertedInquiries,
} = require('./university-data');

const { registerOpportunityManagement } = require('./university-opportunities');

const board = '/university-projects';
const admin = '/admin/university-projects';
const team = board + '/team';
const styles = '<link rel="stylesheet" href="/university-projects.css">';
const applicationStyles = styles + '<link rel="stylesheet" href="/get-involved.css">';
const scripts = styles + '<script src="/university-projects.js" defer></script>';
const statusLabel = { submitted: 'Submitted', approved: 'Approved', rejected: 'Declined', withdrawn: 'Withdrawn' };
const amountFormat = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (amount, currency) => h(currency.trim()) + ' ' + amountFormat.format(Number(amount));

function hidden(name, value) {
  return `<input type="hidden" name="${name}" value="${h(value)}">`;
}

function form(action, csrf, body, button, extra = '') {
  return `<form class="project-form" method="post" action="${action}" ${extra}>
    ${hidden('csrf', csrf)}${body}<p class="privacy-notice"><a href="/privacy" target="_blank" rel="noopener">Privacy policy</a> explains how SRCA uses and protects this information.</p><button class="button" type="submit">${button}</button>
  </form>`;
}

function opportunityCards(records, funded) {
  if (!records.length) return '<p>There are no open problems accepting applications right now.</p>';
  return `<div class="project-grid">${records.map(item => {
    const projects = funded.filter(project => String(project.opportunity_id) === String(item.opportunity_id));
    return `<article class="pillar">
      <h3>${h(item.title)}</h3>${paragraphs(item.problem)}
      ${item.closes_on ? `<p>Apply by ${displayDate(item.closes_on)}</p>` : ''}
      <section class="approved-projects" aria-label="Approved projects for ${h(item.title)}">
        <h4>Approved projects</h4>
        ${projects.length
          ? `<ul>${projects.map(project => `<li><strong>${h(project.title)}</strong> · ${h(project.university_name)} · reached milestone ${h(project.milestone_number)}</li>`).join('')}</ul>`
          : '<p>No approved project has reached a publicly reportable funded milestone yet.</p>'}
      </section>
      <a class="button project-apply" href="${applyPath}?opportunity=${h(item.opportunity_id)}" aria-label="Apply for ${h(item.title)}">Apply</a>
    </article>`;
  }).join('')}</div>`;
}

function fundedCards(records, openOpportunities) {
  const openIds = new Set(openOpportunities.map(item => String(item.opportunity_id)));
  const past = records.filter(item => !openIds.has(String(item.opportunity_id)));
  if (!past.length) return '';
  const grouped = Map.groupBy(past, item => String(item.opportunity_id));
  return `<section class="project-funded" aria-labelledby="funded-projects">
    <h3 id="funded-projects">Approved projects linked to past problems</h3>
    <div class="project-grid">${[...grouped.values()].map(projects => `<article class="pillar">
      <h4>${h(projects[0].opportunity_title)}</h4>
      <ul>${projects.map(item => `<li><strong>${h(item.title)}</strong> · ${h(item.university_name)} · reached milestone ${h(item.milestone_number)}</li>`).join('')}</ul>
    </article>`).join('')}</div>
  </section>`;
}

function applicationList(records, prefix, grouped = false) {
  if (!records.length) return '<p>No applications yet.</p>';
  const heading = grouped ? 'h5' : 'h3';
  return `<div class="project-records">${records.map(item => `<article class="project-record">
    <${heading}><a href="${prefix}/${h(item.application_id)}">${h(item.team_name)}${grouped ? '' : ' · ' + h(item.title)}</a></${heading}>
    <p>${h(item.university_name)}${item.submitted_on ? ' · ' + displayDate(item.submitted_on) : ''}</p>
    <p><span class="staff-status ${h(item.status)}">${statusLabel[item.status]}</span></p>
  </article>`).join('')}</div>`;
}

function postedProblems(projects, applications, mayManage) {
  if (!projects.length) return '<p>No problems have been posted yet.</p>';
  const byProblem = Map.groupBy(applications, item => item.opportunity_id);
  const statuses = { draft: 'Draft', open: 'Deadline passed', closed: 'Closed', archived: 'Archived' };

  return projects.map(problem => {
    const id = h(problem.opportunity_id);
    const status = problem.accepting ? 'Accepting applications' : statuses[problem.status];
    return `<article class="staff-panel staff-stack" id="problem-${id}" aria-labelledby="problem-title-${id}">
      <header class="staff-heading">
        <div><h3 id="problem-title-${id}">${h(problem.title)}</h3>
          <p>${status}${problem.closes_on ? ' · Application deadline ' + displayDate(problem.closes_on) : ''}</p></div>
        ${mayManage ? `<a class="button project-manage" href="${admin}/opportunities/${id}" aria-label="Manage ${h(problem.title)}">Manage</a>` : ''}
      </header>
      <h4>Applications</h4>
      ${applicationList(byProblem.get(problem.opportunity_id) || [], admin, true)}
    </article>`;
  }).join('');
}

function openProblemForm(csrf) {
  return `<details class="staff-panel project-disclosure">
    <summary>Publish an open problem</summary>
    ${form(admin + '/opportunities', csrf, `
      <label>Title <input name="title" maxlength="140" required></label>
      <label>Problem description <textarea name="problem" rows="5" maxlength="3000" required></textarea></label>
      <label>Application deadline (optional) <input name="closes" type="date"></label>`,
    'Publish open problem')}
  </details>`;
}

function earlierInquiries(records, projects, csrf) {
  if (!records.length) return '';
  return `<section class="staff-stack" aria-labelledby="earlier-university">
    <h2 id="earlier-university">Earlier university inquiries</h2>
    <p>Choose a problem to bring an earlier submission into the application queue.</p>
    ${records.map(item => {
      const options = projects.map(project => `<option value="${h(project.opportunity_id)}"${project.opportunity_id === item.opportunity_id ? ' selected' : ''}>${h(project.title)}</option>`).join('');
      return `<details class="staff-panel project-disclosure">
        <summary>${h(item.university_name)} · ${h(item.name)} · ${displayDate(item.submitted_at)}</summary>
        <p>${h(item.email_display)}</p>${paragraphs(item.message)}
        ${projects.length ? form(admin + '/inquiries/' + h(item.inquiry_id) + '/import', csrf, `
          <label>Open problem <select name="opportunity" required><option value="">Choose a problem</option>${options}</select></label>
          <label>Team name (optional) <input name="team" maxlength="80"></label>`, 'Create application')
          : '<p>Publish an open problem before converting this inquiry.</p>'}
      </details>`;
    }).join('')}
  </section>`;
}

function scoreMarkup(scores) {
  const reviews = Map.groupBy(scores, item => item.application_review_id);
  return [...reviews.values()].reverse().map((items, index) => {
    const weight = items.reduce((sum, item) => sum + Number(item.weight), 0);
    const total = items.reduce((sum, item) => sum + (Number(item.score) / Number(item.maximum_score)) * Number(item.weight), 0);
    return `<details class="project-disclosure"${index === 0 ? ' open' : ''}>
      <summary>${index === 0 ? 'Latest review' : 'Earlier review'} · ${(total * 100 / weight).toFixed(1)}%</summary>
      <ul>${items.map(item => `<li>${h(item.label)} · ${h(item.score)} / ${h(item.maximum_score)}${paragraphs(item.note)}</li>`).join('')}</ul>
    </details>`;
  }).join('');
}

function rubricSection(id, item, criteria, scores, req) {
  let entry = scores.length ? '' : '<p>No rubric scores have been recorded.</p>';
  if (item.status === 'submitted' && can(req.staff, 'university.review')) {
    const fields = criteria.map(criterion => `<fieldset class="project-criterion"><legend>${h(criterion.label)}</legend>
      <label>Score (0–${h(criterion.maximum_score)}, weight ${h(criterion.weight)})
        <input name="score-${h(criterion.criterion_id)}" type="number" min="0" max="${h(criterion.maximum_score)}" step="0.01" required></label>
      <label>Reviewer note (optional)<textarea name="note-${h(criterion.criterion_id)}" maxlength="1000" rows="2"></textarea></label>
    </fieldset>`).join('');
    entry = criteria.length ? form(`${admin}/${id}/score`, req.session.csrf,
      hidden('latestReview', scores.at(-1)?.application_review_id || '0') +
      hidden('rubric', criteria.map(criterion => criterion.criterion_id).join(',')) + '<div class="staff-grid">' + fields + '</div>',
      'Save rubric scores') : '<p>A rubric needs to be configured before staff can score this application.</p>';
  }
  return `<section class="staff-panel staff-stack" aria-labelledby="application-rubric">
    <h2 id="application-rubric">Rubric</h2>${scoreMarkup(scores)}${entry}
  </section>`;
}

function milestoneFields(plan = {}, minimum = '0') {
  return `<label>Deliverable <input name="milestoneDeliverable" maxlength="500" value="${h(plan.milestoneDeliverable)}" required></label>
    <label>Due date (optional) <input type="date" name="milestoneDue" value="${h(plan.milestoneDue)}"></label>
    <label>Planned funding <input type="number" name="milestoneAmount" min="${h(minimum)}" max="999999999999.99" step="0.01" value="${h(plan.milestoneAmount)}" required></label>`;
}

function formError(feedback) {
  return feedback ? `<p class="project-inquiry-error" role="alert">${h(feedback.message)}</p>` : '';
}

function approvalSection(id, item, scores, csrf, feedback) {
  const draft = feedback?.body;
  const latest = hidden('latestReview', draft?.latestReview ?? scores.at(-1).application_review_id);
  const approve = form(`${admin}/${id}/review`, csrf, hidden('decision', 'approved') + latest + `
    ${formError(draft?.decision === 'approved' ? feedback : null)}
    <p>Start with one deliverable and its funding. You can add more milestones after approval.</p>
    <label class="project-name">Public project name <input name="publicTitle" maxlength="140" value="${h(draft?.publicTitle ?? item.title)}"></label>
    <label class="project-currency">Currency code <input name="currency" maxlength="3" pattern="[A-Za-z]{3}" value="${h(draft?.currency ?? 'SBD')}" required></label>
    <fieldset class="project-criterion"><legend>Milestone 1</legend>${milestoneFields(draft)}</fieldset>`,
  'Approve and save milestone');
  const decline = form(`${admin}/${id}/review`, csrf, hidden('decision', 'rejected') + latest, 'Decline application');
  return `<section class="staff-panel staff-stack" id="application-decision" aria-labelledby="decision-title">
    <h2 id="decision-title">Decision and milestone plan</h2>${approve}
    <details class="project-disclosure"${draft?.decision === 'rejected' ? ' open' : ''}><summary>Decline this application</summary>
      ${formError(draft?.decision === 'rejected' ? feedback : null)}
      <p>Declining closes this application without approving funding.</p>${decline}
    </details>
  </section>`;
}

function milestonePlaceholder(status) {
  if (status !== 'submitted') return '';
  return '<section class="staff-panel staff-stack"><h2>Milestones and progress reports</h2>' +
    '<p>The first milestone and its progress report form appear after an admin approves this application.</p></section>';
}

function budgetPreview(total, previous, currency) {
  return `data-budget="${h(total)}" data-previous="${h(previous)}" data-currency="${h(currency.trim())}"`;
}

function addMilestoneForm(id, item, milestones, csrf, feedback) {
  const lastId = milestones.at(-1)?.milestone_id || '0';
  const draft = feedback?.body;
  return `<details class="staff-panel project-disclosure" id="add-milestone"${feedback ? ' open' : ''}>
    <summary>Add milestone</summary>
    ${form(`${admin}/${id}/milestones`, csrf, hidden('latestMilestone', draft?.latestMilestone ?? lastId) +
      formError(feedback) + milestoneFields(draft) + '<output class="project-budget" hidden></output>',
    'Save new milestone', budgetPreview(item.approved_funding_total, '0', item.approved_currency_code))}
  </details>`;
}

function editMilestoneForm(route, item, csrf, project, feedback) {
  const plan = feedback?.body || {
    milestoneDeliverable: item.deliverable, milestoneDue: item.due_on, milestoneAmount: item.planned_amount,
  };
  return `<details class="project-disclosure"${feedback ? ' open' : ''}><summary>Edit milestone</summary>
    ${form(route + '/edit', csrf, hidden('revision', plan.revision ?? item.revision) + formError(feedback) +
      milestoneFields(plan, item.released) + '<output class="project-budget" hidden></output>',
    'Save milestone changes', budgetPreview(project.approved_funding_total, item.planned_amount, item.currency_code))}
  </details>`;
}

function milestoneMarkup(items, id, csrf, reviewing, { mayReport, mayManage, project, feedback }) {
  if (!items.length) return '<p>Milestones have yet to be scheduled.</p>';
  let ready = true;
  return `<div class="project-milestones">${items.map(item => {
    let actions = '';
    const issue = feedback?.milestoneId === item.milestone_id ? feedback : null;
    const route = `${reviewing ? admin : team + '/applications'}/${id}/milestones/${h(item.milestone_id)}`;
    if (ready && !item.complete) {
      if (mayReport && !item.report_id) {
        actions = form(route + '/report', csrf,
          `<label>Write a progress report
            <textarea name="report" placeholder="Describe work completed, results and next steps" maxlength="3000" rows="5" required>${h(issue?.body.report)}</textarea></label>`,
          'Submit progress report');
      } else if (mayManage && item.report_id && !item.accepted_at) {
        actions = form(route + '/accept', csrf, hidden('reportId', item.report_id), 'Accept progress report');
      } else if (mayManage && item.accepted_at) {
        const remaining = (Number(item.planned_amount) - Number(item.released)).toFixed(2);
        actions = form(route + '/release', csrf, hidden('released', issue?.body.released ?? item.released) + `
          <label>Amount already paid <input type="number" name="amount" min="0.01" max="${remaining}" step="0.01" value="${h(issue?.body.amount)}" required></label>
          <p>Record payments once they have been made. Remaining ${money(remaining, item.currency_code)}.</p>`,
        'Record funding release');
      }
    }
    const paymentStatus = Number(item.released) > 0 ? 'Funding partly released' : 'Report accepted · funding pending';
    const status = item.complete ? 'Complete' : item.accepted_at ? paymentStatus
      : item.report_id ? 'Report awaiting review' : ready ? 'Ready for progress report' : 'Waiting for earlier milestones';
    ready = ready && item.complete;
    return `<section id="milestone-${h(item.milestone_number)}" class="staff-panel staff-stack" aria-labelledby="milestone-title-${h(item.milestone_number)}">
      <div class="staff-heading"><h3 id="milestone-title-${h(item.milestone_number)}">Milestone ${h(item.milestone_number)}</h3>
        <span class="staff-status${item.complete ? ' approved' : ''}">${status}</span></div>
      <p>${h(item.deliverable)}</p>
      ${item.due_on ? `<p>Due ${displayDate(item.due_on)}</p>` : ''}
      <dl class="project-funding"><div><dt>Planned funding</dt><dd>${money(item.planned_amount, item.currency_code)}</dd></div>
        <div><dt>Funding released</dt><dd>${money(item.released, item.currency_code)}</dd></div></dl>
      <div class="project-report">
        <h4>Progress report</h4>
        ${issue?.action !== 'edit' ? formError(issue) : ''}
        ${item.report_id ? paragraphs(item.body) : !actions ? '<p>No report submitted yet.</p>' : ''}
        ${actions}
      </div>
      ${mayManage ? editMilestoneForm(route, item, csrf, project, issue?.action === 'edit' ? issue : null) : ''}
    </section>`;
  }).join('')}</div>`;
}

function applicationOverview(item, maySeeContacts) {
  let receipt = '';
  if (item.receipt_sent_at) receipt = '<p>Email copy sent.</p>';
  else if (item.receipt_attempt_count != null) {
    receipt = Number(item.receipt_attempt_count) >= 8 ? '<p>Email delivery did not succeed.</p>'
      : process.env.CRM_MAIL_FROM ? '<p>Email copy queued.</p>' : '<p>Email delivery is disabled.</p>';
  }
  return `<section class="staff-panel staff-stack">
    <div class="staff-heading"><h2>Application</h2><span class="staff-status ${h(item.status)}">${statusLabel[item.status]}</span></div>
    <p><strong>${h(item.team_name)}</strong> · ${h(item.university_name)}${item.submitted_on ? ' · ' + displayDate(item.submitted_on) : ''}</p>
    ${maySeeContacts && item.lead_name ? `<p>${h(item.lead_name)}${item.email_display ? ' · ' + h(item.email_display) : ''}
      ${item.phone ? ' · ' + h(item.phone) : ''}</p>` : ''}
    ${receipt}
    ${item.public_title ? `<p>Public project name · ${h(item.public_title)}</p>` : ''}
    <div class="project-prose"><h3>Proposal</h3>${paragraphs(item.proposal)}</div>
  </section>`;
}

// Register the public project board and application intake, the team workspace, and staff review
// routes.
function registerUniversityRoutes(app, { readView, renderPage, layout = readView('layout') }) {
  registerAuth(app);
  function send(res, title, body, assets = styles) {
    return res.send(renderPage('university-projects', h(title) + ' | SRCA', h(title), assets, body));
  }
  function sendStaff(req, res, title, body) {
    return res.send(staffPage(layout, req, title, body, admin, scripts));
  }

  app.get(board, async (_req, res) => {
    const [open, funded] = await Promise.all([opportunities(), fundedProjects()]);
    const body = readView('university-projects').replace('{{opportunities}}', () => opportunityCards(open, funded))
      .replace('{{fundedProjects}}', () => fundedCards(funded, open))
      .replace('{{receiptNotice}}', process.env.CRM_MAIL_FROM ? 'SRCA emails a copy of your application. ' : '');
    send(res, 'University project board', body);
  });

  async function sendApplication(res, values = {}, error = '', status = 200) {
    const open = await opportunities();
    const notice = error || (values.opportunity && !open.some(item => String(item.opportunity_id) === values.opportunity)
      ? 'That problem is no longer accepting applications. Choose another open problem.' : '');
    const view = readView('university-inquiry');
    const body = renderApplication(view, open, values, notice);
    return send(res.status(status).set('Cache-Control', 'no-store'), 'University project application', body, applicationStyles);
  }

  app.get(applyPath, (req, res) => sendApplication(res, {
    opportunity: typeof req.query.opportunity === 'string' ? req.query.opportunity : '',
  }));
  app.post(applyPath, async (req, res) => {
    try {
      await submitPublicApplication(req);
      return res.redirect(303, applyPath + '/received');
    } catch (error) {
      const { status, message } = responseError(error);
      if (![400, 404, 409].includes(status)) throw error;
      return sendApplication(res, req.body ?? {}, message, status);
    }
  });
  app.get(applyPath + '/received', (_req, res) => {
    send(res.set('Cache-Control', 'no-store'), 'University application received', `<main id="main-content" class="project-board" tabindex="-1">
      <section class="container section-spacing"><h1>Application received</h1>
        <p>SRCA will review your application and follow up using the email address you provided.</p>
        ${process.env.CRM_MAIL_FROM ? '<p>A copy of your submission will be sent to that address.</p>' : ''}
        <p><a href="${board}">Back to university projects</a></p></section></main>`);
  });

  const linkTeam = async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    await linkApplicantTeams(req.identity);
    next();
  };
  app.get(team, sessions, signedIn, linkTeam, async (req, res) => {
    const records = await applications({ subject: req.identity.sub });
    send(res, 'Your university projects', `<main id="main-content" class="project-board" tabindex="-1">
      <section class="container section-spacing"><h1>Your university projects</h1>
        <p><a href="${board}">University project board</a></p>
        ${form('/auth/logout', req.session.csrf, '', 'Sign out')}
        <h2>Your applications</h2><div id="project-records">${applicationList(records, team + '/applications')}</div>
        ${!records.length ? '<p>Use the verified email you provided when applying to see your team’s applications.</p>' : ''}
      </section></main>`, styles + '<link rel="stylesheet" href="/admin.css">');
  });

  app.post(team + '/applications', sessions, signedIn, checkCsrf, async (req, res) => {
    const id = await submitApplication(req.body, req.identity);
    res.redirect(303, team + '/applications/' + id);
  });

  app.get(admin, staffAccess, requirePermission('university.read'), async (req, res) => {
    const mayManage = can(req.staff, 'university.manage');
    const [records, earlier, projects] = await Promise.all([
      applications(), mayManage ? unconvertedInquiries() : [], allOpportunities(),
    ]);
    sendStaff(req, res, 'University Projects', readView('university-project-review')
      .replace('{{openProblemForm}}', () => mayManage ? openProblemForm(req.session.csrf) : '')
      .replace('{{postedProblems}}', () => postedProblems(projects, records, mayManage))
      .replace('{{earlierInquiries}}', () => earlierInquiries(earlier, projects, req.session.csrf)));
  });

  async function detail(req, res, reviewing, feedback = null) {
    const id = recordId(req.params.id);
    const [item] = await applications({ id, subject: reviewing ? null : req.identity.sub });
    if (!item) throw httpError(404, 'Application not found.');
    const mayManage = reviewing && can(req.staff, 'university.manage');
    const mayReport = !reviewing || can(req.staff, 'university.review');
    const [milestones, scores, criteria] = await Promise.all([
      item.status === 'approved' ? milestonesFor(id) : [],
      reviewing ? reviewScores(id) : [],
      reviewing && mayReport && item.status === 'submitted' ? criteriaFor(getPool(), item.opportunity_id) : [],
    ]);
    const canApprove = mayManage && item.status === 'submitted' && scores.length;
    const inlineFeedback = feedback?.action === 'review' && canApprove
      || feedback?.action === 'add' && item.status === 'approved'
      || feedback?.milestoneId && milestones.some(milestone => milestone.milestone_id === feedback.milestoneId);
    const plans = item.status === 'approved' ? `<section class="staff-stack" aria-labelledby="application-milestones">
      <h2 id="application-milestones">Milestones</h2>
      <p>Approved funding ${money(item.approved_funding_total, item.approved_currency_code)}</p>
      ${milestoneMarkup(milestones, id, req.session.csrf, reviewing, { mayReport, mayManage, project: item, feedback })}
      ${mayManage ? addMilestoneForm(id, item, milestones, req.session.csrf, feedback?.action === 'add' ? feedback : null) : ''}
    </section>` : '';
    if (reviewing) {
      const body = `<p><a href="${admin}">Back to university applications</a>${feedback ? ` · <a href="${admin}/${id}">Reload latest application</a>` : ''}</p>
        ${!inlineFeedback ? formError(feedback) : ''}${applicationOverview(item, can(req.staff, 'inquiries.read'))}${rubricSection(id, item, criteria, scores, req)}
        ${plans || (canApprove ? approvalSection(id, item, scores, req.session.csrf, feedback?.action === 'review' ? feedback : null) : milestonePlaceholder(item.status))}`;
      return sendStaff(req, res, item.title, body);
    }
    return send(res, item.title, `<main id="main-content" class="project-board" tabindex="-1">
      <section class="container section-spacing staff-stack">
        <p><a href="${team}">Back to your university projects</a></p>
        <h1>${h(item.title)}</h1><p>${h(item.team_name)} · ${statusLabel[item.status]}</p>
        ${plans || '<p>Milestones will appear after SRCA approves your application.</p>'}
      </section></main>`, styles + '<link rel="stylesheet" href="/admin.css">');
  }

  app.post(admin + '/opportunities', staffAccess, requirePermission('university.manage'), checkCsrf, async (req, res) => {
    await createOpportunity(req.body);
    res.redirect(303, admin);
  });
  app.post(admin + '/inquiries/:id/import', staffAccess, requirePermission('university.manage'), checkCsrf, async (req, res) => {
    const id = await importInquiry(recordId(req.params.id), req.body);
    res.redirect(303, admin + '/' + id);
  });
  app.get(team + '/applications/:id', sessions, signedIn, linkTeam, (req, res) => detail(req, res, false));
  registerOpportunityManagement(app, admin, sendStaff);
  app.get(admin + '/:id', staffAccess, requirePermission('university.read'), (req, res) => detail(req, res, true));

  function staffWrite(action, handler, location) {
    return async (req, res) => {
      const id = recordId(req.params.id);
      const milestoneId = req.params.milestone ? recordId(req.params.milestone) : null;
      try {
        const number = await handler(req, id, milestoneId);
        res.redirect(303, admin + '/' + id + (number ? '#milestone-' + number : location));
      } catch (error) {
        const { status, message } = responseError(error);
        if (![400, 409, 500].includes(status)) throw error;
        if (status === 500) logServerError(error, 'University project save failed:');
        await detail(req, res.status(status), true, { action, message, milestoneId, body: req.body ?? {} });
      }
    };
  }
  app.post(admin + '/:id/score', staffAccess, requirePermission('university.review'), checkCsrf,
    staffWrite('score', (req, id) => scoreApplication(id, req.staffId, req.body), '#application-rubric'));
  app.post(admin + '/:id/review', staffAccess, requirePermission('university.manage'), checkCsrf,
    staffWrite('review', (req, id) => recordReview(id, req.staffId, req.body),
      '#application-milestones'));
  app.post(admin + '/:id/milestones', staffAccess, requirePermission('university.manage'), checkCsrf,
    staffWrite('add', (req, id) => addMilestone(id, req.staffId, req.body), '#application-milestones'));
  app.post(team + '/applications/:id/milestones/:milestone/report', sessions, signedIn, checkCsrf, linkTeam, async (req, res) => {
    const id = recordId(req.params.id);
    const number = await saveReport(id, recordId(req.params.milestone), req.identity.sub, req.body);
    res.redirect(303, team + '/applications/' + id + '#milestone-' + number);
  });
  app.post(admin + '/:id/milestones/:milestone/report', staffAccess, requirePermission('university.review'), checkCsrf,
    staffWrite('report', (req, id, milestone) => saveReport(id, milestone, null, req.body, req.staffId), '#application-milestones'));
  for (const [action, handler] of [['edit', editMilestone], ['accept', acceptReport], ['release', recordRelease]]) {
    app.post(`${admin}/:id/milestones/:milestone/${action}`, staffAccess, requirePermission('university.manage'), checkCsrf,
      staffWrite(action, (req, id, milestone) => handler(id, milestone, req.staffId, req.body), '#application-milestones'));
  }
}

module.exports = { registerUniversityRoutes };
