const { transaction, escapeHtml: h, paragraphs } = require('./site-data');
const { logServerError } = require('./request-errors');
const { loadPhotos, photoPath } = require('./newsletter-drafts');

function mailConfig(env = process.env) {
  const from = env.NEWSLETTER_MAIL_FROM || env.CRM_MAIL_FROM;
  const site = env.SRCA_SITE_ORIGIN || env.CRM_ORIGIN;
  if (!from || !site) return null;
  try {
    const url = new URL(site);
    if (url.origin !== site.replace(/\/$/, '') ||
        (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) return null;
    return { from, origin: url.origin, region: env.AWS_REGION || 'ap-southeast-2' };
  } catch {
    return null;
  }
}

function emailMessage(config, item, photos) {
  const unsubscribeUrl = config.origin + '/newsletter/unsubscribe/' + item.subscriber_token;
  const subject = item.subject || 'Welcome to the SRCA newsletter';
  const body = item.body || 'You have signed up for the Solomon Rise & Care Association newsletter. Thank you for joining us.';
  const textPhotos = photos.map(photo => photo.alt_text + ': ' + config.origin + photoPath(photo.item_id));
  const htmlPhotos = photos.map(photo => `<figure style="margin:24px 0"><img src="${h(config.origin + photoPath(photo.item_id))}" alt="${h(photo.alt_text)}" width="560" style="display:block;width:100%;max-width:560px;height:auto"><figcaption>${h(photo.alt_text)}</figcaption></figure>`);
  const utf8 = data => ({ Data: data, Charset: 'UTF-8' });
  return {
    FromEmailAddress: config.from,
    Destination: { ToAddresses: [item.email] },
    Content: { Simple: {
      Subject: utf8(subject),
      Body: {
        Text: utf8([body, ...textPhotos, 'Solomon Rise & Care Association', 'Unsubscribe: ' + unsubscribeUrl].join('\n\n')),
        Html: utf8(`<div style="max-width:600px;margin:auto;font:16px/1.6 Arial,sans-serif;color:#172d35">
          ${paragraphs(body)}${htmlPhotos.join('')}
          <footer><p>Solomon Rise &amp; Care Association</p><p><a href="${h(unsubscribeUrl)}">Unsubscribe</a></p></footer></div>`),
      },
      ...(config.origin.startsWith('https://') ? { Headers: [
        { Name: 'List-Unsubscribe', Value: '<' + unsubscribeUrl + '>' },
        { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
      ] } : {}),
    } },
  };
}

async function deliverNext(send, config) {
  return transaction(async client => {
    const { rows: [item] } = await client.query(`
      SELECT q.*, d.subject, d.body, d.photo_ids
      FROM public.newsletter_delivery q LEFT JOIN public.newsletter_draft d USING (draft_id)
      WHERE q.status='pending' AND q.next_attempt_at <= now()
      ORDER BY q.next_attempt_at, q.delivery_id LIMIT 1 FOR UPDATE OF q SKIP LOCKED
    `);
    if (!item) return false;
    // Lock the active subscription while SES accepts this message. A completed opt-out
    // or a rotated subscription token prevents delivery of older queued issues.
    const { rows: [subscriber] } = await client.query(`
      SELECT email FROM public.newsletter_subscriber WHERE token=$1 AND unsubscribed_at IS NULL FOR SHARE
    `, [item.subscriber_token]);
    let status = 'skipped';
    if (subscriber) {
      const photos = await loadPhotos(client, item.photo_ids || []);
      const message = emailMessage(config, { ...item, ...subscriber }, photos);
      try {
        await send(message);
        status = 'sent';
      } catch (error) {
        const code = error?.$metadata?.httpStatusCode;
        // Retry explicit SES throttling. Timeouts and transport errors can leave acceptance
        // uncertain, so they require staff review instead of sending a possible duplicate.
        if (code === 429 && item.attempts < 5) status = 'pending';
        else status = code >= 400 && code < 500 ? 'failed' : 'uncertain';
        console.error('Newsletter email attempt failed:', error.name);
      }
    }
    await client.query(`
      UPDATE public.newsletter_delivery SET status=$2, attempts=attempts+1,
        next_attempt_at=now() + power(2, attempts) * interval '1 minute' WHERE delivery_id=$1
    `, [item.delivery_id, status]);
    return true;
  });
}

function startNewsletterMail(env = process.env) {
  const config = mailConfig(env);
  if (!config) return;
  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  const client = new SESv2Client({ region: config.region, maxAttempts: 1 });
  const send = message => client.send(new SendEmailCommand(message), { abortSignal: AbortSignal.timeout(5000) });
  let busy = false;
  async function poll() {
    if (busy) return;
    busy = true;
    try {
      for (let count = 0; count < 8; count += 1) {
        if (!(await deliverNext(send, config))) break;
      }
    } catch (error) {
      logServerError(error, 'Newsletter email queue unavailable:');
    } finally {
      busy = false;
    }
  }
  setInterval(poll, 15000).unref();
  void poll();
}

module.exports = { mailConfig, emailMessage, deliverNext, startNewsletterMail };
