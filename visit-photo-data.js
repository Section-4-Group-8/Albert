const { httpError } = require('./request-errors');

function photoName(value) {
  // Older offline entries do not carry a name.
  if (value == null) return undefined;
  const name = typeof value === 'string' ? value.normalize('NFC').trim() : '';
  if (!name || name.length > 120 || /[\\/\p{Cc}]/u.test(name)) {
    throw httpError(400, 'Enter a photo name of 1 to 120 characters without slashes or control characters.');
  }
  return name;
}

async function insertVisitPhoto(client, id, jpeg, name) {
  try {
    await client.query('INSERT INTO visit_photo (item_id, jpeg, photo_name) VALUES ($1, $2, $3)', [id, jpeg, name]);
  } catch (error) {
    if (error.code === '23505' && error.constraint === 'visit_photo_name_unique') {
      throw httpError(400, `The photo name “${name}” is already in use. Rename it and submit again.`);
    }
    throw error;
  }
}

module.exports = { photoName, insertVisitPhoto };
