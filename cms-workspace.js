const { Router, json } = require('express');
const { getPool } = require('./db');
const { pageCatalog } = require('./cms-catalog');
const { staffPage } = require('./admin-pages');
const { staffAccess, checkCsrf } = require('./project-auth');
const { can, requirePermission } = require('./staff-permissions');
const { escapeHtml: h } = require('./site-data');
const { httpError, logServerError, responseError } = require('./request-errors');
const { parseContact } = require('./contact-content');
const data = require('./cms-data');

const root = '/admin/content';
const assets = '<link rel="stylesheet" href="/cms-workspace.css"><script defer src="/cms-workspace.js"></script>';
const date = new Intl.DateTimeFormat('en-SB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Guadalcanal' });
const contactFields = [
  ['email', 'Email'], ['phones', 'Phone numbers (one per line)'],
  ['officeAddress', 'Office address (one line per address line)'],
  ['postalAddress', 'Postal address (one line per address line)'],
];
const titleCase = title => title.charAt(0).toUpperCase() + title.slice(1);
const sectionTitle = section => ({ intro: 'Introduction', 'public-contact': 'Shared contact details' })[section.key]
  || titleCase(section.title);
const versionName = version => version ? 'Version ' + version.version_number + ' · ' + version.status : 'Original copy';
const mediaName = asset => asset.alt_text || (asset.story_text || '').slice(0, 100) || asset.item_id;
const workspaceUrl = slug => root + '?page=' + encodeURIComponent(slug);
const endpoint = slug => root + '/page/' + encodeURIComponent(slug);

function fieldValues(section, content) {
  if (section.type !== 'contact') return section.type === 'gallery' ? {} : { content: content ?? '' };
  const info = parseContact(content);
  return Object.fromEntries(contactFields.map(([key]) => [
    key, Array.isArray(info?.[key]) ? info[key].join('\n') : info?.[key] || '',
  ]));
}

function fields(model, library) {
  const { section, selected, assets: attached } = model;
  const id = 'cms-' + section.key;
  const values = fieldValues(section, selected?.content ?? section.defaultContent);
  if (section.type === 'contact') return contactFields.map(([key, label]) => `
    <label class="cms-field" for="${id}-${key}">${h(label)}
      ${key === 'email'
        ? `<input id="${id}-${key}" type="email" name="${key}" maxlength="254" value="${h(values[key])}" required>`
        : `<textarea id="${id}-${key}" name="${key}" rows="3" maxlength="2600" required>${h(values[key])}</textarea>`}
    </label>`).join('');
  const attachedIds = new Set(attached.map(item => item.item_id));
  const options = library.filter(item => section.type !== 'gallery' || item.item_type === 'photo');
  return `${section.type === 'gallery' ? '' : `<div class="cms-field"><label for="${id}-copy">Section text</label>
    <textarea id="${id}-copy" name="content" rows="9" maxlength="20000" aria-describedby="${id}-help">${h(values.content)}</textarea>
    <small id="${id}-help">Separate paragraphs with a blank line.</small>
  </div>`}
  <details class="cms-media"><summary>Reviewed media <span data-selected-media>${attached.length} selected</span></summary>
    ${section.media ? '<p>Choose reviewed media to replace photos included in the template when you edit this section.</p>' : ''}
    <fieldset data-media-options aria-label="Reviewed media">
      ${options.map(item => `<label class="cms-media-option">
        <input type="checkbox" name="assets" value="${h(item.item_id)}"${attachedIds.has(item.item_id) ? ' checked' : ''}>
        <span>${h(mediaName(item))} <small>${h(item.item_type)}${item.cleared ? '' : ' · consent missing or withdrawn'}</small></span>
      </label>`).join('')}
      <p data-no-media ${options.length ? 'hidden' : ''}>No reviewed media is available yet.</p>
    </fieldset>
  </details>`;
}

function history(model, edit) {
  const { page, section } = model;
  if (!model.history.length) return '<p>No saved versions yet.</p>';
  return `<ol class="cms-versions">${model.history.map(version => `<li>
    <div><a href="${root}/${encodeURIComponent(page.slug)}/${encodeURIComponent(section.key)}?version=${h(version.version_id)}" target="_blank" rel="noopener">${h(versionName(version))}</a>
      <small>${h(date.format(new Date(version.created_at)))} · ${h(version.editor)}</small></div>
    ${edit && version.version_id !== model.selected?.version_id ? `<button type="button" class="cms-secondary" data-restore="${h(version.version_id)}">Load version</button>` : ''}
  </li>`).join('')}</ol>`;
}

