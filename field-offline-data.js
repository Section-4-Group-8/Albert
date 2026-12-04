const { createHash, randomUUID } = require('node:crypto');
const { getPool } = require('./db');
const { input, recordId, transaction, httpError } = require('./site-data');
const { isVisitId, validVisitJpeg, visitOptions } = require('./admin-visit-data');
const { photoName, insertVisitPhoto } = require('./visit-photo-data');
const terms = require('./public/field/consent');

const types = ['visit', 'people_served', 'business_metrics'];
const segmentSize = 65536;
const latest = `SELECT revision_id, observed_on, site_id, latitude, longitude, note, received_at
  FROM entry_revision WHERE entry_id=f.entry_id AND field_sync_state='accepted'
  ORDER BY coalesce(field_sync_promoted_at,received_at) DESC, revision_id DESC LIMIT 1`;

async function bootstrap(staffId, role) {
  const [options, records] = await Promise.all([visitOptions(), getPool().query(
    `SELECT f.entry_id, f.entry_type, f.initiative_id, f.recorder_id, f.field_archived_at, f.public_revision_id, i.name AS initiative, r.revision_id,
      r.observed_on::text, r.site_id, r.latitude::text, r.longitude::text, r.note,
      sm.people_served, bm.employees, bm.hours::text, bm.monthly_revenue::text,
      left(bm.reporting_month::text,7) AS reporting_month, bm.currency_code,
      coalesce(v.decision,'pending') AS status,
      (f.public_revision_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM entry_review approval JOIN entry_revision reviewed USING(revision_id)
        WHERE reviewed.entry_id=f.entry_id AND approval.decision='approved'
      )) AS can_change_classification,
      EXISTS (SELECT 1 FROM entry_revision hx JOIN business_metrics hbm USING(revision_id) WHERE hx.entry_id=f.entry_id) AS has_business_metrics,
      EXISTS (SELECT 1 FROM entry_revision hx JOIN service_metrics hsm USING(revision_id) WHERE hx.entry_id=f.entry_id) AS has_service_metrics,
      ARRAY(SELECT x.revision_id FROM entry_revision x WHERE x.entry_id=f.entry_id AND x.field_sync_state='conflict') AS conflicts,
      ARRAY(SELECT rp.pillar_code FROM entry_revision_pillar rp WHERE rp.revision_id=r.revision_id ORDER BY rp.pillar_code) AS pillars,
      ARRAY(SELECT p.item_id FROM publication_item p JOIN visit_photo USING(item_id)
        WHERE p.revision_id=r.revision_id AND p.withdrawn_at IS NULL ORDER BY p.item_id) AS photos
    FROM field_entry f JOIN initiative i USING(initiative_id) JOIN LATERAL (${latest}) r ON true
    LEFT JOIN service_metrics sm USING(revision_id) LEFT JOIN business_metrics bm USING(revision_id)
    LEFT JOIN LATERAL (SELECT decision FROM entry_review er WHERE er.revision_id=r.revision_id
      ORDER BY er.reviewed_at DESC, er.review_id DESC LIMIT 1) v ON true
    WHERE ($3::boolean OR f.recorder_id=$1) AND f.entry_type=ANY($2::text[])
    ORDER BY r.observed_on DESC, f.entry_id`,
    [staffId, types, role === 'admin']
  )]);
  return { options, records: records.rows };
}

