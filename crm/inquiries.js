const rules = require('./rules');
const { findOrCreateContact } = require('../site-data');
const { recordAudit } = require('../audit-log');
const { subscribe } = require('../newsletter-subscriptions');

async function selectOwner(client, owner) {
  if (owner == null || owner === '') return null;
  const { rows } = await client.query(
    "SELECT staff_id, email_normalized AS email FROM public.staff_user WHERE staff_id=$1 AND role IN ('admin','editor') AND active",
    [rules.id(owner)]
  );
  if (!rows.length) rules.fail(400, 'Choose an active staff member.');
  return rows[0];
}

async function saveSelections(client, inquiryId, data) {
  await client.query('DELETE FROM public.inquiry_pillar WHERE inquiry_id=$1', [inquiryId]);
  await client.query('DELETE FROM public.inquiry_support WHERE inquiry_id=$1', [inquiryId]);
  await client.query('INSERT INTO public.inquiry_pillar SELECT $1, unnest($2::text[])', [inquiryId, data.pillars]);
  await client.query('INSERT INTO public.inquiry_support SELECT $1, unnest($2::text[])', [inquiryId, data.supports]);
}

// Queue an assignment notice alongside the CRM write for delivery by the mail worker.
async function queueOwner(client, inquiryId, owner) {
  if (!owner) return;
  await client.query(
    "INSERT INTO public.crm_email_outbox (inquiry_id,kind,recipient,owner_id) VALUES ($1,'owner_notification',$2,$3)",
    [inquiryId, owner.email, owner.staff_id]
  );
}

async function create(pool, data, ownerId, actor) {
  return rules.transaction(pool, async client => {
    const contactId = await findOrCreateContact(client, data);
    await lockContactRecord(client, contactId);
    await checkGivingRange(client, data.giving);
    const previous = await latestRecord(client, contactId);
    let recordId = previous?.crm_record_id;
    const chosenOwner = await selectOwner(client, ownerId);
    if (!recordId) {
      const result = await client.query(
        "INSERT INTO public.crm_record (organization_name,status,owner_id) VALUES ($1,'new',$2) RETURNING crm_record_id",
        [data.organization, chosenOwner?.staff_id || null]
      );
      recordId = result.rows[0].crm_record_id;
    } else if (chosenOwner) {
      await client.query('UPDATE public.crm_record SET owner_id=$2 WHERE crm_record_id=$1', [recordId, chosenOwner.staff_id]);
    }
    await client.query(
      'INSERT INTO public.crm_contact VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [recordId, contactId, data.organizationRole]
    );
    const { rows } = await client.query(
      `INSERT INTO public.inquiry (contact_id,crm_record_id,inquiry_type,country_code,subdivision_code,giving_range_code,
         university_name,program_name,message,newsletter_opt_in,contact_consent_at,source_path)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),$11) RETURNING inquiry_id`,
      [contactId, recordId, data.type, data.country, data.region, data.giving, data.university, data.program,
        data.message, data.newsletter, '/admin/crm']
    );
    const inquiryId = rows[0].inquiry_id;
    if (data.newsletter) await subscribe(client, data.email);
    await saveSelections(client, inquiryId, data);
    const defaultOwner = chosenOwner || await selectExistingOwner(client, recordId);
    await queueOwner(client, inquiryId, defaultOwner);
    await recordAudit(client, actor.staff_id, 'crm_inquiry_created', 'inquiry', inquiryId,
      { inquiry_type: data.type, status: 'new', assigned: Boolean(defaultOwner) });
    return inquiryId;
  });
}

// Serialize CRM record selection for the same contact when inquiries arrive concurrently.
async function lockContactRecord(client, contactId) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 2))', [String(contactId)]);
}

async function latestRecord(client, contactId) {
  const { rows } = await client.query(`SELECT crm_record_id FROM inquiry
    WHERE contact_id=$1 AND crm_archived_at IS NULL
    ORDER BY submitted_at DESC, inquiry_id DESC LIMIT 1`, [contactId]);
  return rows[0];
}

