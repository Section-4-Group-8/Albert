// The workspace and service worker share this IndexedDB queue and upload logic.
((root) => {
  const databaseName = 'srca-field';
  const maxPhotoBytes = 250000;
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
  // Resolve after the transaction commits so callers can report that a local write finished.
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
    for (const entry of waiting) {
      if (!entry.syncRequested) await save({ ...entry, syncRequested:true });
    }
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
        const nextStep = [400,404,413].includes(response.status)
          ? 'Open the visit to review it, or share this message with your administrator.'
          : 'Tap Sync now to retry. If it happens again, share this message with your administrator.';
        throw Object.assign(new Error(`${detail} The entry is still saved on this phone. ${nextStep}`),{ status:response.status });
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

  async function photoBytes(photo) {
    const size = photo.bytes?.byteLength ?? photo.blob?.size;
    const invalid = message => Object.assign(new Error(message),{status:400});
    if (!size) throw invalid('A saved photo is missing from this device. Edit the visit and add the photo again.');
    if (size > maxPhotoBytes) {
      throw invalid('A saved photo exceeds 250 KB. Open the visit and save it again to compress the photo.');
    }
    let bytes;
    try {
      bytes = photo.bytes ?? await photo.blob.arrayBuffer();
    } catch {
      throw invalid('This phone could not read a saved photo. Edit the visit and add the photo again.');
    }
    const jpeg = new Uint8Array(bytes);
    if (jpeg.length !== size || jpeg.length < 4 || jpeg[0] !== 255 || jpeg[1] !== 216 ||
        jpeg[jpeg.length - 2] !== 255 || jpeg[jpeg.length - 1] !== 217) {
      throw invalid('A saved photo could not be read as a JPEG. Edit the visit to prepare it again.');
    }
    return bytes;
  }

  // Resume at the saved chunk index. Submit the visit revision after all its new photos are
  // staged.
  async function transfer(owner, csrf, entry) {
    const chunkSize = 65536;
    const files = new Map();
    for (const photo of entry.photos) {
      if (!photo.reuse) files.set(photo, await photoBytes(photo));
    }
    const photos = [];
    for (const photo of entry.photos) {
      if (photo.reuse) {
        photos.push({reuse:photo.reuse});
        continue;
      }
      // Upload bytes rather than a Blob whose backing file belongs to IndexedDB.
      // The checkpoint write below replaces the saved photo record in the browser.
      const bytes = files.get(photo);
      photo.bytes = bytes;
      delete photo.blob;
      const parts = Math.ceil(bytes.byteLength / chunkSize);
      const next = Number.isInteger(photo.next) && photo.next >= 0 && photo.next <= parts ? photo.next : 0;
      for (let part = next; part < parts; part++) {
        await api(`photos/${photo.id}/${part}`, {
          method:'PUT', headers:{'Content-Type':'application/octet-stream','X-SRCA-CSRF':csrf},
          body:bytes.slice(part*chunkSize,(part+1)*chunkSize),
        });
        photo.next = part + 1;
        await save(entry);
      }
      photos.push({
        id:photo.id, parts, identifiable:photo.identifiable,
        confirmed:photo.confirmed, alt:photo.alt, people:photo.people, name:photo.name,
      });
    }
    const result = await api('entries', {
      method:'POST', headers:{'Content-Type':'application/json','X-SRCA-CSRF':csrf},
      body:JSON.stringify({ ...entry.fields, entry:entry.entry, revision:entry.revision, base:entry.base, photos }),
    });
    await save({ owner, entry:entry.entry, revision:entry.revision,
      status:result.state === 'conflict' ? 'conflict' : 'synced', date:entry.fields.date, type:entry.fields.type,
      title:entry.title, savedAt:Date.now() });
  }

  // Check the server session against the local owner before sending any queued entries.
  async function runSync() {
    const owner = await getDevice('owner');
    if (!owner) return;
    const waiting = (await entries(owner)).filter(item => item.status === 'queued' && item.syncRequested === true);
    if (!waiting.length) return;
    let changed = false;
    const current = await api('session');
    if (current.owner !== owner || (await getDevice('owner')) !== owner) {
      throw Object.assign(new Error('Sign in as the staff member who recorded these entries.'), {status:401});
    }
    for (const entry of waiting.sort((a,b) => a.savedAt-b.savedAt)) {
      if (entry.requiresAdmin && !current.canDelete) continue;
      try { await transfer(owner,current.csrf,entry); changed = true; }
      catch (error) {
        if ([400,404,413].includes(error.status)) {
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
  // Use a browser lock when available to coordinate sync between tabs and the service worker.
  function sync() {
    return root.navigator?.locks ? root.navigator.locks.request('srca-field-sync', runSync) : runSync();
  }
  root.fieldStore = { getDevice, setDevice, entries, save, read, remove, api, sync, requestSync, photoBytes, maxPhotoBytes };
})(globalThis);

