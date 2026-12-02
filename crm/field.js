const { randomUUID } = require('node:crypto');
const rules = require('./rules');

const visitFrom = `FROM srca.field_entry e JOIN srca.initiative project USING(initiative_id)
  JOIN srca.staff_user rep ON rep.staff_id=e.recorder_id
  JOIN LATERAL (
    SELECT r.* FROM srca.entry_revision r WHERE r.entry_id=e.entry_id
    ORDER BY r.received_at DESC,r.revision_id DESC LIMIT 1
  ) rev ON true
  LEFT JOIN LATERAL (
    SELECT er.decision FROM srca.entry_review er WHERE er.revision_id=rev.revision_id
    ORDER BY er.reviewed_at DESC,er.review_id DESC LIMIT 1
  ) review ON true`;
const review = "coalesce(review.decision,'pending')";

function conditions(query, actor, photos) {
  const values = [];
  const where = ['e.crm_archived_at IS NULL'];
  const employee = photos ? 'coalesce(file.uploader_id, picture.author_id)' : 'e.recorder_id';
  function add(sql, value) {
    values.push(value);
    where.push(sql.replace('?', '$' + values.length));
  }
  if (actor.role === 'editor') add(employee + ' = ?', actor.staff_id);
  else if (query.rep) add(employee + ' = ?', rules.id(query.rep));
  if (query.status) add(review + ' = ?', rules.choice(query.status, rules.reviewStatuses, 'review status'));
  if (query.location) add(
    "strpos(lower(concat_ws(' ', rev.location_name, project.name, rev.latitude, rev.longitude)), lower(?)) > 0",
    rules.text(query.location, 'Location', 100, true)
  );
  if (query.pillar) add(
    'EXISTS (SELECT FROM srca.entry_revision_pillar p WHERE p.revision_id=rev.revision_id AND p.pillar_code=?)',
    rules.choice(query.pillar, rules.pillars, 'pillar')
  );
  const day = photos ? 'picture.observed_on' : 'rev.observed_on';
  if (query.from) add(day + ' >= ?', rules.date(query.from));
  if (query.to) add(day + ' <= ?', rules.date(query.to));
  return { where, values };
}

async function visits(pool, query, actor, limit, offset) {
  const { where, values } = conditions(query, actor, false);
  values.push(limit, offset);
  const { rows } = await pool.query(
    `SELECT e.entry_id,e.initiative_id,e.recorder_id,rep.email AS recorder,project.name AS project,
       rev.revision_id,rev.observed_on::text,rev.location_name,rev.latitude,rev.longitude,rev.note,
       ${review} AS status,
       ARRAY(SELECT pillar_code FROM srca.entry_revision_pillar p WHERE p.revision_id=rev.revision_id ORDER BY pillar_code) AS pillars
     ${visitFrom}
     WHERE e.entry_type='visit' AND ${where.join(' AND ')}
     ORDER BY rev.observed_on DESC,rev.received_at DESC,e.entry_id
     LIMIT $${values.length - 1} OFFSET $${values.length}`, values
  );
  return rows;
}

async function photos(pool, query, actor, limit, offset) {
  const { where, values } = conditions(query, actor, true);
  values.push(limit, offset);
  const { rows } = await pool.query(
    `SELECT photo.item_id, photo.alt_text, photo.consent_review_complete, project.name AS project,
       coalesce(picture.location_name,rev.location_name) AS location_name, picture.observed_on::text,
       e.entry_id, uploader.email AS recorder, (file.item_id IS NOT NULL) AS has_file, ${review} AS status,
       (SELECT count(*)::int FROM srca.item_consent consent
        WHERE consent.item_id=photo.item_id AND consent.withdrawn_at IS NULL) AS consent_count
     ${visitFrom}
     JOIN srca.entry_revision picture ON picture.entry_id=e.entry_id
     JOIN srca.publication_item photo ON photo.revision_id=picture.revision_id
     LEFT JOIN srca.crm_photo_file file USING(item_id)
     JOIN srca.staff_user uploader ON uploader.staff_id=coalesce(file.uploader_id,picture.author_id)
     WHERE photo.item_type='photo' AND photo.withdrawn_at IS NULL AND ${where.join(' AND ')}
     ORDER BY picture.observed_on DESC, coalesce(file.uploaded_at,picture.received_at) DESC, photo.item_id
     LIMIT $${values.length - 1} OFFSET $${values.length}`, values
  );
  return rows;
}