function uuid(value, label) {
  if (!isVisitId(value)) throw httpError(400, 'Invalid ' + label + '.');
  return value.toLowerCase();
}
function date(value) {
  const day = typeof value === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(value) ? Date.parse(value + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== value) {
    throw httpError(400, 'Enter a valid date.');
  }
  return value;
}
function number(value, label, pattern, max, required = false) {
  if (value === '' || value == null) {
    if (!required) return null;
    throw httpError(400, 'Enter ' + label + '.');
  }
  if (typeof value !== 'string' || !pattern.test(value) || Math.abs(Number(value)) > max) {
    throw httpError(400, 'Enter a valid ' + label + '.');
  }
  return String(Number(value));
}
function signature(value, giver) {
  if (value?.method === 'typed' && value.name === giver) return { method: 'typed', name: giver };
  if (value?.method !== 'drawn' || !Array.isArray(value.strokes) || value.strokes.length > 40) {
    throw httpError(400, 'Collect a signature for each consent.');
  }
  let count = 0;
  for (const stroke of value.strokes) {
    if (!Array.isArray(stroke) || !stroke.length) throw httpError(400, 'Collect a valid signature.');
    count += stroke.length;
    for (const point of stroke) {
      if (!Array.isArray(point) || point.length !== 2 ||
          point.some(n => !Number.isInteger(n) || n < 0 || n > 1000)) {
        throw httpError(400, 'Collect a valid signature.');
      }
    }
  }
  if (count < 3 || count > 450) throw httpError(400, 'Collect a complete signature.');
  const xs = value.strokes.flat().map(point => point[0]);
  if (Math.max(...xs) - Math.min(...xs) < 12) throw httpError(400, 'Collect a complete signature.');
  return { method: 'drawn', strokes: value.strokes };
}
function consent(person) {
  if (!person || typeof person.minor !== 'boolean' || !['self','guardian'].includes(person.role) ||
      (person.minor && person.role !== 'guardian') || person.version !== terms.version || person.agreed !== true) {
    throw httpError(400, 'Collect permission from each person shown. A parent or guardian must sign for a child.');
  }
  const subject = input(person.subject, 'person shown', 200);
  const giver = person.role === 'self' ? subject : input(person.giver, 'parent or guardian name', 200);
  const granted = input(person.granted, 'consent time', 24);
  const time = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(granted) ? Date.parse(granted) : NaN;
  if (!Number.isFinite(time) || time > Date.now() + 300000 || new Date(time).toISOString() !== granted) {
    throw httpError(400, 'Check the phone time and record the consent again.');
  }
  return { subject, giver, minor: person.minor, role: person.role, granted, signature: signature(person.signature, giver) };
}
function photo(value) {
  if (value?.reuse) return { reuse: uuid(value.reuse, 'previous photo') };
  const id = uuid(value?.id, 'photo');
  const count = value.parts;
  if (!Number.isInteger(count) || count < 1 || count > 4 || typeof value.identifiable !== 'boolean' ||
      !Array.isArray(value.people) || value.people.length > 15 || value.confirmed !== true ||
      value.identifiable !== (value.people.length > 0)) {
    throw httpError(400, 'Confirm who is visible in the photo and record all required consent forms.');
  }
  return { id, parts: count, alt: input(value.alt, 'photo description', 250), people: value.people.map(consent),
    name: photoName(value.name) };
}
function readEntry(body) {
  if (!body || !types.includes(body.type)) throw httpError(400, 'Choose an entry type.');
  const pillars = Array.isArray(body.pillars) ? [...new Set(body.pillars)] : [];
  if (!pillars.length || pillars.length > 12 || pillars.some(code => typeof code !== 'string' || !/^[a-z_]{1,50}$/.test(code))) {
    throw httpError(400, 'Choose at least one pillar.');
  }
  if (!Array.isArray(body.photos) || body.photos.length > 3) throw httpError(400, 'Attach up to three photos.');
  const photos = body.photos.map(photo);
  if (new Set(photos.map(item => item.id || item.reuse)).size !== photos.length) throw httpError(400, 'Attach each photo once.');
  const whole = /^\d{1,9}$/;
  let metrics = {};
  if (body.type === 'business_metrics') {
    const monthly = /^\d{1,12}(?:\.\d{1,2})?$/;
    metrics = {
      employees: number(body.employees, 'employee count', whole, 999999999),
      hours: number(body.hours, 'hours', monthly, 9999999999.99),
      revenue: number(body.revenue, 'monthly revenue', monthly, 999999999999.99),
      reportingMonth: date(body.reportingMonth + '-01'),
    };
    if ([metrics.employees, metrics.hours, metrics.revenue].every(value => value === null)) {
      throw httpError(400, 'Enter at least one business metric.');
    }
  } else {
    metrics.people = number(body.people, 'people served', whole, 999999999, body.type === 'people_served');
  }
  const base = body.base ? uuid(body.base, 'base revision') : null;
  if (!base && photos.some(item => item.reuse)) throw httpError(400, 'Attach the photo to the new entry.');
  return {
    entry: uuid(body.entry, 'entry'), revision: uuid(body.revision, 'revision'), base,
    type: body.type, initiative: recordId(body.initiative), site: body.site ? recordId(body.site) : null,
    date: date(body.date), latitude: number(body.latitude, 'latitude', /^-?\d{1,3}(?:\.\d{1,6})?$/,90,true),
    longitude: number(body.longitude,'longitude', /^-?\d{1,3}(?:\.\d{1,6})?$/,180,true),
    note: input(body.note, 'note', 2000, false) || null, pillars, metrics, photos,
  };
}

