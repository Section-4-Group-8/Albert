const { randomUUID } = require('node:crypto');
const { getPool } = require('../db');
const { httpError, input, mediaUrl, recordId, transaction } = require('../site-data');
const { validVisitJpeg } = require('../admin-visit-data');
const { photoName } = require('../visit-photo-data');
const { date, uuid } = require('./rules');

const businessFields = `i.initiative_id, i.name, b.started_on::text, b.description, b.sustainability_progress,
  b.map_place, b.map_latitude, b.map_longitude, COALESCE(b.crm_published, false) AS crm_published,
  COALESCE(b.crm_revision, 0) AS revision, live.initiative_id IS NOT NULL AS is_public,
  live.employees, live.reporting_month::text`;
const businessTables = `FROM initiative i LEFT JOIN business_profile b USING (initiative_id)
  LEFT JOIN public_business_profile live USING (initiative_id)`;

async function list(limit, offset) {
  const { rows } = await getPool().query(`SELECT ${businessFields}, COALESCE(b.map_place, location.place) AS location
    ${businessTables}
    LEFT JOIN LATERAL (
      SELECT m.place FROM field_entry f JOIN public_impact_locations m ON m.id = f.entry_id
      JOIN entry_revision r ON r.revision_id = f.public_revision_id
      WHERE f.initiative_id = i.initiative_id ORDER BY r.observed_on DESC, f.entry_id LIMIT 1
    ) location ON true
    WHERE i.initiative_kind = 'business' ORDER BY i.name, i.initiative_id LIMIT $1 OFFSET $2`, [limit, offset]);
  return rows;
}

function photoOption(row) {
  const url = row.upload_id ? `/admin/crm/api/business-photos/${row.upload_id}` : mediaUrl(row.storage_key);
  return { key: row.photo_key, name: row.photo_name, alt: row.alt_text, url };
}

async function detail(id) {
  const { rows: [business] } = await getPool().query(`SELECT ${businessFields},
    COALESCE(gallery.photos, '[]'::json) AS photos ${businessTables}
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object('photo_key', p.photo_key, 'upload_id', p.upload_id,
        'photo_name', p.photo_name, 'alt_text', p.alt_text, 'storage_key', p.storage_key) ORDER BY bph.position) AS photos
      FROM business_photo bph JOIN business_photo_library p
        ON p.photo_key = COALESCE('visit:' || bph.item_id, 'upload:' || bph.upload_id)
      WHERE bph.initiative_id = i.initiative_id
    ) gallery ON true
    WHERE i.initiative_kind = 'business' AND i.initiative_id = $1`, [id]);
  if (!business) throw httpError(404, 'Business not found.');
  return { ...business, photos: business.photos.map(photoOption).filter(photo => photo.url) };
}

async function library(limit, offset) {
  const { rows } = await getPool().query(`SELECT photo_key, upload_id, photo_name, alt_text, storage_key
    FROM business_photo_library ORDER BY photo_name, photo_key LIMIT $1 OFFSET $2`, [limit, offset]);
  return rows.map(photoOption);
}

