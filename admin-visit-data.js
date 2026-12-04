const { getPool } = require('./db');
const { randomUUID } = require('node:crypto');
const { photoName, insertVisitPhoto } = require('./visit-photo-data');
const { httpError, input, recordId, transaction } = require('./site-data');

const visitStatuses = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' };
const recordedTypes = "('visit','people_served','business_metrics')";
const isVisitId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const currentVisitRevision = `JOIN LATERAL (
  SELECT r.* FROM entry_revision r
  WHERE r.entry_id=f.entry_id AND coalesce(to_jsonb(r)->>'field_sync_state','accepted')='accepted'
  ORDER BY coalesce((to_jsonb(r)->>'field_sync_promoted_at')::timestamptz,r.received_at) DESC,r.revision_id DESC LIMIT 1
) r ON true`;
const visitRevision = `
  FROM field_entry f
  JOIN initiative i USING (initiative_id)
  JOIN staff_user recorder ON recorder.staff_id = f.recorder_id
  ${currentVisitRevision}
  LEFT JOIN site s USING (site_id)
  LEFT JOIN LATERAL (
    SELECT er.decision, er.review_id FROM entry_review er
    WHERE er.revision_id = r.revision_id
    ORDER BY er.reviewed_at DESC, er.review_id DESC LIMIT 1
  ) review ON true
`;

async function listVisits(recorderId, status, before) {
  const { rows } = await getPool().query(`
    SELECT f.entry_id, i.name AS initiative, s.name AS site, recorder.email_display AS recorder,
           r.observed_on::text AS observed_on, COALESCE(review.decision, 'pending') AS status
    ${visitRevision}
    WHERE f.entry_type IN ${recordedTypes} AND f.field_archived_at IS NULL
      AND ($1::bigint IS NULL OR f.recorder_id = $1)
      AND ($2::text IS NULL OR COALESCE(review.decision, 'pending') = $2)
      AND ($3::uuid IS NULL OR (r.observed_on, f.entry_id) < (
        SELECT cursor_revision.observed_on, cursor_revision.entry_id FROM entry_revision cursor_revision
        WHERE cursor_revision.entry_id=$3 AND coalesce(to_jsonb(cursor_revision)->>'field_sync_state','accepted')='accepted'
        ORDER BY coalesce((to_jsonb(cursor_revision)->>'field_sync_promoted_at')::timestamptz,cursor_revision.received_at) DESC,cursor_revision.revision_id DESC LIMIT 1
      ))
    ORDER BY r.observed_on DESC, f.entry_id DESC LIMIT 51
  `, [recorderId, status, before]);
  return rows;
}

async function browseVisits(filters, photos, limit, offset) {
  const photoFields = photos ? `,
           p.item_id, p.alt_text, p.consent_review_complete, true AS has_file,
           (SELECT count(*)::int FROM item_consent c WHERE c.item_id=p.item_id AND c.withdrawn_at IS NULL) AS consent_count` : '';
  const photoJoin = photos ? `JOIN publication_item p ON p.revision_id=r.revision_id AND p.withdrawn_at IS NULL
       JOIN visit_photo vp ON vp.item_id=p.item_id` : '';
  const photoOrder = photos ? ', p.item_id' : '';
  const activityFields = filters.initiative ? `, sm.people_served, bm.employees, bm.hours,
    bm.monthly_revenue, bm.currency_code, bm.reporting_month::text` : '';
  const activityJoins = filters.initiative ? `LEFT JOIN service_metrics sm ON sm.revision_id = r.revision_id
    LEFT JOIN business_metrics bm ON bm.revision_id = r.revision_id` : '';
  const { rows } = await getPool().query(`
    SELECT f.entry_id, f.entry_type, i.name AS project, s.name AS location_name, r.latitude, r.longitude,
           recorder.email_display AS recorder, r.observed_on::text AS observed_on,
           coalesce(review.decision,'pending') AS status${photoFields}${activityFields}
    ${visitRevision}
    ${photoJoin}
    ${activityJoins}
    WHERE f.entry_type IN ${recordedTypes} AND f.field_archived_at IS NULL
      AND ($1::bigint IS NULL OR f.recorder_id=$1)
      AND ($2::text IS NULL OR coalesce(review.decision,'pending')=$2)
      AND ($3::text IS NULL OR EXISTS (
        SELECT FROM entry_revision_pillar rp WHERE rp.revision_id=r.revision_id AND rp.pillar_code=$3
      ))
      AND ($4::text IS NULL OR strpos(lower(concat_ws(' ', s.name, s.community_name, s.subdivision_code,
        s.country_code, r.latitude, r.longitude)), lower($4)) > 0)
      AND ($5::date IS NULL OR r.observed_on >= $5)
      AND ($6::date IS NULL OR r.observed_on <= $6)
      AND ($9::bigint IS NULL OR f.initiative_id = $9)
    ORDER BY r.observed_on DESC, f.entry_id DESC${photoOrder} LIMIT $7 OFFSET $8
  `, [filters.recorder, filters.status, filters.pillar, filters.location, filters.after, filters.before, limit, offset,
    filters.initiative ?? null]);
  return rows;
}