async function lockVisit(client, visitId, actor) {
  const { rows } = await client.query(
    `SELECT e.entry_id,e.recorder_id,e.initiative_id
     FROM srca.field_entry e
     WHERE e.entry_id=$1 AND e.entry_type='visit' AND e.crm_archived_at IS NULL
       AND ($2::bigint IS NULL OR e.recorder_id=$2) FOR UPDATE`,
    [visitId, actor.role === 'editor' ? actor.staff_id : null]
  );
  if (!rows.length) rules.fail(404, 'Visit not found.');
  const latest = await client.query(
    `SELECT revision_id FROM srca.entry_revision WHERE entry_id=$1
     ORDER BY received_at DESC,revision_id DESC LIMIT 1`, [visitId]
  );
  return { ...rows[0], revision_id: latest.rows[0]?.revision_id || null };
}

async function getInitiative(client, body, actor) {
  if (body.initiativeId !== 'new') {
    const value = rules.id(body.initiativeId);
    if (!(await client.query('SELECT initiative_id FROM srca.initiative WHERE initiative_id=$1', [value])).rowCount) {
      rules.fail(400, 'Choose an existing project or business.');
    }
    return value;
  }
  if (actor.role !== 'admin') rules.fail(403, 'An administrator can add projects or businesses.');
  const kind = rules.choice(body.initiativeKind, ['project','business'], 'initiative type');
  const name = rules.text(body.initiativeName, 'Project or business name', 140, true);
  await client.query("SELECT pg_advisory_xact_lock(hashtext('crm initiative ' || $1 || lower($2)))", [kind, name]);
  const previous = await client.query(
    'SELECT initiative_id FROM srca.initiative WHERE initiative_kind=$1 AND lower(name)=lower($2) ORDER BY initiative_id LIMIT 1',
    [kind, name]
  );
  if (previous.rowCount) return previous.rows[0].initiative_id;
  const { rows } = await client.query(
    'INSERT INTO srca.initiative (initiative_kind,name) VALUES ($1,$2) RETURNING initiative_id', [kind, name]
  );
  return rows[0].initiative_id;
}

