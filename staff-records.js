const { getPool } = require('./db');
const { recordAudit } = require('./audit-log');
const { staffAccess, checkCsrf } = require('./project-auth');
const { requirePermission } = require('./staff-permissions');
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
    p.description AS summary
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
  await client.query(`UPDATE crm_email_outbox SET cancelled_at=now() WHERE inquiry_id=$1
    AND receipt_text IS NULL AND sent_at IS NULL AND cancelled_at IS NULL`, [source]);
}

async function change(type, id, action, target, actorId) {
  if (id === target) throw httpError(400, 'Choose a different record to keep.');
  await transaction(async client => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1::text, 7))`, [type.table]);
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
    await recordAudit(client, actorId, type.noun + '_' + { archive: 'archived', restore: 'restored', merge: 'merged' }[action],
      type.table, id, target ? { kept_record_id: target } : null);
  });
}

function registerStaffRecords(app, send) {
  const access = [staffAccess, requirePermission('records.manage')];
  const link = (key, id) => `${root}/${key}${id ? '/' + encodeURIComponent(id) : ''}`;
  const nav = `<p>${Object.entries(labels).map(([key, label]) => `<a href="${link(key)}">${label}</a>`).join(' · ')}</p>`;
  app.get(root, ...access, (_req, res) => res.redirect(link('businesses')));
  app.get(root + '/:type', ...access, async (req, res) => {
    const key = req.params.type;
    const type = typeFor(key);
    const archived = req.query.archived === '1';
    const search = input(req.query.q, 'search', 160, false) || '';
    const offset = req.query.offset ? Number(req.query.offset) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) throw httpError(400, 'Invalid page.');
    const { rows } = await getPool().query(`SELECT * FROM (${records(type)} WHERE ${scope(type)}) records
      WHERE (archived_at IS NOT NULL)=$1 AND strpos(lower(concat_ws(' ', label, id::text)), lower($2))>0
      ORDER BY label, id LIMIT 51 OFFSET $3`, [archived, search, offset]);
    const pageLink = next => link(key) + '?' + new URLSearchParams({ q: search, archived: archived ? '1' : '0', offset: next });
    send(req, res, 'Manage ' + labels[key].toLowerCase(), `${nav}
      <form class="staff-actions" method="get"><label class="staff-field">Search by name or ID <input name="q" value="${h(search)}" maxlength="160"></label>
      <label class="staff-field">Records <select name="archived"><option value="0">Active</option><option value="1"${archived ? ' selected' : ''}>Archived and merged</option></select></label>
      <button class="button">Search</button></form>
      ${rows.length ? `<ul>${rows.slice(0, 50).map(row => `<li><a href="${link(key, row.id)}">${h(row.label)}</a>
        ${row.detail ? ' · ' + h(row.detail) : ''} · <code>${h(row.id)}</code>${row.merged_into ? ' · Merged' : ''}</li>`).join('')}</ul>` : '<p>No matching records.</p>'}
      <p>${offset ? `<a href="${h(pageLink(Math.max(0, offset - 50)))}">Previous page</a>` : ''}
      ${rows.length > 50 ? `<a href="${h(pageLink(offset + 50))}">Next page</a>` : ''}</p>`);
  });

  app.get(root + '/:type/:id', ...access, async (req, res) => {
    const key = req.params.type;
    const type = typeFor(key);
    const id = idFor(type, req.params.id);
    const query = `${records(type)} WHERE ${scope(type)}`;
    const { rows: [item] } = await getPool().query(query + ` AND t.${type.key}=$1`, [id]);
    if (!item) throw httpError(404, 'Record not found.');
    const { rows: history } = await getPool().query(query + ' AND t.merged_into=$1 ORDER BY label, id', [id]);
    const lookup = input(req.query.target, 'merge search', 160, false) || '';
    const candidates = item.merged_into ? [] : (await getPool().query(`SELECT id, label${type.kind ? '' : ', detail'} FROM
      (${query} AND t.${type.key}<>$1 AND t.${type.archived} IS NULL
        ${key === 'visits' ? 'AND (t.initiative_id,t.entry_type)=(SELECT initiative_id,entry_type FROM field_entry WHERE entry_id=$1)' : ''}) matches
      WHERE strpos(lower(concat_ws(' ', label, id::text)), lower($2))>0 ORDER BY label, id LIMIT 50`, [id, lookup])).rows;
    const post = (action, controls, label) => `<form method="post" class="staff-actions">
      <input type="hidden" name="csrf" value="${h(req.session.csrf)}"><input type="hidden" name="action" value="${action}">
      ${controls}<button class="button" type="submit">${label}</button></form>`;
    const details = key === 'visits' ? `<p><a href="/admin/visits/${id}">Open visit details and photos</a></p>`
      : key === 'inquiries' ? `<p><a href="/admin/records/inquiries/${id}/history">Open inquiry contacts, notes and replies</a></p>` : '';
    const merge = item.merged_into ? `<p>Merged into <a href="${link(key, item.merged_into)}">record ${h(item.merged_into)}</a>.</p>`
      : `<section class="staff-panel staff-stack"><h2>Merge duplicate</h2>
        <p>The record you select keeps its primary details. This record joins its history and leaves the active list. This action cannot be undone here.</p>
        <form method="get" class="staff-actions"><label class="staff-field">Find a record to keep <input name="target" maxlength="160" value="${h(lookup)}"></label>
          <button class="button">Find records</button></form>
        ${candidates.length ? post('merge', `<label class="staff-field record-target">Record to keep <select name="target" required>
          <option value="">Choose a record</option>${candidates.map(row => `<option value="${h(row.id)}">${h(row.label)}${row.detail ? ' · ' + h(row.detail) : ''} · ${h(row.id)}</option>`).join('')}</select></label>
          <label><input name="confirm" type="checkbox" value="1" required> Confirm merge</label>`, 'Merge duplicate') : '<p>No matching active records.</p>'}
      </section>`;
    send(req, res, item.label, `<p><a href="${link(key)}">Back to ${labels[key].toLowerCase()}</a> · ID <code>${h(id)}</code></p>
      ${req.query.saved === '1' ? '<p class="staff-notice" role="status">Changes saved.</p>' : ''}
      <p>${item.merged_into ? 'Merged' : item.archived_at ? 'Archived' : 'Active'}${item.detail ? ' · ' + h(item.detail) : ''}</p>
      <p>${h(item.summary)}</p>${details}
      ${key !== 'inquiries' && !item.merged_into ? post(item.archived_at ? 'restore' : 'archive', '', item.archived_at ? 'Restore record' : 'Archive record') : ''}
      ${merge}
      ${history.length ? `<section class="staff-panel"><h2>Merged records</h2><ul>
        ${history.map(row => `<li><a href="${link(key, row.id)}">${h(row.label)}</a> · ${h(row.id)}</li>`).join('')}</ul></section>` : ''}`);
  });

  app.get(root + '/inquiries/:id/history', ...access, async (req, res) => {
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

  app.post(root + '/:type/:id', ...access, checkCsrf, async (req, res) => {
    const key = req.params.type;
    const type = typeFor(key);
    const id = idFor(type, req.params.id);
    const action = req.body.action;
    if (!(key === 'inquiries' ? ['merge'] : ['archive', 'restore', 'merge']).includes(action)) {
      throw httpError(400, 'Choose a valid record action.');
    }
    if (action === 'merge' && req.body.confirm !== '1') throw httpError(400, 'Confirm the merge before continuing.');
    const target = action === 'merge' ? idFor(type, req.body.target) : null;
    await change(type, id, action, target, req.staffId);
    res.redirect(303, link(key, target || id) + '?saved=1');
  });
}

module.exports = { registerStaffRecords };