async function checkGivingRange(client, value, previous = null) {
  if (!value || value === previous) return;
  const { rowCount } = await client.query(
    'SELECT 1 FROM public.giving_range WHERE range_code=$1 AND active', [value]
  );
  if (!rowCount) rules.fail(400, 'Choose a current giving range.');
}

async function selectExistingOwner(client, recordId) {
  const { rows } = await client.query(
    `SELECT u.staff_id,u.email_normalized AS email FROM public.crm_record r JOIN public.staff_user u ON u.staff_id=r.owner_id
     WHERE r.crm_record_id=$1 AND u.active AND u.role IN ('admin','editor')`, [recordId]
  );
  return rows[0];
}

function filters(query) {
  const values = [];
  const where = ['i.crm_archived_at IS NULL'];
  function add(condition, value) {
    values.push(value);
    where.push(condition.replace('?', '$' + values.length));
  }
  if (query.type) add('i.inquiry_type = ?', rules.choice(query.type, rules.types, 'inquiry type'));
  if (query.status === 'overdue') where.push('due.needs_response');
  else if (query.status) add('r.status = ?', rules.choice(query.status, rules.statuses, 'status'));
  if (query.owner === 'unassigned') where.push('r.owner_id IS NULL');
  else if (query.owner) add('r.owner_id = ?', rules.id(query.owner));
  if (query.pillar) add(
    'EXISTS (SELECT 1 FROM public.inquiry_pillar p WHERE p.inquiry_id=i.inquiry_id AND p.pillar_code=?)',
    rules.choice(query.pillar, rules.pillars, 'pillar')
  );
  if (query.location) add(
    "strpos(lower(concat_ws(' ', i.country_code, i.subdivision_code)), lower(?)) > 0",
    rules.text(query.location, 'Location', 80, true)
  );
  if (query.from) add("(i.submitted_at AT TIME ZONE 'Pacific/Guadalcanal')::date >= ?", rules.date(query.from));
  if (query.to) add("(i.submitted_at AT TIME ZONE 'Pacific/Guadalcanal')::date <= ?", rules.date(query.to));
  if (query.overdue === 'yes') where.push('due.needs_response');
  return { where, values };
}

const from = `FROM public.inquiry i JOIN public.contact c USING(contact_id)
  JOIN public.crm_record r USING(crm_record_id)
  LEFT JOIN public.staff_user owner ON owner.staff_id=r.owner_id
  LEFT JOIN public.opportunity project ON project.opportunity_id=i.opportunity_id
  CROSS JOIN LATERAL (
    SELECT max(d.day)::text AS due_on,
      r.status <> 'closed' AND (now() AT TIME ZONE 'Pacific/Guadalcanal')::date > max(d.day)
      AND extract(isodow FROM (now() AT TIME ZONE 'Pacific/Guadalcanal')::date) < 6
      AND NOT replies.replied AS needs_response, replies.replied
    FROM (
      SELECT (i.submitted_at AT TIME ZONE 'Pacific/Guadalcanal')::date + day_offset AS day
      FROM generate_series(1,7) AS day_offset
      WHERE extract(isodow FROM (i.submitted_at AT TIME ZONE 'Pacific/Guadalcanal')::date + day_offset) < 6
    ) d CROSS JOIN LATERAL (
      SELECT EXISTS (SELECT FROM public.inquiry_response response
        WHERE response.response_kind='staff_reply' AND (response.inquiry_id=i.inquiry_id OR EXISTS (
          SELECT FROM public.inquiry duplicate WHERE duplicate.inquiry_id=response.inquiry_id AND duplicate.merged_into=i.inquiry_id
        ))) AS replied
    ) replies
    GROUP BY replies.replied
  ) due`;
