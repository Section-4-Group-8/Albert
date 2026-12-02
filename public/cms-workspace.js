(() => {
  const root = document.querySelector('.cms-workspace');
  if (!root) return;
  const find = selector => root.querySelector(selector);
  const frame = find('iframe');
  const picker = find('[data-section-picker]');
  const panels = new Map([...root.querySelectorAll('[data-section]')].map(area => [area.dataset.section, area]));
  const save = find('[data-save]');
  const publish = find('[data-publish]');
  const state = find('[data-cms-state]');
  const notice = find('[data-cms-status]');
  const error = find('[data-cms-error]');
  const previewState = find('[data-preview-state]');
  let active = picker.value;
  let busy = false;
  let timer, previewRequest, connected;
  let fragments = new Map();

  function values(panel) {
    const form = panel.querySelector('form');
    if (!form) return null;
    const data = new FormData(form);
    const assets = data.getAll('assets').sort();
    data.delete('assets');
    return { ...Object.fromEntries(data), assets };
  }

  const original = new Map([...panels].map(([key, panel]) => [key, JSON.stringify(values(panel))]));
  const tokens = (key, panel) => ({ key, latest: panel.dataset.latest, published: panel.dataset.published });
  const drafts = [...panels].filter(([, panel]) => panel.dataset.draft === 'true').map(([key, panel]) => tokens(key, panel));
  function changes() {
    return [...panels].flatMap(([key, panel]) => {
      const current = values(panel);
      return JSON.stringify(current) === original.get(key) ? [] : [{ ...tokens(key, panel), ...current }];
    });
  }
  function update() {
    const count = changes().length;
    state.textContent = [
      count ? count + (count === 1 ? ' section with unsaved changes' : ' sections with unsaved changes') : '',
      drafts.length ? drafts.length + (drafts.length === 1 ? ' section ready to publish' : ' sections ready to publish') : '',
    ].filter(Boolean).join(' · ') || 'No unpublished edits';
    if (save) save.disabled = busy || !count;
    if (publish) publish.disabled = busy || Boolean(count) || !drafts.length;
  }
  function report(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function select(key, fromPreview = false) {
    const panel = panels.get(key);
    if (!panel) return;
    active = picker.value = key;
    for (const [current, section] of panels) section.hidden = current !== key;
    for (const { area } of fragments.values()) area.classList.toggle('is-active', area.dataset.cmsKey === key);
    if (fromPreview) {
      panel.querySelector('input, textarea, summary')?.focus({ preventScroll: true });
      if (matchMedia('(max-width: 800px)').matches) panel.scrollIntoView({ block: 'start' });
    } else {
      const target = [...fragments.values()].find(item => item.area.dataset.cmsKey === key)?.area;
      if (target) frame.contentWindow.scrollTo(0, target.getBoundingClientRect().top + frame.contentWindow.scrollY - 92);
    }
  }

  function connectFrame() {
    const inner = frame.contentDocument;
    if (!inner || inner === connected || !inner.querySelector('[data-cms-area]')) return;
    connected = inner;
    fragments = new Map([...inner.querySelectorAll('[data-cms-area]')].map(area => {
      const node = area.querySelector('[data-cms-fragment]');
      area.classList.toggle('is-active', area.dataset.cmsKey === active);
      return [area.dataset.cmsArea, { area, node, original: node.innerHTML }];
    }));
    const menu = inner.querySelector('.menu-toggle');
    const nav = inner.querySelector('#primary-navigation');
    if (menu && nav) {
      const compact = frame.contentWindow.matchMedia('(max-width: 960px)');
      const setOpen = open => { nav.hidden = !open; menu.setAttribute('aria-expanded', String(open)); };
      const layout = () => { menu.hidden = !compact.matches; setOpen(!compact.matches); };
      menu.addEventListener('click', () => setOpen(nav.hidden));
      compact.addEventListener('change', layout);
      layout();
    }
    inner.addEventListener('click', event => {
      const button = event.target.closest('[data-cms-target]');
      if (button) select(button.dataset.cmsTarget, true);
      const link = event.target.closest('a');
      if (!link) return;
      event.preventDefault();
      if (link.hasAttribute('data-cms-navigate')) location.assign(link.getAttribute('href'));
    });
    if (changes().length) schedulePreview();
    if (location.hash && active !== picker.options[0].value) select(active);
  }

  async function request(path, payload, signal) {
    const response = await fetch(root.dataset.endpoint + path, payload ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ changes: payload, csrf: root.dataset.csrf }),
    } : { signal });
    if (response.redirected || response.status === 401) throw new Error('Sign in again before using the editor.');
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw new Error(data?.error || 'The editor could not complete that request.');
    return data;
  }

  function schedulePreview() {
    clearTimeout(timer);
    previewRequest?.abort();
    timer = setTimeout(async () => {
      const pending = changes();
      const current = new AbortController();
      previewRequest = current;
      try {
        const data = pending.length ? await request('/preview', pending, current.signal) : { fragments: {} };
        if (current.signal.aborted) return;
        for (const [key, { node, original }] of fragments) {
          const html = Object.hasOwn(data.fragments, key) ? data.fragments[key] : original;
          if (html !== node.innerHTML) node.innerHTML = html;
        }
        previewState.textContent = '';
      } catch (failure) {
        if (!current.signal.aborted) previewState.textContent = failure.message;
      }
    }, 650);
  }

  function countMedia(panel) {
    const count = panel.querySelector('[data-selected-media]');
    if (count) count.textContent = values(panel).assets.length + ' selected';
  }
  function restoreMedia(panel, media) {
    const fieldset = panel.querySelector('[data-media-options]');
    if (!fieldset) return;
    const inputs = [...fieldset.querySelectorAll('input[name="assets"]')];
    const ids = new Set(media.map(item => item.id));
    for (const input of inputs) input.checked = ids.has(input.value);
    for (const item of media) {
      if (inputs.some(input => input.value === item.id)) continue;
      const label = document.createElement('label');
      label.className = 'cms-media-option';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.name = 'assets';
      input.value = item.id;
      input.checked = true;
      label.append(input, document.createTextNode(item.label + ' · ' + item.kind + (item.cleared ? '' : ' · consent missing or withdrawn')));
      fieldset.append(label);
    }
    if (media.length) fieldset.querySelector('[data-no-media]').hidden = true;
    countMedia(panel);
  }
  async function loadVersion(button) {
    const panel = button.closest('[data-section]');
    const key = panel.dataset.section;
    const before = JSON.stringify(values(panel));
    if (before !== original.get(key) && !confirm('Replace unsaved edits in this section with the earlier version?')) return;
    button.disabled = true;
    report();
    try {
      const version = await request('/versions/' + encodeURIComponent(key) + '/' + encodeURIComponent(button.dataset.restore));
      if (busy || before !== JSON.stringify(values(panel))) {
        notice.textContent = 'The section changed while the version was loading. Your edits are still here.';
        return;
      }
      for (const [name, value] of Object.entries(version.fields)) panel.querySelector('form').elements.namedItem(name).value = value;
      restoreMedia(panel, version.media);
      notice.textContent = 'Earlier version loaded. Save draft to keep it.';
      update();
      schedulePreview();
    } catch (failure) {
      report(failure.message);
    } finally {
      button.disabled = false;
    }
  }

  function guard(event) {
    if (!changes().length) return;
    event.preventDefault();
    event.returnValue = '';
  }
  async function persist(publishing) {
    const unsaved = changes();
    const selected = publishing ? drafts : unsaved;
    if (busy || !selected.length || (publishing && unsaved.length)) return;
    if (publishing && !confirm('Publish the saved drafts for this page to the public website?')) return;
    for (const change of publishing ? [] : selected) {
      const form = panels.get(change.key).querySelector('form');
      if (!form.checkValidity()) {
        select(change.key);
        form.reportValidity();
        return;
      }
    }
    busy = true;
    const inspector = find('.cms-inspector');
    inspector.inert = true;
    report();
    update();
    try {
      await request(publishing ? '/publish' : '/drafts', selected);
      removeEventListener('beforeunload', guard);
      const next = new URL(root.dataset.workspaceUrl + (publishing ? '&published=1' : '&saved=1') + '#section-' + active, location.origin);
      if (next.href === location.href) location.reload();
      else location.assign(next.href);
    } catch (failure) {
      report(failure.message);
    } finally {
      inspector.inert = false;
      busy = false;
      update();
    }
  }

  picker.addEventListener('change', () => select(picker.value));
  frame.addEventListener('load', connectFrame);
  const section = location.hash.match(/^#section-([\w-]+)$/);
  if (section) select(section[1]);
  connectFrame();
  root.addEventListener('input', event => {
    const panel = event.target.closest('[data-section]');
    if (!panel?.querySelector('form')) return;
    countMedia(panel);
    update();
    schedulePreview();
  });
  root.addEventListener('submit', event => {
    if (event.target.classList.contains('cms-fields')) event.preventDefault();
  });
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-restore]');
    if (button) void loadVersion(button);
  });
  save?.addEventListener('click', () => void persist(false));
  publish?.addEventListener('click', () => void persist(true));
  if (root.dataset.editable === 'true') addEventListener('beforeunload', guard);
  update();
})();