async function writeVisit(pool, body, actor, visitId = null) {
  const visit = {
    date: rules.date(body.date), location: rules.text(body.location, 'Location', 140, true),
    latitude: rules.coordinate(body.latitude, 'Latitude', 90), longitude: rules.coordinate(body.longitude, 'Longitude', 180),
    note: rules.text(body.note, 'Visit notes', 4000), pillars: rules.selections(body.pillars, rules.pillars, 'pillar'),
    status: actor.role === 'admin' ? rules.choice(body.status || 'pending', rules.reviewStatuses, 'review status') : 'pending',
  };
  return rules.transaction(pool, async client => {
    const original = visitId ? await lockVisit(client, visitId, actor) : null;
    if (original && original.revision_id !== body.revisionId) {
      rules.fail(409, 'This visit changed. Refresh the list and reopen it before saving.');
    }
    const initiativeId = await getInitiative(client, body, actor);
    const entryId = visitId || randomUUID();
    if (original) {
      await client.query('UPDATE srca.field_entry SET initiative_id=$2 WHERE entry_id=$1', [entryId, initiativeId]);
    } else {
      let recorder = actor.staff_id;
      if (actor.role === 'admin' && body.recorderId) {
        recorder = rules.id(body.recorderId);
        if (!(await client.query(
          "SELECT staff_id FROM srca.staff_user WHERE staff_id=$1 AND active AND role IN ('admin','editor')", [recorder]
        )).rowCount) rules.fail(400, 'Choose an active staff member.');
      }
      await client.query(
        "INSERT INTO srca.field_entry (entry_id,initiative_id,recorder_id,entry_type) VALUES ($1,$2,$3,'visit')",
        [entryId, initiativeId, recorder]
      );
    }
    const revisionId = randomUUID();
    await client.query(
      `INSERT INTO srca.entry_revision (revision_id,entry_id,base_revision_id,author_id,observed_on,
          latitude,longitude,note,location_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [revisionId, entryId, original?.revision_id || null, actor.staff_id,
        visit.date, visit.latitude, visit.longitude, visit.note, visit.location]
    );
    await client.query('INSERT INTO srca.entry_revision_pillar SELECT $1, unnest($2::text[])', [revisionId, visit.pillars]);
    if (visit.status !== 'pending') {
      await client.query(
        'INSERT INTO srca.entry_review (revision_id,reviewer_id,decision,reviewed_at) VALUES ($1,$2,$3,now())',
        [revisionId, actor.staff_id, visit.status]
      );
    }
    return entryId;
  });
}

async function archiveVisit(pool, visitId, actor) {
  return rules.transaction(pool, async client => {
    await lockVisit(client, visitId, actor);
    await client.query('UPDATE srca.field_entry SET crm_archived_at=now(), public_revision_id=NULL WHERE entry_id=$1', [visitId]);
    await client.query(
      `UPDATE srca.publication_item p SET withdrawn_at=now() FROM srca.entry_revision r
       WHERE p.revision_id=r.revision_id AND r.entry_id=$1 AND p.withdrawn_at IS NULL`, [visitId]
    );
  });
}

async function upload(pool, body, actor) {
  const visitId = rules.uuid(body.visitId);
  const alt = rules.text(body.alt, 'Photo description', 250, true);
  const bytes = rules.webp(body.image);
  if (body.people !== 'none' && body.people !== 'consent') rules.fail(400, 'Confirm who appears in the photo.');
  if (body.people === 'consent' && (!Array.isArray(body.consents) || !body.consents.length || body.consents.length > 20)) {
    rules.fail(400, 'Record consent for each recognizable person.');
  }
  const consents = body.people === 'none' ? [] : body.consents.map(person => {
    const guardian = person?.guardian === true;
    return {
      subject: rules.text(person?.subject, 'Person shown', 180, true),
      giver: guardian ? rules.text(person?.giver, 'Guardian name', 180, true) : null,
      guardian, date: rules.date(person?.date),
    };
  });
  return rules.transaction(pool, async client => {
    const visit = await lockVisit(client, visitId, actor);
    if (!visit.revision_id) rules.fail(409, 'Save the visit before uploading photos.');
    const item = randomUUID();
    await client.query(
      `INSERT INTO srca.publication_item (item_id,revision_id,item_type,storage_key,alt_text)
       VALUES ($1,$2,'photo',$3,$4)`,
      [item, visit.revision_id, 'crm/' + item, alt]
    );
    await client.query('INSERT INTO srca.crm_photo_file (item_id,uploader_id,image_data) VALUES ($1,$2,$3)',
      [item, actor.staff_id, bytes]);
    for (const consent of consents) {
      const { rows } = await client.query(
        'INSERT INTO srca.consent_subject (private_name) VALUES ($1) RETURNING subject_id', [consent.subject]
      );
      await client.query(
        `INSERT INTO srca.item_consent (item_id,subject_id,consent_giver_name,consent_giver_role,guardian_required,granted_at)
         VALUES ($1,$2,$3,$4,$5,$6::date::timestamp AT TIME ZONE 'Pacific/Guadalcanal')`,
        [item, rows[0].subject_id, consent.giver || consent.subject, consent.guardian ? 'guardian' : 'self',
          consent.guardian, consent.date]
      );
    }
    return item;
  });
}

async function photoFile(pool, photoId, actor) {
  const { rows } = await pool.query(
    `SELECT f.image_data FROM srca.crm_photo_file f JOIN srca.publication_item p USING(item_id)
     JOIN srca.entry_revision r ON r.revision_id=p.revision_id JOIN srca.field_entry e USING(entry_id)
     WHERE p.item_id=$1 AND p.item_type='photo' AND p.withdrawn_at IS NULL AND e.crm_archived_at IS NULL
       AND ($2::bigint IS NULL OR f.uploader_id=$2)`,
    [photoId, actor.role === 'editor' ? actor.staff_id : null]
  );
  if (!rows.length) rules.fail(404, 'Photo not found.');
  return rows[0].image_data;
}

async function changePhoto(pool, photoId, method, body) {
  return rules.transaction(pool, async client => {
    const params = [photoId];
    const setter = method === 'DELETE' ? 'withdrawn_at=now()' : 'alt_text=$2';
    if (method !== 'DELETE') params.push(rules.text(body.alt, 'Photo description', 250, true));
    const changed = await client.query(
      `UPDATE srca.publication_item SET ${setter} WHERE item_id=$1 AND item_type='photo' AND withdrawn_at IS NULL`,
      params
    );
    if (!changed.rowCount) rules.fail(404, 'Photo not found.');
    if (method === 'DELETE') await client.query('DELETE FROM srca.crm_photo_file WHERE item_id=$1', [photoId]);
  });
}

module.exports = { visits, photos, writeVisit, archiveVisit, upload, photoFile, changePhoto };

