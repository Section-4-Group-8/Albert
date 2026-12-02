const rules = require('./rules');

async function linkContact(client, data) {
  const { rows } = await client.query(
    `INSERT INTO srca.contact (email, name, phone) VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING contact_id`,
    [data.email, data.name, data.phone]
  );
  return rows[0].contact_id;
}

async function selectOwner(client, owner) {
  if (owner == null || owner === '') return null;
  const { rows } = await client.query(
    "SELECT staff_id, email FROM srca.staff_user WHERE staff_id=$1 AND role IN ('admin','editor') AND active",
    [rules.id(owner)]
  );
  if (!rows.length) rules.fail(400, 'Choose an active staff member.');
  return rows[0];
}

async function saveSelections(client, inquiryId, data) {
  await client.query('DELETE FROM srca.inquiry_pillar WHERE inquiry_id=$1', [inquiryId]);
  await client.query('DELETE FROM srca.inquiry_support WHERE inquiry_id=$1', [inquiryId]);
  await client.query('INSERT INTO srca.inquiry_pillar SELECT $1, unnest($2::text[])', [inquiryId, data.pillars]);
  await client.query('INSERT INTO srca.inquiry_support SELECT $1, unnest($2::text[])', [inquiryId, data.supports]);
}

async function queueOwner(client, inquiryId, owner) {
  if (!owner) return;
  await client.query(
    "INSERT INTO srca.crm_email_outbox (inquiry_id,kind,recipient,owner_id) VALUES ($1,'owner_notification',$2,$3)",
    [inquiryId, owner.email, owner.staff_id]
  );
}

async function create(pool, data, { source = '/get-involved', ownerId } = {}) {
  return rules.transaction(pool, async client => {
    const contactId = await linkContact(client, data);
    const previous = await client.query(
      `SELECT i.crm_record_id, r.owner_id
       FROM srca.inquiry i JOIN srca.crm_record r USING(crm_record_id)
       WHERE i.contact_id=$1 AND i.crm_archived_at IS NULL
       ORDER BY i.submitted_at DESC, i.inquiry_id DESC LIMIT 1`, [contactId]
    );
    let recordId = previous.rows[0]?.crm_record_id;
    const chosenOwner = await selectOwner(client, ownerId);
    if (!recordId) {
      const result = await client.query(
        "INSERT INTO srca.crm_record (organization_name,status,owner_id) VALUES ($1,'new',$2) RETURNING crm_record_id",
        [data.organization, chosenOwner?.staff_id || null]
      );
      recordId = result.rows[0].crm_record_id;
    } else if (chosenOwner) {
      await client.query('UPDATE srca.crm_record SET owner_id=$2 WHERE crm_record_id=$1', [recordId, chosenOwner.staff_id]);
    }
    await client.query(
      'INSERT INTO srca.crm_contact VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [recordId, contactId, data.organizationRole]
    );
    const { rows } = await client.query(
      `INSERT INTO srca.inquiry (contact_id,crm_record_id,inquiry_type,country_code,subdivision_code,giving_range,
         university_name,program_name,message,newsletter_opt_in,contact_consent_at,source_path)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),$11) RETURNING inquiry_id`,
      [contactId, recordId, data.type, data.country, data.region, data.giving, data.university, data.program,
        data.message, data.newsletter, source]
    );
    const inquiryId = rows[0].inquiry_id;
    await saveSelections(client, inquiryId, data);
    if (source === '/get-involved') {
      await client.query(
        "INSERT INTO srca.crm_email_outbox (inquiry_id,kind,recipient) VALUES ($1,'acknowledgment',$2)",
        [inquiryId, data.email]
      );
    }
    const defaultOwner = chosenOwner || await selectExistingOwner(client, recordId);
    await queueOwner(client, inquiryId, defaultOwner);
    return inquiryId;
  });
}

async function selectExistingOwner(client, recordId) {
  const { rows } = await client.query(
    `SELECT u.staff_id,u.email FROM srca.crm_record r JOIN srca.staff_user u ON u.staff_id=r.owner_id
     WHERE r.crm_record_id=$1 AND u.active AND u.role IN ('admin','editor')`, [recordId]
  );
  return rows[0];
}

function filters(query, actor) {
  const values = [];
  const where = ['i.crm_archived_at IS NULL'];
  function add(condition, value) {
    values.push(value);
    where.push(condition.replace('?', '$' + values.length));
  }
  if (actor.role === 'viewer') {
    add('c.email = ?', actor.email);
  } else {
    if (query.type) add('i.inquiry_type = ?', rules.choice(query.type, rules.types, 'inquiry type'));
    if (query.status) add('r.status = ?', rules.choice(query.status, rules.statuses, 'status'));
    if (query.owner === 'unassigned') where.push('r.owner_id IS NULL');
    else if (query.owner) add('r.owner_id = ?', rules.id(query.owner));
    if (query.pillar) add(
      'EXISTS (SELECT 1 FROM srca.inquiry_pillar p WHERE p.inquiry_id=i.inquiry_id AND p.pillar_code=?)',
      rules.choice(query.pillar, rules.pillars, 'pillar')
    );
    if (query.location) add(
      "strpos(lower(concat_ws(' ', i.country_code, i.subdivision_code)), lower(?)) > 0",
      rules.text(query.location, 'Location', 80, true)
    );
    if (query.from) add("(i.submitted_at AT TIME ZONE 'Pacific/Guadalcanal')::date >= ?", rules.date(query.from));
    if (query.to) add("(i.submitted_at AT TIME ZONE 'Pacific/Guadalcanal')::date <= ?", rules.date(query.to));
    if (query.overdue === 'yes') where.push('due.needs_response');
  }
  return { where, values };
}

