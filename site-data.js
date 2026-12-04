const { getPool } = require('./db');
const { httpError, logServerError } = require('./request-errors');

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));

// Keep all statements for a write on one PostgreSQL connection so they commit or roll back
// together.
async function transaction(work) {
  const client = await getPool().connect();
  let discardError;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      // A broken connection must not re-enter the pool; preserve the original
      // failure so a cleanup error cannot replace useful validation/conflict status.
      discardError = rollbackError;
      logServerError(rollbackError, 'Database rollback failed:');
    }
    throw error;
  } finally {
    client.release(discardError);
  }
}

function input(value, label, max, required = true) {
  if (!required && (value == null || value === '')) return null;
  if (typeof value !== 'string' || value.includes('\0') || value.length > max || (required && !value.trim())) {
    throw httpError(400, `Enter a valid ${label}.`);
  }
  return value.trim() || null;
}

function recordId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) {
    throw httpError(404, 'Record not found.');
  }
  return value;
}

async function findOrCreateContact(client, { name, email, phone = null }) {
  const normalized = email.toLowerCase();
  const inserted = await client.query(`
    INSERT INTO contact (name, email_normalized, email_display, phone)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT (email_normalized) DO NOTHING RETURNING contact_id
  `, [name, normalized, email, phone]);
  if (inserted.rowCount) return inserted.rows[0].contact_id;
  const existing = await client.query('SELECT contact_id FROM contact WHERE email_normalized = $1', [normalized]);
  return existing.rows[0].contact_id;
}

function mediaUrl(storageKey) {
  const visitPhoto = typeof storageKey === 'string' && /^visit-photo\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(storageKey);
  if (visitPhoto) return '/media/visit-photos/' + visitPhoto[1];
  const businessPhoto = typeof storageKey === 'string' && /^business-photo\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(storageKey);
  if (businessPhoto) return '/media/business-photos/' + businessPhoto[1];
  const accountabilityPdf = typeof storageKey === 'string' && /^accountability-pdf\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(storageKey);
  if (accountabilityPdf) return '/media/accountability/' + accountabilityPdf[1];
  if (!storageKey || !process.env.SRCA_MEDIA_BASE_URL) return null;
  const parts = storageKey.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || /[\\\x00-\x1f]/.test(part))) return null;
  const base = new URL(process.env.SRCA_MEDIA_BASE_URL);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('SRCA_MEDIA_BASE_URL must be an HTTPS media directory.');
  }
  base.pathname = base.pathname.replace(/\/?$/, '/');
  return new URL(parts.map(encodeURIComponent).join('/'), base).href;
}

function paragraphs(content) {
  return String(content ?? '').trim().split(/\n\s*\n/).filter(Boolean)
    .map(paragraph => `<p>${escapeHtml(paragraph)}</p>`).join('');
}

function photos(assets) {
  return assets.filter(asset => asset.item_type === 'photo').map(asset => {
    const url = mediaUrl(asset.storage_key);
    return url ? `<figure><img src="${escapeHtml(url)}" alt="${escapeHtml(asset.alt_text)}" loading="lazy"></figure>` : '';
  }).join('');
}

async function databasePhotos(html, pageSlug) {
  const photoMarker = /<!--database-photos:([\w-]+)-->/g;
  const slots = [...html.matchAll(photoMarker)].map(match => match[1]);
  if (!slots.length) return html;
  let rows;
  try {
    ({ rows } = await getPool().query(`SELECT placement.section_key, asset.photo_id, asset.alt_text, asset.caption
      FROM public.site_photo_placement placement
      JOIN public.site_photo_asset asset USING (photo_id)
      WHERE placement.page_slug = $1 AND placement.section_key = ANY($2::text[])
        AND asset.publication_consent_confirmed AND asset.consent_confirmed_on IS NOT NULL AND asset.withdrawn_at IS NULL
      ORDER BY placement.section_key, placement.display_order, asset.photo_id`, [pageSlug, [...new Set(slots)]]));
  } catch (error) {
    // Existing databases receive these optional photo tables and grants through the photo import.
    // Keep the rendered page and its editing controls available before that import is applied.
    if (error?.code !== '42P01' && error?.code !== '42501') throw error;
    logServerError(error, 'Site photo placements unavailable:');
    return html.replace(photoMarker, '');
  }
  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row.section_key)) grouped.set(row.section_key, []);
    grouped.get(row.section_key).push(row);
  }
  return html.replace(photoMarker, (_, key) => {
    const assets = grouped.get(key) || [];
    const image = asset => `<img${key === 'hero-photo' ? ' class="hero-photo"' : ''} src="/media/site-photos/${escapeHtml(asset.photo_id)}" alt="${escapeHtml(asset.alt_text)}" loading="${key === 'hero-photo' || key.endsWith('-hero') ? 'eager' : 'lazy'}"${key === 'hero-photo' || key.endsWith('-hero') ? ' fetchpriority="high"' : ''} decoding="async">`;
    if (key === 'hero-photo' || key.endsWith('-hero') || key.endsWith('-photo')) {
      const asset = assets[0];
      return asset ? image(asset) + (key === 'hero-photo' || !asset.caption ? '' : `<figcaption>${escapeHtml(asset.caption)}</figcaption>`) : '';
    }
    const figures = assets.map(asset => `<figure>${image(asset)}${asset.caption ? `<figcaption>${escapeHtml(asset.caption)}</figcaption>` : ''}</figure>`).join('');
    return figures ? `<div class="photo-grid database-photo-grid">${figures}</div>` : '';
  });
}

