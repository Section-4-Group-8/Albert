const { getPool } = require('./db');
const { randomUUID } = require('node:crypto');
const { httpError, input, recordId, transaction } = require('./site-data');
const { parseContact } = require('./contact-content');
const { pageCatalog, resolveSection } = require('./cms-catalog');
const { can } = require('./staff-permissions');

const token = value => value === '0' ? value : recordId(value);
function contentFrom(body, section) {
  if (section.type === 'gallery') return '';
  if (section.type === 'contact') {
    const lines = name => input(body[name], name, 2600).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const content = JSON.stringify({ email: input(body.email, 'email address', 254), phones: lines('phones'),
      officeAddress: lines('officeAddress'), postalAddress: lines('postalAddress') });
    if (!parseContact(content)) throw httpError(400, 'Enter a valid email, phone numbers, and both addresses.');
    return content;
  }
  return input(body.content, 'section content', 20000, false) || '';
}
function assetIds(value) {
  if (value == null) return [];
  const ids = [value].flat();
  if (ids.length > 20 || ids.some(x => typeof x !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(x))) {
    throw httpError(400, 'Choose up to 20 approved media items.');
  }
  return [...new Set(ids.map(x => x.toLowerCase()))];
}
async function editor(client, id) {
  const { rows: [staff] } = await client.query('SELECT role FROM staff_user WHERE staff_id = $1 AND active', [id]);
  if (!can(staff, 'content.edit')) throw httpError(403, 'An active editor or administrator account is required.');
}
// Use transaction locks for section keys, including sections that have no database row yet.
async function lockSections(client, slug, keys) {
  // Take every section lock in the same order before writing any page data.
  for (const key of [...keys].sort()) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 4))', ['cms:' + slug + ':' + key]);
  }
}

async function sectionRow(client, slug, key, lock = false) {
  if (lock) await lockSections(client, slug, [key]);
  return (await client.query(`SELECT ps.section_id FROM page_section ps JOIN site_page p USING (page_id)
    WHERE p.slug = $1 AND ps.section_key = $2`, [slug, key])).rows[0];
}
async function versions(client, sectionId) {
  return (await client.query(`SELECT v.*, s.email_display AS editor FROM section_version v
    JOIN staff_user s ON s.staff_id = v.editor_id WHERE v.section_id = $1 ORDER BY v.version_number DESC`, [sectionId])).rows;
}
async function attached(client, versionId) {
  if (!versionId) return [];
  return (await client.query(`SELECT p.*, publication_item_is_clear(p.item_id) AS cleared FROM section_asset a
    JOIN publication_item p USING (item_id) WHERE a.version_id = $1 ORDER BY p.item_id`, [versionId])).rows;
}
async function listPages() {
  const client = getPool();
  const [catalog, { rows }] = await Promise.all([pageCatalog(client), client.query(`SELECT p.slug, ps.section_key,
    v.version_id, v.status, v.version_number FROM site_page p JOIN page_section ps USING (page_id)
    JOIN section_version v USING (section_id) ORDER BY v.version_number DESC`)]);
  return catalog.map(p => ({ ...p, sections: p.sections.map(s => ({ ...s,
    latest: rows.find(r => r.slug === p.slug && r.section_key === s.key),
    published: rows.find(r => r.slug === p.slug && r.section_key === s.key && r.status === 'published'),
  })) }));
}
async function readSection(slug, key, versionId = null) {
  const client = getPool();
  const definition = await resolveSection(client, slug, key);
  const row = await sectionRow(client, slug, key);
  const history = row ? await versions(client, row.section_id) : [];
  const selected = versionId ? history.find(v => v.version_id === recordId(versionId)) : history[0];
  if (versionId && !selected) throw httpError(404, 'Content version not found.');
  const assets = await attached(client, selected?.version_id);
  return { ...definition, history, selected, assets, latestId: history[0]?.version_id || '0',
    publishedId: history.find(v => v.status === 'published')?.version_id || '0' };
}
async function readPage(page) {
  const client = getPool();
  const { rows: history } = await client.query(`
    SELECT ps.section_key, v.*, s.email_display AS editor
    FROM site_page p JOIN page_section ps USING (page_id)
    JOIN section_version v USING (section_id)
    JOIN staff_user s ON s.staff_id=v.editor_id
    WHERE p.slug=$1 ORDER BY v.version_number DESC
  `, [page.slug]);
  const models = page.sections.map(section => {
    const versions = history.filter(v => v.section_key === section.key);
    const published = versions.find(version => version.status === 'published');
    const selected = versions[0]?.status === 'draft' ? versions[0] : published;
    return { page, section, history: versions, selected, assets: [], latestId: versions[0]?.version_id || '0',
      publishedId: published?.version_id || '0' };
  });
  const ids = models.filter(model => model.selected).map(model => model.selected.version_id);
  if (ids.length) {
    const { rows: assets } = await client.query(`SELECT a.version_id, p.*,
      publication_item_is_clear(p.item_id) AS cleared
      FROM section_asset a JOIN publication_item p USING (item_id)
      WHERE a.version_id=ANY($1::bigint[]) ORDER BY p.item_id`, [ids]);
    for (const model of models) model.assets = assets.filter(asset => asset.version_id === model.selected?.version_id);
  }
  return models;
}