const from = `FROM srca.inquiry i JOIN srca.contact c USING(contact_id)
  JOIN srca.crm_record r USING(crm_record_id)
  LEFT JOIN srca.staff_user owner ON owner.staff_id=r.owner_id
  CROSS JOIN LATERAL (
    SELECT max(d.day)::text AS due_on,
      r.status <> 'closed' AND (now() AT TIME ZONE 'Pacific/Guadalcanal')::date > max(d.day)
      AND NOT EXISTS (
        SELECT FROM srca.inquiry_response response
        WHERE response.inquiry_id=i.inquiry_id AND response.response_kind='staff_reply'
      ) AS needs_response
    FROM (
      SELECT (i.submitted_at AT TIME ZONE 'Pacific/Guadalcanal')::date + day_offset AS day
      FROM generate_series(1,7) AS day_offset
      WHERE extract(isodow FROM (i.submitted_at AT TIME ZONE 'Pacific/Guadalcanal')::date + day_offset) < 6
    ) d
  ) due`;
const commonFields = `i.inquiry_id, i.inquiry_type, i.message, i.submitted_at, r.status,
  ARRAY(SELECT pillar_code FROM srca.inquiry_pillar p WHERE p.inquiry_id=i.inquiry_id ORDER BY pillar_code) AS pillars`;
const staffFields = `r.crm_record_id, r.organization_name, r.owner_id, owner.email AS owner_email,
  c.contact_id, c.name, c.email, c.phone, i.country_code, i.subdivision_code, i.giving_range,
  i.university_name, i.program_name, i.newsletter_opt_in, due.due_on, due.needs_response,
  ARRAY(SELECT support_code FROM srca.inquiry_support s WHERE s.inquiry_id=i.inquiry_id ORDER BY support_code) AS supports`;

