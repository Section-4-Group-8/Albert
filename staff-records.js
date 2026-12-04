const { getPool } = require('./db');
const { recordAudit } = require('./audit-log');
const { staffAccess, checkCsrf } = require('./project-auth');
const { can, requirePermission } = require('./staff-permissions');
const { currentVisitRevision, isVisitId } = require('./admin-visit-data');
const { escapeHtml: h, httpError, input, recordId, transaction } = require('./site-data');

const root = '/admin/records';
const types = {
  businesses: { table: 'initiative', key: 'initiative_id', archived: 'crm_archived_at', kind: 'business', noun: 'business' },
  projects: { table: 'initiative', key: 'initiative_id', archived: 'crm_archived_at', kind: 'project', noun: 'project' },
  visits: { table: 'field_entry', key: 'entry_id', archived: 'field_archived_at', noun: 'visit',
    scope: "t.entry_type IN ('visit','people_served','business_metrics')" },
  inquiries: { table: 'inquiry', key: 'inquiry_id', archived: 'crm_archived_at', noun: 'inquiry' },
};
const labels = { businesses: 'Businesses', projects: 'Projects', visits: 'Visits', inquiries: 'Inquiries' };

function typeFor(key) {
  if (!Object.hasOwn(types, key)) throw httpError(404, 'Record type not found.');
  return types[key];
}

function idFor(type, id) {
  if (type.table !== 'field_entry') return recordId(id);
  if (!isVisitId(id)) throw httpError(400, 'Choose a valid visit ID.');
  return id.toLowerCase();
}

function scope(type) {
  return type.kind ? `t.initiative_kind = '${type.kind}'` : type.scope || 'true';
}

function records(type) {
  const status = `t.${type.archived} AS archived_at, t.merged_into`;
  if (type.kind) return `SELECT t.initiative_id AS id, t.name AS label, ${status},
    p.description AS summary, NULL::text AS detail
    FROM initiative t LEFT JOIN ${type.kind}_profile p USING (initiative_id)`;
  if (type.table === 'inquiry') return `SELECT t.inquiry_id AS id, concat(c.name, ' · ', c.email_display) AS label,
    ${status}, t.message AS summary, t.submitted_at::date::text AS detail
    FROM inquiry t JOIN contact c USING (contact_id)`;
  return `SELECT t.entry_id AS id, concat(i.name, ' · ', r.observed_on, ' · ', COALESCE(s.name, 'No site')) AS label,
    ${status}, r.note AS summary, u.email_display AS detail
    FROM field_entry t JOIN initiative i USING (initiative_id) JOIN staff_user u ON u.staff_id=t.recorder_id
    ${currentVisitRevision.replaceAll('f.entry_id', 't.entry_id')}
    LEFT JOIN site s USING (site_id)`;
}

// Preserve the kept profile, append missing gallery photos, and point visits and opportunities to
// the kept initiative.
async function mergeInitiatives(client, type, source, target) {
  const profile = type.kind + '_profile';
  const gallery = type.kind + '_photo';
  const progress = type.kind === 'business' ? 'sustainability_progress' : 'progress';
  const columns = `started_on, description, ${progress}, map_place, map_latitude, map_longitude, crm_published`;
  await client.query(`INSERT INTO ${profile} (initiative_id, ${columns}, crm_revision)
    SELECT $2, ${columns}, 1 FROM ${profile} WHERE initiative_id=$1
    ON CONFLICT (initiative_id) DO UPDATE SET crm_revision=${profile}.crm_revision+1`, [source, target]);
  await client.query(`INSERT INTO ${gallery} (initiative_id, position, item_id, upload_id)
    SELECT $2, base.position + row_number() OVER (ORDER BY source.position), source.item_id, source.upload_id
    FROM ${gallery} source CROSS JOIN
      (SELECT COALESCE(max(position), -1) AS position FROM ${gallery} WHERE initiative_id=$2) base
    WHERE source.initiative_id=$1 AND NOT EXISTS (
      SELECT FROM ${gallery} target WHERE target.initiative_id=$2
        AND (target.item_id=source.item_id OR target.upload_id=source.upload_id)
    )`, [source, target]);
  await client.query('UPDATE field_entry SET initiative_id=$2 WHERE initiative_id=$1', [source, target]);
  await client.query('UPDATE opportunity SET initiative_id=$2 WHERE initiative_id=$1', [source, target]);
}

// Copy the source's selections and contact associations. The source inquiry stays in history as a
// merged record.
async function mergeInquiries(client, source, target) {
  for (const [table, key] of [['inquiry_pillar', 'pillar_code'], ['inquiry_support', 'support_code']]) {
    await client.query(`INSERT INTO ${table} (inquiry_id, ${key}) SELECT $2, ${key}
      FROM ${table} WHERE inquiry_id=$1 ON CONFLICT DO NOTHING`, [source, target]);
  }
  await client.query(`INSERT INTO crm_contact (crm_record_id, contact_id, organization_role)
    SELECT target.crm_record_id, c.contact_id, c.organization_role
    FROM inquiry source JOIN crm_contact c USING (crm_record_id)
    CROSS JOIN inquiry target WHERE source.inquiry_id=$1 AND target.inquiry_id=$2
    ON CONFLICT DO NOTHING`, [source, target]);
  await cancelInquiryMail(client, source);
}