function panel(model, library, edit, active) {
  const { section, selected, latestId, publishedId } = model;
  return `<section data-section="${h(section.key)}" data-latest="${h(latestId)}" data-published="${h(publishedId)}"
    data-draft="${selected?.status === 'draft' ? 'true' : 'false'}" aria-labelledby="cms-title-${h(section.key)}"${active ? '' : ' hidden'}>
    <div class="cms-area-heading"><h3 id="cms-title-${h(section.key)}">${h(sectionTitle(section))}</h3>
      <small>${h(versionName(selected))}</small></div>
    ${edit ? `<form class="cms-fields">${fields(model, library)}</form>`
      : '<p>You can review content and earlier versions in this workspace.</p>'}
    <details class="cms-history"><summary>Version history</summary>${history(model, edit)}</details>
  </section>`;
}

function workspace(req, pages, page, models, library) {
  const edit = can(req.staff, 'content.edit');
  const publish = can(req.staff, 'content.publish');
  const section = models[0].section.key;
  return `<div class="cms-workspace" data-endpoint="${endpoint(page.slug)}" data-workspace-url="${workspaceUrl(page.slug)}"
    data-csrf="${h(req.session.csrf)}" data-editable="${edit}">
    <div class="cms-toolbar">
      <form class="cms-page-picker" action="${root}" method="get">
        <div class="cms-field"><label for="cms-page">Page</label>
          <select id="cms-page" name="page">${pages.map(item => `<option value="${h(item.slug)}"${item.slug === page.slug ? ' selected' : ''}>${h(item.title)}</option>`).join('')}</select>
        </div>
        <button type="submit" class="cms-secondary">Open page</button>
      </form>
      <div class="cms-toolbar-actions">
        <a class="cms-secondary" href="${h(page.url)}" target="_blank" rel="noopener">Open public page</a>
        ${edit ? '<button type="button" class="cms-secondary" data-save disabled>Save draft</button>' : ''}
        ${publish ? '<button type="button" class="button" data-publish disabled>Publish drafts</button>' : ''}
      </div>
    </div>
    <div class="cms-feedback">
      <p data-cms-state></p>
      <p data-cms-status role="status">${req.query.saved === '1' ? 'Drafts saved.' : req.query.published === '1' ? 'Drafts published to the website.' : ''}</p>
      <p data-cms-error role="alert" hidden></p><p data-preview-state aria-live="polite"></p>
    </div>
    <div class="cms-workspace-grid">
      <section class="cms-canvas" aria-labelledby="cms-preview-title">
        <div class="cms-canvas-heading"><h2 id="cms-preview-title">Page preview</h2><span>${edit ? 'Select an area to edit' : 'Select an area to inspect'}</span></div>
        <iframe class="cms-frame" title="${h(page.title)} website preview" sandbox="allow-same-origin" src="${endpoint(page.slug)}/preview"></iframe>
      </section>
      <aside class="cms-inspector" aria-labelledby="cms-section-title">
        <div class="cms-inspector-heading"><h2 id="cms-section-title">${edit ? 'Edit a section' : 'Review a section'}</h2>
          <div class="cms-field"><label for="cms-section">Section</label>
            <select id="cms-section" data-section-picker>${models.map(model => `<option value="${h(model.section.key)}">${h(sectionTitle(model.section))}</option>`).join('')}</select>
          </div>
        </div>
        ${models.map(model => panel(model, library, edit, model.section.key === section)).join('')}
      </aside>
    </div>
    <noscript><p>Enable JavaScript for the visual editor, or use the individual section editors.</p><ul>
      ${models.map(model => `<li><a href="${root}/${encodeURIComponent(page.slug)}/${encodeURIComponent(model.section.key)}">${h(sectionTitle(model.section))}</a></li>`).join('')}
    </ul></noscript>
  </div>`;
}

function savedSections(models) {
  return new Map(models.filter(model => model.selected).map(model => [
    model.section.key, { content: model.selected.content, assets: model.assets.filter(asset => asset.cleared) },
  ]));
}
function areas(page) {
  const map = new Map(page.sections.map(section => [
    section.key, { key: section.key, label: sectionTitle(section) },
  ]));
  if (page.slug === 'contact') {
    map.set('office-address', { key: 'public-contact', label: 'Office address' });
    map.set('postal-address', { key: 'public-contact', label: 'Postal address' });
  } else if (page.slug === 'about') {
    map.set('about-contact', { label: 'Shared contact details', url: workspaceUrl('contact') });
  }
  return map;
}

