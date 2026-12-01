// Sample records for the listing and profile pages. Replace these with approved SRCA data when available.
const profiles = [
  {
    slug: 'harbour-cafe-shave-ice',
    name: 'Harbour Café & Shave Ice',
    type: 'Business',
    description: 'A café that serves snacks, drinks, and shave ice while training staff in food service and daily shop operations.',
    people: 6,
    started: '2026-03',
    startedLabel: 'March 2026',
    team: 'A shift lead coaches five café staff in food preparation, customer service, and stocking. The team takes turns tracking daily sales and planning catering orders.',
    progress: { value: 75, max: 100, label: 'Operating costs covered', display: '75%',
      detail: 'Lunchtime sales cover most monthly operating costs. The next step is to secure repeat catering orders.' },
    image: { src: '/assets/sample-shave-ice.webp', width: 960, height: 600,
      alt: 'A cup of colorful shave ice with flavored syrup.', caption: 'Illustrative photo by Sean Loyless, resized and converted to WebP.',
      source: 'https://commons.wikimedia.org/wiki/File:Shavedice.jpg', license: 'CC BY 2.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/2.0/' },
  },
  {
    slug: 'island-gardens-poultry',
    name: 'Island Gardens & Poultry',
    type: 'Business',
    description: 'A small farm that raises chickens and grows vegetables for market vendors and local shops.',
    people: 9,
    started: '2026-01',
    startedLabel: 'January 2026',
    team: 'A farm coordinator works with four growers, three poultry attendants, and a market liaison who organizes deliveries and takes vendor orders.',
    progress: { value: 60, max: 100, label: 'Operating costs covered', display: '60%',
      detail: 'Produce and poultry sales help pay for feed and supplies. The team is testing staggered planting to sell more consistently.' },
    image: { src: '/assets/sample-poultry.webp', width: 550, height: 375,
      alt: 'Hens foraging outdoors.', caption: 'Illustrative photo via Wikimedia Commons.',
      source: 'https://commons.wikimedia.org/wiki/File:Free-range-hens.jpg', license: 'Public domain' },
  },
  {
    slug: 'community-repair-workshop',
    name: 'Community Repair Workshop',
    type: 'Business',
    description: 'A repair workshop that services water tanks, pumps, and household equipment while training apprentices alongside local technicians.',
    people: 4,
    started: '2026-06',
    startedLabel: 'June 2026',
    team: 'Two technicians mentor two apprentices. They inspect equipment, explain repair options to customers, and track the parts used on each job.',
    progress: { value: 40, max: 100, label: 'Operating costs covered', display: '40%',
      detail: 'Repair fees cover part of the monthly costs. The team is exploring scheduled maintenance for nearby customers.' },
    image: { src: '/assets/water-tank.webp', width: 680, height: 715,
      alt: 'A blue water tank beside a timber home.', caption: 'Illustrative photo of the kind of equipment the workshop would service.' },
  },
  {
    slug: 'community-water-access',
    name: 'Community Water Access',
    type: 'Project',
    description: 'A project to install household water tanks and train local caretakers to maintain them reliably.',
    started: '2026-08',
    startedLabel: 'August 2026',
    team: 'Local crews install the tanks. Household caretakers receive training and a simple maintenance checklist.',
    progress: { value: 3, max: 5, label: 'Sustainability milestones completed', display: '3 of 5',
      detail: 'Site selection, installation, and caretaker training are complete in this example. The remaining milestones are a maintenance fund and a follow-up inspection.' },
    image: { src: '/assets/srca-water-tank.webp', width: 940, height: 660,
      alt: 'A household water tank on a block foundation beside a home.', caption: 'An SRCA tank installation shown as an example of this type of work.' },
  },
];

const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));

function imageMarkup(image, { lazy = false, decorative = false } = {}) {
  const { src, width, height, alt } = image;
  return `<img src="${escapeHtml(src)}" width="${width}" height="${height}" alt="${decorative ? '' : escapeHtml(alt)}"${lazy ? ' loading="lazy" decoding="async"' : ' fetchpriority="high"'}>`;
}

function creditMarkup(image) {
  const caption = escapeHtml(image.caption);
  if (!image.source) return caption;
  const source = `<a href="${escapeHtml(image.source)}">Photo source</a>`;
  const license = image.licenseUrl
    ? `<a href="${escapeHtml(image.licenseUrl)}">${escapeHtml(image.license)}</a>`
    : escapeHtml(image.license);
  return `${caption} ${source} (${license}).`;
}

function renderCards() {
  return profiles.map((profile, index) => `<li>
    <a class="profile-card" href="/businesses/${encodeURIComponent(profile.slug)}" aria-labelledby="profile-card-${index}">
      <div class="profile-card-heading">
        <p class="profile-type">${escapeHtml(profile.type)}</p>
        <h2 id="profile-card-${index}">${escapeHtml(profile.name)}</h2>
      </div>
      ${imageMarkup(profile.image, { lazy: true, decorative: true })}
      <div class="profile-card-copy">
        <p>${escapeHtml(profile.description)}</p>
        <span class="profile-card-link" aria-hidden="true">View profile</span>
      </div>
    </a>
  </li>`).join('\n');
}

function renderProfile(template, profile) {
  const { name, type, description, started, startedLabel, people, team, progress, image } = profile;
  const values = {
    name: escapeHtml(name),
    type: escapeHtml(type),
    description: escapeHtml(description),
    started: escapeHtml(started),
    startedLabel: escapeHtml(startedLabel),
    team: escapeHtml(team),
    people: people == null ? '' : `<div><dt>People employed</dt><dd>${escapeHtml(people)}</dd></div>`,
    image: imageMarkup(image),
    credit: creditMarkup(image),
    progressLabel: escapeHtml(progress.label),
    progressDisplay: escapeHtml(progress.display),
    progressMax: progress.max,
    progressValue: progress.value,
    progressDetail: escapeHtml(progress.detail),
    metricExplanation: type === 'Business'
      ? 'At 100%, sales cover the example month’s operating costs.'
      : 'Milestones track the work needed to hand over ongoing maintenance.',
  };
  return template.replace(/{{(\w+)}}/g, (_, key) => values[key] ?? '');
}

module.exports = { profiles, escapeHtml, renderCards, renderProfile };
