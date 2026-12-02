const { getPool } = require('./db');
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
    throw httpError(400, 'Choose up to 20 reviewed media items.');
  }
  return [...new Set(ids.map(x => x.toLowerCase()))];
}
async function editor(client, id) {
  const { rows: [staff] } = await client.query('SELECT role FROM staff_user WHERE staff_id = $1 AND active', [id]);
  if (!can(staff, 'content.edit')) throw httpError(403, 'An active editor or administrator account is required.');
}
async function sectionRow(client, slug, key, lock = false) {
  // Serialize CMS saves/publishes without granting UPDATE on section metadata.
  if (lock) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 4))', ['cms:' + slug + ':' + key]);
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
async function mediaLibrary(selectedIds) {
  return (await getPool().query(`SELECT item_id, item_type, alt_text, story_text,
    publication_item_is_clear(item_id) AS cleared FROM publication_item
    WHERE item_id = ANY($1::uuid[]) OR publication_item_is_clear(item_id)
    ORDER BY (item_id = ANY($1::uuid[])) DESC, item_id LIMIT 200`, [selectedIds])).rows;
}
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
async function saveDraft(slug, key, body, staffId, restoreId = null) {
  token(body.latest);
  return transaction(async client => {
    await editor(client, staffId);
    const { page, section } = await resolveSection(client, slug, key);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 4))', ['cms:' + slug + ':' + key]);
    await client.query('INSERT INTO site_page (slug, title) VALUES ($1, $2) ON CONFLICT (slug) DO NOTHING', [slug, page.title]);
    await client.query(`INSERT INTO page_section (page_id, section_key, display_order)
      SELECT page_id, $2, $3 FROM site_page WHERE slug = $1 ON CONFLICT (page_id, section_key) DO NOTHING`, [slug, key, section.order]);
    const row = await sectionRow(client, slug, key, true);
    const history = await versions(client, row.section_id);
    unchanged(history, body.latest);
    const source = restoreId ? history.find(v => v.version_id === recordId(restoreId)) : null;
    if (restoreId && !source) throw httpError(404, 'Content version not found.');
    const content = source ? source.content : contentFrom(body, section);
    const ids = source ? (await attached(client, source.version_id)).map(a => a.item_id) : assetIds(body.assets);
    if (!content.trim() && !ids.length) throw httpError(400, 'Enter section content or choose reviewed media.');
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
  });
}
async function publish(slug, key, versionId, body, staffId) {
  recordId(versionId); token(body.latest); token(body.published);
  return transaction(async client => {
    await editor(client, staffId);
    const { section } = await resolveSection(client, slug, key);
    const row = await sectionRow(client, slug, key, true);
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
  });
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
module.exports = { listPages, mediaLibrary, publish, readSection, saveDraft, unpublish };
