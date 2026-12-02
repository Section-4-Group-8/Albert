const { can, requirePermission } = require('./staff-permissions');
const { checkCsrf, staffAccess } = require('./project-auth');
const { staffPage } = require('./admin-pages');
const { escapeHtml: h, documents, photos, sectionMarkup } = require('./site-data');
const { parseContact } = require('./contact-content');
const data = require('./cms-data');

const root = '/admin/content';
const csrf = req => `<input type="hidden" name="csrf" value="${h(req.session.csrf)}">`;
const route = model => `${root}/${encodeURIComponent(model.page.slug)}/${encodeURIComponent(model.section.key)}`;
const versionLabel = v => v ? `Version ${v.version_number} (${v.status})` : 'Original website content';
const date = v => new Intl.DateTimeFormat('en-SB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Guadalcanal' }).format(new Date(v));

function contactPreview(content) {
  const info = parseContact(content);
  return info ? `<dl class="staff-facts">${[['Email', info.email], ['Phones', info.phones.join('\n')],
    ['Office address', info.officeAddress.join('\n')], ['Postal address', info.postalAddress.join('\n')]]
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${h(value)}</dd></div>`).join('')}</dl>` : '<p>These contact details need correction before publishing.</p>';
}
function editorForm(req, model, library, error) {
  const { section, selected } = model;
  const submitted = error ? req.body : null;
  const content = selected?.content ?? section.defaultContent;
  const ids = submitted ? [submitted.assets || []].flat() : model.assets.map(a => a.item_id);
  let fields;
  if (section.type === 'contact') {
    const info = parseContact(content) || {};
    fields = [['email', 'Email', 'email'], ['phones', 'Phone numbers (one per line)'],
      ['officeAddress', 'Office address (one line per address line)'], ['postalAddress', 'Postal address (one line per address line)']]
      .map(([name, label, type]) => {
        const value = submitted ? submitted[name] : Array.isArray(info[name]) ? info[name].join('\n') : info[name] || '';
        return `<div class="staff-field"><label for="cms-${name}">${label}</label>${type
          ? `<input type="email" id="cms-${name}" name="${name}" maxlength="254" value="${h(value)}" required>`
          : `<textarea id="cms-${name}" name="${name}" rows="3" maxlength="2600" required>${h(value)}</textarea>`}</div>`;
      }).join('');
  } else {
    fields = `${section.type === 'gallery' ? '' : `<div class="staff-field"><label for="cms-content">Section text</label>
      <p id="cms-text-help">Use a blank line between paragraphs. Text is displayed literally; formatting code is not supported.</p>
      <textarea id="cms-content" name="content" rows="12" maxlength="20000" aria-describedby="cms-text-help">${h(submitted ? submitted.content : content)}</textarea></div>`}
      <fieldset class="staff-field"><legend>Reviewed photos, stories, and documents</legend>
        <p>Choose up to 20 items. Uploads and consent review are managed separately. Items missing consent cannot be published.</p>
        ${library.length ? library.map(a => `<label class="staff-check"><input type="checkbox" name="assets" value="${h(a.item_id)}"${ids.includes(a.item_id) ? ' checked' : ''}>
          ${h(a.item_type)}: ${h(a.alt_text || (a.story_text || '').slice(0, 100) || a.item_id)}${a.cleared ? '' : ' — consent missing or withdrawn'}</label>`).join('') : '<p>No reviewed media is available yet.</p>'}
      </fieldset>`;
  }
  return `<form class="staff-panel staff-stack" method="post" action="${route(model)}/drafts">
    <h2>Save a new draft</h2>${error ? `<p class="staff-notice" role="alert">${h(error)}</p>` : ''}
    ${csrf(req)}<input type="hidden" name="latest" value="${h(submitted ? submitted.latest : model.latestId)}">
    <p>Saving creates a new version and does not change the public website. Publishing replaces this section’s website content.
    ${section.media ? 'This section includes template photos. Choose reviewed replacements if you want photos in your published version.' : ''}</p>
    ${fields}<div><button class="button" type="submit">Save draft</button></div></form>`;
}
function detail(req, model, library, error) {
  const { selected, latestId, publishedId, section, history } = model;
  const edit = can(req.staff, 'content.edit');
  const publish = can(req.staff, 'content.publish');
  const tokens = `${csrf(req)}<input type="hidden" name="latest" value="${h(latestId)}"><input type="hidden" name="published" value="${h(publishedId)}">`;
  const preview = selected?.content ?? section.defaultContent;
  return `<p><a href="${root}">All website content</a> · <a href="${h(model.page.url)}" target="_blank" rel="noopener">View public page</a></p>
    ${req.query.saved === '1' ? '<p class="staff-notice" role="status">Draft saved. The public website has not changed.</p>' : ''}
    ${req.query.published === '1' ? '<p class="staff-notice" role="status">Published. This version is now used on the public page.</p>' : ''}
    ${req.query.unpublished === '1' ? '<p class="staff-notice" role="status">Unpublished. The website now uses its original content for this section.</p>' : ''}
    <section class="staff-panel staff-stack"><h2>Preview: ${h(versionLabel(selected))}</h2>
      <p>This preview is private to authorized staff.</p><div class="cms-preview">${section.type === 'contact' ? contactPreview(preview)
        : section.type === 'gallery' ? photos(model.assets.filter(a => a.cleared))
        : (['annual-reports', 'governance'].includes(section.key) ? documents : sectionMarkup)({ content: preview, assets: model.assets.filter(a => a.cleared) })}</div>
      ${model.assets.some(a => !a.cleared) ? '<p class="staff-notice">Some attached media is hidden because consent is missing or withdrawn. Remove it from a new draft before publishing.</p>' : ''}
      ${publish && selected?.status === 'draft' && selected.version_id === latestId ? `<form method="post" action="${route(model)}/versions/${h(selected.version_id)}/publish">
        ${tokens}<p>Publishing changes the public website immediately. Review this preview first.</p><button class="button" type="submit">Publish this draft</button></form>` : ''}
    </section>
    ${edit && (!selected || selected.version_id === latestId) ? editorForm(req, model, library, error) : ''}
    <section class="staff-panel staff-stack"><h2>Version history</h2>
      <p>Earlier text is preserved. Restore creates a new draft; it does not publish it.</p>
      ${history.length ? `<ol>${history.map(v => `<li><a href="${route(model)}?version=${h(v.version_id)}">${h(versionLabel(v))}</a>
        — ${h(v.editor)}, ${h(date(v.created_at))}${edit ? `<form method="post" action="${route(model)}/versions/${h(v.version_id)}/restore">
          ${tokens}<button class="button" type="submit">Restore version ${h(v.version_number)} to draft</button></form>` : ''}</li>`).join('')}</ol>` : '<p>No saved versions yet. The original website content is still in use.</p>'}
    </section>
    ${publish && publishedId !== '0' ? `<section class="staff-panel"><h2>Unpublish this section</h2><p>This removes the published version and restores the original website content.
      For a business description, the business may disappear from public listings if it has no published field records.</p>
      <form method="post" action="${route(model)}/unpublish">${tokens}<button class="button" type="submit">Unpublish section</button></form></section>` : ''}`;
}
function registerCmsRoutes(app, layout) {
  const read = [staffAccess, requirePermission('content.read')];
  const write = [staffAccess, requirePermission('content.edit'), checkCsrf];
  const publish = [staffAccess, requirePermission('content.publish'), checkCsrf];
  const send = (req, res, title, body) => res.send(staffPage(layout, req, title, body, root));
  app.get(root, ...read, async (req, res) => {
    const pages = await data.listPages();
    send(req, res, 'Website content', `<p>Edit sections, save drafts, and review version history. Only published versions appear on the public website.</p>
      <p>Contact details are shared between the Contact and About pages. Field-result totals continue to come from approved field data.</p>
      ${pages.map(p => `<section class="staff-panel staff-stack"><h2>${h(p.title)}</h2><ul>${p.sections.map(s => `<li>
        <a href="${root}/${encodeURIComponent(p.slug)}/${encodeURIComponent(s.key)}">${h(s.title)}</a> — ${h(versionLabel(s.latest))}
        ${s.published ? ` · live version ${h(s.published.version_number)}` : ' · original website content is live'}</li>`).join('')}</ul></section>`).join('')}`);
  });
  app.get(root + '/:slug/:key', ...read, async (req, res) => {
    const model = await data.readSection(req.params.slug, req.params.key, req.query.version || null);
    const library = can(req.staff, 'content.edit') ? await data.mediaLibrary(model.assets.map(a => a.item_id)) : [];
    send(req, res, `${model.page.title}: ${model.section.title}`, detail(req, model, library));
  });
  app.post(root + '/:slug/:key/drafts', ...write, async (req, res) => {
    try {
      await data.saveDraft(req.params.slug, req.params.key, req.body, req.staffId);
      res.redirect(303, `${root}/${encodeURIComponent(req.params.slug)}/${encodeURIComponent(req.params.key)}?saved=1`);
    } catch (error) {
      if (error.status !== 400) throw error;
      const model = await data.readSection(req.params.slug, req.params.key);
      const library = await data.mediaLibrary(model.assets.map(a => a.item_id));
      res.status(400); send(req, res, `${model.page.title}: ${model.section.title}`, detail(req, model, library, error.message));
    }
  });
  for (const action of ['publish', 'restore']) {
    app.post(root + '/:slug/:key/versions/:version/' + action, ...(action === 'publish' ? publish : write), async (req, res) => {
      if (action === 'publish') await data.publish(req.params.slug, req.params.key, req.params.version, req.body, req.staffId);
      else await data.saveDraft(req.params.slug, req.params.key, req.body, req.staffId, req.params.version);
      res.redirect(303, `${root}/${encodeURIComponent(req.params.slug)}/${encodeURIComponent(req.params.key)}?${action === 'publish' ? 'published' : 'saved'}=1`);
    });
  }
  app.post(root + '/:slug/:key/unpublish', ...publish, async (req, res) => {
    await data.unpublish(req.params.slug, req.params.key, req.body, req.staffId);
    res.redirect(303, `${root}/${encodeURIComponent(req.params.slug)}/${encodeURIComponent(req.params.key)}?unpublished=1`);
  });
}
module.exports = { registerCmsRoutes };