async function visitTotals() {
  const { rows } = await getPool().query(`
    SELECT 'inquiries' AS metric, dimension, bucket, count(*) AS count
    FROM inquiry
    CROSS JOIN LATERAL (VALUES
      ('type', inquiry_type),
      ('month', to_char(submitted_at AT TIME ZONE 'Pacific/Guadalcanal', 'YYYY-MM'))
    ) breakdown(dimension, bucket)
    GROUP BY dimension, bucket
    UNION ALL
    SELECT 'visits' AS metric, dimension, bucket, count(*) AS count
    ${visitRevision}
    CROSS JOIN LATERAL (VALUES
      ('type', f.entry_type),
      ('month', to_char(r.observed_on, 'YYYY-MM')),
      ('status', coalesce(review.decision, 'pending'))
    ) breakdown(dimension, bucket)
    WHERE f.entry_type IN ${recordedTypes} AND f.field_archived_at IS NULL
    GROUP BY dimension, bucket
  `);

  const totals = {
    inquiries: 0n,
    visits: 0n,
    breakdowns: { inquiries: { type: [], month: [] }, visits: { type: [], month: [], status: [] } },
  };
  for (const { metric, dimension, bucket, count } of rows) {
    totals.breakdowns[metric][dimension].push({ bucket, count });
    if (dimension === 'type') totals[metric] += BigInt(count);
  }
  return totals;
}

async function visitOptions() {
  const [initiatives, sites, pillars] = await Promise.all([
    getPool().query('SELECT initiative_id, initiative_kind, name FROM initiative WHERE crm_archived_at IS NULL ORDER BY name'),
    getPool().query("SELECT site_id, name FROM site WHERE country_code = 'SB' ORDER BY name"),
    getPool().query('SELECT pillar_code, label FROM pillar ORDER BY label'),
  ]);
  return { initiatives: initiatives.rows, sites: sites.rows, pillars: pillars.rows };
}

async function getVisit(id, recorderId, includeConsent = false) {
  const { rows: [visit] } = await getPool().query(`
    SELECT f.entry_id, f.entry_type, f.public_revision_id, f.field_archived_at, i.name AS initiative, s.name AS site,
      sm.people_served, bm.employees, bm.hours, bm.monthly_revenue, bm.currency_code, bm.reporting_month::text,
           recorder.email_display AS recorder, r.revision_id, r.observed_on::text AS observed_on,
           r.latitude, r.longitude, r.note, review.review_id,
           COALESCE(review.decision, 'pending') AS status,
           ARRAY(SELECT p.label FROM entry_revision_pillar rp JOIN pillar p USING (pillar_code)
                 WHERE rp.revision_id = r.revision_id ORDER BY p.label) AS pillars
    ${visitRevision}
    LEFT JOIN service_metrics sm ON sm.revision_id=r.revision_id
    LEFT JOIN business_metrics bm ON bm.revision_id=r.revision_id
    WHERE f.entry_type IN ${recordedTypes} AND f.entry_id=$1
      AND ($2::bigint IS NULL OR f.recorder_id = $2)
  `, [id, recorderId]);
  if (!visit) throw httpError(404, 'Visit not found.');
  visit.photos = (await getPool().query(`
    SELECT p.item_id, p.alt_text, p.withdrawn_at IS NOT NULL AS withdrawn,
      p.identifiable_people_present, (SELECT count(*) FROM item_consent c WHERE c.item_id = p.item_id) AS consents
    FROM publication_item p JOIN visit_photo vp USING (item_id)
    WHERE p.revision_id = $1 ORDER BY p.item_id
  `, [visit.revision_id])).rows;
  if (includeConsent && visit.photos.length) {
    const { rows } = await getPool().query(`
      SELECT c.item_id, s.private_name, c.consent_giver_name, c.consent_giver_role, c.granted_at,
        c.field_signature,c.consent_statement
      FROM item_consent c JOIN consent_subject s USING (subject_id)
      WHERE c.item_id = ANY($1::uuid[]) ORDER BY c.granted_at, c.consent_id
    `, [visit.photos.map(photo => photo.item_id)]);
    for (const photo of visit.photos) photo.consentRecords = rows.filter(row => row.item_id === photo.item_id);
  }
  if (includeConsent && !visit.field_archived_at) visit.conflicts = await listConflicts(visit.entry_id);
  return visit;
}