async function cancelInquiryMail(client, id) {
  await client.query(`UPDATE crm_email_outbox SET cancelled_at=now() WHERE inquiry_id=$1
    AND receipt_text IS NULL AND sent_at IS NULL AND cancelled_at IS NULL`, [id]);
}

// Lock the source and target in ID order before moving associations or marking records archived.
async function change(client, type, id, action, target, actorId) {
  if (id === target) throw httpError(400, 'Choose a different record to keep.');
  const { rows } = await client.query(`SELECT t.${type.key} AS id, t.${type.archived} AS archived_at, t.merged_into,
    ${type.table === 'field_entry' ? 't.initiative_id, t.entry_type' : 'NULL AS entry_type'}
    FROM ${type.table} t WHERE (t.${type.key}=$1 OR t.${type.key}=$2)
      AND ${scope(type)} ORDER BY t.${type.key} FOR UPDATE`, [id, target]);
  const source = rows.find(row => row.id === id);
  const kept = rows.find(row => row.id === target);
  if (!source) throw httpError(404, 'Record not found.');
  if (source.merged_into) {
    if (action === 'merge' && source.merged_into === target) return;
    throw httpError(409, 'This record has already been merged.');
  }
  if ((action === 'restore' && !source.archived_at) || (action === 'archive' && source.archived_at)) return;
  if (action === 'merge') {
    if (!kept || kept.archived_at) throw httpError(409, 'Choose an active record of the same type to keep.');
    if (type.table === 'field_entry' && (source.initiative_id !== kept.initiative_id || source.entry_type !== kept.entry_type)) {
      throw httpError(400, 'Choose a record of the same kind for the same business or project.');
    }
    if (type.kind) await mergeInitiatives(client, type, id, target);
    if (type.table === 'inquiry') await mergeInquiries(client, id, target);
    await client.query(`UPDATE ${type.table} SET merged_into=$2 WHERE merged_into=$1`, [id, target]);
  }
  await client.query(`UPDATE ${type.table}
    SET ${type.archived}=${action === 'restore' ? 'NULL' : 'COALESCE(' + type.archived + ', now())'}, merged_into=$2
    WHERE ${type.key}=$1`, [id, target]);
  if (type.table === 'inquiry' && action === 'archive') await cancelInquiryMail(client, id);
  await recordAudit(client, actorId, type.noun + '_' + { archive: 'archived', restore: 'restored', merge: 'merged' }[action],
    type.table, id, target ? { kept_record_id: target } : null);
}

async function listManagedRecords(key, query, limit, offset, privateDetails = true) {
  const type = typeFor(key);
  const archived = query.archived === '1';
  const search = input(query.q, 'search', 160, false) || '';
  const select = key === 'inquiries' && !privateDetails
    ? "SELECT t.inquiry_id AS id, 'Inquiry #' || t.inquiry_id AS label, t.crm_archived_at AS archived_at, t.merged_into, NULL AS summary, t.submitted_at::date::text AS detail FROM inquiry t"
    : records(type);
  const fields = key === 'visits' && !privateDetails ? 'id, label, archived_at, merged_into, summary' : '*';
  const { rows } = await getPool().query(`SELECT ${fields} FROM (${select} WHERE ${scope(type)}) records
    WHERE (archived_at IS NOT NULL)=$1 AND strpos(lower(concat_ws(' ', label, id::text${key === 'visits' && !privateDetails ? '' : ', detail'})), lower($2))>0
    ORDER BY label, id LIMIT $3 OFFSET $4`, [archived, search, limit, offset]);
  return rows;
}

async function manageRecords(key, body, actor) {
  if (!can(actor, 'records.manage') || (body.action === 'archive' && !can(actor, 'crm.delete'))) {
    throw httpError(403, 'Your staff role does not allow this action.');
  }
  const actorId = actor.staff_id;
  const type = typeFor(key);
  const { action, ids } = body;
  if (!['archive', 'restore', 'merge'].includes(action) || !Array.isArray(ids) || !ids.length || ids.length > 50) {
    throw httpError(400, 'Choose a valid action and select up to 50 records.');
  }
  const selected = [...new Set(ids.map(id => idFor(type, id)))];
  let target = null;
  if (action === 'merge') {
    target = idFor(type, body.target);
    if (selected.length !== 2 || !selected.includes(target)) throw httpError(400, 'Select two records and choose which one to keep.');
  }
  await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 7))', [type.table]);
    for (const id of selected.filter(id => id !== target).sort()) {
      await change(client, type, id, action, target, actorId);
    }
  });
}