async function readUpload(id, publicOnly = false) {
  const { rows: [photo] } = publicOnly
    ? await getPool().query('SELECT jpeg FROM public_business_photo WHERE upload_id = $1 LIMIT 1', [id])
    : await getPool().query('SELECT jpeg FROM business_photo_upload WHERE upload_id = $1', [id]);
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
  if (!Array.isArray(photos) || !Array.isArray(uploads) || uploads.length > 3 || photos.length + uploads.length > 30) {
    throw httpError(400, 'Attach up to 30 photos in total and upload up to 3 at a time.');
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

async function save(id, body, actorId) {
  const name = input(body.name, 'business name', 160);
  const started = date(body.started_on);
  const description = input(body.description, 'business description', 6000);
  const progress = input(body.sustainability_progress, 'sustainability progress', 6000, false);
  const place = input(body.map_place, 'map location', 180, false);
  const latitude = coordinate(body.map_latitude, 'latitude', 90);
  const longitude = coordinate(body.map_longitude, 'longitude', 180);
  if ((place || latitude || longitude) && (!place || latitude === null || longitude === null)) {
    throw httpError(400, 'Enter a location name and both coordinates for a map pin.');
  }
  if (typeof body.crm_published !== 'boolean') throw httpError(400, 'Choose the business publication setting.');
  const { keys, uploads } = selections(body);
  return transaction(async client => {
    if (id) {
      const locked = await client.query(`SELECT initiative_id FROM initiative
        WHERE initiative_id = $1 AND initiative_kind = 'business' FOR UPDATE`, [recordId(id)]);
      if (!locked.rowCount) throw httpError(404, 'Business not found.');
      const { rows: [current] } = await client.query('SELECT crm_revision FROM business_profile WHERE initiative_id = $1', [id]);
      if ((current?.crm_revision ?? '0') !== body.revision) {
        throw httpError(409, 'This business changed. Reopen it before saving.');
      }
    }
    // Validate selected photos in the same transaction as the business and gallery writes.
    const { rows: available } = await client.query(`SELECT photo_key, item_id, upload_id, storage_key
      FROM business_photo_library WHERE photo_key = ANY($1::text[])`, [keys]);
    const byKey = new Map(available.filter(photo => photo.upload_id || mediaUrl(photo.storage_key))
      .map(photo => [photo.photo_key, photo]));
    if (byKey.size !== keys.length) throw httpError(409, 'A selected photo is unavailable. Reopen the business and choose again.');
    if (id) {
      await client.query('UPDATE initiative SET name = $2 WHERE initiative_id = $1', [id, name]);
    } else {
      const { rows: [business] } = await client.query(`INSERT INTO initiative (initiative_kind, name)
        VALUES ('business', $1) ON CONFLICT (initiative_kind, name) DO NOTHING RETURNING initiative_id`, [name]);
      if (!business) throw httpError(409, 'A business with this name already exists.');
      id = business.initiative_id;
    }
    await client.query(`INSERT INTO business_profile (initiative_id, started_on, description,
      sustainability_progress, map_place, map_latitude, map_longitude, crm_published, crm_revision)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1) ON CONFLICT (initiative_id) DO UPDATE SET
      started_on = EXCLUDED.started_on, description = EXCLUDED.description,
      sustainability_progress = EXCLUDED.sustainability_progress, map_place = EXCLUDED.map_place,
      map_latitude = EXCLUDED.map_latitude, map_longitude = EXCLUDED.map_longitude,
      crm_published = EXCLUDED.crm_published, crm_revision = business_profile.crm_revision + 1`,
    [id, started, description, progress, place, latitude, longitude, body.crm_published]);
    for (const photo of uploads) {
      await client.query(`INSERT INTO business_photo_upload (upload_id, photo_name, alt_text, jpeg, uploaded_by)
        VALUES ($1,$2,$3,$4,$5)`, [photo.id, photo.name, photo.alt, photo.jpeg, actorId]);
    }
    const attached = [...keys.map(key => byKey.get(key)), ...uploads.map(photo => ({ upload_id: photo.id }))];
    await client.query('DELETE FROM business_photo WHERE initiative_id = $1', [id]);
    await client.query(`INSERT INTO business_photo (initiative_id, position, item_id, upload_id)
      SELECT $1, position::integer, item_id, upload_id
      FROM unnest($2::uuid[], $3::uuid[]) WITH ORDINALITY AS photos(item_id, upload_id, position)`,
    [id, attached.map(photo => photo.item_id ?? null), attached.map(photo => photo.upload_id ?? null)]);
    await client.query(`INSERT INTO audit_event (actor_id, action, resource_type, resource_key)
      VALUES ($1, 'business_saved', 'initiative', $2)`, [actorId, id]);
    return id;
  });
}

module.exports = { detail, library, list, readUpload, save };
