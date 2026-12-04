const { getPool } = require('./db');
const getImpactLocations = require('./impact-locations');
const { displayDate, escapeHtml, impactStat, mediaUrl, paragraphs, photos, publishedSections, sectionMarkup } = require('./site-data');

// Public business profiles come from the published database view. Project cards and profiles draw
// from public map locations.
async function businesses(id = null) {
  const { rows } = await getPool().query(`
    SELECT initiative_id, name, description, started_on::text, sustainability_progress, employees, reporting_month::text
    FROM public_business_profile
    WHERE ($1::bigint IS NULL OR initiative_id = $1)
    ORDER BY name, initiative_id
  `, [id]);
  return rows;
}

async function cards() {
  const { rows } = await getPool().query(`
    SELECT b.initiative_id, b.name,
      COALESCE((SELECT content FROM public_section_version p
        WHERE p.slug = 'business-' || b.initiative_id AND p.section_key = 'profile'), b.description) AS description,
      a.storage_key
    FROM public_business_profile b
    LEFT JOIN LATERAL (
      SELECT storage_key FROM (
        SELECT storage_key, 0 AS source, position, photo_key AS key
        FROM public_business_photo WHERE initiative_id = b.initiative_id
        UNION ALL
        SELECT asset.storage_key, 1, 0, asset.item_id::text
        FROM public_section_version p JOIN public_section_asset asset USING (version_id)
        WHERE p.slug = 'business-' || b.initiative_id AND p.section_key = 'gallery' AND asset.item_type = 'photo'
      ) gallery ORDER BY source, position, key LIMIT 1
    ) a ON true ORDER BY b.name, b.initiative_id
  `);
  return rows.map(profile => {
    const image = mediaUrl(profile.storage_key);
    return `<li><a class="profile-card" href="/businesses/${profile.initiative_id}">
      <div class="profile-card-heading"><h2>${escapeHtml(profile.name)}</h2></div>
      ${image ? `<img src="${escapeHtml(image)}" alt="" loading="lazy">` : ''}
      <div class="profile-card-copy">${paragraphs(profile.description)}
        <span class="profile-card-link" aria-hidden="true">View profile</span>
      </div>
    </a></li>`;
  }).join('');
}

async function projectCards() {
  const { locations } = await getImpactLocations('project');
  const projects = new Map();
  for (const location of locations) {
    const { initiativeId } = location;
    if (!projects.has(initiativeId) || isCrmProjectLocation(location)) projects.set(initiativeId, location);
  }
  return Array.from(projects.values(), project => {
    const image = project.photo;
    return `<li><a class="profile-card profile-project-card" href="${escapeHtml(project.profileUrl)}">
      <div class="profile-card-heading"><h3>${escapeHtml(project.name)}</h3></div>
      ${image ? `<img src="${escapeHtml(image.url)}" alt="${escapeHtml(image.alt)}" loading="lazy">` : ''}
      <div class="profile-card-copy">
        ${project.place ? `<p class="profile-project-place">${escapeHtml(project.place)}</p>` : ''}
        ${paragraphs(project.description)}
        <span class="profile-card-link" aria-hidden="true">View profile</span>
      </div>
    </a></li>`;
  }).join('');
}

function isCrmProjectLocation(location) {
  return location.id === `project-${location.initiativeId}`;
}

async function projectProfile(id) {
  const { locations } = await getImpactLocations('project', id);
  const primary = locations.find(isCrmProjectLocation) ?? locations[0];
  if (!primary) return null;
  return { ...primary, places: [...new Set(locations.map(location => location.place).filter(Boolean))] };
}

function renderProjectProfile(template, project) {
  const gallery = project.photos.map(({ url, alt }) =>
    `<figure><img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" loading="lazy"></figure>`).join('');
  const stats = [];
  if (project.stats.peopleServed != null) stats.push(impactStat('People served', project.stats.peopleServed, 'Across approved field reports.'));
  if (project.stats.employees != null) stats.push(impactStat('People employed', project.stats.employees, 'Latest published headcount.'));
  const values = {
    name: escapeHtml(project.name),
    description: paragraphs(project.description),
    gallery: gallery ? `<div class="profile-photo" aria-label="Project photos">${gallery}</div>` : '',
    details: [
      project.places.length ? `<section class="profile-detail"><h2>Locations</h2>
        <ul>${project.places.map(place => `<li>${escapeHtml(place)}</li>`).join('')}</ul></section>` : '',
      stats.length ? `<section class="profile-detail"><h2>Impact stats</h2><dl class="impact-stats">${stats.join('')}</dl></section>` : '',
    ].join(''),
  };
  return template.replace(/{{(\w+)}}/g, (_, key) => values[key]);
}

async function renderProfile(template, profile, preview) {
  const sections = preview?.sections ?? await publishedSections('business-' + profile.initiative_id);
  const team = sections.get('people');
  const description = sections.get('profile')?.content ?? profile.description;
  const progress = sections.get('progress')?.content ?? profile.sustainability_progress;
  const { rows: crmPhotos } = await getPool().query(`SELECT 'photo' AS item_type, storage_key, alt_text
    FROM public_business_photo WHERE initiative_id = $1 ORDER BY position`, [profile.initiative_id]);
  const galleryAssets = [...crmPhotos, ...(sections.get('gallery')?.assets ?? [])];
  const gallery = photos([...new Map(galleryAssets.map(asset => [asset.storage_key, asset])).values()]);
  const values = {
    name: escapeHtml(profile.name),
    description: sections.has('profile') ? sectionMarkup(sections.get('profile')) : paragraphs(description),
    startDate: escapeHtml(profile.started_on),
    startLabel: displayDate(profile.started_on),
    team: team ? sectionMarkup(team) : '',
    people: profile.employees == null ? '' : `<dl class="impact-stats">${impactStat('People employed',
      profile.employees, `Reported in ${displayDate(profile.reporting_month, true)}.`)}</dl>`,
    gallery: gallery ? `<div class="profile-photo" aria-label="Business photos">${gallery}</div>` : '',
    progress: sections.has('progress') ? sectionMarkup(sections.get('progress'))
      : progress ? paragraphs(progress) : '<p>Progress has yet to be published.</p>',
  };
  if (preview) {
    for (const [slot, key] of Object.entries({ description: 'profile', progress: 'progress', team: 'people', gallery: 'gallery' })) {
      values[slot] = preview.decorate(key, values[slot]);
    }
  }
  return template.replace(/{{(\w+)}}/g, (_, key) => values[key] ?? '');
}

module.exports = { businesses, cards, projectCards, projectProfile, renderProfile, renderProjectProfile };