// A client can retry the same chunk after losing the response. Accept it only if the saved bytes
// match.
async function uploadPart(staffId, rawId, rawPart, bytes) {
  const id = uuid(rawId, 'photo');
  if (!/^[0-3]$/.test(rawPart) || !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > segmentSize) {
    throw httpError(400, 'Invalid photo upload part.');
  }
  await getPool().query("DELETE FROM field_upload_part WHERE staff_id=$1 AND received_at < now()-interval '14 days'", [staffId]);
  const fields = [staffId, id, Number(rawPart), bytes];
  const result = await getPool().query(
    `INSERT INTO field_upload_part (staff_id,photo_id,part,bytes) VALUES ($1,$2,$3,$4)
     ON CONFLICT DO NOTHING`, fields
  );
  if (!result.rowCount) {
    const previous = await getPool().query(
      'SELECT 1 FROM field_upload_part WHERE staff_id=$1 AND photo_id=$2 AND part=$3 AND bytes=$4', fields
    );
    if (!previous.rowCount) throw httpError(409, 'Photo upload changed. Reopen the entry and try again.');
  }
}

async function addPhoto(db, actor, entry, photo) {
  const id = photo.reuse ? randomUUID() : photo.id;
  // An edited revision can carry forward a photo and its consent from the base revision.
  if (photo.reuse) {
    const { rows: [source] } = await db.query(
      `SELECT p.alt_text,p.identifiable_people_present,p.consent_review_complete,p.original_photo_id,v.jpeg
       FROM publication_item p JOIN visit_photo v USING(item_id)
       WHERE p.item_id=$1 AND p.revision_id=$2 AND p.withdrawn_at IS NULL`, [photo.reuse, entry.base]
    );
    if (!source) throw httpError(400, 'A previous photo is unavailable. Remove it from this version to continue.');
    await db.query(
      `INSERT INTO publication_item (item_id,revision_id,item_type,storage_key,alt_text,identifiable_people_present,
        consent_review_complete,original_photo_id) VALUES ($1,$2,'photo',$3,$4,$5,$6,$7)`,
      [id,entry.revision,'visit-photo/'+id,source.alt_text,source.identifiable_people_present,
        source.consent_review_complete,source.original_photo_id || photo.reuse]
    );
    await db.query('INSERT INTO visit_photo (item_id, jpeg) VALUES ($1,$2)',[id,source.jpeg]);
    await db.query(
      `INSERT INTO item_consent (item_id,subject_id,consent_giver_name,consent_giver_role,granted_at,
        withdrawn_at,field_signature,consent_statement)
       SELECT $1,subject_id,consent_giver_name,consent_giver_role,granted_at,withdrawn_at,field_signature,consent_statement
       FROM item_consent WHERE item_id=$2`, [id,photo.reuse]
    );
    return;
  }
  const { rows } = await db.query(
    'SELECT part,bytes FROM field_upload_part WHERE staff_id=$1 AND photo_id=$2 ORDER BY part',
    [actor.staff_id,photo.id]
  );
  if (rows.length !== photo.parts || rows.some((row,index) => row.part !== index ||
      (index < rows.length - 1 && row.bytes.length !== segmentSize))) {
    throw httpError(409, 'Some photo parts are missing. Retry sync to upload them again.');
  }
  // Only assemble the photo after verifying that every expected chunk arrived in order.
  const jpeg = Buffer.concat(rows.map(row => row.bytes));
  if (jpeg.length > 250000) throw httpError(400, 'This photo is still over 250 KB. Remove it and add it again to compress it.');
  if (!validVisitJpeg(jpeg)) throw httpError(400, 'The phone created a JPEG SRCA could not verify. Edit this entry and add the photo again.');
  await db.query(
    `INSERT INTO publication_item (item_id,revision_id,item_type,storage_key,alt_text,
      identifiable_people_present,consent_review_complete,original_photo_id) VALUES ($1,$2,'photo',$3,$4,$5,true,$1)`,
    [id,entry.revision,'visit-photo/'+id,photo.alt,photo.people.length > 0]
  );
  await insertVisitPhoto(db, id, jpeg, photo.name ?? `Photo-${id}.jpg`);
  for (const person of photo.people) {
    const { rows: [subject] } = await db.query(
      'INSERT INTO consent_subject (private_name,requires_guardian) VALUES ($1,$2) RETURNING subject_id',
      [person.subject,person.minor]
    );
    await db.query(
      `INSERT INTO item_consent (item_id,subject_id,consent_giver_name,consent_giver_role,granted_at,
       field_signature,consent_statement) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id,subject.subject_id,person.giver,person.role,person.granted,person.signature,terms.statement]
    );
  }
  await db.query('DELETE FROM field_upload_part WHERE staff_id=$1 AND photo_id=$2',[actor.staff_id,photo.id]);
}

async function syncEntry(actor, raw) {
  const entry = readEntry(raw);
  const digest = createHash('sha256').update(JSON.stringify(entry)).digest('hex');
  return transaction(async db => {
    // Serialize create, retry, edit, and review against the same entry, even on different app instances.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [entry.entry]);
    const { rows: [old] } = await db.query(
      `SELECT r.entry_id, r.author_id, r.field_sync_digest, r.field_sync_state, f.recorder_id
        FROM entry_revision r JOIN field_entry f USING (entry_id) WHERE r.revision_id=$1`, [entry.revision]
    );
    // Return the original sync result for an identical retry, even after the upload chunks have
    // been consumed.
    if (old) {
      if (actor.role !== 'admin' && old.recorder_id !== actor.staff_id) throw httpError(404, 'Field entry not found.');
      if (old.entry_id !== entry.entry || old.author_id !== actor.staff_id || old.field_sync_digest !== digest) {
        throw httpError(400, 'This saved revision has changed. Reopen the entry before retrying.');
      }
      return { state: old.field_sync_state, entry: entry.entry, revision: entry.revision };
    }
    const { rows: [existing] } = await db.query(
      'SELECT initiative_id,recorder_id,entry_type,public_revision_id,field_archived_at FROM field_entry WHERE entry_id=$1 FOR UPDATE',[entry.entry]
    );
    let state = 'accepted';
    if (existing) {
      if (actor.role !== 'admin' && existing.recorder_id !== actor.staff_id) throw httpError(404, 'Field entry not found.');
      if (existing.field_archived_at) throw httpError(404, 'Field entry not found.');
      if (!entry.base) throw httpError(400, 'This entry needs its previous revision before it can be edited.');
      if (!(await db.query('SELECT 1 FROM entry_revision WHERE entry_id=$1 AND revision_id=$2',[entry.entry,entry.base])).rowCount) {
        throw httpError(400, 'The previous revision is unavailable. Keep this entry and ask a reviewer for help.');
      }
      const { rows: [current] } = await db.query(
        `SELECT r.revision_id FROM field_entry f JOIN LATERAL (${latest}) r ON true WHERE f.entry_id=$1`, [entry.entry]
      );
      // Keep a stale offline edit as a conflict for a reviewer instead of overwriting the current
      // revision.
      if (current?.revision_id !== entry.base) {
        if (existing.entry_type !== entry.type || String(existing.initiative_id) !== String(entry.initiative)) {
          throw httpError(409, 'This entry changed after you opened it. Reload it before changing its project or type.');
        }
        state = 'conflict';
      }
      if (state !== 'conflict' && (existing.entry_type !== entry.type || String(existing.initiative_id) !== String(entry.initiative))) {
        if (existing.public_revision_id || (await db.query(
          "SELECT 1 FROM entry_review er JOIN entry_revision r USING(revision_id) WHERE r.entry_id=$1 AND er.decision='approved' LIMIT 1",
          [entry.entry]
        )).rowCount) {
          throw httpError(400, 'The project and entry type cannot be changed after a visit has been approved.');
        }
        const { rows: [initiative] } = await db.query('SELECT initiative_kind FROM initiative WHERE initiative_id=$1 AND crm_archived_at IS NULL',[entry.initiative]);
        if (!initiative || (entry.type === 'business_metrics' && initiative.initiative_kind !== 'business')) {
          throw httpError(400, 'Choose a project or business that matches this entry type.');
        }
        const { rows: [metricHistory] } = await db.query(
          `SELECT EXISTS (SELECT 1 FROM entry_revision r JOIN business_metrics bm USING(revision_id) WHERE r.entry_id=$1) AS business,
                  EXISTS (SELECT 1 FROM entry_revision r JOIN service_metrics sm USING(revision_id) WHERE r.entry_id=$1) AS service`,
          [entry.entry]
        );
        if (metricHistory.business && (entry.type !== 'business_metrics' || initiative.initiative_kind !== 'business')) {
          throw httpError(400, 'This visit has saved business metrics. Keep its type as Business metrics and choose a business.');
        }
        if (metricHistory.service && !['visit','people_served','story'].includes(entry.type)) {
          throw httpError(400, 'This visit has saved people-served data. Choose Project visit or People served.');
        }
        await db.query('UPDATE field_entry SET initiative_id=$2,entry_type=$3 WHERE entry_id=$1',
          [entry.entry,entry.initiative,entry.type]);
      }
    } else {
      if (entry.base) throw httpError(404, 'The original entry is unavailable.');
      const created = await db.query(
        `INSERT INTO field_entry (entry_id,initiative_id,recorder_id,entry_type,recorder_role_at_visit)
         SELECT $1,i.initiative_id,$3,$4,$5 FROM initiative i
         WHERE i.initiative_id=$2 AND i.crm_archived_at IS NULL AND ($4<>'business_metrics' OR i.initiative_kind='business') FOR SHARE OF i`,
        [entry.entry,entry.initiative,actor.staff_id,entry.type,actor.role]
      );
      if (!created.rowCount) throw httpError(400, 'Choose a valid project or business for these metrics.');
    }
    if (entry.site && !(await db.query("SELECT 1 FROM site WHERE site_id=$1 AND country_code='SB'",[entry.site])).rowCount) {
      throw httpError(400, 'Choose a valid site.');
    }
    await db.query(
      `INSERT INTO entry_revision (entry_id,revision_id,base_revision_id,author_id,site_id,observed_on,
        latitude,longitude,note,field_sync_state,field_sync_digest) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [entry.entry,entry.revision,entry.base,actor.staff_id,entry.site,entry.date,entry.latitude,
        entry.longitude,entry.note,state,digest]
    );
    const pillars = await db.query(
      'INSERT INTO entry_revision_pillar SELECT $1,pillar_code FROM pillar WHERE pillar_code=ANY($2::text[])',
      [entry.revision,entry.pillars]
    );
    if (pillars.rowCount !== entry.pillars.length) throw httpError(400, 'Choose a valid pillar.');
    const metrics = entry.metrics;
    if (entry.type === 'business_metrics') {
      await db.query(
        `INSERT INTO business_metrics (revision_id,reporting_month,employees,hours,monthly_revenue,currency_code)
         VALUES ($1,$2,$3,$4,$5,CASE WHEN $5::numeric IS NULL THEN NULL ELSE 'SBD' END)`,
        [entry.revision,metrics.reportingMonth,metrics.employees,metrics.hours,metrics.revenue]
      );
    } else if (metrics.people != null) {
      await db.query('INSERT INTO service_metrics VALUES ($1,$2)',[entry.revision,metrics.people]);
    }
    for (const item of entry.photos) await addPhoto(db,actor,entry,item);
    await db.query(
      "INSERT INTO audit_event (actor_id,action,resource_type,resource_key) VALUES ($1,$2,'field_entry',$3)",
      [actor.staff_id,state === 'conflict' ? 'field_conflict_received' : 'field_entry_synced',entry.entry]
    );
    return { state, entry: entry.entry, revision: entry.revision };
  });
}

