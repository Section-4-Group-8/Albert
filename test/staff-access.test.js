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
    if (sql.includes('SELECT staff_id, role FROM staff_user')) {
      assert.match(sql, /identity_provider_subject = \$1 AND email_normalized = \$2 AND active/);
      const staff = accounts.get(values[0]);
      return { rows: staff?.active && staff.email === values[1] ? [{ staff_id: staff.staff_id, role: staff.role }] : [] };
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
  async visitTotals() { return { inquiries: '7', field_visits: '6' }; },
  async saveVisit(_body, staffId) { calls.push(['create', staffId]); return visitId; },
  async reviewVisit(_id, _body, staffId) { calls.push(['review', staffId]); },
  async withdrawPhoto(_id, _photo, staffId) { calls.push(['withdraw', staffId]); },
});
let applicationStatus = 'submitted';
require.cache[require.resolve('../university-data')] = { exports: {
  async applications(filter) {
    return filter?.id ? [{ title: 'Test project', team_name: 'Test team', university_name: 'Test university',
      status: applicationStatus, proposal: 'Test proposal', approved_funding_total: '100', approved_currency_code: 'SBD' }] : [];
  },
  async opportunities() { return []; },
  async milestonesFor() { return [{ milestone_id: '1', deliverable: 'Test milestone', report_id: '1',
    accepted_at: null, body: 'Test report', planned_amount: '100', released: '0', currency_code: 'SBD' }]; },
  async reviewScores() { return []; },
  async criteriaFor() { return [{ criterion_id: '1', label: 'Feasibility', maximum_score: '5', weight: '1' }]; },
  async recordReview() { calls.push(['university-review']); },
  async acceptReport() { calls.push(['university-accept']); },
  async recordRelease() { calls.push(['university-release']); },
  async saveReport() { throw new Error('Applicant writes are outside this staff test.'); },
  async submitApplication() { throw new Error('Applicant writes are outside this staff test.'); },
} };
const { can, requirePermission, visitRecorder } = require('../staff-permissions');
require.cache[require.resolve('../cms-data')] = { exports: {
  async listPages() { return []; },
  async readSection() { return {
    page: { slug: 'home', title: 'Home', url: '/' }, section: { key: 'mission', title: 'mission', type: 'text' },
    selected: { version_id: '9', version_number: 1, content: '<script>private draft</script>', status: 'draft' },
    history: [], assets: [], latestId: '9', publishedId: '8',
  }; },
  async mediaLibrary() { return []; },
  async saveDraft() { calls.push(['cms-save']); },
  async publish() { calls.push(['cms-publish']); },
  async unpublish() { calls.push(['cms-unpublish']); },
} };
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
  renderPage: (_name, _title, _description, assets, body) => assets + body,
});
registerCmsRoutes(app, readFileSync(path.join(__dirname, '../views/layout.html'), 'utf8'));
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

