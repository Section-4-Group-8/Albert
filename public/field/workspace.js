(() => {
  const store = fieldStore;
  const byId = id => document.getElementById(id);
  const form = byId('entry-form');
  const consentForm = byId('consent-form');
  const modal = byId('consent-dialog');
  const pad = byId('signature');
  const ctx = pad.getContext('2d');
  const editor = location.pathname === '/field/new' || location.pathname === '/field/edit';
  const labels = { visit:'Project visit', people_served:'People served', business_metrics:'Business metrics' };
  const statuses = { draft:'Draft on phone', queued:'Saved on this phone · not sent', syncRequested:'Sync requested · waiting for connection', synced:'Sent for review',
    conflict:'Conflicting edit · with reviewer', blocked:'Needs attention', approved:'Approved', rejected:'Rejected', pending:'Pending review' };
  let canDeleteRemote = false;
  let owner, context, current, strokes = [], tracing = false, consentPhoto, consentUrl;
  let photoUrls = [];
  let writes = Promise.resolve();
  let syncing = false;
  let previewBusy = false;
  let worker;
  const uniqueId = () => crypto.randomUUID();
  const now = () => new Date(Date.now() + 11*60*60*1000).toISOString().slice(0,10);
  const val = key => form.elements.namedItem(key);
  const cval = key => consentForm.elements.namedItem(key);
  const photoPreview = photo => photo.bytes ? new Blob([photo.bytes],{type:'image/jpeg'}) : photo.blob;
  const message = value => {
    const notice = byId('app-message');
    notice.textContent = value || '';
    notice.hidden = !value;
  };
  document.querySelectorAll('[data-back-dashboard]').forEach(control => {
    control.addEventListener('click',async () => {
      control.disabled = true;
      try {
        if (current?.status === 'draft') await persist();
        location.assign('/field/');
      } catch {
        control.disabled = false;
        saveStatus('Could not save this draft. Please try again.');
      }
    });
  });
  const saveStatus = value => { byId('save-status').textContent = value || ''; };
  const html = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  function button(label, handler) {
    const element = html('button',label,'secondary');
    element.type = 'button';
    element.addEventListener('click',handler);
    return element;
  }
  function badge(status) {
    const item = html('span',statuses[status] || status,'badge');
    item.dataset.state = status;
    return item;
  }
  function network() {
    byId('network').textContent = navigator.onLine ? 'Online' : 'Offline';
    byId('sign-out').disabled = !navigator.onLine;
  }
  function onlineError(error) {
    if (error?.status === 401) return 'Reconnect and sign in again to send the entries on this phone. Your saved entries are still here.';
    if (error?.status && error.message) return error.message;
    return 'Sync paused. Your unsent entries are still on this phone.';
  }

  // Cache only the signed-in user's records for offline use, even when the online view includes
  // other recorders.
  async function refreshContext() {
    const currentOwner = owner;
    const data = await store.api('bootstrap');
    if (owner === currentOwner) {
      context = data;
      await store.setDevice('context:' + currentOwner, {
        ...data, records: data.records.filter(record => String(record.recorder_id) === currentOwner),
      });
    }
    return data;
  }

  // Use saved context when offline or reconnecting. An explicit permission denial clears the
  // cached context.
  async function getContext() {
    const previous = await store.getDevice('owner');
    canDeleteRemote = false;
    owner = previous;
    if (!navigator.onLine) return owner && store.getDevice('context:' + owner);
    let session;
    try { session = await store.api('session'); }
    catch (error) {
      if (error.status === 403) {
        if (owner) await store.setDevice('context:' + owner, null);
        await store.setDevice('owner', null);
        owner = null;
        throw error;
      }
      const cached = owner && await store.getDevice('context:' + owner);
      if (cached) {
        message(error.status === 401
          ? 'Your sign-in needs to reconnect. This phone keeps your saved entries; sign in again when connected to sync.'
          : 'Connection unavailable. Using the information saved on this phone.');
        return cached;
      }
      throw error;
    }
    owner = session.owner;
    canDeleteRemote = session.canDelete === true;
    await store.setDevice('owner',owner);
    try {
      return await refreshContext();
    } catch (error) {
      const cached = await store.getDevice('context:' + owner);
      if (!cached) throw error;
      message('Project and pillar lists are temporarily unavailable. Using the saved lists.');
      return cached;
    }
  }

  function setOptions(select, values, selected, first) {
    const placeholder = new Option(first,'',false,!selected);
    select.replaceChildren(placeholder);
    for (const [key,label] of values) select.add(new Option(label,key,false,key===String(selected)));
  }

  async function dashboard() {
    const local = (await store.entries(owner)).filter(item => !item.requiresAdmin || canDeleteRemote);
    const entries = byId('entry-list');
    entries.replaceChildren();
    const known = new Set();
    const groups = [
      { key:'draft', title:'Draft' },
      { key:'attention', title:'Needs attention' },
      { key:'waiting', title:'Waiting to sync' },
      { key:'pending', title:'Pending review' },
      { key:'approved', title:'Approved' },
      { key:'archived', title:'Archived' },
    ];
    const cards = new Map(groups.map(group => [group.key, []]));
    const groupFor = status => {
      switch (String(status || '').toLowerCase()) {
        case 'draft': return 'draft';
        case 'blocked': case 'conflict': case 'rejected': return 'attention';
        case 'queued': case 'syncrequested': return 'waiting';
        case 'approved': return 'approved';
        default: return 'pending';
      }
    };
    const ordered = [...local].sort((a,b) => b.savedAt-a.savedAt);
    for (const item of ordered) {
      const remote = context.records.find(record => record.entry_id === item.entry);
      if (remote?.field_archived_at || (remote && (item.status === 'synced' ||
          (item.status === 'conflict' && remote.conflicts && !remote.conflicts.includes(item.revision))))) continue;
      known.add(item.entry);
      const status = item.status === 'queued' && item.syncRequested ? 'syncRequested' : item.status;
      cards.get(groupFor(status)).push({
        id:item.entry, title:item.title || labels[item.type || item.fields?.type],
        date:item.date || item.fields?.date, status,
        editable:['draft','blocked'].includes(item.status), deletable:item.status === 'draft', error:item.error,
      });
    }
    for (const record of context.records) {
      if (known.has(record.entry_id)) continue;
      const archived = Boolean(record.field_archived_at);
      cards.get(archived ? 'archived' : groupFor(record.status)).push({
        id:record.entry_id, title:record.initiative, date:record.observed_on,
        status:archived ? 'Archived' : record.status, editable:!archived,
        deletable:!archived && canDeleteRemote && record.status === 'pending',
        details:archived ? record.note : null,
      });
    }
    let hasEntries = false;
    for (const group of groups) {
      const items = cards.get(group.key);
      if (!items.length) continue;
      hasEntries = true;
      const section = html('section',null,'entry-group');
      section.setAttribute('aria-labelledby','entries-group-' + group.key);
      const heading = html('h3',`${group.title} (${items.length})`,'entry-group-heading');
      heading.id = 'entries-group-' + group.key;
      section.append(heading);
      for (const item of items) {
        addCard(section,item.id,item.title,item.date,item.status,item.editable,item.error,item.deletable,item.details);
      }
      entries.append(section);
    }
    if (!hasEntries) entries.append(html('p','Your saved entries will appear here.','empty'));
  }

  function addCard(container, id, title, date, status, editable, error, deletable, details) {
    const card = html('article',null,'entry');
    const row = html('div',null,'entry-card');
    const info = html('div');
    info.append(html('h4',title || 'Field entry','entry-name'),html('p',date || ''));
    const actions = html('div',null,'row');
    actions.append(badge(status));
    if (editable) {
      const edit = html('a',status === 'draft' ? 'Continue draft' : 'Edit','secondary');
      edit.href = '/field/edit?id=' + encodeURIComponent(id);
      actions.append(edit);
    }
    if (deletable) actions.append(button('Delete',() => deleteEntry(id,status)));
    row.append(info,actions);
    card.append(row);
    if (error) card.append(html('p','Why it needs attention: ' + error,'entry-error'));
    if (details) {
      const note = html('details');
      note.append(html('summary','Visit note'),html('p',details));
      card.append(note);
    }
    container.append(card);
  }

  async function deleteEntry(id,status) {
    const prompt = status === 'draft'
      ? 'Delete this draft from this phone? This cannot be undone.'
      : 'Delete this pending visit from SRCA review? This will archive it and cannot be undone.';
    if (!window.confirm(prompt)) return;
    try {
      if (status === 'draft') await store.remove(owner,id);
      else {
        const session = await store.api('session');
        await store.api('entries/' + encodeURIComponent(id),{
          method:'DELETE',headers:{'X-SRCA-CSRF':session.csrf},
        });
        await store.remove(owner,id);
      }
      context = await getContext();
      await dashboard();
      message(status === 'draft' ? 'Draft deleted from this phone.' : 'Pending visit deleted.');
    } catch (error) {
      message(error.message || 'Could not delete this entry. Please try again.');
    }
  }

  function updateInputs(preferred = val('initiative')?.value) {
    const isBusiness = val('type').value === 'business_metrics';
    const allowedTypes = current.has_business_metrics ? ['business_metrics']
      : current.has_service_metrics ? ['visit','people_served'] : ['visit','people_served','business_metrics'];
    setOptions(val('type'),allowedTypes.map(type => [type,{
      visit:'Project visit',people_served:'People served',business_metrics:'Business metrics',
    }[type]]),val('type').value,'Choose entry type');
    const options = context.options.initiatives.filter(item =>
      (isBusiness || current.has_business_metrics) ? item.initiative_kind === 'business' : true);
    setOptions(val('initiative'), options.map(item => [item.initiative_id,item.name]),preferred,'Choose a project or business');
    const classificationLocked = Boolean(current.base && !current.allowClassificationChange);
    val('initiative').disabled = classificationLocked;
    val('type').disabled = classificationLocked || Boolean(current.has_business_metrics);
    const classificationNote = byId('classification-note');
    let help = '';
    if (classificationLocked) {
      help = 'The entry type and project or business stay fixed after approval. Other visit details can still be edited.';
    } else if (current.has_business_metrics) {
      help = 'This entry has saved business metrics. You can choose another business.';
    } else if (current.has_service_metrics) {
      help = 'This entry has saved people-served totals. Choose Project visit or People served.';
    }
    classificationNote.textContent = help;
    classificationNote.hidden = !help;
    byId('business-fields').hidden = !isBusiness;
    byId('people-fields').hidden = isBusiness;
    val('people').required = val('type').value === 'people_served';
    val('people').disabled = isBusiness;
    val('reportingMonth').required = isBusiness;
    for (const key of ['reportingMonth','employees','hours','revenue']) val(key).disabled = !isBusiness;
  }

  function classificationFor(record) {
    return {
      allowClassificationChange: record.can_change_classification ??
        (!record.public_revision_id && ['pending','rejected'].includes(record.status)),
      has_business_metrics:record.has_business_metrics,
      has_service_metrics:record.has_service_metrics,
    };
  }

  async function openEditor() {
    const id = new URLSearchParams(location.search).get('id');
    let wasBlocked = false;
    if (id) {
      const record = context.records.find(item => item.entry_id === id);
      if (record?.field_archived_at) {
        throw new Error('Archived entries cannot be edited.');
      }
      const saved = await store.read(owner,id);
      if (saved?.requiresAdmin && !canDeleteRemote) throw new Error('This visit requires an administrator connection.');
      if (saved && ['draft','blocked'].includes(saved.status)) {
        current = { ...saved, status:'draft', syncRequested:false, error:undefined };
        if (saved.base && record) Object.assign(current,classificationFor(record));
        wasBlocked = saved.status === 'blocked';
      } else {
        if (!record || (saved && ['queued','conflict'].includes(saved.status))) {
          throw new Error('This entry is not available to edit. Open it from the dashboard.');
        }
        current = {
          owner, entry:id, revision:uniqueId(), base:record.revision_id, status:'draft',
          requiresAdmin: String(record.recorder_id ?? owner) !== owner,
          ...classificationFor(record),
          fields:{ type:record.entry_type, initiative:record.initiative_id, site:record.site_id, date:record.observed_on,
            latitude:record.latitude, longitude:record.longitude, note:record.note, people:record.people_served,
            reportingMonth:record.reporting_month, employees:record.employees, hours:record.hours, revenue:record.monthly_revenue,
            pillars:record.pillars },
          photos:record.photos.map(reuse => ({ reuse })), title:record.initiative, savedAt:Date.now(),
        };
      }
    } else {
      current = { owner, entry:uniqueId(), revision:uniqueId(), base:null, status:'draft',
        fields:{ type:'visit', date:now(), reportingMonth:now().slice(0,7), pillars:[] }, photos:[], savedAt:Date.now() };
    }

    for (const key of ['type','date','latitude','longitude','note','people','reportingMonth','employees','hours','revenue']) {
      if (current.fields[key] != null) val(key).value = current.fields[key];
    }
    setOptions(val('site'), context.options.sites.map(item => [item.site_id,item.name]),current.fields.site,'Choose a site');
    const pillars = byId('pillar-options');
    for (const pillar of context.options.pillars) {
      const label = html('label',null,'check');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'pillars';
      checkbox.value = pillar.pillar_code;
      checkbox.checked = current.fields.pillars.includes(pillar.pillar_code);
      label.append(checkbox,document.createTextNode(pillar.label));
      pillars.append(label);
    }
    updateInputs(current.fields.initiative);
    byId('entry-title').textContent = id ? 'Edit field entry' : 'New field entry';
    renderPhotos();
    byId('editor').hidden = false;
    if (!id || wasBlocked) await persist();
    if (!current.base && !val('latitude').value && navigator.permissions) {
      navigator.permissions.query({ name:'geolocation' }).then(permission => {
        if (permission.state === 'granted' && !val('latitude').value) byId('gps').click();
      }).catch(()=>{});
    }
  }

  function snapshot() {
    const inputs = new FormData(form);
    const fields = Object.fromEntries(inputs);
    fields.pillars = inputs.getAll('pillars');
    fields.type = val('type').value;
    fields.initiative = val('initiative').value;
    current.fields = fields;
    current.title = context.options.initiatives.find(item => item.initiative_id === fields.initiative)?.name;
    current.savedAt = Date.now();
  }
  function persist() {
    snapshot();
    // Snapshot mutable form objects. IndexedDB clones the photo bytes when saving.
    const data = {
      ...current,
      fields:{ ...current.fields, pillars:[...(current.fields.pillars || [])] },
      photos:current.photos.map(photo => ({
        ...photo,
        people:(photo.people || []).map(person => ({
          ...person,
          signature:person.signature ? {
            ...person.signature,
            strokes:person.signature.strokes?.map(stroke => stroke.map(point => [...point])),
          } : person.signature,
        })),
      })),
    };
    // Queue local saves in order so an earlier snapshot cannot finish after a newer one.
    const save = writes.catch(() => {}).then(() => store.save(data));
    writes = save;
    save.then(() => {
      if (current.status === 'draft') {
        history.replaceState(null,'','/field/edit?id=' + encodeURIComponent(current.entry));
        saveStatus('Draft saved on this phone.');
      }
    }, () => saveStatus('The phone could not save this draft. Check available storage.'));
    return save;
  }

  function localSaveMessage(error) {
    if (error?.name === 'QuotaExceededError') {
      return 'Safari could not store this entry for SRCA Field. Keep this page open and remove an old unsent draft before retrying.';
    }
    if (error?.name === 'AbortError') {
      return 'Safari interrupted the local save. Keep this page open and press Save entry again.';
    }
    if (error?.name === 'DataCloneError') {
      return 'Safari could not store one of this entry’s attachments. Remove and add the photo again, then retry.';
    }
    return `Safari could not save this entry locally (${error?.name || 'browser storage error'}). Keep this page open and retry.`;
  }

  function renderPhotos() {
    photoUrls.forEach(URL.revokeObjectURL);
    photoUrls = [];
    const list = byId('photo-list');
    list.replaceChildren();
    const photoCount = current.photos.length;
    byId('photo-count').textContent = photoCount + ' of 3';
    byId('photo-add-label').textContent = photoCount ? 'Add another photo' : 'Add photo';
    byId('photo-picker').setAttribute('aria-label',photoCount ? 'Add another photo' : 'Add a photo');
    const photoLimitReached = photoCount >= 3 || previewBusy;
    byId('photo-picker').disabled = photoLimitReached;
    byId('attach-photo').setAttribute('aria-disabled',String(photoLimitReached));
    for (const photo of current.photos) {
      const item = html('article',null,'photo');
      if (photo.reuse) {
        item.append(html('h3','Photo from previous version'),html('p','Its saved consent follows this photo.'));
      } else {
        const image = photoPreview(photo);
        if (image?.size) {
          const preview = html('img',null,'thumb');
          preview.src = URL.createObjectURL(image);
          photoUrls.push(preview.src);
          preview.alt = 'Attached photo preview';
          item.append(preview);
        } else {
          item.append(html('p','The photo is unavailable on this phone. Remove it and add it again.'));
        }
        const photoName = html('label','Photo name (required)');
        const name = document.createElement('input');
        name.maxLength = 120;
        name.required = true;
        name.value = photo.name ?? ('Photo-' + photo.id + '.jpg');
        name.addEventListener('input',() => { photo.name = name.value; void persist().catch(()=>{}); });
        photoName.append(name);
        const description = html('label','Photo description');
        const alt = document.createElement('input');
        alt.maxLength = 250;
        alt.required = true;
        alt.value = photo.alt;
        alt.addEventListener('input',() => { photo.alt = alt.value; void persist().catch(()=>{}); });
        description.append(alt);
        const label = html('label','Who can be recognized in this photo?');
        const people = document.createElement('select');
        setOptions(people,[['no','No recognizable people'],['yes','One or more people']],photo.identifiable === true
          ? 'yes' : photo.identifiable === false ? 'no' : '', 'Choose one');
        people.required = true;
        people.addEventListener('change', () => {
          if (people.value === 'no' && photo.people.length && !confirm('Remove the signed forms for this photo?')) {
            people.value = 'yes';
            return;
          }
          photo.identifiable = people.value ? people.value === 'yes' : null;
          photo.confirmed = Boolean(people.value);
          if (people.value === 'no') photo.people = [];
          renderPhotos();
          void persist().catch(()=>{});
        });
        label.append(people);
        item.append(photoName,description,label);
        if (photo.identifiable === true) {
          for (const [index,person] of photo.people.entries()) {
            const row = html('div',null,'row between');
            row.append(html('span','Signed: ' + (person.role === 'guardian' ? person.giver : person.subject)),
              button('Remove consent',() => {
                if (!confirm('Remove this signed consent?')) return;
                photo.people.splice(index,1); renderPhotos(); void persist().catch(()=>{});
              }));
            item.append(row);
          }
          const sign = button('Collect signature',() => openConsent(photo));
          sign.disabled = !image?.size || photo.people.length >= 15;
          item.append(sign);
        }
      }
      item.append(button('Remove photo',() => {
        if (!confirm('Remove this photo from this version?')) return;
        current.photos = current.photos.filter(value => value !== photo);
        renderPhotos();
        void persist().catch(()=>{});
      }));
      list.append(item);
    }
  }

  async function openImage(file) {
    if (window.createImageBitmap) return createImageBitmap(file);
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      const loaded = new Promise((resolve,reject) => { image.onload=resolve; image.onerror=reject; });
      image.src=url;
      await loaded;
      return image;
    } finally { URL.revokeObjectURL(url); }
  }

  async function jpegWithoutMetadata(blob) {
    const bytes = new DataView(await blob.arrayBuffer());
    const kept = [blob.slice(0,2)];
    for (let offset=2; offset+4<=bytes.byteLength;) {
      const marker = bytes.getUint16(offset);
      const length = bytes.getUint16(offset+2);
      const end = offset + 2 + length;
      if (marker === 0xffda) {
        kept.push(blob.slice(offset));
        return new Blob(kept,{type:'image/jpeg'});
      }
      if (length < 2 || end > bytes.byteLength) break;
      // Canvas exports can include a color profile. Drop all metadata before saving.
      if ((marker < 0xffe0 || marker > 0xffef) && marker !== 0xfffe) kept.push(blob.slice(offset,end));
      offset=end;
    }
    throw new Error('Could not prepare that JPEG photo.');
  }

  async function compressedPhoto(file) {
    if (!file?.size || file.size > 24*1024*1024) throw new Error('Choose an image smaller than 24 MB.');
    const image = await openImage(file);
    try {
      const canvas = document.createElement('canvas');
      let scale = Math.min(1,1200 / Math.max(image.width,image.height));
      for (let pass=0; pass<8; pass++,scale*=.8) {
        for (const quality of [.74,.56,.38,.24]) {
          canvas.width = Math.max(1,Math.round(image.width*scale));
          canvas.height = Math.max(1,Math.round(image.height*scale));
          const painter = canvas.getContext('2d',{alpha:false});
          if (!painter) throw new Error('This browser could not prepare the photo. Try reopening SRCA Field.');
          painter.fillStyle = '#fff';
          painter.fillRect(0,0,canvas.width,canvas.height);
          painter.drawImage(image,0,0,canvas.width,canvas.height);
          const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/jpeg',quality));
          if (!blob) throw new Error('This browser could not convert the photo to JPEG. Try another photo.');
          const cleaned = await jpegWithoutMetadata(blob);
          if (cleaned.size <= store.maxPhotoBytes) return cleaned;
        }
      }
      throw new Error('This photo could not be reduced below 250 KB. Try cropping it or choosing a smaller image.');
    } finally { image.close?.(); }
  }

  function openConsent(photo) {
    consentPhoto = photo;
    strokes = [];
    draw();
    consentForm.reset();
    byId('consent-error').textContent = '';
    byId('consent-statement').textContent = fieldPhotoConsent.statement;
    consentUrl = URL.createObjectURL(photoPreview(photo));
    byId('consent-photo').src = consentUrl;
    updateConsent();
    modal.showModal();
  }
  function updateConsent() {
    if (cval('minor').checked) cval('role').value = 'guardian';
    const guardian = cval('role').value === 'guardian';
    const typed = cval('method').value === 'typed';
    byId('giver-field').hidden = !guardian;
    cval('giver').required = guardian;
    byId('typed-signature').hidden = !typed;
    cval('signatureName').required = typed;
    byId('drawn-signature').hidden = typed;
  }
  function draw() {
    ctx.clearRect(0,0,pad.width,pad.height);
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#183247';
    for (const points of strokes) {
      ctx.beginPath();
      for (const [index,[x,y]] of points.entries()) {
        if (index) ctx.lineTo(x * pad.width / 1000,y * pad.height / 1000);
        else ctx.moveTo(x * pad.width / 1000,y * pad.height / 1000);
      }
      ctx.stroke();
    }
  }
  function signaturePoint(event) {
    const rect = pad.getBoundingClientRect();
    const scaled = (value, start, size) => Math.round(Math.max(0,Math.min(1000,(value-start)*1000/size)));
    return [scaled(event.clientX,rect.left,rect.width),scaled(event.clientY,rect.top,rect.height)];
  }
  pad.addEventListener('pointerdown', event => {
    if (strokes.length >= 40 || strokes.flat().length >= 450 || tracing) return;
    tracing = true;
    pad.setPointerCapture(event.pointerId);
    strokes.push([signaturePoint(event)]);
  });
  pad.addEventListener('pointermove', event => {
    if (!tracing || !pad.hasPointerCapture(event.pointerId) || strokes.flat().length >= 450) return;
    const points = strokes.at(-1);
    const point = signaturePoint(event);
    if (Math.hypot(point[0]-points.at(-1)[0],point[1]-points.at(-1)[1]) < 3) return;
    points.push(point);
    draw();
  });
  pad.addEventListener('lostpointercapture',() => { tracing = false; });
  byId('clear-signature').addEventListener('click',() => { strokes=[]; draw(); });
  byId('close-consent').addEventListener('click',() => modal.close());
  modal.addEventListener('close',() => { if (consentUrl) URL.revokeObjectURL(consentUrl); consentUrl=undefined; });
  consentForm.addEventListener('change',updateConsent);
  consentForm.addEventListener('submit',async event => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(consentForm));
    const subject = fields.subject.trim();
    const giver = fields.role === 'guardian' ? fields.giver.trim() : subject;
    const error = byId('consent-error');
    let signature;
    if (fields.method === 'typed' && fields.signatureName?.trim().toLowerCase() === giver.toLowerCase() && giver) {
      signature = { method:'typed', name:giver };
    } else if (fields.method === 'drawn' && strokes.flat().length >= 3) {
      const xs = strokes.flat().map(point => point[0]);
      if (Math.max(...xs)-Math.min(...xs) >= 12) signature = { method:'drawn', strokes };
    }
    if (!subject || !giver || !signature || !fields.agreed) {
      error.textContent = 'Enter the signer’s details, sign the form, and confirm their permission.';
      return;
    }
    const permission = {
      subject,giver,minor:Boolean(fields.minor),role:fields.role,signature,agreed:true,
      granted:new Date().toISOString(),version:fieldPhotoConsent.version,
    };
    consentPhoto.people.push(permission);
    try {
      await persist();
      modal.close();
      renderPhotos();
    } catch {
      consentPhoto.people.pop();
      error.textContent = 'The signature could not be saved. Check available storage and try again.';
    }
  });

  byId('photo-picker').addEventListener('change',async event => {
    const file = event.currentTarget.files[0];
    if (!file || current.photos.length >= 3 || previewBusy) return;
    previewBusy = true;
    byId('photo-picker').value = '';
    renderPhotos();
    saveStatus('Preparing photo…');
    try {
      const blob = await compressedPhoto(file);
      const bytes = await blob.arrayBuffer();
      current.photos.push({ id:uniqueId(),bytes,name:file.name.slice(0,120),alt:'',identifiable:null,confirmed:false,people:[],next:0 });
      await persist();
    } catch (error) { saveStatus(error.message || 'This photo could not be loaded.'); }
    finally { previewBusy=false; renderPhotos(); }
  });
  byId('gps').addEventListener('click',() => {
    if (!navigator.geolocation) { saveStatus('GPS unavailable. Enter the coordinates manually.'); return; }
    saveStatus('Getting your location…');
    navigator.geolocation.getCurrentPosition(({coords}) => {
      val('latitude').value = coords.latitude.toFixed(6);
      val('longitude').value = coords.longitude.toFixed(6);
      void persist().catch(()=>{});
    },() => saveStatus('The phone could not get a GPS fix. Try outside or enter coordinates manually.'),
    {enableHighAccuracy:true,timeout:12000,maximumAge:0});
  });
  form.addEventListener('change',event => {
    if (event.target.name === 'type') updateInputs();
    if (event.target.id !== 'photo-picker') void persist().catch(()=>{});
  });
  form.addEventListener('input',event => {
    if (event.target.name === 'note' || ['latitude','longitude','people','employees','hours','revenue'].includes(event.target.name)) {
      void persist().catch(()=>{});
    }
  });
  form.addEventListener('submit',async event => {
    event.preventDefault();
    if (previewBusy) { saveStatus('Wait for the photo to finish preparing.'); return; }
    snapshot();
    if (!current.fields.pillars.length) { saveStatus('Choose at least one pillar.'); return; }
    if (current.fields.type === 'business_metrics' && !['employees','hours','revenue'].some(key => current.fields[key])) {
      saveStatus('Enter at least one business metric.'); return;
    }
    const names = current.photos.filter(photo => !photo.reuse)
      .map(photo => (photo.name ?? ('Photo-' + photo.id + '.jpg')).normalize('NFC').trim().toLowerCase());
    if (names.some(name => !name) || new Set(names).size !== names.length) {
      saveStatus('Give each photo a different name before submitting.'); return;
    }
    if (current.photos.some(photo => !photo.reuse && (!photo.alt.trim() || !photo.confirmed ||
      (photo.identifiable && !photo.people.length)))) {
      saveStatus('Finish the description and required consent forms for every photo.'); return;
    }
    const submit = event.submitter;
    submit.disabled = true;
    try {
      for (const photo of current.photos) {
        if (photo.reuse) continue;
        try {
          photo.bytes = await store.photoBytes(photo);
        } catch (error) {
          const source = photoPreview(photo);
          if (!source?.size) throw error;
          saveStatus('Compressing photos before saving…');
          const compressed = await compressedPhoto(source);
          photo.bytes = await compressed.arrayBuffer();
          photo.id = uniqueId();
          photo.next = 0;
        }
        delete photo.blob;
      }
      current.status = 'queued';
      await persist();
      await registerSync();
      location.assign('/field/');
    } catch (error) {
      current.status = 'draft';
      const storageFailure = ['QuotaExceededError','AbortError','DataCloneError'].includes(error?.name);
      saveStatus(storageFailure ? localSaveMessage(error) : (error.message || localSaveMessage(error)));
      submit.disabled = false;
    }
  });

  async function registerSync() {
    if (navigator.storage?.persist) void navigator.storage.persist().catch(()=>{});
    if (worker?.sync) await worker.sync.register('srca-field-entries').catch(()=>{});
  }
  async function requestSync() {
    const count = await store.requestSync(owner);
    if (count) await registerSync();
    return count;
  }
  async function sync(update = false) {
    if (syncing || !owner || !navigator.onLine) return;
    syncing = true;
    byId('sync').disabled = true;
    try {
      const changed = await store.sync();
      if (update || changed) await refreshContext();
      if (update) message('Sync checked. You can see each entry’s status below.');
    } catch (error) { message(onlineError(error)); }
    finally {
      syncing = false;
      byId('sync').disabled = false;
      if (!editor && owner) await dashboard();
    }
  }
  byId('sync').addEventListener('click',async () => {
    try {
      const count = await requestSync();
      if (!navigator.onLine) {
        message(count ? 'Sync requested. The saved entries will send when this device reconnects.'
          : 'There are no submitted entries waiting to send.');
        await dashboard();
      } else {
        void sync(true);
      }
    } catch (error) { message(onlineError(error)); }
  });
  byId('sign-out').addEventListener('click',async event => {
    const control = event.currentTarget;
    control.disabled = true;
    try {
      const session = await store.api('session');
      const response = await fetch('/field/logout',{
        method:'POST', headers:{ Accept:'application/json' }, body:new URLSearchParams({csrf:session.csrf}),
      });
      if (!response.ok) throw new Error('Sign-out was interrupted.');
      const { url } = await response.json();
      await store.setDevice('owner',null);
      location.assign(url);
    } catch { message('Reconnect before signing out.'); control.disabled=false; }
  });

  async function start() {
    network();
    if (navigator.storage?.persist) void navigator.storage.persist().catch(()=>{});
    try {
      context = await getContext();
      if (!owner || !context) throw new Error('Sign in online once and open the dashboard before going into the field.');
      byId('sign-out').hidden = false;
      if (navigator.serviceWorker) {
        const registration = navigator.onLine ? navigator.serviceWorker.register('/field/worker.js')
          : navigator.serviceWorker.getRegistration('/field/');
        registration.then(registration => {
          worker = registration;
          return registerSync();
        }).catch(() => message('Offline setup did not finish. Reopen the app when connected.'));
        navigator.serviceWorker.addEventListener('message', event => {
          if (event.data?.type === 'field-sync-complete' && !editor && owner && !syncing) {
            void refreshContext().then(() => dashboard()).catch(error => message(onlineError(error)));
          }
        });
      }
      if (editor) await openEditor();
      else {
        byId('dashboard').hidden = false;
        byId('create').hidden = !context.options.initiatives.length || !context.options.pillars.length;
        await dashboard();
        message(byId('create').hidden ? 'Ask an SRCA administrator to add projects and pillars before recording entries.' : '');
      }
      window.addEventListener('online',() => { network(); void sync(true); });
      window.addEventListener('offline',network);
      window.addEventListener('pageshow',event => {
        if (event.persisted) { network(); void sync(true); }
      });
      document.addEventListener('visibilitychange',() => {
        if (document.visibilityState === 'visible') { network(); void sync(true); }
      });
      setInterval(() => void sync(),30000);
      void sync();
    } catch (error) {
      byId('locked').hidden = false;
      message(error.message || 'This device could not open SRCA Field.');
    }
  }
  void start();
})();

