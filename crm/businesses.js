const { randomUUID } = require('node:crypto');
const { getPool } = require('../db');
const { httpError, input, mediaUrl, recordId, transaction } = require('../site-data');
const { currentVisitRevision, validVisitJpeg } = require('../admin-visit-data');
const { photoName } = require('../visit-photo-data');
const { date, uuid } = require('./rules');

const business = {
  kind: 'business', label: 'Business', profile: 'business_profile', gallery: 'business_photo',
  progress: 'sustainability_progress',
  liveJoin: 'LEFT JOIN public_business_profile live USING (initiative_id)',
  liveFields: 'live.initiative_id IS NOT NULL AS is_public',
};
const project = {
  kind: 'project', label: 'Project', profile: 'project_profile', gallery: 'project_photo', progress: 'progress',
  liveJoin: '',
  liveFields: `(COALESCE(p.crm_published, false) OR EXISTS (
    SELECT 1 FROM field_entry f WHERE f.initiative_id = i.initiative_id AND f.public_revision_id IS NOT NULL AND f.field_archived_at IS NULL
  )) AS is_public`,
};

// Business and project CRUD share the same operations through descriptors for their profile
// fields and tables.
function profileFields(type) {
  return `i.initiative_id, i.name, p.started_on::text, p.description, p.${type.progress},
    p.map_place, p.map_latitude, p.map_longitude, COALESCE(p.crm_published, false) AS crm_published,
    COALESCE(p.crm_revision, 0) AS revision, ${type.liveFields}, activity.*`;
}

function profileTables(type) {
  const businessFields = type === business ? `, metrics.employees, metrics.hours, metrics.monthly_revenue,
    metrics.currency_code, metrics.reporting_month::text` : '';
  const businessMetrics = type === business ? `LEFT JOIN LATERAL (
    SELECT m.employees, m.hours, m.monthly_revenue, m.currency_code, m.reporting_month
    FROM current_entries a JOIN business_metrics m USING (revision_id)
    ORDER BY m.reporting_month DESC, a.observed_on DESC, a.received_at DESC, a.revision_id DESC LIMIT 1
  ) metrics ON true` : '';
  return `FROM initiative i LEFT JOIN ${type.profile} p USING (initiative_id) ${type.liveJoin}
    CROSS JOIN LATERAL (
      WITH current_entries AS (
        SELECT f.entry_type, r.revision_id, r.observed_on, r.received_at
        FROM field_entry f ${currentVisitRevision}
        WHERE f.initiative_id = i.initiative_id AND f.field_archived_at IS NULL
          AND f.entry_type IN ('visit', 'people_served', 'business_metrics')
      )
      SELECT totals.*, service.people_served, service.observed_on::text AS people_served_on${businessFields}
      FROM (
        SELECT count(*) FILTER (WHERE entry_type = 'visit') AS visit_count,
               (max(observed_on) FILTER (WHERE entry_type = 'visit'))::text AS last_visit_on
        FROM current_entries
      ) totals
      LEFT JOIN LATERAL (
        SELECT m.people_served, a.observed_on
        FROM current_entries a JOIN service_metrics m USING (revision_id)
        ORDER BY a.observed_on DESC, a.received_at DESC, a.revision_id DESC LIMIT 1
      ) service ON true
      ${businessMetrics}
    ) activity`;
}

async function list(type, limit, offset) {
  const { rows } = await getPool().query(`SELECT ${profileFields(type)}, COALESCE(p.map_place, location.place) AS location
    ${profileTables(type)}
    LEFT JOIN LATERAL (
      SELECT m.place FROM field_entry f JOIN public_impact_locations m ON m.id = f.entry_id
      JOIN entry_revision r ON r.revision_id = f.public_revision_id
      WHERE f.initiative_id = i.initiative_id ORDER BY r.observed_on DESC, f.entry_id LIMIT 1
    ) location ON true
    WHERE i.initiative_kind = $1 AND i.crm_archived_at IS NULL ORDER BY i.name, i.initiative_id LIMIT $2 OFFSET $3`, [type.kind, limit, offset]);
  return rows;
}

function photoOption(row) {
  const url = row.upload_id ? `/admin/crm/api/business-photos/${row.upload_id}` : mediaUrl(row.storage_key);
  return { key: row.photo_key, name: row.photo_name, alt: row.alt_text, url };
}