const commonFields = `i.inquiry_id, i.inquiry_type, i.message, i.submitted_at, r.status,
  ARRAY(SELECT pillar_code FROM public.inquiry_pillar p WHERE p.inquiry_id=i.inquiry_id ORDER BY pillar_code) AS pillars`;
const staffFields = `r.crm_record_id, r.organization_name, r.owner_id, owner.email_display AS owner_email,
  c.contact_id, c.name, c.email_display AS email, c.phone, i.country_code, i.subdivision_code, i.giving_range_code AS giving_range,
  i.university_name, i.program_name, project.title AS opportunity_title,
  i.source_path='/university-projects/apply' AS university_project, i.newsletter_opt_in, due.due_on, due.needs_response, due.replied,
  ARRAY(SELECT support_code FROM public.inquiry_support s WHERE s.inquiry_id=i.inquiry_id ORDER BY support_code) AS supports`;

async function list(pool, query, limit, offset) {
  const { where, values } = filters(query);
  let paging = '';
  if (limit) {
    values.push(limit, offset);
    paging = `LIMIT $${values.length - 1} OFFSET $${values.length}`;
  }
  const { rows } = await pool.query(
    `SELECT ${commonFields}, ${staffFields} ${from} WHERE ${where.join(' AND ')}
     ORDER BY i.submitted_at DESC, i.inquiry_id DESC ${paging}`, values
  );
  return rows;
}

async function detail(pool, inquiryId) {
  const { rows } = await pool.query(
    `SELECT ${commonFields}, ${staffFields} ${from} WHERE i.inquiry_id=$1 AND i.crm_archived_at IS NULL`, [inquiryId]
  );
  if (!rows.length) rules.fail(404, 'Inquiry not found.');
  const inquiry = rows[0];
  const [notes, contacts, receipt] = await Promise.all([
    pool.query(
      `SELECT n.note_id,n.body,n.created_at,u.email_display AS author FROM public.crm_note n
       JOIN public.staff_user u ON u.staff_id=n.author_id WHERE crm_record_id=$1
       ORDER BY n.created_at DESC,n.note_id DESC`, [inquiry.crm_record_id]
    ),
    pool.query(
      `SELECT c.contact_id,c.name,c.email_display AS email,c.phone,cc.organization_role,
         EXISTS(SELECT FROM public.inquiry i WHERE i.crm_record_id=cc.crm_record_id AND i.contact_id=cc.contact_id) AS primary_contact
       FROM public.crm_contact cc JOIN public.contact c USING(contact_id)
       WHERE cc.crm_record_id=$1 ORDER BY c.name,c.contact_id`, [inquiry.crm_record_id]
    ),
    inquiry.university_project ? pool.query(
      `SELECT recipient, receipt_text, sent_at, attempt_count FROM public.crm_email_outbox
       WHERE inquiry_id=$1 AND kind='acknowledgment' AND receipt_text IS NOT NULL ORDER BY email_id LIMIT 1`, [inquiryId]
    ) : { rows: [] },
  ]);
  return { ...inquiry, notes: notes.rows, contacts: contacts.rows, receipt: receipt.rows[0] ?? null };
}

async function lockInquiry(client, inquiryId) {
  const { rows } = await client.query(
    `SELECT i.crm_record_id, i.contact_id, r.owner_id, r.status, i.giving_range_code, c.email_display AS email
     FROM public.inquiry i JOIN public.crm_record r USING(crm_record_id) JOIN public.contact c USING(contact_id)
     WHERE i.inquiry_id=$1 AND i.crm_archived_at IS NULL FOR UPDATE OF i,r`, [inquiryId]
  );
  if (!rows.length) rules.fail(404, 'Inquiry not found.');
  return rows[0];
}

