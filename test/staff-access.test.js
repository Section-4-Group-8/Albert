const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync, mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const express = require('express');

// Exercise the real signed-cookie/session/auth/route stack. Only PostgreSQL and
// feature data are replaced: these tests cannot connect to RDS or change AWS.
const secret = 'local-test-session-secret-not-a-production-credential';
Object.assign(process.env, {
  SRCA_SITE_ORIGIN: 'http://localhost:8080', SRCA_SESSION_SECRET: secret,
  STAFF_COGNITO_DOMAIN: 'https://staff-test.auth.ap-southeast-2.amazoncognito.com',
  STAFF_COGNITO_ISSUER: 'https://cognito-idp.ap-southeast-2.amazonaws.com/staff-test',
  STAFF_COGNITO_CLIENT_ID: 'staff-test-client',
  STAFF_INVITATIONS_ENABLED: 'true',
});
const sessions = new Map();
const accounts = new Map();
const calls = [];
const visitId = '11111111-1111-4111-8111-111111111111';
const photoId = '22222222-2222-4222-8222-222222222222';
const pool = {
  async query(sql, values) {
    if (sql.includes('jsonb_agg(p ORDER BY p.label)')) return { rows: [{ pillars: [{code:'education',label:'Education'}] }] };
    if (sql.includes('FROM business_photo_upload') && sql.includes('ORDER BY photo_name')) return { rows: [] };
    if (sql.startsWith('SELECT sess')) return { rows: sessions.has(values[0]) ? [{ sess: structuredClone(sessions.get(values[0])) }] : [] };
    if (sql.startsWith('UPDATE "public"."site_session"')) return { rows: [{ sid: values[1] }] };
    if (sql.startsWith('INSERT INTO "public"."site_session"')) {
      sessions.set(values[2], structuredClone(values[0]));
      return { rows: [{ sid: values[2] }] };
    }
    if (sql.startsWith('DELETE FROM "public"."site_session"')) {
      sessions.delete(values[0]);
      return { rows: [] };
    }
    if (sql.includes('SELECT s.staff_id, s.email_display, s.role, s.active, s.created_at')) {
      return { rows: [{ staff_id: '1', email_display: 'admin@example.test', role: 'admin', active: true,
        created_at: new Date('2026-01-10T00:00:00Z') }, { staff_id: '2', email_display: 'editor@example.test',
        role: 'editor', active: true, created_at: new Date('2026-02-10T00:00:00Z') }] };
    }
    if (sql.includes('SELECT staff_id, role FROM staff_user')) {
      assert.match(sql, /identity_provider_subject = \$1 AND email_normalized = \$2 AND active/);
      const staff = accounts.get(values[0]);
      const accepted = !staff?.resetAt || (values[2] && values[2] >= staff.resetAt);
      return { rows: accepted && staff?.active && staff.email === values[1] ? [{ staff_id: staff.staff_id, role: staff.role }] : [] };
    }
    throw new Error('Unexpected query in isolated test: ' + sql);
  },
};
require.cache[require.resolve('../db')] = { exports: { getPool: () => pool } };
const visit = {
  entry_id: visitId, initiative: 'Test initiative', observed_on: '2026-12-01',
  pillars: ['Education'], status: 'pending', photos: [], revision_id: visitId, review_id: '',
};
const visits = require('../admin-visit-data');
Object.assign(visits, {
  async listVisits(recorder) { calls.push(['list', recorder]); return []; },
  async getVisit(id, recorder, consent) {
    calls.push(['detail', recorder, consent]);
    if (recorder && String(recorder) !== '1') throw Object.assign(new Error('Visit not found.'), { status: 404 });
    return { ...visit, entry_id: id };
  },
  async readPhoto(id, scope) {
    calls.push(['photo', scope]);
    if (scope?.recorderId && String(scope.recorderId) !== '1') throw Object.assign(new Error('Photo not found.'), { status: 404 });
    return Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  },
  async visitOptions() { calls.push(['options']); return { initiatives: [], sites: [], pillars: [] }; },
  async visitTotals() {
    return { inquiries: 7n, visits: 6n, breakdowns: {
      inquiries: { type: [{ bucket: 'donor', count: '7' }], month: [] },
      visits: { type: [{ bucket: 'visit', count: '6' }], month: [], status: [{ bucket: 'pending', count: '6' }] },
    } };
  },
  async saveVisit(_body, staffId) { calls.push(['create', staffId]); return visitId; },
  async reviewVisit(_id, _body, staffId) { calls.push(['review', staffId]); },
  async withdrawPhoto(_id, _photo, staffId) { calls.push(['withdraw', staffId]); },
});
let applicationStatus = 'submitted';
require.cache[require.resolve('../university-data')] = { exports: {
  async applications(filter) {
    return filter?.id ? [{ title: 'Test project', team_name: 'Test team', university_name: 'Test university',
      status: applicationStatus, proposal: 'Test proposal', approved_funding_total: '100', approved_currency_code: 'SBD' }]
      : filter?.subject ? [] : [
        { application_id: '21', opportunity_id: '7', team_name: 'Water team', university_name: 'Test university', status: 'submitted' },
        { application_id: '22', opportunity_id: '8', team_name: 'Education team', university_name: 'Test university', status: 'approved' },
        { application_id: '23', opportunity_id: '7', team_name: 'Island team', university_name: 'Another university', status: 'withdrawn' },
      ];
  },
  async opportunities() { return [{ opportunity_id: '7', title: 'Test water project', problem: 'Test problem' }]; },
  async milestonesFor() { return [{ milestone_id: '1', milestone_number: 1, deliverable: 'Test milestone', report_id: '1',
    accepted_at: null, body: 'Test report', planned_amount: '100', released: '0', currency_code: 'SBD' }]; },
  async fundedProjects() { return []; },
  async linkApplicantTeams() {},
  async unconvertedInquiries() { return []; },
  async allOpportunities() { return [
    { opportunity_id: '7', title: 'Water access', status: 'open', accepting: true, closes_on: '2026-12-10' },
    { opportunity_id: '8', title: 'Education access', status: 'closed', accepting: false },
    { opportunity_id: '9', title: 'Employment access', status: 'draft', accepting: false },
  ]; },
  async createOpportunity() { calls.push(['university-publish']); },
  async importInquiry() { calls.push(['university-import']); return '1'; },
  async scoreApplication() { calls.push(['university-score']); },
  async reviewScores() { return [{ application_review_id: '1', label:'Feasibility', weight: '1', score: '4', maximum_score: '5' }]; },
  async criteriaFor() { return [{ criterion_id: '1', label: 'Feasibility', maximum_score: '5', weight: '1' }]; },
  async recordReview() { calls.push(['university-review']); },
  async addMilestone() { calls.push(['university-add']); return 2; },
  async editMilestone() { calls.push(['university-edit']); return 1; },
  async projectsForCrm(status, limit, offset) {
    calls.push(['university-crm', status, limit, offset]);
    return [{ application_id:'1', title:'Test project', status:'approved' }];
  },
  async acceptReport() { calls.push(['university-accept']); },
  async recordRelease() { calls.push(['university-release']); },
  async saveReport() { calls.push(['university-report']); },
  async submitApplication() { throw new Error('Applicant writes are outside this staff test.'); },
} };
const { can, requirePermission, visitRecorder } = require('../staff-permissions');
require.cache[require.resolve('../cms-data')] = { exports: {
  async listPages() { return []; },
  async readSection(slug, key) { return {
    page: { slug, title: slug, url: '/' }, section: { key, title: key, type: 'text' },
    selected: { version_id: '9', version_number: 1, content: '<script>private draft</script>', status: 'draft' },
    history: [], assets: [], latestId: '9', publishedId: '8',
  }; },
  async mediaLibrary() { return []; },
  async saveDraft() { calls.push(['cms-save']); },
  async saveAccountabilityPdf(key) { calls.push(['pdf-save', key]); return { version: '10' }; },
  async publish() { calls.push(['cms-publish']); },
  async unpublish() { calls.push(['cms-unpublish']); },
} };
const privateCrmFixture = {
  inquiry_id: '1', name: 'Private contact', email: 'private@example.test', phone: '1234567',
  message: 'Private message', owner_email: 'owner@example.test', status: 'new', inquiry_type: 'donor',
  notes: [{ body: 'Private note' }], contacts: [{ email: 'private@example.test' }],
};
const crmInquiries = require('../crm/inquiries');
crmInquiries.list = async () => [privateCrmFixture];
crmInquiries.detail = async () => privateCrmFixture;
const fieldData = require('../field-offline-data');
fieldData.bootstrap = async (id, role) => ({ options: {}, records: [{ recorder_id: id }], role });
const inquiryData = require('../admin-inquiries');
inquiryData.listOverdue = async owner => {
  calls.push(['overdue', owner]);
  return Array.from({ length: 6 }, (_, index) => ({
    name: `Test contact ${index + 1}`, inquiry_type: 'university',
    received_on: '2026-11-19', due_on: '2026-11-26',
  }));
};
const { registerCmsRoutes } = require('../cms-pages');
require('../staff-invitations').inviteStaff = async (body, staffId) => {
  calls.push(['invite', staffId, body.email, body.role]);
  return 'sent';
};
const { registerFieldApp } = require('../field-app');
const { registerAdminRoutes } = require('../admin-pages');
const { registerUniversityRoutes } = require('../university-pages');
const app = express();
app.use(express.urlencoded({ extended: false }));
registerAdminRoutes(app, '<html><body>{{header}}{{main}}{{footer}}</body></html>');
registerFieldApp(app, {
  readView: name => readFileSync(path.join(__dirname, '../views', name + '.html'), 'utf8'),
  layout: readFileSync(path.join(__dirname, '../views/layout.html'), 'utf8'),
});
registerCmsRoutes(app, readFileSync(path.join(__dirname, '../views/layout.html'), 'utf8'));
const triage = require('../ai-triage');
Object.assign(triage, {
  async read() { calls.push(['triage-read']); return { inquiry:{inquiry_id:'8',message:'Fictional inquiry'},owners:[],runs:[],enabled:false }; },
  async generate() { calls.push(['triage-generate']); },
  async review() { calls.push(['triage-review']); },
  async applyReviewed() { calls.push(['triage-apply']); },
});
require('../ai-triage-pages').registerAiTriage(app, readFileSync(path.join(__dirname, '../views/layout.html'), 'utf8'));
const replyData=require('../ai-replies');
Object.assign(replyData,{
  async read(){calls.push(['reply-read']);return {inquiry:{inquiry_id:'8',message:'Fictional inquiry'},enabled:true,runs:[]};},
  async generate(_id,body){calls.push(['reply-generate',body]);},
  async review(_id,_draft,body){calls.push(['reply-review',body]);},
  async emailDraft(){calls.push(['reply-email']);return {recipient:'donor@example.test',subject:'Thank you',body:'A fictional approved message for this donor.'};},
});
require('../ai-reply-pages').registerAiReplyRoutes(app,readFileSync(path.join(__dirname,'../views/layout.html'),'utf8'));

