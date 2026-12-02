const { getPool } = require('./db');
const { mediaUrl } = require('./site-data');

module.exports = async function getImpactLocations() {
  const { rows } = await getPool().query(`
    SELECT id, type, name, place, latitude, longitude, description, photo_storage_key, photo_alt
    FROM public_impact_locations
    ORDER BY name, place, id
  `);
  return {
    demo: false,
    locations: rows.map(({ photo_storage_key, photo_alt, latitude, longitude, ...location }) => {
      const url = mediaUrl(photo_storage_key);
      return {
        ...location, latitude: Number(latitude), longitude: Number(longitude),
        ...(url ? { photo: { url, alt: photo_alt } } : {}),
      };
    }),
  };
};