function coordinate(raw, label, limit) {
  if (typeof raw !== 'string' || !/^-?\d{1,3}(?:\.\d{1,6})?$/.test(raw) || Math.abs(Number(raw)) > limit) {
    throw httpError(400, `Enter a valid ${label} with up to six decimal places.`);
  }
  return raw;
}

function validVisitJpeg(jpeg) {
  if (jpeg.length < 4 || jpeg.length > 250000 || jpeg.readUInt16BE(0) !== 0xffd8
      || jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9) return false;
  let boundedImage = false;
  let offset = 2;
  const frameMarkers = new Set([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf]);
  while (offset < jpeg.length) {
    const markerStart = offset;
    if (jpeg[offset] !== 0xff) return false;
    while (offset < jpeg.length && jpeg[offset] === 0xff) offset++;
    if (offset >= jpeg.length) return false;
    const marker = jpeg[offset++];
    if (marker === 0xd9) return boundedImage && offset === jpeg.length;
    if (marker === 0x00 || marker === 0xd8) return false;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > jpeg.length) return false;
    const length = jpeg.readUInt16BE(offset);
    if (length < 2 || offset + length > jpeg.length) return false;
    if (frameMarkers.has(marker)) {
      if (boundedImage || length < 8) return false;
      const height = jpeg.readUInt16BE(offset + 3);
      const width = jpeg.readUInt16BE(offset + 5);
      if (width < 1 || width > 1200 || height < 1 || height > 1200) return false;
      boundedImage = true;
    }
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      // Permit only the non-sensitive JFIF header; reject EXIF/GPS and other metadata.
      if (marker !== 0xe0 || length !== 16 || jpeg.toString('ascii', offset + 2, offset + 7) !== 'JFIF\0') return false;
    }
    offset += length;
    if (marker !== 0xda) continue;
    if (!boundedImage) return false;
    let foundNextMarker = false;
    while (offset < jpeg.length) {
      if (jpeg[offset] !== 0xff) { offset++; continue; }
      const scanMarkerStart = offset;
      while (offset < jpeg.length && jpeg[offset] === 0xff) offset++;
      if (offset >= jpeg.length) return false;
      const scanMarker = jpeg[offset];
      if (scanMarker === 0x00 || (scanMarker >= 0xd0 && scanMarker <= 0xd7)) { offset++; continue; }
      offset = scanMarkerStart;
      foundNextMarker = true;
      break;
    }
    if (!foundNextMarker || offset <= markerStart) return false;
  }
  return false;
}