function pageChanges(page, changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > page.sections.length) {
    throw httpError(400, 'Choose at least one section on this page.');
  }
  const sections = new Map(page.sections.map(section => [section.key, section]));
  return changes.map(change => {
    const section = sections.get(change?.key);
    if (!section) throw httpError(400, 'Choose each section on this page once.');
    sections.delete(change.key);
    return { section, change };
  });
}

async function previewChanges(page, changes) {
  const entries = pageChanges(page, changes);
  const client = getPool();
  const normalized = entries.map(({ section, change }) => ({
    key: section.key, content: contentFrom(change, section), ids: assetIds(change.assets),
  }));
  const ids = [...new Set(normalized.flatMap(item => item.ids))];
  const assets = ids.length ? (await client.query(`SELECT p.*, publication_item_is_clear(p.item_id) AS cleared
    FROM publication_item p WHERE item_id=ANY($1::uuid[]) ORDER BY p.item_id`, [ids])).rows : [];
  return new Map(normalized.map(item => [item.key, { content: item.content,
    assets: assets.filter(asset => asset.cleared && item.ids.includes(asset.item_id)) }]));
}

async function mediaLibrary(selectedIds) {
  return (await getPool().query(`SELECT p.item_id, p.item_type, p.alt_text, p.story_text, p.storage_key,
    publication_item_is_clear(p.item_id) AS cleared, original.photo_name,
    encode(sha256(live.jpeg), 'hex') AS photo_hash, live.item_id IS NOT NULL AS public_photo
    FROM publication_item p
    LEFT JOIN public_visit_photo live ON live.item_id = p.item_id
    LEFT JOIN visit_photo original ON original.item_id = COALESCE((to_jsonb(p)->>'original_photo_id')::uuid, p.item_id)
    WHERE p.item_id = ANY($1::uuid[]) OR (publication_item_is_clear(p.item_id)
      AND (p.item_type <> 'photo' OR p.storage_key NOT LIKE 'visit-photo/%' OR live.item_id IS NOT NULL))
    ORDER BY (p.item_id = ANY($1::uuid[])) DESC, p.item_id LIMIT 200`, [selectedIds])).rows;
}
// Compare the editor's version IDs with current history before changing a draft or published
// version.
function unchanged(history, expectedLatest, expectedPublished = null) {
  if ((history[0]?.version_id || '0') !== token(expectedLatest)
      || (expectedPublished !== null && (history.find(v => v.status === 'published')?.version_id || '0') !== token(expectedPublished))) {
    throw httpError(409, 'This section changed while you were editing. Open the latest version before saving or publishing.');
  }
}
async function audit(client, staffId, action, sectionId, detail) {
  await client.query(`INSERT INTO audit_event (actor_id, action, resource_type, resource_key, change_detail)
    VALUES ($1, $2, 'page_section', $3, $4::jsonb)`, [staffId, action, String(sectionId), detail]);
}
// Save a new numbered version each time. Restoring history copies its text and attachments into a
// new draft.
async function createDraft(client, { page, section }, body, staffId, restoreId, expectedPublished = null) {
  const { slug } = page;
  const { key } = section;
  await client.query('INSERT INTO site_page (slug, title) VALUES ($1, $2) ON CONFLICT (slug) DO NOTHING', [slug, page.title]);
  await client.query(`INSERT INTO page_section (page_id, section_key, display_order)
    SELECT page_id, $2, $3 FROM site_page WHERE slug = $1 ON CONFLICT (page_id, section_key) DO NOTHING`, [slug, key, section.order]);
  const row = await sectionRow(client, slug, key);
  const history = await versions(client, row.section_id);
  unchanged(history, body.latest, expectedPublished);
  const source = restoreId ? history.find(v => v.version_id === recordId(restoreId)) : null;
  if (restoreId && !source) throw httpError(404, 'Content version not found.');
  const content = source ? source.content : contentFrom(body, section);
  const ids = source ? (await attached(client, source.version_id)).map(a => a.item_id) : assetIds(body.assets);
  if (!content.trim() && !ids.length) throw httpError(400, 'Enter section content or choose approved media.');
  if (section.type === 'contact' && ids.length) throw httpError(400, 'Shared contact details do not use media attachments.');
  if (ids.length) {
    const result = await client.query('SELECT item_id, item_type FROM publication_item WHERE item_id = ANY($1::uuid[])', [ids]);
    if (result.rows.length !== ids.length) throw httpError(400, 'A selected media item is no longer available.');
    if (section.type === 'gallery' && result.rows.some(a => a.item_type !== 'photo')) throw httpError(400, 'Choose only photos for the business gallery.');
  }
  const { rows: [version] } = await client.query(`INSERT INTO section_version (section_id, editor_id, version_number, content)
    VALUES ($1, $2, $3, $4) RETURNING version_id`, [row.section_id, staffId, (history[0]?.version_number || 0) + 1, content]);
  if (ids.length) await client.query('INSERT INTO section_asset SELECT $1, unnest($2::uuid[])', [version.version_id, ids]);
  await audit(client, staffId, source ? 'content_restored_to_draft' : 'content_draft_saved', row.section_id,
    { version_id: version.version_id, source_version_id: source?.version_id || null });
  return version.version_id;
}

