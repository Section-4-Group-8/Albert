((root) => {
  const databaseName = 'srca-field';
  let database;

  function open() {
    if (!database) database = new Promise((resolve, reject) => {
      const request = root.indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('device');
        db.createObjectStore('entries', { keyPath: ['owner','entry'] }).createIndex('owner','owner');
      };
      request.onblocked = () => reject(new Error('Close the other SRCA Field tabs and try again.'));
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    return database;
  }
  async function access(store, mode, operation) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const request = operation(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('The browser rejected the local storage request.'));
      tx.onerror = tx.onabort = () => reject(tx.error || request.error || new DOMException('Local storage transaction was interrupted.','AbortError'));
    });
  }
  const getDevice = name => access('device','readonly', store => store.get(name));
  const setDevice = (name,value) => access('device','readwrite', store => store.put(value,name));
  const entries = owner => access('entries','readonly', store => store.index('owner').getAll(owner));
  const save = entry => access('entries','readwrite', store => store.put(entry));
  const read = (owner,id) => access('entries','readonly', store => store.get([owner,id]));
  const remove = (owner,id) => access('entries','readwrite', store => store.delete([owner,id]));

  async function requestSync(owner) {
    const waiting = (await entries(owner)).filter(entry => entry.status === 'queued');
    for (const entry of waiting) await save({ ...entry, syncRequested:true });
    return waiting.length;
  }

  async function api(route, options = {}) {
    const controller = new AbortController();
    const photoPart = route.match(/^photos\/[^/]+\/(\d+)$/)?.[1];
    const timeoutMs = photoPart === undefined ? 20000 : 60000;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await root.fetch('/field/api/' + route, {
        cache:'no-store', redirect:'manual', ...options, signal:controller.signal,
      });
      if (response.type === 'opaqueredirect' || [301,302,303,401].includes(response.status)) {
        throw Object.assign(new Error('Sign in to sync the entries saved on this phone.'),{ status:401 });
      }
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        const message = body.error || `SRCA returned HTTP ${response.status}.`;
        const detail = photoPart === undefined
          ? message
          : `Photo upload part ${Number(photoPart) + 1} failed: ${message}`;
        throw Object.assign(new Error(`${detail} The entry is still saved on this phone. Tap Sync now to retry; if it happens again, share this message with your administrator.`),{ status:response.status });
      }
      return response.status === 204 ? null : await response.json();
    } catch (error) {
      if (error.name === 'AbortError') {
        const message = photoPart === undefined
          ? 'SRCA did not respond in time.'
          : `Uploading photo part ${Number(photoPart) + 1} timed out after ${timeoutMs / 1000} seconds.`;
        throw Object.assign(new Error(`${message} The entry is still saved on this phone. Tap Sync now to retry; if it happens again, share this message with your administrator.`),{ status:503 });
      }
      if (error.status) throw error;
      throw Object.assign(new Error('Could not reach SRCA. The entry is still saved on this phone; try syncing again.'),{ status:503 });
    } finally {
      clearTimeout(timeout);
    }
  }

  async function transfer(owner, csrf, entry) {
    const chunkSize = 65536;
    for (const photo of entry.photos) {
      if (photo.reuse) continue;
      const parts = Math.ceil(photo.blob.size / chunkSize);
      for (let part = photo.next || 0; part < parts; part++) {
        await api(`photos/${photo.id}/${part}`, {
          method:'PUT', headers:{'Content-Type':'application/octet-stream','X-SRCA-CSRF':csrf},
          body:photo.blob.slice(part*chunkSize,(part+1)*chunkSize),
        });
        photo.next = part + 1;
        await save(entry);
      }
    }
    const photos = entry.photos.map(photo => photo.reuse ? { reuse:photo.reuse } : ({
      id:photo.id, parts:Math.ceil(photo.blob.size/chunkSize), identifiable:photo.identifiable,
      confirmed:photo.confirmed, alt:photo.alt, people:photo.people, name:photo.name,
    }));
    const result = await api('entries', {
      method:'POST', headers:{'Content-Type':'application/json','X-SRCA-CSRF':csrf},
      body:JSON.stringify({ ...entry.fields, entry:entry.entry, revision:entry.revision, base:entry.base, photos }),
    });
    await save({ owner, entry:entry.entry, revision:entry.revision,
      status:result.state === 'conflict' ? 'conflict' : 'synced', date:entry.fields.date, type:entry.fields.type,
      title:entry.title, savedAt:Date.now() });
  }

  async function runSync() {
    const owner = await getDevice('owner');
    if (!owner) return;
    const queued = (await entries(owner)).filter(item => item.status === 'queued' && item.syncRequested === true);
    if (!queued.length) return;
    // Validate saved photos before making any network request for an entry.
    // This catches oversized photos retained by older app versions while offline.
    const waiting = [];
    let changed = false;
    for (const entry of queued) {
      const invalidPhoto = entry.photos?.find(photo => !photo.reuse &&
        (!photo.blob || photo.blob.type !== 'image/jpeg' || photo.blob.size > 250000));
      if (invalidPhoto) {
        const missing = !invalidPhoto.blob;
        await save({ ...entry, status:'blocked', error:missing
          ? 'A saved photo is missing from this device. Edit the visit, remove that photo, and add it again.'
          : 'A saved photo is not a compressed JPEG under 250 KB. Edit this visit to compress it before syncing.' });
        changed = true;
      } else waiting.push(entry);
    }
    if (!waiting.length) return changed;
    const current = await api('session');
    if (current.owner !== owner || (await getDevice('owner')) !== owner) {
      throw Object.assign(new Error('Sign in as the staff member who recorded these entries.'), {status:401});
    }
    for (const entry of waiting.sort((a,b) => a.savedAt-b.savedAt)) {
      if (entry.requiresAdmin && !current.canDelete) continue;
      try { await transfer(owner,current.csrf,entry); changed = true; }
      catch (error) {
        if ([400,404].includes(error.status)) {
          await save({ ...entry, status:'blocked', error:error.message });
          changed = true;
          continue;
        }
        if (error.status === 409) {
          // If staged parts expired, replay from the retained files on the next run.
          entry.photos.forEach(photo => { photo.next = 0; });
          await save(entry);
        }
        throw error;
      }
    }
    return changed;
  }
  function sync() {
    return root.navigator?.locks ? root.navigator.locks.request('srca-field-sync', runSync) : runSync();
  }
  root.fieldStore = { getDevice, setDevice, entries, save, read, remove, api, sync, requestSync };
})(globalThis);