async function list(pool, query, actor, limit, offset) {
  const { where, values } = filters(query, actor);
  const fields = actor.role === 'viewer' ? commonFields : commonFields + ', ' + staffFields;
  let paging = '';
  if (limit) {
    values.push(limit, offset);
    paging = `LIMIT $${values.length - 1} OFFSET $${values.length}`;
  }
  const { rows } = await pool.query(
    `SELECT ${fields} ${from} WHERE ${where.join(' AND ')}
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
  const [notes, contacts] = await Promise.all([
    pool.query(
      `SELECT n.note_id,n.body,n.created_at,u.email AS author FROM srca.crm_note n
       JOIN srca.staff_user u ON u.staff_id=n.author_id WHERE crm_record_id=$1
       ORDER BY n.created_at DESC,n.note_id DESC`, [inquiry.crm_record_id]
    ),
    pool.query(
      `SELECT c.contact_id,c.name,c.email,c.phone,cc.organization_role,
         EXISTS(SELECT FROM srca.inquiry i WHERE i.crm_record_id=cc.crm_record_id AND i.contact_id=cc.contact_id) AS primary_contact
       FROM srca.crm_contact cc JOIN srca.contact c USING(contact_id)
       WHERE cc.crm_record_id=$1 ORDER BY c.name,c.contact_id`, [inquiry.crm_record_id]
    ),
  ]);
  return { ...inquiry, notes: notes.rows, contacts: contacts.rows };
}

async function lockInquiry(client, inquiryId) {
  const { rows } = await client.query(
    `SELECT i.crm_record_id, i.contact_id, r.owner_id, c.email
     FROM srca.inquiry i JOIN srca.crm_record r USING(crm_record_id) JOIN srca.contact c USING(contact_id)
     WHERE i.inquiry_id=$1 AND i.crm_archived_at IS NULL FOR UPDATE OF i,r`, [inquiryId]
  );
  if (!rows.length) rules.fail(404, 'Inquiry not found.');
  return rows[0];
}

async function update(pool, inquiryId, body, actor) {
  return rules.transaction(pool, async client => {
    const original = await lockInquiry(client, inquiryId);
    const owner = await selectOwner(client, body.ownerId);
    const status = rules.choice(body.status, rules.statuses, 'status');
    const data = rules.inquiry({ ...body, email: original.email, consent: true });
    await client.query(
      'UPDATE srca.crm_record SET status=$2, owner_id=$3, organization_name=$4 WHERE crm_record_id=$1',
      [original.crm_record_id, status, owner?.staff_id || null, data.organization]
    );
    await client.query(
      `UPDATE srca.inquiry SET inquiry_type=$2,country_code=$3,subdivision_code=$4,giving_range=$5,university_name=$6,
         program_name=$7,message=$8 WHERE inquiry_id=$1`,
      [inquiryId, data.type, data.country, data.region, data.giving, data.university, data.program, data.message]
    );
    await client.query('UPDATE srca.contact SET name=$2,phone=$3 WHERE contact_id=$1',
      [original.contact_id, data.name, data.phone]);
    await client.query('UPDATE srca.crm_contact SET organization_role=$3 WHERE crm_record_id=$1 AND contact_id=$2',
      [original.crm_record_id, original.contact_id, data.organizationRole]);
    await saveSelections(client, inquiryId, data);
    if ((owner?.staff_id || null) !== original.owner_id) {
      await client.query(
        `UPDATE srca.crm_email_outbox SET cancelled_at=now() WHERE kind='owner_notification'
         AND sent_at IS NULL AND cancelled_at IS NULL AND inquiry_id IN
          (SELECT inquiry_id FROM srca.inquiry WHERE crm_record_id=$1)`, [original.crm_record_id]
      );
      await queueOwner(client, inquiryId, owner);
    }
    if (body.responded === true) {
      await client.query(
        `INSERT INTO srca.inquiry_response (inquiry_id,sender_id,response_kind,sent_at)
         SELECT $1,$2,'staff_reply',now()
         WHERE NOT EXISTS (SELECT FROM srca.inquiry_response WHERE inquiry_id=$1 AND response_kind='staff_reply')`,
        [inquiryId, actor.staff_id]
      );
    }
  });
}

async function archive(pool, inquiryId) {
  return rules.transaction(pool, async client => {
    await lockInquiry(client, inquiryId);
    await client.query('UPDATE srca.inquiry SET crm_archived_at=now() WHERE inquiry_id=$1', [inquiryId]);
    await client.query(
      'UPDATE srca.crm_email_outbox SET cancelled_at=now() WHERE inquiry_id=$1 AND sent_at IS NULL AND cancelled_at IS NULL',
      [inquiryId]
    );
  });
}

async function changeNote(pool, inquiryId, noteId, method, body, actor) {
  return rules.transaction(pool, async client => {
    const record = await lockInquiry(client, inquiryId);
    const message = method === 'DELETE' ? null : rules.text(body.body, 'Note', 3000, true);
    if (method === 'POST') {
      await client.query('INSERT INTO srca.crm_note (crm_record_id,author_id,body) VALUES ($1,$2,$3)',
        [record.crm_record_id, actor.staff_id, message]);
      return;
    }
    const mutation = method === 'DELETE'
      ? ['DELETE FROM srca.crm_note WHERE note_id=$1 AND crm_record_id=$2', [noteId, record.crm_record_id]]
      : ['UPDATE srca.crm_note SET body=$3 WHERE note_id=$1 AND crm_record_id=$2', [noteId, record.crm_record_id, message]];
    if (!(await client.query(...mutation)).rowCount) rules.fail(404, 'Note not found.');
  });
}

async function changeContact(pool, inquiryId, contactId, method, body) {
  return rules.transaction(pool, async client => {
    const record = await lockInquiry(client, inquiryId);
    if (method === 'POST') {
      const newId = await linkContact(client, {
        email: rules.email(body.email), name: rules.text(body.name, 'Name', 120, true),
        phone: rules.text(body.phone, 'Phone', 40),
      });
      await client.query('INSERT INTO srca.crm_contact VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [record.crm_record_id, newId, rules.text(body.organizationRole, 'Organization role', 100)]);
      return;
    }
    const { rowCount } = await client.query(
      `SELECT FROM srca.crm_contact cc WHERE crm_record_id=$1 AND contact_id=$2
       AND NOT EXISTS (SELECT FROM srca.inquiry i WHERE i.crm_record_id=cc.crm_record_id AND i.contact_id=cc.contact_id)`,
      [record.crm_record_id, contactId]
    );
    if (!rowCount) rules.fail(409, 'Only additional contacts can be changed here.');
    if (method === 'DELETE') {
      await client.query('DELETE FROM srca.crm_contact WHERE crm_record_id=$1 AND contact_id=$2',
        [record.crm_record_id, contactId]);
      return;
    }
    await client.query('UPDATE srca.crm_contact SET organization_role=$3 WHERE crm_record_id=$1 AND contact_id=$2',
      [record.crm_record_id, contactId, rules.text(body.organizationRole, 'Organization role', 100)]);
    await client.query('UPDATE srca.contact SET name=$2,phone=$3 WHERE contact_id=$1',
      [contactId, rules.text(body.name, 'Name', 120, true), rules.text(body.phone, 'Phone', 40)]);
  });
}

function csv(rows) {
  const columns = {
    inquiry_id: 'Inquiry ID', submitted_at: 'Received', inquiry_type: 'Type', name: 'Contact',
    email: 'Email', phone: 'Phone', organization_name: 'Organization', status: 'Status',
    country_code: 'Country', subdivision_code: 'State or province', owner_email: 'Owner',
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

module.exports = { list, detail, create, update, archive, changeContact, changeNote, csv };