function parsePhotos(raw) {
  if (raw == null || raw === '') return [];
  let photos;
  try { photos = JSON.parse(raw); } catch { throw httpError(400, 'Attach the visit photos again.'); }
  if (!Array.isArray(photos) || photos.length > 3) throw httpError(400, 'Attach up to three photos.');
  return photos.map(photo => {
    if (!photo || typeof photo.jpeg !== 'string' || photo.jpeg.length > 333336
        || !/^[a-z0-9+/]+={0,2}$/i.test(photo.jpeg)) throw httpError(400, 'Attach a valid photo.');
    const jpeg = Buffer.from(photo.jpeg, 'base64');
    if (jpeg.toString('base64') !== photo.jpeg || !validVisitJpeg(jpeg)) {
      throw httpError(400, 'Attach a compressed JPEG photo of up to 250 KB.');
    }
    const alt = input(photo.alt, 'photo description', 250);
    if (photo.confirmed !== true || typeof photo.identifiable !== 'boolean'
        || !Array.isArray(photo.people) || photo.people.length > 30
        || photo.identifiable !== (photo.people.length > 0)) {
      throw httpError(400, 'Confirm whether the photo shows identifiable people and record everyone’s consent.');
    }
    const people = photo.people.map(person => {
      if (!person || typeof person.minor !== 'boolean'
          || !['self', 'guardian', 'authorized_representative'].includes(person.role)
          || (person.minor && person.role !== 'guardian')) {
        throw httpError(400, 'Children require consent from a parent or guardian.');
      }
      const subject = input(person.subject, 'name of the person shown', 200);
      const giver = person.role === 'self' ? subject : input(person.giver, 'consent giver’s name', 200);
      const granted = input(person.granted, 'consent date and time', 24);
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(granted) || granted.startsWith('0000')) {
        throw httpError(400, 'Enter the date and time consent was given.');
      }
      const time = new Date(granted + ':00+11:00');
      const local = new Date(time.getTime() + 11 * 3600000);
      if (!Number.isFinite(time.getTime()) || time > new Date() || local.toISOString().slice(0, 16) !== granted) {
        throw httpError(400, 'Enter a valid consent time in the Solomon Islands that has already occurred.');
      }
      return { subject, giver, minor: person.minor, role: person.role, time };
    });
    return { jpeg, alt, people, name: photoName(photo.name) };
  });
}

async function savePhotos(client, revisionId, photos) {
  for (const photo of photos) {
    const id = randomUUID();
    await client.query(`
      INSERT INTO publication_item (item_id, revision_id, item_type, storage_key,
          alt_text, identifiable_people_present, consent_review_complete)
      VALUES ($1, $2, 'photo', $3, $4, $5, true)
    `, [id, revisionId, 'visit-photo/' + id, photo.alt, photo.people.length > 0]);
    await insertVisitPhoto(client, id, photo.jpeg, photo.name ?? `Photo-${id}.jpg`);
    for (const person of photo.people) {
      const { rows: [subject] } = await client.query(`
        INSERT INTO consent_subject (private_name, requires_guardian) VALUES ($1, $2) RETURNING subject_id
      `, [person.subject, person.minor]);
      await client.query(`
        INSERT INTO item_consent (item_id, subject_id, consent_giver_name, consent_giver_role, granted_at)
        VALUES ($1, $2, $3, $4, $5)
      `, [id, subject.subject_id, person.giver, person.role, person.time]);
    }
  }
}

async function saveVisit(body, staffId) {
  const id = body.entry_id;
  if (!isVisitId(id)) throw httpError(400, 'Open a new visit form and try again.');
  const observed = input(body.observed_on, 'visit date', 10);
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(observed) && Date.parse(observed);
  if (!Number.isFinite(parsed) || observed.startsWith('0000') || new Date(parsed).toISOString().slice(0, 10) !== observed) {
    throw httpError(400, 'Enter a valid visit date.');
  }
  const latitude = coordinate(body.latitude, 'latitude', 90);
  const longitude = coordinate(body.longitude, 'longitude', 180);
  const note = input(body.note, 'visit note', 2000, false);
  const photos = parsePhotos(body.photos);
  const initiativeId = recordId(body.initiative_id);
  const siteId = body.site_id ? recordId(body.site_id) : null;
  const pillars = Array.isArray(body.pillars) ? [...new Set(body.pillars)] : [body.pillars].filter(Boolean);
  if (!pillars.length || pillars.length > 20 || pillars.some(code => !/^[a-z_]{1,50}$/.test(code))) {
    throw httpError(400, 'Choose at least one pillar.');
  }
  return transaction(async client => {
    const inserted = await client.query(`
      INSERT INTO field_entry (entry_id, initiative_id, recorder_id, entry_type, recorder_role_at_visit)
      SELECT $1, i.initiative_id, staff.staff_id, 'visit', staff.role
      FROM initiative i CROSS JOIN staff_user staff
      WHERE i.initiative_id = $2 AND i.crm_archived_at IS NULL AND staff.staff_id = $3 AND staff.active AND staff.role <> 'viewer'
      FOR SHARE OF i
      ON CONFLICT (entry_id) DO NOTHING
    `, [id, initiativeId, staffId]);
    if (!inserted.rowCount) {
      const existing = await client.query(`
        SELECT 1 FROM field_entry WHERE entry_id = $1 AND recorder_id = $2 AND entry_type = 'visit'
      `, [id, staffId]);
      if (existing.rowCount) return id;
      throw httpError(400, 'Choose a valid project or business.');
    }
    if (siteId && !(await client.query("SELECT 1 FROM site WHERE site_id = $1 AND country_code = 'SB'", [siteId])).rowCount) {
      throw httpError(400, 'Choose a valid site.');
    }
    const revisionId = randomUUID();
    await client.query(`
      INSERT INTO entry_revision (revision_id, entry_id, author_id, site_id, observed_on, latitude, longitude, note)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `, [revisionId, id, staffId, siteId, observed, latitude, longitude, note]);
    const selected = await client.query(`
      INSERT INTO entry_revision_pillar (revision_id, pillar_code)
      SELECT $1, pillar_code FROM pillar WHERE pillar_code = ANY($2::text[])
    `, [revisionId, pillars]);
    if (selected.rowCount !== pillars.length) throw httpError(400, 'Choose valid pillars.');
    await savePhotos(client, revisionId, photos);
    await client.query(`
      INSERT INTO audit_event (actor_id, action, resource_type, resource_key)
      VALUES ($1, 'visit_created', 'field_entry', $2)
    `, [staffId, id]);
    return id;
  });
}