async function deletePendingEntry(actor, rawId) {
  const id = uuid(rawId, 'entry ID');
  return transaction(async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [id]);
    const { rows: [entry] } = await db.query(
      `SELECT entry_id,public_revision_id,field_archived_at FROM field_entry WHERE entry_id=$1
        AND entry_type=ANY($2::text[]) FOR UPDATE`, [id,types]
    );
    if (!entry || entry.field_archived_at) throw httpError(404, 'Pending visit not found.');
    const { rows: [latestEntry] } = await db.query(
      `SELECT r.revision_id,coalesce(v.decision,'pending') AS decision
       FROM field_entry f JOIN LATERAL (${latest}) r ON true
       LEFT JOIN LATERAL (SELECT decision FROM entry_review er WHERE er.revision_id=r.revision_id
         ORDER BY er.reviewed_at DESC,er.review_id DESC LIMIT 1) v ON true
       WHERE f.entry_id=$1 AND f.field_archived_at IS NULL`,[id]
    );
    if (!latestEntry || latestEntry.decision !== 'pending') throw httpError(409, 'Only a visit awaiting review can be deleted here.');
    if (entry.public_revision_id) {
      // Discard only the unapproved revision so the previously approved version remains active.
      await db.query("UPDATE entry_revision SET field_sync_state='discarded' WHERE revision_id=$1 AND field_sync_state='accepted'",
        [latestEntry.revision_id]);
    } else {
      await db.query('UPDATE field_entry SET field_archived_at=now() WHERE entry_id=$1',[id]);
    }
    await db.query("INSERT INTO audit_event (actor_id,action,resource_type,resource_key) VALUES ($1,'field_pending_visit_archived','field_entry',$2)",
      [actor.staff_id,id]);
    return { entry:id };
  });
}

module.exports = { bootstrap, uploadPart, syncEntry, deletePendingEntry };