registerUniversityRoutes(app, {
  readView: name => readFileSync(path.join(__dirname, '../views', name + '.html'), 'utf8'),
  renderPage: (_name, _title, _description, _assets, body) => body,
});
app.use((error, _req, res, _next) => res.status(error.status || 500).send(error.message));
let server;
let origin;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { await new Promise(resolve => server.close(resolve)); });

let sequence = 0;
function actor(role, overrides = {}) {
  const sid = 'test-session-' + (++sequence);
  const sub = 'test-subject-' + sequence;
  const email = `staff${sequence}@example.test`;
  accounts.set(sub, { staff_id: '1', role, active: true, email, ...overrides });
  sessions.set(sid, {
    cookie: { originalMaxAge: 3600000, expires: new Date(Date.now() + 3600000).toISOString(), httpOnly: true, path: '/admin' },
    identity: { sub, email, exp: Math.floor(Date.now() / 1000) + 3600 },
    csrf: 'test-csrf', role: 'admin', // Session role is intentionally untrusted.
  });
  const signature = createHmac('sha256', secret).update(sid).digest('base64').replace(/=+$/, '');
  return { sid, sub, cookie: 'srca.staff.sid=' + encodeURIComponent('s:' + sid + '.' + signature) };
}
async function request(url, person, method = 'GET', body = {}) {
  return fetch(origin + url, { method, redirect: 'manual', headers: {
    ...(person ? { Cookie: person.cookie } : {}),
    ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
  }, ...(method === 'POST' ? { body: new URLSearchParams(body) } : {}) });
}