// Check the revision and prior review from the form under a row lock to catch a decision made on
// stale data.
async function reviewVisit(id, body, staffId) {
  const { decision, revision_id: revisionId, review_id: reviewId } = body;
  if (!Object.hasOwn(visitStatuses, decision) || !isVisitId(revisionId)
      || typeof reviewId !== 'string' || (reviewId && !/^\d{1,19}$/.test(reviewId))) {
    throw httpError(400, 'Choose a valid visit status.');
  }
  return transaction(async client => {
    const locked = await client.query(`SELECT entry_id FROM field_entry WHERE entry_id=$1 AND entry_type IN ${recordedTypes}
      AND field_archived_at IS NULL FOR UPDATE`, [id]);
    if (!locked.rowCount) throw httpError(404, 'Visit not found.');
    const { rows: [current] } = await client.query(`
      SELECT r.revision_id, f.public_revision_id, review.review_id, COALESCE(review.decision, 'pending') AS status
      ${visitRevision} WHERE f.entry_id = $1
    `, [id]);
    if (current.revision_id !== revisionId || (current.review_id || '') !== reviewId) {
      throw httpError(409, 'This visit changed since you opened it. Review the current visit before trying again.');
    }
    if (decision === 'approved' && (await client.query("SELECT 1 FROM entry_revision WHERE entry_id=$1 AND field_sync_state='conflict' LIMIT 1", [id])).rowCount) {
      throw httpError(409, 'Resolve the conflicting versions before approving this entry.');
    }
    if (current.status === decision && (decision !== 'approved' || current.public_revision_id === revisionId)) return;
    await client.query('INSERT INTO entry_review (revision_id, reviewer_id, decision) VALUES ($1, $2, $3)', [revisionId, staffId, decision]);
    // The public site follows the explicit revision pointer. A decision on a newer revision can
    // leave an older approved revision public.
    if (decision === 'approved' || current.public_revision_id === revisionId) {
      const publicRevision = decision === 'approved' ? revisionId : null;
      await client.query('UPDATE field_entry SET public_revision_id = $2 WHERE entry_id = $1', [id, publicRevision]);
    }
    await client.query(`
      INSERT INTO audit_event (actor_id, action, resource_type, resource_key, change_detail)
      VALUES ($1, 'visit_reviewed', 'field_entry', $2, $3::jsonb)
    `, [staffId, id, { before: current.status, after: decision, revision_id: revisionId }]);
  });
}

async function readPhoto(id, staff) {
  const { rows: [photo] } = staff
    ? await getPool().query(`
      SELECT vp.jpeg FROM visit_photo vp JOIN publication_item p USING (item_id)
      JOIN entry_revision r USING (revision_id) JOIN field_entry f USING (entry_id)
      WHERE p.item_id = $1 AND p.withdrawn_at IS NULL AND f.entry_type IN ${recordedTypes}
        AND ($2::bigint IS NULL OR f.recorder_id = $2)
    `, [id, staff.recorderId])
    : await getPool().query('SELECT jpeg FROM public_visit_photo WHERE item_id = $1', [id]);
  if (!photo) throw httpError(404, 'Photo not found.');
  return photo.jpeg;
}

