const { readFileSync } = require('node:fs');
const path = require('node:path');
const { httpError, recordId } = require('./site-data');

const definitions = [
  ['home', 'Home', 'views/home.html', '/'], ['work', 'Our work', 'views/work.html', '/work'],
  ['about', 'About', 'public/about.html', '/about'], ['contact', 'Contact', 'views/contact.html', '/contact'],
  ['education', 'Education', 'public/education.html', '/work/education'],
  ['basic-human-needs', 'Basic human needs', 'public/basic-human-needs.html', '/work/basic-human-needs'],
  ['job-creation', 'Job creation', 'public/job-creation.html', '/work/job-creation'],
  ['accountability', 'Accountability', 'views/accountability.html', '/accountability'],
];
function plainText(html) {
  return html.replace(/<\/(?:p|li|div|h[1-6]|dd|dt|tr|figure)>|<br\s*\/?>/gi, '\n\n')
    .replace(/<[^>]*>|<!--[\s\S]*?-->/g, '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&(?:amp|lt|gt|quot|apos|nbsp);/g, x => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&nbsp;': ' ' }[x]))
    .replace(/[ \t]+/g, ' ').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
const pages = definitions.map(([slug, title, file, url]) => ({ slug, title, url,
  sections: [...readFileSync(path.join(__dirname, file), 'utf8').matchAll(/<!--cms:([\w-]+)-->([\s\S]*?)<!--\/cms-->/g)]
    .filter(([, key]) => !['office-address', 'postal-address', 'about-contact'].includes(key))
    .map(([, key, html], order) => ({ key, title: key.replace(/-/g, ' '), order,
      defaultContent: plainText(html), media: /<img\b/i.test(html), type: key === 'public-contact' ? 'contact' : 'text' })),
}));
const defaultContact = JSON.stringify({ email: 'solomonriseandcare@gmail.com', phones: ['+677 715 0132', '+677 756 6868'],
  officeAddress: ['Unit F, ACE Compound', 'Kukum Highway', 'Honiara, Solomon Islands'],
  postalAddress: ['Solomon Rise & Care Association', 'PO Box 739', 'Honiara, Solomon Islands'] });
pages.find(p => p.slug === 'contact').sections.find(s => s.type === 'contact').defaultContent = defaultContact;

// Combine the fixed site page definitions with editable sections for business profiles.
async function pageCatalog(client) {
  const { rows } = await client.query(`SELECT i.initiative_id, i.name, b.description, b.sustainability_progress, b.started_on::text
    FROM initiative i JOIN business_profile b USING (initiative_id)
    WHERE i.initiative_kind = 'business' AND to_jsonb(i)->>'crm_archived_at' IS NULL ORDER BY i.name, i.initiative_id`);
  return [...pages, ...rows.map(b => ({ slug: 'business-' + b.initiative_id, title: b.name,
    url: '/businesses/' + b.initiative_id, business: b, sections: [
      { key: 'profile', title: 'Business description', defaultContent: b.description, order: 0, type: 'text' },
      { key: 'progress', title: 'Sustainability progress', defaultContent: b.sustainability_progress || '', order: 1, type: 'text' },
      { key: 'people', title: 'People and operations', defaultContent: '', order: 2, type: 'text' },
      { key: 'gallery', title: 'Photo gallery', defaultContent: '', order: 3, type: 'gallery', media: true },
    ] }))];
}
async function resolveSection(client, slug, key) {
  if (typeof slug !== 'string' || typeof key !== 'string') throw httpError(404, 'Content section not found.');
  if (slug.startsWith('business-')) recordId(slug.slice(9));
  const page = (await pageCatalog(client)).find(p => p.slug === slug);
  const section = page?.sections.find(s => s.key === key);
  if (!section) throw httpError(404, 'Content section not found.');
  return { page, section };
}
module.exports = { pageCatalog, resolveSection };