test('university staff page shows applications under their problems with admin-only Manage buttons', async () => {
  for (const role of ['admin', 'editor', 'viewer']) {
    const response = await request('/admin/university-projects', actor(role));
    assert.equal(response.status, 200);
    const markup = await response.text();
    const problem = id => new RegExp('<article[^>]+id="problem-' + id + '"[^>]*>([\\s\\S]*?)</article>\\s*(?=<article class="staff-panel|</section>)');
    for (const [id, expected, unexpected] of [
      [7, ['Water team', 'Island team'], ['Education team']],
      [8, ['Education team', 'Closed'], ['Water team', 'Island team']],
      [9, ['Employment access', 'No applications yet.'], ['Education team', 'Water team']],
    ]) {
      const [group] = markup.match(problem(id)) || [];
      assert.ok(group);
      for (const name of expected) assert.ok(group.includes(name));
      for (const name of unexpected) assert.ok(!group.includes(name));
      assert.equal(group.includes('/admin/university-projects/opportunities/' + id), role === 'admin');
      if (role === 'admin') assert.match(group, />Manage<\/a>/);
    }
    assert.match(markup, /class="button" href="\/university-projects">Open the public university project board<\/a>/);
    assert.doesNotMatch(markup, /Manage posted problems and scoring rubrics/);
  }
  const previousIndex = await request('/admin/university-projects/opportunities', actor('admin'));
  assert.equal(previousIndex.status, 302);
  assert.equal(previousIndex.headers.get('location'), '/admin/university-projects#posted-problems');
});

test('public university Apply opens a preselected project application without a session', async () => {
  const board = await request('/university-projects');
  assert.equal(board.status, 200);
  const html = await board.text();
  assert.match(html, /href="\/university-projects\/apply">Apply<\/a>/);
  assert.match(html, /href="\/university-projects\/apply\?opportunity=7"/);
  assert.doesNotMatch(html, /href="\/university-projects\/team[^"]*">Apply/);
  const form = await request('/university-projects/apply?opportunity=7');
  assert.equal(form.status, 200);
  assert.match(form.headers.get('cache-control'), /no-store/);
  const contents = await form.text();
  assert.match(contents, /action="\/university-projects\/apply"/);
  assert.match(contents, /<option value="7" selected>Test water project/);
});

test('policy denies unknown roles/permissions and missing field-staff identity', () => {
  for (const role of [undefined, '', 'owner', '__proto__', 'ADMIN']) {
    for (const permission of ['portal.read', 'visits.create', 'visits.review', 'office.read', 'crm.manage', 'crm.export', 'content.publish']) {
      assert.equal(can({ role }, permission), false);
    }
    assert.throws(() => visitRecorder({ role }), { status: 403 });
  }
  assert.equal(can({ role: 'admin' }, 'invented.permission'), false);
  assert.throws(() => requirePermission('invented.permission'));
  assert.throws(() => visitRecorder({ role: 'field_staff' }), { status: 403 });
  for (const role of ['admin', 'editor', 'viewer', 'field_staff']) {
    assert.equal(can({ role }, 'crm.manage'), ['admin', 'editor'].includes(role));
    assert.equal(can({ role }, 'crm.export'), role === 'admin');
    assert.equal(can({ role }, 'content.publish'), ['admin', 'editor'].includes(role));
  }
});

test('anonymous requests and invalid signatures never reach staff data', async () => {
  const count = calls.length;
  for (const who of [null, { cookie: 'srca.staff.sid=s%3Aforged.invalid-signature' }]) {
    const read = await request('/admin/visits', who);
    assert.equal(read.status, 302); assert.equal(read.headers.get('location'), '/admin/login');
    assert.equal((await request('/admin/visits', who, 'POST')).status, 401);
  }
  assert.equal(calls.length, count);
});