async function saveDraft(slug, key, body, staffId, restoreId = null) {
  token(body.latest);
  return transaction(async client => {
    await editor(client, staffId);
    const definition = await resolveSection(client, slug, key);
    await lockSections(client, slug, [key]);
    return createDraft(client, definition, body, staffId, restoreId);
  });
}

async function savePage(page, changes, staffId) {
  const entries = pageChanges(page, changes);
  await transaction(async client => {
    await editor(client, staffId);
    await lockSections(client, page.slug, entries.map(({ section }) => section.key));
    for (const { section, change } of entries) {
      await createDraft(client, { page, section }, change, staffId, null, change.published);
    }
  });
  return entries.length;
}

// Check that the current draft and its media can go live before replacing the published version.
async function publishDraft(client, slug, section, versionId, body, staffId) {
  const row = await sectionRow(client, slug, section.key);
  if (!row) throw httpError(404, 'Content section not found.');
  const history = await versions(client, row.section_id);
  unchanged(history, body.latest, body.published);
  const draft = history.find(v => v.version_id === versionId);
  if (!draft || draft.status !== 'draft' || draft.version_id !== history[0].version_id) {
    throw httpError(409, 'Only the latest draft can be published. Restore an older version to a new draft first.');
  }
  if (section.type === 'contact' && !parseContact(draft.content)) throw httpError(400, 'Check the shared contact details before publishing.');
  const assets = await attached(client, versionId);
  if (assets.some(a => !a.cleared)) throw httpError(409, 'A media item is withdrawn or lacks reviewed consent. Remove it from a new draft before publishing.');
  await client.query("UPDATE section_version SET status = 'archived' WHERE section_id = $1 AND status = 'published'", [row.section_id]);
  await client.query("UPDATE section_version SET status = 'published', published_at = now() WHERE version_id = $1", [versionId]);
  await audit(client, staffId, 'content_published', row.section_id, { version_id: versionId, previous_version_id: body.published });
}

