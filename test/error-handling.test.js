const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { httpError, responseError, logServerError } = require('../request-errors');

const privateDetail = 'PRIVATE_SENTINEL postgres://admin:password@private-host/srca SELECT secret_column';
const internal = (code, status) => Object.assign(new Error(privateDetail), { code, status, detail: privateDetail });
let failure = internal('ECONNREFUSED');
let insertFailure = false;
let rollbackFailure = false;
let rateFailure = false;
const statements = [];
const releases = [];
const logs = [];
const originalLog = console.error;
console.error = (...args) => logs.push(args);
const client = {
  async query(sql) {
    statements.push(sql);
    if (sql === 'ROLLBACK' && rollbackFailure) throw internal('ECONNRESET');
    if (sql.includes('INSERT INTO public.crm_request_limit')) {
      if (rateFailure) throw Object.assign(httpError(429, 'Too many attempts. Please try again a little later.'), {retryAfter:123});
      return { rows:[{request_count:1,retry_after:3600}],rowCount:1 };
    }
    if (/^SELECT 1 FROM inquiry/.test(sql)) return { rows: [], rowCount: 0 };
    if (sql.includes('::int AS pillars')) return { rows: [{ pillars: 1, support: 1, giving: true }] };
    if (sql.includes('INSERT INTO contact')) return { rows: [{ contact_id: '1' }], rowCount: 1 };
    if (sql.includes('INSERT INTO crm_record')) return { rows: [{ crm_record_id: '1' }], rowCount: 1 };
    if (sql.includes('INSERT INTO inquiry (')) return { rows: [{ inquiry_id: '1' }], rowCount: 1 };
    if (sql.includes('INSERT INTO inquiry_support') && insertFailure) throw internal('23514');
    return { rows: [], rowCount: 1 };
  },
  release(error) { releases.push(error); },
};
const pool = {
  async connect() { return client; },
  async query() {
    throw failure;
  },
};
require.cache[require.resolve('../db')] = { exports: { getPool: () => pool } };
const { transaction } = require('../site-data');
const app = require('../server');
let server;
let origin;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
});
after(async () => {
  await new Promise(resolve => server.close(resolve));
  console.error = originalLog;
});
const validInquiry = {
  name: 'Fictional test contact', email: 'fictional@example.test', type: 'donor', message: 'Fictional inquiry',
  country: 'SB', consent: 'yes', submission: '12345678-1234-4234-8234-123456789abc',
  pillars: 'education', support: 'mentoring',
};
function post(body, headers = {}) {
  return fetch(origin + '/get-involved', { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(body) });
}

test('only application-authored errors expose their message', () => {
  assert.deepEqual(responseError(httpError(403, 'Reload the form.')), { status: 403, message: 'Reload the form.' });
  for (const status of [400, 404, 409, 500, 503, 999]) {
    const result = responseError(internal(undefined, status));
    assert.doesNotMatch(result.message, /PRIVATE_SENTINEL|password|secret_column/);
    assert.equal(result.status, 500);
  }
  assert.equal(responseError(null).status, 500);
});