for (const role of ['admin', 'editor', 'viewer', 'field_staff']) {
  test(`${role}: read scope, office access, and displayed controls`, async () => {
    const who = actor(role);
    calls.length = 0;
    const response = await request('/admin', who);
    assert.equal(response.status, role === 'field_staff' ? 403 : 200);
    if (role === 'field_staff') return;
    const html = await response.text();
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal(html.includes('Log a visit'), role === 'admin');
    assert.equal(html.includes('href="/admin/kpis"'), role !== 'field_staff');
    assert.equal(html.includes('href="/admin/users"'), role === 'admin');
    assert.equal(html.includes('href="/admin/university-projects"'), role !== 'field_staff');
    assert.deepEqual(calls[0], ['list', role === 'field_staff' ? '1' : null]);
    const overdue = role === 'admin' ? [['overdue', null]] : role === 'editor' ? [['overdue', '1']] : [];
    assert.deepEqual(calls.filter(call => call[0] === 'overdue'), overdue);
    assert.doesNotMatch(html, /href="\/admin\/inquiries"|Inquiry follow-up/);
    const oldPage = await request('/admin/inquiries', who);
    assert.equal(oldPage.status, 302);
    assert.equal(oldPage.headers.get('location'), '/admin');
    if (overdue.length) {
      assert.match(html, /Test contact 6/);
      assert.match(html, /datetime="2026-11-19"/);
      assert.match(html, /datetime="2026-11-26"/);
    } else {
      assert.doesNotMatch(html, /Test contact/);
    }
    const kpis = await request('/admin/kpis', who);
    assert.equal(kpis.status, role === 'field_staff' ? 403 : 200);
    if (kpis.ok) {
      const charts = await kpis.text();
      assert.match(charts, /data-kpi-chart="inquiries-month"/);
      assert.match(charts, /data-kpi-chart="visits-status"/);
      assert.match(charts, /Donor — 7 of 7 \(100%\)/);
    }
    const manageRecords = ['admin', 'editor'].includes(role);
    assert.equal(html.includes('href="/admin/crm"'), true);
    assert.doesNotMatch(html, /href="\/admin\/records"/);
    const crm = await request('/admin/crm', who);
    assert.equal(crm.status, 200);
    const session = await request('/admin/crm/api/me', who);
    assert.equal(session.status, 200);
    {
      assert.match(await crm.text(), /id="crm-workspace"/);
      assert.match((await request('/admin/records/businesses', who)).headers.get('location'), /\/admin\/crm\?manage=1#businesses/);
      const profile = await session.json();
      assert.equal(profile.csrf, 'test-csrf');
      assert.equal(profile.canEdit, manageRecords);
    }
    if (role !== 'admin') {
      assert.equal((await request('/admin/crm/api/inquiries/export', who)).status, 403);
    }
    const rejected = await request('/admin/crm/api/inquiries', who, 'POST');
    assert.equal(rejected.status, 403);
    assert.match((await rejected.json()).error, manageRecords ? /Reload the form/ : /staff role/);
    const invite = await request('/admin/users/invite', who);
    assert.equal(invite.status, role === 'admin' ? 200 : 403);
    if (role === 'admin') assert.match(await invite.text(), /Send invitation/);
    assert.equal((await request('/admin/visits/new', who)).status, role === 'admin' ? 200 : 403);
    const detail = await request('/admin/visits/' + visitId, who);
    assert.equal(detail.status, 200);
    assert.equal((await detail.text()).includes('Save status'), ['admin', 'editor'].includes(role));
    assert.deepEqual(calls.find(c => c[0] === 'detail'), ['detail', role === 'field_staff' ? '1' : null, ['admin', 'editor'].includes(role)]);
  });
  test(`${role}: direct write requests enforce permission before handlers`, async () => {
    const who = actor(role);
    for (const [url, allowed, action] of [
      ['/admin/visits', role === 'admin', 'create'],
      [`/admin/visits/${visitId}/review`, ['admin', 'editor'].includes(role), 'review'],
      [`/admin/visits/${visitId}/photos/${photoId}/withdraw`, ['admin'].includes(role), 'withdraw'],
      ['/admin/university-projects/opportunities', role === 'admin', 'university-publish'],
      ['/admin/university-projects/inquiries/1/import', role === 'admin', 'university-import'],
      ['/admin/university-projects/1/score', ['admin', 'editor'].includes(role), 'university-score'],
      ['/admin/university-projects/1/milestones/1/report', ['admin', 'editor'].includes(role), 'university-report'],
      ['/admin/university-projects/1/review', role === 'admin', 'university-review'],
      ['/admin/university-projects/1/milestones', role === 'admin', 'university-add'],
      ['/admin/university-projects/1/milestones/1/edit', role === 'admin', 'university-edit'],
      ['/admin/university-projects/1/milestones/1/accept', role === 'admin', 'university-accept'],
      ['/admin/university-projects/1/milestones/1/release', role === 'admin', 'university-release'],
      ['/admin/staff/invite', role === 'admin', 'invite'],
    ]) {
      calls.length = 0;
      const response = await request(url, who, 'POST',
        { csrf: 'test-csrf', email: 'invitee@example.test', role: 'admin', staff_id: '999' });
      assert.equal(response.status, allowed ? 303 : 403, url);
      assert.equal(calls.some(c => c[0] === action), allowed, url);
      if (allowed && ['create', 'review', 'withdraw'].includes(action)) assert.deepEqual(calls[0], [action, '1']);
      if (allowed && action === 'invite') assert.deepEqual(calls[0], ['invite', '1', 'invitee@example.test', 'admin']);
    }
  });
  test(`${role}: university read access never renders unauthorized write forms`, async () => {
    const who = actor(role);
    assert.equal((await request('/admin/university-projects', who)).status, role === 'field_staff' ? 403 : 200);
    for (const status of ['submitted', 'approved']) {
      applicationStatus = status;
      const response = await request('/admin/university-projects/1', who);
      assert.equal(response.status, role === 'field_staff' ? 403 : 200);
      const html = await response.text();
      assert.equal(html.includes('action="/admin/university-projects/1/score"'),
        status === 'submitted' && ['admin', 'editor'].includes(role));
      assert.equal(html.includes('action="/admin/university-projects/1/review"'), status === 'submitted' && role === 'admin');
      assert.equal(html.includes('action="/admin/university-projects/1/milestones/1/accept"'), status === 'approved' && role === 'admin');
      assert.equal(html.includes('action="/admin/university-projects/1/milestones/1/edit"'), status === 'approved' && role === 'admin');
      assert.equal(html.includes('action="/admin/university-projects/1/milestones"'), status === 'approved' && role === 'admin');
      if (role !== 'field_staff') assert.match(html, /aria-current="page">University Projects/);
    }
    applicationStatus = 'submitted';
  });
}

test('record merges, problem edits, and upload changes enforce staff roles and CSRF', async () => {
  const routes = [
    ['/admin/records/businesses/1', ['admin', 'editor']],
    ['/admin/records/projects/1', ['admin', 'editor']],
    [`/admin/records/visits/${visitId}`, ['admin', 'editor']],
    ['/admin/records/inquiries/1', ['admin', 'editor']],
    ['/admin/university-projects/opportunities/1', ['admin']],
    ['/admin/crm/documents/annual-reports', ['admin', 'editor']],
    [`/admin/content/uploads/photos/${photoId}/withdraw`, ['admin']],
  ];
  for (const [route, permitted] of routes) {
    assert.equal((await request(route, null, 'POST')).status, 401);
    for (const role of ['admin', 'editor', 'viewer', 'field_staff']) {
      const rejected = await request(route, actor(role), 'POST');
      assert.equal(rejected.status, 403);
      assert.match(await rejected.text(), permitted.includes(role) ? /Reload the form/ : /staff (role|account)/);
    }
  }
});

test('Documents owns the Accountability PDF forms and supports editor uploads', async () => {
  const editor = actor('editor');
  const documents = await request('/admin/crm/api/documents', editor);
  assert.equal(documents.status, 200);
  const { html } = await documents.json();
  assert.match(html, /Annual reports/);
  assert.match(html, /Governance documents/);
  assert.match(html, /action="\/admin\/crm\/documents\/annual-reports"/);
  const viewerDocuments = await request('/admin/crm/api/documents', actor('viewer'));
  assert.equal(viewerDocuments.status, 200);
  assert.doesNotMatch((await viewerDocuments.json()).html, /data-upload/);
  const photoPage = await request('/admin/content/uploads', editor);
  assert.equal(photoPage.status, 200);
  assert.doesNotMatch(await photoPage.text(), /data-upload="pdf"/);
  const upload = await fetch(origin + '/admin/crm/documents/governance', {
    method: 'POST', headers: { Cookie: editor.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ csrf: 'test-csrf', latest: '9', title: 'Test PDF',
      file: Buffer.from('%PDF-1.7\n%%EOF\n').toString('base64') }),
  });
  assert.equal(upload.status, 200);
  assert.match((await upload.json()).location, /\/admin\/content\/accountability\/governance\?/);
  assert.deepEqual(calls.at(-1), ['pdf-save', 'governance']);
});