test('policy denies unknown roles/permissions and missing field-staff identity', () => {
  for (const role of [undefined, '', 'owner', '__proto__', 'ADMIN']) {
    for (const permission of ['portal.read', 'visits.create', 'visits.review', 'office.read', 'crm.export', 'content.publish']) {
      assert.equal(can({ role }, permission), false);
    }
    assert.throws(() => visitRecorder({ role }), { status: 403 });
  }
  assert.equal(can({ role: 'admin' }, 'invented.permission'), false);
  assert.throws(() => requirePermission('invented.permission'));
  assert.throws(() => visitRecorder({ role: 'field_staff' }), { status: 403 });
  for (const role of ['admin', 'editor', 'viewer', 'field_staff']) {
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
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal(html.includes('Log a visit'), role !== 'viewer');
    assert.equal(html.includes('href="/admin/kpis"'), role !== 'field_staff');
    assert.equal(html.includes('href="/admin/staff/invite"'), role === 'admin');
    assert.equal(html.includes('href="/admin/university-projects"'), role !== 'field_staff');
    assert.deepEqual(calls[0], ['list', role === 'field_staff' ? '1' : null]);
    assert.equal((await request('/admin/kpis', who)).status, role === 'field_staff' ? 403 : 200);
    assert.equal((await request('/admin/crm', who)).status, role === 'field_staff' ? 403 : 200);
    const invite = await request('/admin/staff/invite', who);
    assert.equal(invite.status, role === 'admin' ? 200 : 403);
    if (role === 'admin') assert.match(await invite.text(), /Send invitation/);
    assert.equal((await request('/admin/visits/new', who)).status, role === 'viewer' ? 403 : 200);
    const detail = await request('/admin/visits/' + visitId, who);
    assert.equal(detail.status, 200);
    assert.equal((await detail.text()).includes('Save status'), ['admin', 'editor'].includes(role));
    assert.deepEqual(calls.find(c => c[0] === 'detail'), ['detail', role === 'field_staff' ? '1' : null, ['admin', 'editor'].includes(role)]);
  });
  test(`${role}: direct write requests enforce permission before handlers`, async () => {
    const who = actor(role);
    for (const [url, allowed, action] of [
      ['/admin/visits', role !== 'viewer', 'create'],
      [`/admin/visits/${visitId}/review`, ['admin', 'editor'].includes(role), 'review'],
      [`/admin/visits/${visitId}/photos/${photoId}/withdraw`, ['admin', 'editor'].includes(role), 'withdraw'],
      ['/admin/university-projects/1/review', role === 'admin', 'university-review'],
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
      if (role === 'admin') assert.match(html, /<form/);
      else assert.doesNotMatch(html, /<form/);
    }
    applicationStatus = 'submitted';
  });
}

test('field staff cannot read another recorder’s visits or photos by changing the URL', async () => {
  const who = actor('field_staff', { staff_id: '2' });
  assert.equal((await request('/admin/visits/' + visitId, who)).status, 404);
  assert.equal((await request('/admin/photos/' + photoId, who)).status, 404);
  assert.equal((await request('/admin/photos/' + photoId, actor('field_staff'))).status, 200);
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
      assert.equal((await request(url, who, 'POST', { csrf: 'test-csrf', role: 'admin', latest: '9', published: '8' })).status, write ? 303 : 403);
      assert.equal(calls.some(c => c[0] === action), write);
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

test('Field app opens its own login and accepts only staff who can record visits', async () => {
  const start = await request('/field');
  assert.equal(start.headers.get('location'), '/admin/field/');
  const anonymous = await request('/admin/field/');
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get('location'), '/admin/field/login');
  const login = await request('/admin/field/login');
  assert.equal(login.status, 200);
  assert.match(await login.text(), /Continue to sign in/);
  assert.match(login.headers.get('cache-control'), /no-store/);

  for (const role of ['admin', 'editor', 'field_staff', 'viewer']) {
    const response = await request('/admin/field/', actor(role));
    assert.equal(response.status, role === 'viewer' ? 403 : 200);
    if (role !== 'viewer') assert.match(await response.text(), /You’re signed in/);
  }
});

test('staff OAuth returns to Field and persists the new session in site_session', async t => {
  const { createHash, generateKeyPairSync, sign } = require('node:crypto');
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const realFetch = global.fetch;
  const email = 'field-oauth@example.test';
  const subject = 'field-oauth-test-subject';
  accounts.set(subject, { staff_id: '2', email, role: 'field_staff', active: true });

  const first = await request('/admin/auth/start?app=field');
  assert.equal(first.status, 302);
  const authUrl = new URL(first.headers.get('location'));
  const cookie = first.headers.getSetCookie()[0].split(';')[0];
  const nonce = authUrl.searchParams.get('nonce');
  const state = authUrl.searchParams.get('state');
  const challenge = authUrl.searchParams.get('code_challenge');
  const issuer = process.env.STAFF_COGNITO_ISSUER;
  const provider = process.env.STAFF_COGNITO_DOMAIN;
  const clientId = process.env.STAFF_COGNITO_CLIENT_ID;
  assert.equal(authUrl.searchParams.get('redirect_uri'), process.env.SRCA_SITE_ORIGIN + '/admin/auth/callback');

  const now = Math.floor(Date.now() / 1000);
  const tokenParts = [{ alg: 'RS256', kid: 'field-test-key' }, {
    sub: subject, email, email_verified: true, iss: issuer, aud: clientId,
    exp: now + 3600, iat: now, nonce, token_use: 'id',
  }].map(value => Buffer.from(JSON.stringify(value)).toString('base64url'));
  const token = tokenParts.join('.') + '.' +
    sign('RSA-SHA256', Buffer.from(tokenParts.join('.')), privateKey).toString('base64url');

  t.mock.method(global, 'fetch', (url, options) => {
    if (url === provider + '/oauth2/token') {
      assert.equal(options.body.get('code'), 'test-field-code');
      assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), challenge);
      return Promise.resolve(Response.json({ id_token: token }));
    }
    if (url === issuer + '/.well-known/jwks.json') {
      return Promise.resolve(Response.json({ keys: [
        { ...publicKey.export({ format: 'jwk' }), kid: 'field-test-key', alg: 'RS256', use: 'sig' },
      ] }));
    }
    if (typeof url === 'string' && url.startsWith(origin + '/')) return realFetch(url, options);
    throw new Error('Unexpected network request from field sign-in test.');
  });

  const callback = await request('/admin/auth/callback?code=test-field-code&state=' + state, { cookie });
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), '/admin/field/');
  const signedInCookie = callback.headers.getSetCookie()[0].split(';')[0];
  assert.notEqual(signedInCookie, cookie);
  const saved = [...sessions.entries()].find(([, value]) => value.identity?.sub === subject);
  assert.ok(saved, 'session persisted through the PostgreSQL store');
  assert.equal((await request('/admin/field/', { cookie: signedInCookie })).status, 200);
  assert.equal((await request('/admin/logout', { cookie: signedInCookie }, 'POST',
    { app: 'field', csrf: 'invalid' })).status, 403);
  const logout = await request('/admin/logout', { cookie: signedInCookie }, 'POST', { app: 'field', csrf: saved[1].csrf });
  assert.equal(logout.status, 303);
  assert.equal(new URL(logout.headers.get('location')).searchParams.get('logout_uri'),
    process.env.SRCA_SITE_ORIGIN + '/admin/field/login');
  assert.equal(sessions.has(saved[0]), false);
});
