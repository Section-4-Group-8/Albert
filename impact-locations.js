const { getPool } = require('./db');
const { mediaUrl } = require('./site-data');

// Combine published visit and CRM locations. Headcounts and service totals are scoped to the
// initiative, so multiple pins for it share the same figures.
module.exports = async function getImpactLocations(type = null, initiativeId = null) {
  // Prefer the CRM pin for duplicate locations and prefer profile photos in the gallery.
  // Use the latest headcount as a snapshot and sum people served across published visits.
  const { rows } = await getPool().query(`
    WITH recorded_locations AS (
      SELECT m.id::text, f.initiative_id, m.type, m.name, m.place, m.latitude, m.longitude, m.description,
             m.photo_storage_key, 1 AS source
      FROM public_impact_locations m JOIN field_entry f ON f.entry_id = m.id
      UNION ALL
      SELECT 'business-' || initiative_id, initiative_id, 'business', name, place, latitude, longitude, description,
             NULL, 0 FROM public_crm_business_location
      UNION ALL
      SELECT 'project-' || initiative_id, initiative_id, 'project', name, place, latitude, longitude, description,
             NULL, 0 FROM public_crm_project_location
    ), map_locations AS (
      SELECT * FROM recorded_locations
      UNION ALL
      SELECT 'business-' || b.initiative_id, b.initiative_id, 'business', b.name, 'Solomon Islands',
             NULL, NULL, b.description, NULL, 0
      FROM public_business_profile b
      WHERE NOT EXISTS (SELECT 1 FROM recorded_locations l WHERE l.initiative_id = b.initiative_id)
    ), locations AS (
      SELECT DISTINCT ON (initiative_id, place, latitude, longitude) * FROM map_locations
      WHERE ($1::text IS NULL OR type = $1)
        AND ($2::bigint IS NULL OR initiative_id = $2)
      ORDER BY initiative_id, place, latitude, longitude, source, (photo_storage_key IS NULL), id
    ), mapped AS (
      SELECT DISTINCT initiative_id, type FROM locations
    ), published_metrics AS (
      SELECT m.initiative_id, r.revision_id, r.observed_on, r.received_at
      FROM mapped m
      JOIN field_entry f USING (initiative_id)
      JOIN entry_revision r ON r.revision_id = f.public_revision_id
      WHERE f.field_archived_at IS NULL
    ), service_totals AS (
      SELECT r.initiative_id, sum(s.people_served) AS people_served
      FROM published_metrics r JOIN service_metrics s USING (revision_id)
      GROUP BY r.initiative_id
    ), latest_employment AS (
      SELECT DISTINCT ON (r.initiative_id) r.initiative_id, b.employees
      FROM published_metrics r JOIN business_metrics b USING (revision_id)
      WHERE b.employees IS NOT NULL
      ORDER BY r.initiative_id, b.reporting_month DESC, r.observed_on DESC, r.received_at DESC, r.revision_id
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
    SELECT l.id, l.initiative_id, l.type, l.name, l.place, l.latitude, l.longitude, b.initiative_id AS business_id,
           COALESCE(profile.content, b.description, l.description, l.name) AS description,
           l.photo_storage_key, g.photos, s.people_served, e.employees
    FROM locations l
    LEFT JOIN public_business_profile b ON l.type = 'business' AND b.initiative_id = l.initiative_id
    LEFT JOIN public_section_version profile ON profile.slug = 'business-' || b.initiative_id AND profile.section_key = 'profile'
    LEFT JOIN galleries g ON g.initiative_id = l.initiative_id
    LEFT JOIN service_totals s ON s.initiative_id = l.initiative_id
    LEFT JOIN latest_employment e ON e.initiative_id = l.initiative_id
    ORDER BY l.name, l.place, l.id
  `, [type, initiativeId]);
  return {
    demo: false,
    locations: rows.map(({ initiative_id, photos, photo_storage_key, latitude, longitude, business_id, people_served, employees, ...location }) => {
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
        initiativeId: initiative_id,
        stats: { peopleServed: people_served, employees },
        ...(business_id ? { profileUrl: `/businesses/${business_id}` } : {}),
        ...(location.type === 'project' ? { profileUrl: `/projects/${initiative_id}` } : {}),
        photos: gallery,
        ...(gallery.length ? { photo: gallery[0] } : {}),
      };
    }),
  };
};