test('Users lists roles and dates, and recovery cutoffs invalidate old staff sessions', async () => {
  const admin = actor('admin');
  const markup = await (await request('/admin/users', admin)).text();
  assert.match(markup, /editor@example\.test/);
  assert.match(markup, /datetime="2026-02-10T00:00:00.000Z"/);
  assert.match(markup, /href="\/admin\/users\/invite"/);
  const actionGroups = markup.match(/<div class="staff-user-actions">[\s\S]*?<\/div>/g);
  const editorActions = actionGroups.find(group => group.includes('data-user-action="user-2-role"'));
  for (const action of ['role', 'recover', 'delete']) {
    assert.match(editorActions, new RegExp('data-user-action="user-2-' + action + '"'));
    const dialog = markup.match(new RegExp('<dialog[^>]*id="user-2-' + action + '"[\\s\\S]*?</dialog>'))?.[0];
    assert.match(dialog, /method="post" action="\/admin\/users\/2"/);
    assert.match(dialog, /data-user-cancel/);
    if (action === 'role') assert.match(dialog, /<select name="role" required/);
    else {
      assert.match(dialog, /staff-user-warning/);
      assert.match(dialog, /name="confirm" value="1" required/);
      assert.match(dialog, /data-user-cancel autofocus/);
      assert.equal((await request('/admin/users/2', admin, 'POST', { csrf: 'test-csrf', action })).status, 400);
    }
  }
  assert.doesNotMatch(markup, /data-user-action="user-1-(?:role|delete)"/);
  assert.equal((await request('/admin/users', actor('editor'))).status, 403);
  assert.equal((await request('/admin/users/2', actor('editor'), 'POST', { csrf: 'test-csrf', action: 'recover', confirm: '1' })).status, 403);
  assert.equal((await request('/admin/users/2', admin, 'POST', { csrf: 'invalid', action: 'delete', confirm: '1' })).status, 403);
  const account = actor('editor');
  accounts.get(account.sub).resetAt = 1000;
  assert.equal((await request('/admin', account)).status, 403);
  sessions.get(account.sid).identity.authenticatedAt = 1001;
  assert.equal((await request('/admin', account)).status, 200);
});