function registerCmsWorkspace(app, layout, renderPreview) {
  const read = requirePermission('content.read');
  const edit = requirePermission('content.edit');
  const publish = requirePermission('content.publish');
  app.get(root, staffAccess, read, async (req, res) => {
    const pages = await data.listPages();
    const requested = req.query.page;
    const page = requested ? pages.find(item => item.slug === requested) : pages.find(item => item.slug === 'about') ?? pages[0];
    if (requested && !page) throw httpError(404, 'Website page not found.');
    if (!page) return res.send(staffPage(layout, req, 'Website content', '<p>No editable pages are available.</p>', root));
    const models = await data.readPage(page);
    const allowEditing = can(req.staff, 'content.edit');
    const library = allowEditing ? await data.mediaLibrary(models.flatMap(model => model.assets.map(asset => asset.item_id))) : [];
    return res.send(staffPage(layout, req, 'Website content', workspace(req, pages, page, models, library), root, assets));
  });

  const api = Router({ mergeParams: true });
  api.use(staffAccess, read);
  const body = json({ limit: '256kb' });
  async function findPage(slug) {
    const page = (await pageCatalog(getPool())).find(item => item.slug === slug);
    if (!page) throw httpError(404, 'Website page not found.');
    return page;
  }
  api.get('/preview', async (req, res) => {
    const page = await findPage(req.params.slug);
    const targets = areas(page);
    const verb = can(req.staff, 'content.edit') ? 'Edit' : 'Inspect';
    const html = await renderPreview(page, {
      sections: savedSections(await data.readPage(page)),
      decorate(areaId, content) {
        const area = targets.get(areaId);
        if (!area) return content;
        const button = area.url
          ? `<a class="cms-preview-button" href="${h(area.url)}" data-cms-navigate aria-label="Open ${h(area.label)}">Open Contact editor</a>`
          : `<button class="cms-preview-button" type="button" data-cms-target="${h(area.key)}" aria-label="${verb} ${h(area.label)}">${verb}</button>`;
        return `<div class="cms-preview-area" data-cms-area="${h(areaId)}"${area.key ? ` data-cms-key="${h(area.key)}"` : ''}>
          ${button}<div data-cms-fragment>${content}</div></div>`;
      },
    });
    res.set({
      'Content-Security-Policy': "frame-ancestors 'self'; script-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'",
      'X-Frame-Options': 'SAMEORIGIN',
    }).send(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<\/head>/i, '<link rel="stylesheet" href="/cms-preview.css"></head>'));
  });
  api.post('/preview', edit, body, checkCsrf, async (req, res) => {
    const page = await findPage(req.params.slug);
    const overrides = await data.previewChanges(page, req.body.changes);
    const fragments = {};
    const targets = areas(page);
    await renderPreview(page, {
      sections: overrides,
      decorate(areaId, content) {
        if (overrides.has(targets.get(areaId)?.key)) fragments[areaId] = content;
        return content;
      },
    });
    res.json({ fragments });
  });
  api.post('/drafts', edit, body, checkCsrf, async (req, res) => {
    const page = await findPage(req.params.slug);
    res.json({ count: await data.savePage(page, req.body.changes, req.staffId) });
  });
  api.post('/publish', publish, body, checkCsrf, async (req, res) => {
    const page = await findPage(req.params.slug);
    res.json({ count: await data.publishPage(page, req.body.changes, req.staffId) });
  });
  api.get('/versions/:key/:version', edit, async (req, res) => {
    const model = await data.readSection(req.params.slug, req.params.key, req.params.version);
    res.json({
      fields: fieldValues(model.section, model.selected.content),
      media: model.assets.map(item => ({ id: item.item_id, label: mediaName(item), kind: item.item_type, cleared: item.cleared })),
    });
  });
  api.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const { status, message } = responseError(error);
    if (status >= 500) logServerError(error, 'CMS workspace request failed:');
    if (req.method === 'GET' && req.path === '/preview') {
      return res.status(status).type('text/plain').send(message);
    }
    return res.status(status).json({ error: message });
  });
  app.use(root + '/page/:slug', api);
}

module.exports = { registerCmsWorkspace };

