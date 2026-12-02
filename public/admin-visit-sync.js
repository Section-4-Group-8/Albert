(() => {
  const form = document.getElementById('staff-visit-form');
  if (!form) return;

  const ownerId = String(form.dataset.recorderId || '');
  const statusMessage = document.getElementById('visit-sync-message');
  const statusList = document.getElementById('visit-sync-list');
  const databaseName = 'srca-field-visit-queue-v1';
  let databasePromise;
  let syncing = false;

  function openDatabase() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('pending')) {
          const pending = database.createObjectStore('pending', { keyPath: 'entryId' });
          pending.createIndex('ownerId', 'ownerId', { unique: false });
        }
        if (!database.objectStoreNames.contains('receipts')) {
          const receipts = database.createObjectStore('receipts', { keyPath: 'entryId' });
          receipts.createIndex('ownerId', 'ownerId', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('This browser could not open local visit storage.'));
      request.onblocked = () => reject(new Error('Close another SRCA Field tab, then try again.'));
    });
    return databasePromise;
  }

  async function storeAction(storeName, mode, action) {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      let result;
      let request;
      try {
        request = action(transaction.objectStore(storeName));
      } catch (error) {
        reject(error);
        return;
      }
      if (request) {
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => reject(new Error('Could not update the saved visit queue.'));
      }
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(new Error('Could not update the saved visit queue.'));
      transaction.onabort = () => reject(new Error('Could not update the saved visit queue.'));
    });
  }

  const savePending = value => storeAction('pending', 'readwrite', store => store.put(value));
  const deletePending = id => storeAction('pending', 'readwrite', store => store.delete(id));
  const allPending = () => storeAction('pending', 'readonly', store => store.getAll());
  const saveReceipt = value => storeAction('receipts', 'readwrite', store => store.put(value));
  const allReceipts = () => storeAction('receipts', 'readonly', store => store.getAll());

  function setMessage(message) {
    statusMessage.textContent = message;
  }

  function makeAction(label, action, id) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button';
    button.textContent = label;
    button.dataset.action = action;
    button.dataset.entryId = id;
    return button;
  }

  async function renderQueue() {
    const [pending, receipts] = await Promise.all([allPending(), allReceipts()]);
    const mine = pending.filter(item => item.ownerId === ownerId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const sent = receipts.filter(item => item.ownerId === ownerId)
      .sort((a, b) => b.syncedAt.localeCompare(a.syncedAt)).slice(0, 5);
    statusList.replaceChildren();

    for (const item of mine) {
      const row = document.createElement('li');
      const heading = document.createElement('strong');
      heading.textContent = item.summary;
      row.append(heading, document.createTextNode(' — '));
      const state = document.createElement('span');
      state.textContent = item.state === 'attention'
        ? 'Needs attention: ' + item.error
        : item.state === 'syncing' ? 'Sending…' : 'Saved on this device · waiting to sync';
      row.append(state, document.createTextNode(' '), makeAction('Open or retry', 'resume', item.entryId));
      statusList.append(row);
    }

    for (const item of sent) {
      const row = document.createElement('li');
      row.textContent = item.summary + ' — Received by SRCA; awaiting staff review.';
      statusList.append(row);
    }

    if (mine.length) {
      setMessage(mine.length + (mine.length === 1
        ? ' visit is saved on this device and has not been confirmed by SRCA.'
        : ' visits are saved on this device and have not been confirmed by SRCA.'));
    } else {
      setMessage(sent.length ? 'Your latest visits were received by SRCA and are awaiting staff review.'
        : 'No visits are waiting to sync.');
    }
  }

  async function fetchSession() {
    const response = await fetch('/admin/api/visits/session', {
      credentials: 'same-origin', cache: 'no-store',
    });
    if (!response.ok || response.redirected || !response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('Sign-in is needed before this visit can sync. Sign in, return here, and retry.');
    }
    const session = await response.json();
    if (String(session.recorderId) !== ownerId || typeof session.csrf !== 'string') {
      throw new Error('This saved visit belongs to a different staff account.');
    }
    return session.csrf;
  }

  async function syncRecord(item) {
    if (!navigator.onLine) return 'offline';
    item.state = 'syncing';
    item.error = '';
    await savePending(item);
    await renderQueue();

    try {
      const csrf = await fetchSession();
      const response = await fetch('/admin/api/visits/sync', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...item.payload, csrf }),
      });
      if (!response.ok || response.redirected || !response.headers.get('content-type')?.includes('application/json')) {
        let message = 'The server did not confirm receipt. The visit remains saved on this device.';
        try {
          const result = await response.json();
          if (result.error) message = result.error;
        } catch {}
        if (response.status >= 400 && response.status < 500) {
          item.state = 'attention';
          item.error = message;
        } else {
          item.state = 'waiting';
          item.error = '';
        }
        await savePending(item);
        await renderQueue();
        return response.status >= 400 && response.status < 500 ? 'attention' : 'waiting';
      }
      const result = await response.json();
      if (result.entry_id !== item.entryId || result.received !== true) {
        item.state = 'waiting';
        item.error = '';
        await savePending(item);
        await renderQueue();
        return 'waiting';
      }

      await deletePending(item.entryId);
      await saveReceipt({
        entryId: item.entryId, ownerId, summary: item.summary,
        syncedAt: new Date().toISOString(),
      });
      await renderQueue();
      return 'synced';
    } catch (error) {
      item.state = error.message.startsWith('Sign-in is needed') || error.message.startsWith('This saved visit')
        ? 'attention' : 'waiting';
      item.error = item.state === 'attention'
        ? error.message
        : 'Connection unavailable. It will retry when this page is online.';
      await savePending(item);
      await renderQueue();
      return item.state;
    }
  }

  async function syncWaiting() {
    if (syncing || !navigator.onLine) return;
    syncing = true;
    try {
      const pending = await allPending();
      for (const item of pending) {
        if (item.ownerId === ownerId && item.state === 'waiting') {
          await syncRecord(item);
        }
      }
    } catch {
      setMessage('Local visit storage is unavailable. Keep this page open and do not clear browser data.');
    } finally {
      syncing = false;
    }
  }

  function newEntryId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    return [...bytes].map((value, index) =>
      ([4, 6, 8, 10].includes(index) ? '-' : '') + value.toString(16).padStart(2, '0')).join('');
  }

  function resetForNextEntry() {
    form.reset();
    form.elements.namedItem('entry_id').value = newEntryId();
    document.getElementById('visit-photo-data').value = '';
    document.getElementById('visit-photos').value = '';
    document.getElementById('visit-photos').dispatchEvent(new Event('change'));
    const error = document.getElementById('visit-submit-error');
    error.hidden = true;
    error.textContent = '';
  }

  function restore(item) {
    const payload = item.payload;
    for (const name of ['entry_id', 'initiative_id', 'observed_on', 'site_id', 'latitude', 'longitude', 'note']) {
      const field = form.elements.namedItem(name);
      if (field) field.value = payload[name] || '';
    }
    const selected = new Set(payload.pillars || []);
    for (const field of form.querySelectorAll('[name="pillars"]')) field.checked = selected.has(field.value);
    document.getElementById('visit-photo-data').value = payload.photos || '';
    const clear = document.getElementById('visit-photos-clear');
    clear.hidden = !payload.photos;
    document.getElementById('visit-photo-status').textContent = payload.photos
      ? 'Previously compressed photos are attached to this saved visit. Use “Remove selected photos” to remove them before resubmitting.'
      : '';
    document.getElementById('visit-photo-status').hidden = !payload.photos;
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    form.elements.namedItem('initiative_id').focus();
  }

  window.queueVisitFromForm = async () => {
    if (!window.indexedDB) {
      throw new Error('This browser cannot safely save visits offline. Reconnect and submit while online.');
    }
    const values = new FormData(form);
    const payload = {
      entry_id: String(values.get('entry_id') || ''),
      initiative_id: String(values.get('initiative_id') || ''),
      observed_on: String(values.get('observed_on') || ''),
      site_id: String(values.get('site_id') || ''),
      pillars: values.getAll('pillars').map(String),
      latitude: String(values.get('latitude') || ''),
      longitude: String(values.get('longitude') || ''),
      note: String(values.get('note') || ''),
      photos: String(values.get('photos') || ''),
    };
    const project = form.elements.namedItem('initiative_id');
    const summary = 'Visit · ' + (project.selectedOptions[0]?.textContent || 'Project') +
      ' · ' + payload.observed_on;
    const item = {
      entryId: payload.entry_id, ownerId, summary, payload,
      state: 'waiting', error: '', createdAt: new Date().toISOString(),
    };
    await savePending(item);
    await renderQueue();

    if (navigator.onLine) {
      const result = await syncRecord(item);
      if (result === 'synced') {
        window.location.assign('/admin/visits/' + encodeURIComponent(item.entryId));
        return;
      }
      if (result === 'attention') {
        const error = document.getElementById('visit-submit-error');
        error.textContent = item.error || 'This visit needs attention before it can sync.';
        error.hidden = false;
        return;
      }
    }

    resetForNextEntry();
    setMessage(navigator.onLine
      ? 'Visit saved on this device. SRCA has not confirmed receipt yet; it will retry when connected.'
      : 'Visit saved on this device. It will sync automatically when this page is online again.');
    await renderQueue();
  };

  statusList.addEventListener('click', async event => {
    const button = event.target.closest('button[data-action="resume"]');
    if (!button) return;
    const [item] = (await allPending()).filter(entry =>
      entry.entryId === button.dataset.entryId && entry.ownerId === ownerId);
    if (!item) return;
    restore(item);
  });

  window.addEventListener('online', syncWaiting);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncWaiting();
  });

  renderQueue().then(syncWaiting).catch(() => {
    setMessage('Local visit storage is unavailable. Offline saving is not ready on this browser.');
  });
})();