test('Viewer inquiry responses omit private contact and note data and Editors cannot archive', async () => {
  const viewer = actor('viewer');
  for (const url of ['/admin/crm/api/inquiries', '/admin/crm/api/inquiries/1']) {
    const response = await request(url, viewer);
    assert.equal(response.status, 200);
    const data = await response.text();
    assert.match(data, /Inquiry #1/);
    assert.doesNotMatch(data, /private@example|1234567|Private message|Private note|owner@example/);
  }
  const editor = actor('editor');
  const result = await request('/admin/crm/api/inquiries/1', editor);
  assert.match(await result.text(), /private@example\.test/);
  const archive = await fetch(origin + '/admin/crm/api/records/inquiries', {
    method: 'POST', headers: { Cookie: editor.cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': 'test-csrf' },
    body: JSON.stringify({ action: 'archive', ids: ['1'] }),
  });
  assert.equal(archive.status, 403);
  assert.equal((await request('/admin/records/inquiries/1/history', viewer)).status, 403);
});

test('field history is scoped to the authenticated Field Staff account', async () => {
  for (const role of ['admin', 'field_staff', 'editor', 'viewer']) {
    const account = actor(role, { staff_id: '15' });
    const field = { cookie: account.cookie.replace('srca.staff.sid=', 'srca.field.sid=') };
    const response = await request('/field/api/bootstrap?staff_id=99', field);
    const allowed = ['admin', 'field_staff'].includes(role);
    assert.equal(response.status, allowed ? 200 : 403);
    if (allowed) assert.deepEqual(await response.json(), { options: {}, records: [{ recorder_id: '15' }], role });
  }
});

test('CRM management writes require the API CSRF header and limit merge selections', async () => {
  const path = '/admin/crm/api/records/businesses';
  for (const role of ['admin', 'editor', 'viewer', 'field_staff']) {
    const who = actor(role);
    const post = token => fetch(origin + path, {
      method: 'POST',
      headers: { Cookie: who.cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      body: JSON.stringify({ action: 'merge', ids: ['1', '2', '3'], target: '2' }),
    });
    assert.equal((await post('invalid')).status, 403);
    const response = await post('test-csrf');
    assert.equal(response.status, ['admin', 'editor'].includes(role) ? 400 : 403);
  }
});

test('CRM university projects table is available to portal roles and paginates status-filtered applications', async () => {
  for (const role of ['editor','viewer','field_staff']) {
    assert.equal((await request('/admin/crm/api/university-projects', actor(role))).status, role === 'field_staff' ? 403 : 200);
  }
  const admin = actor('admin');
  const result = await request('/admin/crm/api/university-projects?status=approved&page=2', admin);
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).items.map(item => item.application_id), ['1']);
  assert.deepEqual(calls.at(-1), ['university-crm','approved',26,25]);
  assert.equal((await request('/admin/crm/api/university-projects?status=invalid', admin)).status, 400);
});

test('staff home stays available if the inquiry query fails', async t => {
  t.mock.method(inquiryData, 'listOverdue', async () => {
    throw Object.assign(new Error('Inquiry query failed'), { code: '42501' });
  });
  const response = await request('/admin', actor('admin'));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Pending visits/);
  assert.match(html, /The overdue inquiry summary is temporarily unavailable/);
});

test('field staff cannot open the admin portal and viewers can open visit photos', async () => {
  const who = actor('field_staff');
  assert.equal((await request('/admin/visits/' + visitId, who)).status, 403);
  assert.equal((await request('/admin/photos/' + photoId, who)).status, 403);
  assert.equal((await request('/admin/photos/' + photoId, actor('viewer'))).status, 200);
});

test('valid roles still require CSRF for every protected write route', async () => {
  const who = actor('admin');
  for (const url of ['/admin/visits', `/admin/visits/${visitId}/review`,
    `/admin/visits/${visitId}/photos/${photoId}/withdraw`, '/admin/university-projects/1/review',
    '/admin/university-projects/1/milestones/1/accept', '/admin/university-projects/1/milestones/1/release', '/admin/staff/invite']) {
    calls.length = 0;
    assert.equal((await request(url, who, 'POST', { csrf: 'forged' })).status, 403);
    assert.equal(calls.length, 0);
  }
});

test('deactivation, role changes, subject/email mismatch and expiration take effect on existing sessions', async () => {
  const who = actor('admin');
  assert.equal((await request('/admin/kpis', who)).status, 200);
  accounts.get(who.sub).role = 'viewer';
  assert.equal((await request('/admin/visits', who, 'POST', { csrf: 'test-csrf' })).status, 403);
  accounts.get(who.sub).active = false;
  assert.equal((await request('/admin/kpis', who)).status, 403);
  accounts.get(who.sub).active = true;
  accounts.get(who.sub).role = 'unknown';
  assert.equal((await request('/admin', who)).status, 403);
  accounts.get(who.sub).role = 'admin';
  sessions.get(who.sid).identity.email = 'different@example.test';
  assert.equal((await request('/admin', who)).status, 403);
  sessions.get(who.sid).identity.email = accounts.get(who.sub).email;
  for (const exp of [0, undefined, 'not-an-expiry']) {
    sessions.get(who.sid).identity.exp = exp;
    assert.equal((await request('/admin', who)).status, 302);
    assert.equal((await request('/admin/visits', who, 'POST', { csrf: 'test-csrf' })).status, 401);
  }
});

for (const role of ['admin', 'editor', 'viewer', 'field_staff', 'unknown']) {
  test(`${role}: CMS read, preview, and all direct write routes enforce permissions`, async () => {
    const who = actor(role);
    const read = ['admin', 'editor', 'viewer'].includes(role);
    const write = ['admin', 'editor'].includes(role);
    assert.equal((await request('/admin/content', who)).status, read ? 200 : 403);
    const response = await request('/admin/content/home/mission', who);
    assert.equal(response.status, read ? 200 : 403);
    const html = await response.text();
    assert.doesNotMatch(html, /<script>private draft/);
    if (read) {
      assert.match(html, /&lt;script&gt;private draft/);
      assert.equal(html.includes('Save draft'), write);
      assert.equal(html.includes('Publish this draft'), write);
      if (role === 'editor' && process.env.SRCA_CMS_PREVIEW_DIR) {
        mkdirSync(process.env.SRCA_CMS_PREVIEW_DIR, { recursive: true });
        writeFileSync(path.join(process.env.SRCA_CMS_PREVIEW_DIR, 'cms-editor.html'), html);
      }
    }
    for (const [url, action] of [
      ['/admin/content/home/mission/drafts', 'cms-save'],
      ['/admin/content/home/mission/versions/9/restore', 'cms-save'],
      ['/admin/content/home/mission/versions/9/publish', 'cms-publish'],
      ['/admin/content/home/mission/unpublish', 'cms-unpublish'],
    ]) {
      calls.length = 0;
      const allowed = action === 'cms-unpublish' ? role === 'admin' : write;
      assert.equal((await request(url, who, 'POST', { csrf: 'test-csrf', role: 'admin', latest: '9', published: '8' })).status, allowed ? 303 : 403);
      assert.equal(calls.some(c => c[0] === action), allowed);
      calls.length = 0;
      assert.equal((await request(url, who, 'POST', { csrf: 'forged' })).status, 403);
      assert.equal(calls.length, 0);
    }
  });
}
test('CMS drafts are never available to anonymous visitors', async () => {
  assert.equal((await request('/admin/content/home/mission')).status, 302);
  assert.equal((await request('/admin/content/home/mission/drafts', null, 'POST')).status, 401);
});
test('CMS validation preserves submitted text and the original stale-edit token', async () => {
  const cms = require('../cms-data');
  const original = cms.saveDraft;
  cms.saveDraft = async () => { throw require('../site-data').httpError(400, 'Review the selected media.'); };
  try {
    const response = await request('/admin/content/home/mission/drafts', actor('editor'), 'POST', {
      csrf: 'test-csrf', latest: '7', content: '<b>Retained edit</b>',
    });
    assert.equal(response.status, 400);
    const html = await response.text();
    assert.match(html, /&lt;b&gt;Retained edit&lt;\/b&gt;/);
    assert.match(html, /name="latest" value="7"/);
    assert.match(html, /Review the selected media/);
  } finally { cms.saveDraft = original; }
});