async function update(pool, inquiryId, body, actor) {
  return rules.transaction(pool, async client => {
    const original = await lockInquiry(client, inquiryId);
    const ownerId = body.ownerId ? rules.id(body.ownerId) : null;
    const ownerChanged = ownerId !== original.owner_id;
    const owner = ownerChanged ? await selectOwner(client, ownerId) : null;
    const status = rules.choice(body.status, rules.statuses, 'status');
    const data = rules.inquiry({ ...body, email: original.email, consent: true });
    await checkGivingRange(client, data.giving, original.giving_range_code);
    await client.query(
      'UPDATE public.crm_record SET status=$2, owner_id=$3, organization_name=$4 WHERE crm_record_id=$1',
      [original.crm_record_id, status, ownerId, data.organization]
    );
    await client.query(
      `UPDATE public.inquiry SET inquiry_type=$2,country_code=$3,subdivision_code=$4,giving_range_code=$5,university_name=$6,
         program_name=$7,message=$8 WHERE inquiry_id=$1`,
      [inquiryId, data.type, data.country, data.region, data.giving, data.university, data.program, data.message]
    );
    await client.query('UPDATE public.contact SET name=$2,phone=$3 WHERE contact_id=$1',
      [original.contact_id, data.name, data.phone]);
    await client.query('UPDATE public.crm_contact SET organization_role=$3 WHERE crm_record_id=$1 AND contact_id=$2',
      [original.crm_record_id, original.contact_id, data.organizationRole]);
    await saveSelections(client, inquiryId, data);
    if (ownerChanged) {
      await client.query(
        `UPDATE public.crm_email_outbox SET cancelled_at=now() WHERE kind='owner_notification'
         AND sent_at IS NULL AND cancelled_at IS NULL AND inquiry_id IN
          (SELECT inquiry_id FROM public.inquiry WHERE crm_record_id=$1)`, [original.crm_record_id]
      );
      await queueOwner(client, inquiryId, owner);
    }
    if (body.responded === true) {
      await client.query(
        `INSERT INTO public.inquiry_response (inquiry_id,sender_id,response_kind,sent_at)
         SELECT $1,$2,'staff_reply',now()
         WHERE NOT EXISTS (SELECT FROM public.inquiry_response WHERE inquiry_id=$1 AND response_kind='staff_reply')`,
        [inquiryId, actor.staff_id]
      );
    }
    await recordAudit(client, actor.staff_id, 'crm_inquiry_updated', 'inquiry', inquiryId, {
      status: { before: original.status, after: status },
      owner_id: { before: original.owner_id, after: ownerId },
      response_recorded: body.responded === true,
    });
  });
}

async function archive(pool, inquiryId, actor) {
  return rules.transaction(pool, async client => {
    await lockInquiry(client, inquiryId);
    await client.query('UPDATE public.inquiry SET crm_archived_at=now() WHERE inquiry_id=$1', [inquiryId]);
    await client.query(
      'UPDATE public.crm_email_outbox SET cancelled_at=now() WHERE inquiry_id=$1 AND receipt_text IS NULL AND sent_at IS NULL AND cancelled_at IS NULL',
      [inquiryId]
    );
    await recordAudit(client, actor.staff_id, 'crm_inquiry_archived', 'inquiry', inquiryId);
  });
}

async function changeNote(pool, inquiryId, noteId, method, body, actor) {
  return rules.transaction(pool, async client => {
    const record = await lockInquiry(client, inquiryId);
    const message = method === 'DELETE' ? null : rules.text(body.body, 'Note', 3000, true);
    if (method === 'POST') {
      await client.query('INSERT INTO public.crm_note (crm_record_id,author_id,body) VALUES ($1,$2,$3)',
        [record.crm_record_id, actor.staff_id, message]);
      await recordAudit(client, actor.staff_id, 'crm_note_added', 'inquiry', inquiryId);
      return;
    }
    const mutation = method === 'DELETE'
      ? ['DELETE FROM public.crm_note WHERE note_id=$1 AND crm_record_id=$2', [noteId, record.crm_record_id]]
      : ['UPDATE public.crm_note SET body=$3 WHERE note_id=$1 AND crm_record_id=$2', [noteId, record.crm_record_id, message]];
    if (!(await client.query(...mutation)).rowCount) rules.fail(404, 'Note not found.');
    await recordAudit(client, actor.staff_id, method === 'DELETE' ? 'crm_note_deleted' : 'crm_note_updated',
      'crm_note', noteId, { inquiry_id: inquiryId });
  });
}