test('SQLSTATE conflicts/validation and dependency outages receive safe statuses', () => {
  for (const [status, codes] of [
    [400, ['23502', '23514', '22001', '22003', '22007', '22008', '22P02']],
    [409, ['23505', '23503', '40001', '40P01', 'P0001']],
    [503, ['08001', '08006', '53300', '57P01', '57P02', '57P03', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND']],
    [500, ['42P01', '42501']],
  ]) {
    for (const code of codes) {
      const result = responseError(internal(code));
      assert.equal(result.status, status, code);
      assert.doesNotMatch(result.message, /PRIVATE_SENTINEL/);
    }
  }
});

test('parser failures use safe fixed messages rather than dependency details', () => {
  for (const [properties, status] of [
    [{ type: 'entity.parse.failed', status: 400 }, 400],
    [{ type: 'request.size.invalid' }, 400],
    [{ type: 'request.aborted' }, 400],
    [{ type: 'entity.too.large' }, 413],
    [{ type: 'parameters.too.many' }, 413],
    [{ status: 415 }, 415],
  ]) {
    const result = responseError(Object.assign(internal(), properties));
    assert.equal(result.status, status);
    assert.doesNotMatch(result.message, /PRIVATE_SENTINEL/);
  }
});

test('invalid public submissions fail before starting a database transaction', async () => {
  for (const change of [{ name: '' }, { email: 'not-an-email' }, { consent: 'no' },
    { submission: 'invalid' }, { country: 'not-a-country' }, { pillars: '' }, { type: 'invented' }]) {
    statements.length = 0;
    const response = await post({ ...validInquiry, ...change });
    assert.equal(response.status, 400, JSON.stringify(change));
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.doesNotMatch(await response.text(), /PRIVATE_SENTINEL|Error:|node_modules/);
    assert.equal(statements.length, 0);
  }
});

test('oversized URL-encoded submissions get a useful 413 without echoed content', async () => {
  statements.length = 0;
  const response = await post({ ...validInquiry, message: privateDetail.repeat(1500) });
  assert.equal(response.status, 413);
  const text = await response.text();
  assert.match(text, /submission is too large/);
  assert.doesNotMatch(text, /PRIVATE_SENTINEL|postgres:\/\//);
  assert.equal(statements.length, 0);
});

test('API responses use JSON, hide database details, and distinguish outages from bugs', async () => {
  for (const [code, status] of [['ECONNREFUSED', 503], ['08006', 503], [undefined, 500]]) {
    failure = internal(code);
    const response = await fetch(origin + '/api/impact-locations');
    assert.equal(response.status, status);
    assert.match(response.headers.get('content-type'), /application\/json/);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const text = await response.text();
    assert.equal(typeof JSON.parse(text).error, 'string');
    assert.doesNotMatch(text, /PRIVATE_SENTINEL|private-host|secret_column|password/);
  }
});

test('public and staff failures render safe HTML; fallback public pages remain available', async () => {
  failure = internal(undefined, 503);
  let response = await fetch(origin + '/get-involved');
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /PRIVATE_SENTINEL|private-host/);
  response = await fetch(origin + '/');
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Solomon/);
  response = await fetch(origin + '/admin/not-a-real-page');
  assert.equal(response.status, 404);
  assert.match(await response.text(), /SRCA Staff/);
});

test('unknown routes have consistent HTML/JSON 404 responses', async () => {
  for (const url of ['/not-a-real-page', '/api/not-a-real-endpoint', '/API/not-a-real-endpoint']) {
    const response = await fetch(origin + url);
    assert.equal(response.status, 404);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const text = await response.text();
    assert.match(text, /Page not found/);
    if (/^\/api/i.test(url)) assert.deepEqual(JSON.parse(text), { error: 'Page not found.' });
  }
});

test('a late inquiry insert failure rolls back all preceding writes and releases the client', async () => {
  statements.length = 0; releases.length = 0; insertFailure = true;
  try {
    const response = await post(validInquiry);
    assert.equal(response.status, 400);
    assert.doesNotMatch(await response.text(), /PRIVATE_SENTINEL/);
    assert.equal(statements[0], 'BEGIN');
    assert.ok(statements.some(sql => sql.includes('INSERT INTO contact')));
    assert.ok(statements.some(sql => sql.includes('INSERT INTO inquiry_support')));
    assert.equal(statements.at(-1), 'ROLLBACK');
    assert.ok(!statements.includes('COMMIT'));
    assert.deepEqual(releases, [undefined]);
  } finally { insertFailure = false; }
});

test('successful inquiries commit only after all writes', async () => {
  statements.length = 0; releases.length = 0;
  const response = await post(validInquiry);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/get-involved/received');
  assert.equal(statements[0], 'BEGIN');
  assert.equal(statements.at(-1), 'COMMIT');
  assert.ok(!statements.includes('ROLLBACK'));
  assert.deepEqual(releases, [undefined]);
});

test('filled spam traps and cross-site submissions perform no database work',async()=>{
  statements.length=0;
  assert.equal((await post({...validInquiry,website:'https://bot.example.test'})).status,303);
  assert.equal(statements.length,0);
  assert.equal((await post(validInquiry,{'Sec-Fetch-Site':'cross-site'})).status,403);
  assert.equal((await post(validInquiry,{Origin:'https://unrelated.example.test'})).status,403);
  assert.equal(statements.length,0);
});

test('intake limits remain enabled without mail and return a safe 429 with Retry-After',async()=>{
  const previous=process.env.CRM_MAIL_FROM;delete process.env.CRM_MAIL_FROM;
  try{
    statements.length=0;
    assert.equal((await post(validInquiry)).status,303);
    assert.equal(statements.filter(sql=>sql.includes('INSERT INTO public.crm_request_limit')).length,2);
    assert(statements.some(sql=>sql.includes('INSERT INTO public.inquiry_submission')));
    statements.length=0;rateFailure=true;
    const response=await post({...validInquiry,submission:'22345678-1234-4234-8234-123456789abc'});
    assert.equal(response.status,429);assert.equal(response.headers.get('retry-after'),'123');
    assert.match(await response.text(),/Too many attempts/);
    assert(!statements.some(sql=>sql.includes('INSERT INTO contact')));
    assert.equal(statements.at(-1),'ROLLBACK');
  }finally{
    rateFailure=false;
    if(previous===undefined)delete process.env.CRM_MAIL_FROM;else process.env.CRM_MAIL_FROM=previous;
  }
});

test('rollback failure preserves the original error and discards the broken connection', async () => {
  const original = httpError(409, 'The record changed.');
  statements.length = 0; releases.length = 0; rollbackFailure = true;
  try {
    await assert.rejects(transaction(async () => { throw original; }), error => error === original);
    assert.deepEqual(statements, ['BEGIN', 'ROLLBACK']);
    assert.equal(releases.length, 1);
    assert.equal(releases[0].code, 'ECONNRESET');
  } finally { rollbackFailure = false; }
});

test('logs contain safe codes, not raw exception messages or connection strings', () => {
  logServerError(internal('ECONNREFUSED'), 'Test failure:');
  logServerError(internal(privateDetail), 'Test failure:');
  assert.ok(logs.some(args => args.includes('ECONNREFUSED')));
  assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_SENTINEL|private-host|secret_column|password/);
});