async function publish(slug, key, versionId, body, staffId) {
  recordId(versionId); token(body.latest); token(body.published);
  return transaction(async client => {
    await editor(client, staffId);
    const { section } = await resolveSection(client, slug, key);
    await lockSections(client, slug, [key]);
    await publishDraft(client, slug, section, versionId, body, staffId);
  });
}

// Publish the selected sections in one transaction so an invalid section prevents a partial page
// update.
async function publishPage(page, changes, staffId) {
  const entries = pageChanges(page, changes);
  await transaction(async client => {
    await editor(client, staffId);
    await lockSections(client, page.slug, entries.map(({ section }) => section.key));
    for (const { section, change } of entries) {
      await publishDraft(client, page.slug, section, recordId(change.latest), change, staffId);
    }
  });
  return entries.length;
}

async function unpublish(slug, key, body, staffId) {
  token(body.latest); recordId(body.published);
  return transaction(async client => {
    await editor(client, staffId); await resolveSection(client, slug, key);
    const row = await sectionRow(client, slug, key, true);
    if (!row) throw httpError(404, 'Content section not found.');
    unchanged(await versions(client, row.section_id), body.latest, body.published);
    await client.query("UPDATE section_version SET status = 'archived' WHERE section_id = $1 AND status = 'published'", [row.section_id]);
    await audit(client, staffId, 'content_unpublished', row.section_id, { version_id: body.published });
  });
}

async function saveAccountabilityPdf(key, body, pdf, staffId) {
  if (!['annual-reports', 'governance'].includes(key)) throw httpError(404, 'Document section not found.');
  return transaction(async client => {
    const slug = 'accountability';
    await editor(client, staffId);
    const model = await resolveSection(client, slug, key);
    await lockSections(client, slug, [key]);
    const row = await sectionRow(client, slug, key);
    const history = row ? await versions(client, row.section_id) : [];
    unchanged(history, body.latest);
    const latest = history[0];
    const assets = await attached(client, latest?.version_id);
    const replace = body.replace || null;
    if (replace && !assets.some(item => item.item_id === replace && item.item_type === 'document')) {
      throw httpError(409, 'That document is no longer attached to the latest draft.');
    }
    const title = input(body.title, 'document title', 180);
    const item = randomUUID();
    await client.query(`INSERT INTO publication_item (item_id, item_type, storage_key, alt_text,
      identifiable_people_present, consent_review_complete)
      VALUES ($1,'document',$2,$3,false,true)`, [item, 'accountability-pdf/' + item, title]);
    await client.query('INSERT INTO accountability_pdf (item_id, pdf) VALUES ($1,$2)', [item, pdf]);
    const version = await createDraft(client, model, {
      latest: body.latest, content: latest?.content ?? '',
      assets: [...assets.filter(asset => asset.item_id !== replace).map(asset => asset.item_id), item],
    }, staffId);
    return { item, version };
  });
}
module.exports = { saveAccountabilityPdf, listPages, mediaLibrary, previewChanges, publish, publishPage, readPage, readSection, saveDraft, savePage, unpublish };