async function detail(type, id) {
  const { rows: [item] } = await getPool().query(`SELECT ${profileFields(type)},
    COALESCE(gallery.photos, '[]'::json) AS photos ${profileTables(type)}
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object('photo_key', p.photo_key, 'upload_id', p.upload_id,
        'photo_name', p.photo_name, 'alt_text', p.alt_text, 'storage_key', p.storage_key) ORDER BY attachment.position) AS photos
      FROM ${type.gallery} attachment JOIN business_photo_library p
        ON p.photo_key = COALESCE('visit:' || attachment.item_id, 'upload:' || attachment.upload_id)
      WHERE attachment.initiative_id = i.initiative_id
    ) gallery ON true
    WHERE i.initiative_kind = $1 AND i.initiative_id = $2 AND i.crm_archived_at IS NULL`, [type.kind, id]);
  if (!item) throw httpError(404, `${type.label} not found.`);
  return { ...item, photos: item.photos.map(photoOption).filter(photo => photo.url) };
}

async function library(limit, offset) {
  const { rows } = await getPool().query(`SELECT photo_key, upload_id, photo_name, alt_text, storage_key
    FROM business_photo_library ORDER BY photo_name, photo_key LIMIT $1 OFFSET $2`, [limit, offset]);
  return rows.map(photoOption);
}

async function readUpload(id, publicOnly = false) {
  const { rows: [photo] } = publicOnly
    ? await getPool().query(`SELECT jpeg FROM public_business_photo WHERE upload_id = $1
      UNION ALL SELECT jpeg FROM public_project_photo WHERE upload_id = $1 LIMIT 1`, [id])
    : await getPool().query('SELECT jpeg FROM business_photo_upload WHERE upload_id = $1 AND withdrawn_at IS NULL', [id]);
  if (!photo) throw httpError(404, 'Photo not found.');
  return photo.jpeg;
}

function coordinate(value, label, max) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^-?\d{1,3}(?:\.\d{1,6})?$/.test(value) || Math.abs(Number(value)) > max) {
    throw httpError(400, `Enter a valid ${label} with up to six decimal places.`);
  }
  return value;
}

function selections(body) {
  const { photos, uploads } = body;
  if (!Array.isArray(photos) || !Array.isArray(uploads) || uploads.length > 3) {
    throw httpError(400, 'Upload up to 3 photos at a time.');
  }
  const keys = [...new Set(photos.map(key => {
    if (typeof key !== 'string' || !/^(visit|upload):/.test(key)) throw httpError(400, 'Choose a valid photo.');
    const [source, id, extra] = key.split(':');
    if (extra !== undefined) throw httpError(400, 'Choose a valid photo.');
    return `${source}:${uuid(id).toLowerCase()}`;
  }))];
  if (uploads.length && body.photoRights !== true) throw httpError(400, 'Confirm the photos are cleared for public use.');
  return { keys, uploads: uploads.map(photo => {
    if (typeof photo?.jpeg !== 'string' || photo.jpeg.length > 333336) throw httpError(400, 'Choose a valid photo.');
    const jpeg = Buffer.from(photo.jpeg, 'base64');
    if (jpeg.toString('base64') !== photo.jpeg || !validVisitJpeg(jpeg)) {
      throw httpError(400, 'Upload a compressed JPEG photo of up to 250 KB.');
    }
    return { id: randomUUID(), jpeg, name: photoName(photo.name ?? ''), alt: input(photo.alt, 'photo description', 250) };
  }) };
}