async function changeContact(pool, inquiryId, contactId, method, body, actor) {
  return rules.transaction(pool, async client => {
    const record = await lockInquiry(client, inquiryId);
    if (method === 'POST') {
      const newId = await findOrCreateContact(client, {
        email: rules.email(body.email), name: rules.text(body.name, 'Name', 120, true),
        phone: rules.text(body.phone, 'Phone', 40),
      });
      const added = await client.query('INSERT INTO public.crm_contact VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING contact_id',
        [record.crm_record_id, newId, rules.text(body.organizationRole, 'Organization role', 100)]);
      if (added.rowCount) await recordAudit(client, actor.staff_id, 'crm_contact_added', 'crm_contact', newId,
        { inquiry_id: inquiryId });
      return;
    }
    const { rowCount } = await client.query(
      `SELECT FROM public.crm_contact cc WHERE crm_record_id=$1 AND contact_id=$2
       AND NOT EXISTS (SELECT FROM public.inquiry i WHERE i.crm_record_id=cc.crm_record_id AND i.contact_id=cc.contact_id)`,
      [record.crm_record_id, contactId]
    );
    if (!rowCount) rules.fail(409, 'Only additional contacts can be changed here.');
    if (method === 'DELETE') {
      await client.query('DELETE FROM public.crm_contact WHERE crm_record_id=$1 AND contact_id=$2',
        [record.crm_record_id, contactId]);
      await recordAudit(client, actor.staff_id, 'crm_contact_removed', 'crm_contact', contactId,
        { inquiry_id: inquiryId });
      return;
    }
    await client.query('UPDATE public.crm_contact SET organization_role=$3 WHERE crm_record_id=$1 AND contact_id=$2',
      [record.crm_record_id, contactId, rules.text(body.organizationRole, 'Organization role', 100)]);
    await client.query('UPDATE public.contact SET name=$2,phone=$3 WHERE contact_id=$1',
      [contactId, rules.text(body.name, 'Name', 120, true), rules.text(body.phone, 'Phone', 40)]);
    await recordAudit(client, actor.staff_id, 'crm_contact_updated', 'crm_contact', contactId,
      { inquiry_id: inquiryId });
  });
}

function csv(rows) {
  const columns = {
    inquiry_id: 'Inquiry ID', submitted_at: 'Received', inquiry_type: 'Type', name: 'Contact',
    email: 'Email', phone: 'Phone', organization_name: 'Organization', status: 'Status',
    opportunity_title: 'University project', country_code: 'Country', subdivision_code: 'State or province', owner_email: 'Owner',
    pillars: 'Pillars', due_on: 'Response due', needs_response: 'Overdue',
  };
  function cell(value) {
    const result = value instanceof Date ? value.toISOString() : Array.isArray(value) ? value.join(', ') : String(value ?? '');
    const prefix = typeof value !== 'number' && (/^\s*[=+\-@]/.test(result) || /^[\t\r\n]/.test(result)) ? "'" : '';
    return '"' + prefix + result.replaceAll('"', '""') + '"';
  }
  return [Object.values(columns).map(cell).join(','), ...rows.map(row =>
    Object.keys(columns).map(name => cell(row[name])).join(','))].join('\r\n') + '\r\n';
}

module.exports = { list, detail, create, update, archive, changeContact, changeNote, csv, latestRecord, lockContactRecord, queueOwner, selectExistingOwner };