test('Field starts Cognito managed login and uses a separate session from the staff portal', async () => {
  const anonymous = await request('/field/');
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get('location'), '/field/login');
  assert.equal((await request('/admin/field/')).headers.get('location'), '/field/');
  assert.equal((await request('/admin/auth/start?app=field')).headers.get('location'), '/field/login');
  const login = await request('/field/login');
  assert.equal(login.status, 302);
  const authorize = new URL(login.headers.get('location'));
  assert.equal(authorize.origin, process.env.STAFF_COGNITO_DOMAIN);
  assert.equal(authorize.pathname, '/oauth2/authorize');
  assert.equal(authorize.searchParams.get('client_id'), process.env.STAFF_COGNITO_CLIENT_ID);
  assert.equal(authorize.searchParams.get('redirect_uri'), process.env.SRCA_SITE_ORIGIN + '/field/auth/callback');
  assert.equal(authorize.searchParams.get('prompt'), 'login');
  assert.match(login.headers.get('cache-control'), /no-store/);

  for (const role of ['admin', 'editor', 'field_staff', 'viewer']) {
    const account = actor(role);
    const field = { cookie: account.cookie.replace('srca.staff.sid=', 'srca.field.sid=') };
    const response = await request('/field/', field);
    const fieldAllowed = ['admin', 'field_staff'].includes(role);
    assert.equal(response.status, fieldAllowed ? 200 : 403);
    if (fieldAllowed) {
      const signedIn = await response.text();
      assert.match(signedIn, /Field dashboard/);
      assert.doesNotMatch(signedIn, /href="\/admin/);
    }
    assert.equal((await request('/field/', account)).headers.get('location'), '/field/login');
    assert.equal((await request('/admin', field)).headers.get('location'), '/admin/login');
  }
});

test('Field exchanges the Cognito code, signs in allowed staff, and signs out through Cognito', async t => {
  const { generateKeyPairSync, sign } = require('node:crypto');
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const originalFetch = global.fetch;
  const email = 'field-test@example.test';
  const subject = 'managed-field-test-subject';
  const issuer = process.env.STAFF_COGNITO_ISSUER;
  const domain = process.env.STAFF_COGNITO_DOMAIN;
  const clientId = process.env.STAFF_COGNITO_CLIENT_ID;
  const callbackUrl = process.env.SRCA_SITE_ORIGIN + '/field/auth/callback';
  const now = Math.floor(Date.now() / 1000);
  const keys = [{ ...publicKey.export({ format: 'jwk' }), kid: 'field-managed-key', alg: 'RS256', use: 'sig' }];
  let nonce;
  let verifier;
  let token;
  let emailVerified = true;
  let exchanges = 0;

  t.mock.method(global, 'fetch', (url, options) => {
    if (url === domain + '/oauth2/token') {
      exchanges += 1;
      assert.equal(options.body.get('grant_type'), 'authorization_code');
      assert.equal(options.body.get('code'), 'field-test-code');
      assert.equal(options.body.get('redirect_uri'), callbackUrl);
      assert.equal(options.body.get('client_id'), clientId);
      assert.equal(options.body.get('code_verifier'), verifier);
      const segments = [{ alg: 'RS256', kid: keys[0].kid }, {
        sub: subject, email, email_verified: emailVerified, iss: issuer, aud: clientId,
        exp: now + 3600, iat: now, token_use: 'id', nonce,
      }].map(value => Buffer.from(JSON.stringify(value)).toString('base64url'));
      const content = segments.join('.');
      token = content + '.' + sign('RSA-SHA256', Buffer.from(content), privateKey).toString('base64url');
      return Promise.resolve(Response.json({ id_token: token }));
    }
    if (url === issuer + '/.well-known/jwks.json') return Promise.resolve(Response.json({ keys }));
    if (typeof url === 'string' && url.startsWith(origin + '/')) return originalFetch(url, options);
    throw new Error('An isolated Field test attempted to contact an unexpected host.');
  });

  async function startFieldLogin() {
    const response = await request('/field/login');
    const authorize = new URL(response.headers.get('location'));
    const cookieHeader = response.headers.getSetCookie()[0];
    assert.match(cookieHeader, /^srca\.field\.sid=/);
    assert.match(cookieHeader, /Path=\/field/);
    const state = authorize.searchParams.get('state');
    const pending = [...sessions.values()].find(session => session.login?.state === state).login;
    nonce = authorize.searchParams.get('nonce');
    verifier = pending.verifier;
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorize.searchParams.get('code_challenge'),
      require('node:crypto').createHash('sha256').update(verifier).digest('base64url'));
    return { cookie: cookieHeader.split(';')[0], url: '/field/auth/callback?code=field-test-code&state=' + state };
  }

  accounts.set(subject, { staff_id: '2', email, role: 'viewer', active: true });
  const viewer = await startFieldLogin();
  assert.equal((await request(viewer.url + 'wrong', viewer)).status, 401);
  assert.equal(exchanges, 0);
  assert.equal((await request(viewer.url, viewer)).status, 403);
  assert.equal((await request(viewer.url, viewer)).status, 401);

  accounts.get(subject).role = 'field_staff';
  emailVerified = false;
  const unverified = await startFieldLogin();
  assert.equal((await request(unverified.url, unverified)).status, 403);

  emailVerified = true;
  const invited = await startFieldLogin();
  const verified = await request(invited.url, invited);
  assert.equal(verified.status, 302);
  assert.equal(verified.headers.get('location'), '/field/');
  const signedInCookie = verified.headers.getSetCookie()[0].split(';')[0];
  assert.notEqual(signedInCookie, invited.cookie);
  const saved = [...sessions.entries()].find(([, value]) => value.identity?.sub === subject);
  assert.ok(saved, 'authenticated session persisted through the PostgreSQL store');
  assert.equal(saved[1].login, undefined);
  assert(!JSON.stringify(saved[1]).includes(token));
  assert.equal((await request('/field/', { cookie: signedInCookie })).status, 200);

  const logout = await fetch(origin + '/field/logout', {
    method: 'POST', redirect: 'manual',
    headers: { Origin: process.env.SRCA_SITE_ORIGIN, Cookie: signedInCookie, Accept: 'application/json' },
    body: new URLSearchParams({ csrf: saved[1].csrf }),
  });
  assert.equal(logout.status, 200);
  const url = new URL((await logout.json()).url);
  assert.equal(url.origin, domain);
  assert.equal(url.pathname, '/logout');
  assert.equal(url.searchParams.get('client_id'), clientId);
  assert.equal(url.searchParams.get('logout_uri'), process.env.SRCA_SITE_ORIGIN + '/field/signed-out');
  assert.equal(sessions.has(saved[0]), false);
  assert.match(await (await request('/field/signed-out')).text(), /Signed out of SRCA Field/);
});

