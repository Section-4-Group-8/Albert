const { createHash } = require('node:crypto');
const { httpError, logServerError } = require('../request-errors');

const types = ['donor', 'funder', 'university', 'business', 'volunteer_mentor', 'other'];
const pillars = ['education', 'basic_human_needs', 'job_creation'];
const supports = ['funding', 'student_projects', 'mentoring', 'expertise', 'in_kind'];
const statuses = ['new', 'contacted', 'in_conversation', 'partner_donor', 'closed'];
const reviewStatuses = ['pending', 'approved', 'rejected'];

function fail(status, message) {
  throw httpError(status, message);
}

function text(value, label, max, required = false) {
  const result = typeof value === 'string' ? value.trim() : '';
  if ((required && !result) || result.length > max || result.includes('\0')) {
    fail(400, `Enter a valid ${label.toLowerCase()} (up to ${max} characters).`);
  }
  return result || null;
}

function email(value) {
  const result = text(value, 'Email address', 254, true).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) fail(400, 'Enter a valid email address.');
  return result;
}

function choice(value, choices, label) {
  if (!choices.includes(value)) fail(400, `Choose a valid ${label}.`);
  return value;
}

function selections(values, choices, label) {
  if (!Array.isArray(values) || !values.length || values.length > choices.length) {
    fail(400, `Choose at least one ${label}.`);
  }
  return [...new Set(values.map(value => choice(value, choices, label)))];
}

function id(value) {
  const result = String(value ?? '');
  if (!/^-?[1-9]\d{0,18}$/.test(result) ||
      BigInt(result) < -9223372036854775808n || BigInt(result) > 9223372036854775807n) {
    fail(400, 'Invalid record ID.');
  }
  return result;
}

function uuid(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) {
    fail(400, 'Invalid record ID.');
  }
  return value;
}

function date(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d\d-\d\d$/.test(value)) {
    fail(400, 'Enter a valid date.');
  }
  const time = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    fail(400, 'Enter a valid date.');
  }
  return value;
}

function coordinate(value, label, limit) {
  const number = Number(value);
  if ((typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) ||
      !Number.isFinite(number) || Math.abs(number) > limit) {
    fail(400, `Enter a valid ${label}.`);
  }
  return number;
}

function inquiry(body) {
  const type = choice(body.type, types, 'inquiry type');
  const country = text(body.country, 'Country code', 2, true).toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) fail(400, 'Choose a country.');
  const organization = text(body.organization, 'Organization', 160);
  const organizationRole = text(body.organizationRole, 'Organization role', 100);
  if (body.consent !== true) fail(400, 'Confirm that SRCA can contact you about this inquiry.');
  return {
    type, country, organization, organizationRole,
    name: text(body.name, 'Name', 120, true),
    email: email(body.email),
    phone: text(body.phone, 'Phone', 40),
    region: text(body.region, 'State or province', 80),
    message: text(body.message, 'Message', 4000, true),
    university: type === 'university' ? text(body.university, 'University', 160) : null,
    program: type === 'university' ? text(body.program, 'Program', 160) : null,
    giving: ['donor', 'funder'].includes(type) ? text(body.giving, 'Giving range', 80) : null,
    pillars: selections(body.pillars, pillars, 'pillar'),
    supports: selections(body.supports, supports, 'support type'),
    newsletter: body.newsletter === true,
  };
}

async function transaction(pool, operation) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// Use a PostgreSQL counter so all app instances share the same rate limit for the current window.
async function rateLimit(pool, namespace, value, cap, minutes) {
  const hash = createHash('sha256').update(namespace + '\0' + value).digest('hex');
  const { rows } = await pool.query(
    `INSERT INTO public.crm_request_limit AS bucket (key, expires_at, request_count)
     VALUES ($1, now() + $2 * interval '1 minute', 1)
     ON CONFLICT (key) DO UPDATE SET
       expires_at = CASE WHEN bucket.expires_at <= now() THEN EXCLUDED.expires_at ELSE bucket.expires_at END,
       request_count = CASE WHEN bucket.expires_at <= now() THEN 1 ELSE least(bucket.request_count + 1, $3 + 1) END
     RETURNING request_count, greatest(1, ceil(extract(epoch FROM expires_at - now()))) AS retry_after`,
    [hash, minutes, cap]
  );
  if (rows[0].request_count > cap) {
    throw Object.assign(httpError(429, 'Too many attempts. Please try again a little later.'), {
      retryAfter: rows[0].retry_after,
    });
  }
}

function startRateLimitCleanup(getPool) {
  const timer = setInterval(() => {
    Promise.resolve().then(() => getPool().query('DELETE FROM public.crm_request_limit WHERE expires_at < now()'))
      .catch(error => logServerError(error, 'Intake rate limit cleanup failed:'));
  }, 3600000);
  timer.unref();
  return timer;
}

function webp(value) {
  if (typeof value !== 'string' || value.length > 2796204 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    fail(400, 'Choose a supported photo smaller than 2 MB after resizing.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length < 20 || bytes.length > 2097152 ||
      bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP' ||
      bytes.readUInt32LE(4) !== bytes.length - 8) fail(400, 'Choose a valid WebP photo.');
  const allowed = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH']);
  let imageChunks = 0;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) fail(400, 'Choose a valid WebP photo.');
    const type = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    if (!allowed.has(type) || offset + 8 + size + (size % 2) > bytes.length) {
      fail(400, 'Re-select the photo so its private metadata can be removed.');
    }
    if (type === 'VP8 ' || type === 'VP8L') imageChunks += 1;
    offset += 8 + size + (size % 2);
  }
  if (imageChunks !== 1) fail(400, 'Choose a single still photo.');
  return bytes;
}

module.exports = { types, pillars, supports, statuses, reviewStatuses, fail, text, email, choice,
  selections, id, uuid, date, coordinate, inquiry, transaction, rateLimit, startRateLimitCleanup, webp };