async function save(type, id, body, actorId) {
  const name = input(body.name, `${type.kind} name`, 160);
  const started = date(body.started_on);
  const description = input(body.description, `${type.kind} description`, 6000);
  const progress = input(body[type.progress], type.progress.replace('_', ' '), 6000, false);
  const place = input(body.map_place, 'map location', 180, false);
  const latitude = coordinate(body.map_latitude, 'latitude', 90);
  const longitude = coordinate(body.map_longitude, 'longitude', 180);
  if ((place || latitude || longitude) && (!place || latitude === null || longitude === null)) {
    throw httpError(400, 'Enter a location name and both coordinates for a map pin.');
  }
  if (typeof body.crm_published !== 'boolean') throw httpError(400, `Choose the ${type.kind} publication setting.`);
  if (type === project && body.crm_published && !place) {
    throw httpError(400, 'Enter a location name and both coordinates to publish this project on the Impact Map.');
  }
  const { keys, uploads } = selections(body);
  return transaction(async client => {
    if (id) {
      const locked = await client.query(`SELECT initiative_id FROM initiative
        WHERE initiative_id = $1 AND initiative_kind = $2 AND crm_archived_at IS NULL FOR UPDATE`, [recordId(id), type.kind]);
      if (!locked.rowCount) throw httpError(404, `${type.label} not found.`);
      const { rows: [current] } = await client.query(`SELECT crm_revision FROM ${type.profile} WHERE initiative_id = $1`, [id]);
      if ((current?.crm_revision ?? '0') !== body.revision) {
        throw httpError(409, `This ${type.kind} changed. Reopen it before saving.`);
      }
    }
    if (keys.length + uploads.length > 30) {
      const { rows: [gallery] } = await client.query(`SELECT count(*)::int AS count FROM ${type.gallery}
        WHERE initiative_id = $1`, [id]);
      // A merge can leave a gallery above the normal limit. Staff can still edit it.
      if (keys.length + uploads.length > gallery.count) {
        throw httpError(400, 'Attach up to 30 photos, or keep the current count for a larger merged gallery.');
      }
    }
    // Validate selected photos in the same transaction as the profile and gallery writes.
    const { rows: available } = await client.query(`SELECT photo_key, item_id, upload_id, storage_key
      FROM business_photo_library WHERE photo_key = ANY($1::text[])`, [keys]);
    const byKey = new Map(available.filter(photo => photo.upload_id || mediaUrl(photo.storage_key))
      .map(photo => [photo.photo_key, photo]));
    if (byKey.size !== keys.length) throw httpError(409, `A selected photo is unavailable. Reopen the ${type.kind} and choose again.`);
    if (id) {
      await client.query('UPDATE initiative SET name = $2 WHERE initiative_id = $1', [id, name]);
    } else {
      const { rows: [created] } = await client.query(`INSERT INTO initiative (initiative_kind, name)
        VALUES ($1, $2) ON CONFLICT (initiative_kind, name) DO NOTHING RETURNING initiative_id`, [type.kind, name]);
      if (!created) throw httpError(409, `A ${type.kind} with this name already exists.`);
      id = created.initiative_id;
    }
    await client.query(`INSERT INTO ${type.profile} (initiative_id, started_on, description,
      ${type.progress}, map_place, map_latitude, map_longitude, crm_published, crm_revision)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1) ON CONFLICT (initiative_id) DO UPDATE SET
      started_on = EXCLUDED.started_on, description = EXCLUDED.description,
      ${type.progress} = EXCLUDED.${type.progress}, map_place = EXCLUDED.map_place,
      map_latitude = EXCLUDED.map_latitude, map_longitude = EXCLUDED.map_longitude,
      crm_published = EXCLUDED.crm_published, crm_revision = ${type.profile}.crm_revision + 1`,
    [id, started, description, progress, place, latitude, longitude, body.crm_published]);
    for (const photo of uploads) {
      await client.query(`INSERT INTO business_photo_upload (upload_id, photo_name, alt_text, jpeg, uploaded_by)
        VALUES ($1,$2,$3,$4,$5)`, [photo.id, photo.name, photo.alt, photo.jpeg, actorId]);
    }
    // Write the selected and newly uploaded photos in display order within the profile
    // transaction.
    const attached = [...keys.map(key => byKey.get(key)), ...uploads.map(photo => ({ upload_id: photo.id }))];
    await client.query(`DELETE FROM ${type.gallery} WHERE initiative_id = $1`, [id]);
    await client.query(`INSERT INTO ${type.gallery} (initiative_id, position, item_id, upload_id)
      SELECT $1, position::integer, item_id, upload_id
      FROM unnest($2::uuid[], $3::uuid[]) WITH ORDINALITY AS photos(item_id, upload_id, position)`,
    [id, attached.map(photo => photo.item_id ?? null), attached.map(photo => photo.upload_id ?? null)]);
    await client.query(`INSERT INTO audit_event (actor_id, action, resource_type, resource_key)
      VALUES ($1, $2, 'initiative', $3)`, [actorId, `${type.kind}_saved`, id]);
    return id;
  });
}

function collection(type) {
  return {
    detail: id => detail(type, id),
    list: (limit, offset) => list(type, limit, offset),
    save: (id, body, actorId) => save(type, id, body, actorId),
  };
}

module.exports = { ...collection(business), projects: collection(project), library, readUpload };