// Withdraw all copies of the original photo on this entry, including copies carried into later
// revisions.
async function withdrawPhoto(entryId, itemId, staffId) {
  await transaction(async client => {
    await client.query('SELECT entry_id FROM field_entry WHERE entry_id=$1 FOR UPDATE', [entryId]);
    const result = await client.query(`
      UPDATE publication_item p SET withdrawn_at=now()
      FROM entry_revision rev
      WHERE p.revision_id=rev.revision_id AND rev.entry_id=$2 AND p.withdrawn_at IS NULL
        AND coalesce(p.original_photo_id,p.item_id)=(
          SELECT coalesce(s.original_photo_id,s.item_id) FROM publication_item s
          JOIN visit_photo USING(item_id) JOIN entry_revision r ON r.revision_id=s.revision_id
          WHERE s.item_id=$1 AND r.entry_id=$2
        )
    `, [itemId, entryId]);
    if (!result.rowCount) return;
    await client.query(`
      INSERT INTO audit_event (actor_id, action, resource_type, resource_key, change_detail)
      VALUES ($1, 'visit_photo_withdrawn', 'publication_item', $2, $3::jsonb)
    `, [staffId, itemId, { entry_id: entryId }]);
  });
}

async function listConflicts(id) {
  const { rows } = await getPool().query(`
    SELECT r.revision_id,r.observed_on::text,s.name AS site,r.latitude,r.longitude,r.note,
      sm.people_served,bm.employees,bm.hours,bm.monthly_revenue,bm.currency_code,bm.reporting_month::text,
      u.email_display AS recorder,
      ARRAY(SELECT p.label FROM entry_revision_pillar rp JOIN pillar p USING(pillar_code)
            WHERE rp.revision_id=r.revision_id ORDER BY p.label) AS pillars,
      coalesce((SELECT json_agg(json_build_object('id',p.item_id,'alt',p.alt_text))
        FROM publication_item p JOIN visit_photo USING(item_id)
        WHERE p.revision_id=r.revision_id AND p.withdrawn_at IS NULL),'[]'::json) AS photos
    FROM entry_revision r JOIN staff_user u ON u.staff_id=r.author_id LEFT JOIN site s USING(site_id)
    LEFT JOIN service_metrics sm USING(revision_id) LEFT JOIN business_metrics bm USING(revision_id)
    WHERE r.entry_id=$1 AND r.field_sync_state='conflict' ORDER BY r.received_at
  `,[id]);
  return rows;
}

// A promoted conflict becomes the current revision for review. The public revision stays in place.
async function resolveConflict(entryId, revisionId, keep, staffId) {
  if (!isVisitId(revisionId) || !['current','incoming'].includes(keep)) {
    throw httpError(400, 'Choose one of the recorded versions.');
  }
  return transaction(async db => {
    const locked = await db.query('SELECT entry_id FROM field_entry WHERE entry_id=$1 FOR UPDATE', [entryId]);
    const result = locked.rowCount && await db.query(
      `UPDATE entry_revision SET field_sync_state=$3,
         field_sync_promoted_at=CASE WHEN $3='accepted' THEN now() ELSE NULL END
       WHERE entry_id=$1 AND revision_id=$2 AND field_sync_state='conflict'`,
      [entryId,revisionId,keep === 'incoming' ? 'accepted' : 'discarded']
    );
    if (!result?.rowCount) throw httpError(409, 'This conflict has already been reviewed.');
    await db.query(
      "INSERT INTO audit_event (actor_id,action,resource_type,resource_key,change_detail) VALUES ($1,'field_conflict_resolved','field_entry',$2,$3)",
      [staffId,entryId,{ revisionId, keep }]
    );
  });
}

module.exports = { browseVisits, currentVisitRevision, getVisit, isVisitId, listVisits, readPhoto, resolveConflict, reviewVisit, saveVisit,
  validVisitJpeg, visitOptions, visitStatuses, visitTotals, withdrawPhoto };
