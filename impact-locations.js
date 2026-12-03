const { getPool } = require('./db');
const { mediaUrl } = require('./site-data');

module.exports = async function getImpactLocations() {
  const { rows } = await getPool().query(`
    WITH map_locations AS (
      SELECT m.id::text, f.initiative_id, m.type, m.name, m.place, m.latitude, m.longitude, m.description,
             m.photo_storage_key, 1 AS source
      FROM public_impact_locations m JOIN field_entry f ON f.entry_id = m.id
      UNION ALL
      SELECT 'business-' || initiative_id, initiative_id, 'business', name, place, latitude, longitude, description,
             NULL, 0 FROM public_crm_business_location
      UNION ALL
      SELECT 'project-' || initiative_id, initiative_id, 'project', name, place, latitude, longitude, description,
             NULL, 0 FROM public_crm_project_location
    ), locations AS (
      SELECT DISTINCT ON (initiative_id, place, latitude, longitude) * FROM map_locations
      ORDER BY initiative_id, place, latitude, longitude, source, (photo_storage_key IS NULL), id
    ), mapped AS (
      SELECT DISTINCT initiative_id, type FROM locations
    ), photo_candidates AS (
      SELECT m.initiative_id, p.storage_key, p.alt_text, 0 AS source, p.position
      FROM mapped m JOIN public_business_photo p USING (initiative_id)
      WHERE m.type = 'business'
      UNION ALL
      SELECT m.initiative_id, p.storage_key, p.alt_text, 0, p.position
      FROM mapped m JOIN public_project_photo p USING (initiative_id)
      WHERE m.type = 'project'
      UNION ALL
      SELECT m.initiative_id, a.storage_key, a.alt_text, 1, 0
      FROM mapped m
      JOIN public_section_version s ON s.slug = 'business-' || m.initiative_id
      JOIN public_section_asset a USING (version_id)
      LEFT JOIN public_visit_photo live ON live.item_id = a.item_id
      WHERE m.type = 'business' AND a.item_type = 'photo'
        AND (a.storage_key NOT LIKE 'visit-photo/%' OR live.item_id IS NOT NULL)
      UNION ALL
      SELECT m.initiative_id, p.storage_key, p.alt_text, 2, 0
      FROM mapped m JOIN field_entry f USING (initiative_id)
      JOIN publication_item p ON p.revision_id = f.public_revision_id
      LEFT JOIN public_visit_photo live ON live.item_id = p.item_id
      WHERE f.field_archived_at IS NULL AND p.item_type = 'photo' AND publication_item_is_clear(p.item_id)
        AND (p.storage_key NOT LIKE 'visit-photo/%' OR live.item_id IS NOT NULL)
    ), distinct_photos AS (
      SELECT DISTINCT ON (initiative_id, storage_key) initiative_id, storage_key, alt_text, source, position
      FROM photo_candidates
      ORDER BY initiative_id, storage_key, source, position, alt_text
    ), galleries AS (
      SELECT initiative_id, json_agg(json_build_object('key', storage_key, 'alt', alt_text)
        ORDER BY source, position, storage_key) AS photos
      FROM distinct_photos GROUP BY initiative_id
    )
    SELECT l.id, l.type, l.name, l.place, l.latitude, l.longitude, b.initiative_id AS business_id,
           COALESCE(profile.content, b.description, l.description, l.name) AS description,
           l.photo_storage_key, g.photos
    FROM locations l
    LEFT JOIN public_business_profile b ON l.type = 'business' AND b.initiative_id = l.initiative_id
    LEFT JOIN public_section_version profile ON profile.slug = 'business-' || b.initiative_id AND profile.section_key = 'profile'
    LEFT JOIN galleries g ON g.initiative_id = l.initiative_id
    ORDER BY l.name, l.place, l.id
  `);
  return {
    demo: false,
    locations: rows.map(({ photos, photo_storage_key, latitude, longitude, business_id, ...location }) => {
      const gallery = [];
      const urls = new Set();
      for (const { key, alt } of photos || []) {
        const url = mediaUrl(key);
        if (!url || urls.has(url)) continue;
        urls.add(url);
        const photo = { url, alt };
        if (key === photo_storage_key) gallery.unshift(photo);
        else gallery.push(photo);
      }
      return {
        ...location, latitude: latitude == null ? null : Number(latitude), longitude: longitude == null ? null : Number(longitude),
        ...(business_id ? { profileUrl: `/businesses/${business_id}` } : {}),
        photos: gallery,
        ...(gallery.length ? { photo: gallery[0] } : {}),
      };
    }),
  };
};