test('AI classification uses live role checks and CSRF; unauthorized requests never reach feature data', async()=>{
  const path='/admin/inquiries/8/triage';
  assert.equal((await request(path,null)).status,302);
  assert.equal((await request(path,null,'POST')).status,401);
  for(const role of ['editor','viewer','field_staff']) {
    const who=actor(role);calls.length=0;
    assert.equal((await request(path,who)).status,403);
    assert.equal((await request(path,who,'POST',{csrf:'test-csrf'})).status,403);
    assert.equal((await request(path+'/1/review',who,'POST',{csrf:'test-csrf'})).status,403);
    assert.equal((await request(path+'/1/apply',who,'POST',{csrf:'test-csrf'})).status,403);
    assert(!calls.some(c=>c[0].startsWith('triage-')));
  }
  const who=actor('admin'); const page=await request(path,who);
  assert.equal(page.status,200);assert.match(page.headers.get('cache-control'),/no-store/);
  calls.length=0;
  assert.equal((await request(path,who,'POST',{csrf:'wrong'})).status,403);
  assert(!calls.some(c=>c[0]==='triage-generate'));
  assert.equal((await request(path+'/1/apply',who,'POST',{csrf:'wrong'})).status,403);
  assert(!calls.some(c=>c[0]==='triage-apply'));
  const csrf=sessions.get(who.sid).csrf;
  assert.equal((await request(path,who,'POST',{csrf})).status,303);
  assert(calls.some(c=>c[0]==='triage-generate'));
  const applied=await request(path+'/1/apply',who,'POST',{csrf});
  assert.equal(applied.status,303);assert.match(applied.headers.get('location'),/applied=1/);
  assert(calls.some(c=>c[0]==='triage-apply'));
  accounts.get(who.sub).role='viewer';
  assert.equal((await request(path,who)).status,403);
});

test('AI reply generation, review and email handoff require a current admin role; writes require CSRF',async()=>{
  const route='/admin/inquiries/8/replies';
  assert.equal((await request(route,null)).status,302);
  assert.equal((await request(route,null,'POST')).status,401);
  for(const role of ['editor','viewer','field_staff']){
    const who=actor(role);calls.length=0;
    for(const path of [route,route+'/1/email'])assert.equal((await request(path,who)).status,403);
    for(const path of [route,route+'/1/review'])assert.equal((await request(path,who,'POST',{csrf:'test-csrf'})).status,403);
    assert(!calls.some(c=>c[0].startsWith('reply-')));
  }
  const who=actor('admin');calls.length=0;
  const page=await request(route,who);assert.equal(page.status,200);assert.match(page.headers.get('cache-control'),/no-store/);
  assert(!calls.some(c=>c[0]==='reply-generate'));
  for(const path of [route,route+'/1/review'])assert.equal((await request(path,who,'POST',{csrf:'wrong'})).status,403);
  const csrf=sessions.get(who.sid).csrf;
  assert.equal((await request(route,who,'POST',{csrf,summary:'Fictional donor offers books',privacy:'yes'})).status,303);
  assert.equal((await request(route+'/1/review',who,'POST',{csrf,decision:'approve',subject:'Reviewed',reply:'A staff-reviewed fictional reply.'})).status,303);
  assert.equal((await request(route+'/1/email',who)).status,200);
  assert(calls.some(c=>c[0]==='reply-review'&&c[1].reply==='A staff-reviewed fictional reply.'));
  accounts.get(who.sub).role='viewer';
  assert.equal((await request(route+'/1/email',who)).status,403);
});
