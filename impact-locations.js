const { getPool } = require('./db');
const { mediaUrl } = require('./site-data');

module.exports = async function getImpactLocations() {
  const { rows } = await getPool().query(`
    WITH map_locations AS (
      SELECT m.id::text, f.initiative_id, m.type, m.name, m.place, m.latitude, m.longitude, m.description,
             m.photo_storage_key, m.photo_alt, 1 AS source
      FROM public_impact_locations m JOIN field_entry f ON f.entry_id = m.id
      UNION ALL
      SELECT 'business-' || initiative_id, initiative_id, 'business', name, place, latitude, longitude, description,
             NULL, NULL, 0 FROM public_crm_business_location
      UNION ALL
      SELECT 'project-' || m.initiative_id, m.initiative_id, 'project', m.name, m.place, m.latitude, m.longitude,
             m.description, lead.storage_key, lead.alt_text, 0
      FROM public_crm_project_location m
      LEFT JOIN LATERAL (
        SELECT storage_key, alt_text FROM public_project_photo p
        WHERE p.initiative_id = m.initiative_id ORDER BY position LIMIT 1
      ) lead ON true
    ), locations AS (
      SELECT DISTINCT ON (initiative_id, place, latitude, longitude) * FROM map_locations
      ORDER BY initiative_id, place, latitude, longitude, source, (photo_storage_key IS NULL), id
    )
    SELECT l.id, l.type, l.name, l.place, l.latitude, l.longitude, b.initiative_id AS business_id,
           COALESCE(profile.content, b.description, l.description, l.name) AS description,
           l.photo_storage_key, l.photo_alt, lead.storage_key AS lead_key, lead.alt_text AS lead_alt,
           gallery.storage_key AS gallery_key, gallery.alt_text AS gallery_alt
    FROM locations l
    LEFT JOIN public_business_profile b ON l.type = 'business' AND b.initiative_id = l.initiative_id
    LEFT JOIN public_section_version profile ON profile.slug = 'business-' || b.initiative_id AND profile.section_key = 'profile'
    LEFT JOIN LATERAL (
      SELECT storage_key, alt_text FROM public_business_photo
      WHERE initiative_id = b.initiative_id ORDER BY position LIMIT 1
    ) lead ON true
    LEFT JOIN LATERAL (
      SELECT a.storage_key, a.alt_text FROM public_section_version p JOIN public_section_asset a USING (version_id)
      WHERE p.slug = 'business-' || b.initiative_id AND p.section_key = 'gallery' AND a.item_type = 'photo'
      ORDER BY a.item_id LIMIT 1
    ) gallery ON true
    ORDER BY l.name, l.place, l.id
  `);
  return {
    demo: false,
    locations: rows.map(({ photo_storage_key, photo_alt, lead_key, lead_alt, gallery_key, gallery_alt,
      latitude, longitude, business_id, ...location }) => {
      const photo = [[photo_storage_key, photo_alt], [lead_key, lead_alt], [gallery_key, gallery_alt]]
        .map(([key, alt]) => ({ url: mediaUrl(key), alt })).find(candidate => candidate.url);
      return {
        ...location, latitude: latitude == null ? null : Number(latitude), longitude: longitude == null ? null : Number(longitude),
        ...(business_id ? { profileUrl: `/businesses/${business_id}` } : {}),
        ...(photo ? { photo } : {}),
      };
    }),
  };
};