async function publishedSections(slug) {
  const { rows } = await getPool().query(`
    SELECT p.section_key, p.content, a.item_type, a.storage_key, a.story_text, a.alt_text
    FROM public_section_version p
    LEFT JOIN public_section_asset a USING (version_id)
    WHERE p.slug = $1
    ORDER BY p.section_key, a.item_id
  `, [slug]);
  const sections = new Map();
  for (const row of rows) {
    if (!sections.has(row.section_key)) sections.set(row.section_key, { content: row.content, assets: [] });
    if (row.item_type) sections.get(row.section_key).assets.push(row);
  }
  return sections;
}

function sectionMarkup(section) {
  return paragraphs(section.content)
    + section.assets.filter(asset => asset.item_type === 'story').map(asset => paragraphs(asset.story_text)).join('')
    + photos(section.assets);
}

function documents(section) {
  const links = section.assets.filter(asset => asset.item_type === 'document').map(asset => {
    const url = mediaUrl(asset.storage_key);
    return url ? `<li><a href="${escapeHtml(url)}">${escapeHtml(asset.alt_text || asset.storage_key.split('/').at(-1))}</a></li>` : '';
  }).join('');
  return paragraphs(section.content) + (links ? `<ul>${links}</ul>` : '');
}

// Each CMS marker encloses bundled copy. Replace it only when content exists for that section.
function applySections(html, sections, renderers = {}, decorate) {
  return html.replace(/<!--cms:([\w-]+)-->([\s\S]*?)<!--\/cms-->/g, (_, key, original) => {
    const section = sections.get(key);
    let rendered = original;
    if (section) {
      rendered = Object.hasOwn(renderers, key) ? renderers[key](section) : sectionMarkup(section);
      const paragraph = original.match(/^\s*<p(\s[^>]*)>(?:(?!<\/p>)[\s\S])*<\/p>\s*$/i);
      if (paragraph && !Object.hasOwn(renderers, key)) rendered = rendered.replace(/^<p>/, () => '<p' + paragraph[1] + '>');
    }
    return decorate ? decorate(key, rendered) : rendered;
  });
}

function displayDate(value, monthOnly = false) {
  return new Intl.DateTimeFormat('en', {
    year: 'numeric', month: 'long', ...(monthOnly ? {} : { day: 'numeric' }), timeZone: 'UTC',
  }).format(new Date(value + 'T00:00:00Z'));
}

const impactNumberFormat = new Intl.NumberFormat('en');

function impactStat(label, value, context) {
  return `<div class="impact-stat">
    <dt>${escapeHtml(label)}</dt>
    <dd class="impact-stat-value">${impactNumberFormat.format(BigInt(value))}</dd>
    <dd class="impact-stat-context">${escapeHtml(context)}</dd>
  </div>`;
}

// Read approved service totals and the latest published headcount for each reporting business.
async function fieldResults(pillar = null) {
  const { rows: [result] } = await getPool().query(`
    SELECT s.people_served, s.observed_through::text, e.employees, e.reported_through::text
    FROM public_employment_results e
    LEFT JOIN public_service_results s ON s.pillar_code IS NOT DISTINCT FROM $1::text
  `, [pillar]);
  const items = [];
  if (result.people_served != null) {
    items.push(impactStat('People served', result.people_served,
      `Across recorded service events through ${displayDate(result.observed_through)}.`));
  }
  if ((pillar === null || pillar === 'job_creation') && result.employees != null) {
    items.push(impactStat('Employees', result.employees,
      `From each reporting business’s latest published headcount. Most recent reporting month: ${displayDate(result.reported_through, true)}.`));
  }
  return `<section class="container section-spacing" id="impact" aria-labelledby="recorded-results-title">
    <h2 id="recorded-results-title">Results from approved field reports</h2>
    ${items.length ? `<dl class="impact-stats">${items.join('')}</dl>` : '<p>No approved field results are available yet.</p>'}
  </section>`;
}

// A published visit can associate its initiative with more than one pillar. EXISTS keeps each
// initiative listed once.
async function pillarInitiatives(pillar) {
  const { rows } = await getPool().query(`
    SELECT i.name, i.initiative_kind, b.initiative_id AS business_id,
      COALESCE(profile.content, b.description, p.description) AS description
    FROM initiative i
    LEFT JOIN public_business_profile b USING (initiative_id)
    LEFT JOIN public_crm_project_location p USING (initiative_id)
    LEFT JOIN public_section_version profile
      ON profile.slug = 'business-' || b.initiative_id AND profile.section_key = 'profile'
    WHERE i.crm_archived_at IS NULL AND EXISTS (
      SELECT 1 FROM field_entry f
      JOIN entry_revision_pillar rp ON rp.revision_id = f.public_revision_id
      WHERE f.initiative_id = i.initiative_id AND f.field_archived_at IS NULL AND rp.pillar_code = $1
    )
    ORDER BY i.name, i.initiative_id
  `, [pillar]);
  const items = rows.map(({ name, initiative_kind, business_id, description }) => `<li>
    <p class="pillar-initiative-type">${initiative_kind === 'business' ? 'Business' : 'Project'}</p>
    <h3>${business_id ? `<a href="/businesses/${escapeHtml(business_id)}">${escapeHtml(name)}</a>` : escapeHtml(name)}</h3>
    ${paragraphs(description)}
  </li>`);
  return `<section class="container section-spacing pillar-initiatives" aria-labelledby="pillar-initiatives-title">
    <h2 id="pillar-initiatives-title">Businesses and projects</h2>
    ${items.length ? `<ul role="list">${items.join('')}</ul>` : '<p>No initiatives have been published for this pillar yet.</p>'}
  </section>`;
}

module.exports = {
  applySections, databasePhotos, displayDate, documents, escapeHtml, fieldResults, findOrCreateContact, httpError,
  impactStat, input, mediaUrl, paragraphs, photos, pillarInitiatives, publishedSections, recordId, sectionMarkup, transaction,
};