function registerStaffRecords(app, send) {
  const access = [staffAccess, requirePermission('records.read')];
  const link = (key, id) => `${root}/${key}${id ? '/' + encodeURIComponent(id) : ''}`;
  const workspace = (key, archived = false) => '/admin/crm?' + new URLSearchParams({
    manage: '1', ...(archived ? { archived: '1' } : {}),
  }) + '#' + key;
  app.get(root, ...access, (_req, res) => res.redirect(workspace('businesses')));
  app.get(root + '/:type', ...access, (req, res) => {
    typeFor(req.params.type);
    res.redirect(workspace(req.params.type, req.query.archived === '1'));
  });

  app.get(root + '/:type/:id', ...access, async (req, res) => {
    const key = req.params.type;
    const type = typeFor(key);
    const id = idFor(type, req.params.id);
    const privateDetails = can(req.staff, 'inquiries.read');
    if (key === 'inquiries' && !privateDetails) throw httpError(403, 'Inquiry contact history is restricted.');
    const query = `${records(type)} WHERE ${scope(type)}`;
    const { rows: [item] } = await getPool().query(query + ` AND t.${type.key}=$1`, [id]);
    if (!item) throw httpError(404, 'Record not found.');
    const { rows: history } = await getPool().query(query + ' AND t.merged_into=$1 ORDER BY label, id', [id]);
    const details = key === 'visits' ? `<p><a href="/admin/visits/${id}">Open visit details and photos</a></p>`
      : key === 'inquiries' ? `<p><a href="/admin/records/inquiries/${id}/history">Open inquiry contacts, notes and replies</a></p>` : '';
    send(req, res, item.label, `<p><a href="${h(workspace(key, Boolean(item.archived_at)))}">Back to ${labels[key].toLowerCase()}</a></p>
      <p>${item.merged_into ? 'Merged' : item.archived_at ? 'Archived' : 'Active'}${item.detail && privateDetails ? ' · ' + h(item.detail) : ''}</p>
      <p>${h(item.summary)}</p>${details}
      ${item.merged_into ? `<p><a href="${link(key, item.merged_into)}">View the record kept in the merge</a></p>` : ''}
      ${history.length ? `<section class="staff-panel"><h2>Merged records</h2><ul>
        ${history.map(row => `<li><a href="${link(key, row.id)}">${h(row.label)}</a> · ${h(row.id)}</li>`).join('')}</ul></section>` : ''}`);
  });

  app.get(root + '/inquiries/:id/history', ...access, requirePermission('inquiries.read'), async (req, res) => {
    const id = recordId(req.params.id);
    const { rows: [item] } = await getPool().query(`SELECT i.crm_record_id, c.name, c.email_display, c.phone
      FROM inquiry i JOIN contact c USING (contact_id) WHERE i.inquiry_id=$1`, [id]);
    if (!item) throw httpError(404, 'Inquiry not found.');
    const [notes, contacts, responses, applications] = await Promise.all([
      getPool().query('SELECT body FROM crm_note WHERE crm_record_id=$1 ORDER BY created_at, note_id', [item.crm_record_id]),
      getPool().query(`SELECT name, email_display, phone FROM crm_contact JOIN contact USING (contact_id)
        WHERE crm_record_id=$1 ORDER BY name`, [item.crm_record_id]),
      getPool().query('SELECT response_kind, sent_at FROM inquiry_response WHERE inquiry_id=$1 ORDER BY sent_at', [id]),
      getPool().query('SELECT application_id FROM application WHERE source_inquiry_id=$1', [id]),
    ]);
    const list = (title, rows, format) => `<h2>${title}</h2>${rows.length
      ? '<ul>' + rows.map(row => '<li>' + format(row) + '</li>').join('') + '</ul>' : '<p>None recorded.</p>'}`;
    send(req, res, 'Inquiry history', `<p><a href="${link('inquiries', id)}">Back to inquiry</a></p>
      ${list('Contacts', contacts.rows.length ? contacts.rows : [item], row => h([row.name, row.email_display, row.phone].filter(Boolean).join(' · ')))}
      ${list('Notes', notes.rows, row => h(row.body))}
      ${list('Responses', responses.rows, row => h(row.response_kind.replaceAll('_', ' ') + ' · ' + row.sent_at.toISOString()))}
      ${list('University applications', applications.rows, row =>
        `<a href="/admin/university-projects/${h(row.application_id)}">Application ${h(row.application_id)}</a>`)}`);
  });

  app.post(root + '/:type/:id', ...access, requirePermission('records.manage'), checkCsrf, async (req, res) => {
    const key = req.params.type;
    const type = typeFor(key);
    const id = idFor(type, req.params.id);
    const action = req.body.action;
    if (!(key === 'inquiries' ? ['merge'] : ['archive', 'restore', 'merge']).includes(action)) {
      throw httpError(400, 'Choose a valid record action.');
    }
    if (action === 'merge' && req.body.confirm !== '1') throw httpError(400, 'Confirm the merge before continuing.');
    const target = action === 'merge' ? idFor(type, req.body.target) : null;
    await manageRecords(key, { action, ids: target ? [id, target] : [id], target }, req.staff);
    res.redirect(303, workspace(key));
  });
}

module.exports = { registerStaffRecords, listManagedRecords, manageRecords };
