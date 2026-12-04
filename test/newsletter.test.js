const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { subscribe } = require('../newsletter-subscriptions');
const { compose, period } = require('../newsletter-drafts');
const { emailMessage, mailConfig } = require('../newsletter-mail');
const { can } = require('../staff-permissions');

test('newsletter opt-ins normalize addresses and queue a welcome only when the subscription changes', async () => {
  const token = randomUUID();
  const calls = [];
  const client = { async query(sql, values) {
    calls.push({ sql, values });
    return { rows: calls.length === 1 ? [{ token }] : [] };
  } };
  await subscribe(client, '  Reader@Example.org ');
  await subscribe(client, 'reader@example.org');
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0].values, ['reader@example.org']);
  assert.match(calls[0].sql, /WHERE s.unsubscribed_at IS NOT NULL/);
  assert.deepEqual(calls[1].values, [token]);
  assert.deepEqual(calls[2].values, ['reader@example.org']);
});

test('Gemini drafts from the selected period, reviewed excerpts, and photo captions', async () => {
  const env = { SRCA_AI_ENABLED: 'true', SRCA_AI_BUDGET_USD: '1', GEMINI_API_KEY: 'test-key' };
  const dates = period({ start: '2026-11-01', end: '2026-11-30' });
  const visits = [{ name: 'Water access', excerpt: 'The tank install was completed.', people_served: 30 }];
  const fetchRequest = async (url, request) => {
    assert.match(url, /^https:\/\/generativelanguage.googleapis.com\//);
    assert.equal(request.headers['x-goog-api-key'], env.GEMINI_API_KEY);
    const payload = JSON.parse(request.body);
    assert.deepEqual(JSON.parse(payload.contents[0].parts[0].text), {
      dates, visits, photoCaptions: ['A newly installed water tank'],
    });
    return { ok: true, json: async () => ({ candidates: [{
      finishReason: 'STOP', content: { parts: [{ text: '{"subject":"November updates","body":"A new water tank was installed."}' }] },
    }] }) };
  };
  assert.deepEqual(await compose(dates, visits, [{ alt_text: 'A newly installed water tank' }], { env, fetchRequest }),
    { subject: 'November updates', body: 'A new water tank was installed.' });
  await assert.rejects(compose(dates, visits, [], { env, fetchRequest: async () => ({ ok: false }) }), { status: 503 });
  assert.throws(() => period({ start: '2026-12-01', end: '2026-11-01' }), { status: 400 });
});

test('SES messages use one destination, escaped HTML, and a subscriber-specific unsubscribe link', () => {
  const config = mailConfig({ CRM_MAIL_FROM: 'mail@example.org', SRCA_SITE_ORIGIN: 'https://example.org/' });
  const token = randomUUID();
  const item = { email: 'reader@example.org', subscriber_token: token };
  const welcome = emailMessage(config, item, []);
  assert.match(welcome.Content.Simple.Body.Text.Data, /You have signed up for the Solomon Rise & Care Association newsletter/);

  const photo = { item_id: randomUUID(), alt_text: 'A tank & its new stand' };
  const issue = emailMessage(config, { ...item, subject: 'November updates', body: '<b>Tank installed</b>' }, [photo]);
  assert.deepEqual(issue.Destination, { ToAddresses: [item.email] });
  assert.deepEqual(issue.Content.Simple.Headers, [
    { Name: 'List-Unsubscribe', Value: `<https://example.org/newsletter/unsubscribe/${token}>` },
    { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
  ]);
  assert.match(issue.Content.Simple.Body.Html.Data, /&lt;b&gt;Tank installed/);
  assert.match(issue.Content.Simple.Body.Html.Data, /A tank &amp; its new stand/);
  assert.ok(issue.Content.Simple.Body.Html.Data.includes('https://example.org/media/visit-photos/' + photo.item_id));
});

test('only admins and editors can manage newsletters', () => {
  for (const role of ['admin', 'editor', 'viewer', 'field_staff', undefined]) {
    assert.equal(can({ role }, 'newsletter.manage'), ['admin', 'editor'].includes(role));
  }
});
