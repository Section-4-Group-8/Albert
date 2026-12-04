const { email, rateLimit } = require('./crm/rules');
const { getPool } = require('./db');
const { httpError, transaction } = require('./site-data');

function newsletterEmail(address) {
  const normalized = email(address);
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(normalized)) {
    throw httpError(400, 'Enter a valid email address for the newsletter.');
  }
  return normalized;
}

async function subscribe(client, address) {
  const normalized = newsletterEmail(address);
  // A unique normalized address is the source of truth, including concurrent opt-ins.
  // Rotate the token on a new opt-in so old issues cannot affect the new subscription.
  const { rows: [subscriber] } = await client.query(`
    INSERT INTO public.newsletter_subscriber AS s (email) VALUES ($1)
    ON CONFLICT (email) DO UPDATE SET token=gen_random_uuid(), subscribed_at=now(), unsubscribed_at=NULL
    WHERE s.unsubscribed_at IS NOT NULL
    RETURNING token
  `, [normalized]);
  if (subscriber) {
    await client.query('INSERT INTO public.newsletter_delivery (subscriber_token) VALUES ($1)', [subscriber.token]);
  }
}

async function subscribeFromHomepage(body, ip) {
  if (body.website) return;
  const normalized = newsletterEmail(body.email);
  const pool = getPool();
  await rateLimit(pool, 'newsletter-ip', ip || 'unknown', 10, 60);
  await rateLimit(pool, 'newsletter-email', normalized, 3, 60);
  await transaction(client => subscribe(client, normalized));
}

async function unsubscribe(token) {
  await getPool().query(`
    UPDATE public.newsletter_subscriber SET unsubscribed_at=now()
    WHERE token=$1 AND unsubscribed_at IS NULL
  `, [token]);
}

module.exports = { subscribe, subscribeFromHomepage, unsubscribe };
