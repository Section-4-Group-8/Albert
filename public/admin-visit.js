const visitForm = document.getElementById('staff-visit-form');
const locationButton = document.getElementById('staff-location');
const locationStatus = document.getElementById('staff-location-status');
const latitude = document.getElementById('latitude');
const longitude = document.getElementById('longitude');
const photoInput = document.getElementById('visit-photos');
const photoDetails = document.getElementById('visit-photo-details');
const photoStatus = document.getElementById('visit-photo-status');
const photoData = document.getElementById('visit-photo-data');
const clearPhotos = document.getElementById('visit-photos-clear');

function captureLocation() {
  locationButton.disabled = true;
  locationStatus.textContent = 'Finding your location…';
  navigator.geolocation.getCurrentPosition(({ coords }) => {
    latitude.value = coords.latitude.toFixed(6);
    longitude.value = coords.longitude.toFixed(6);
    locationStatus.textContent = 'Coordinates captured.';
    locationButton.disabled = false;
  }, () => {
    locationStatus.textContent = 'Location is unavailable. Enter the coordinates or try again.';
    locationButton.disabled = false;
  }, { timeout: 12000, maximumAge: 0 });
}

if (navigator.geolocation) {
  locationButton.hidden = false;
  locationButton.addEventListener('click', captureLocation);
  navigator.permissions?.query({ name: 'geolocation' }).then(permission => {
    if (permission.state === 'granted' && !latitude.value && !longitude.value) captureLocation();
  }).catch(() => {});
}

function showPhotoStatus(message) {
  photoStatus.textContent = message;
  photoStatus.hidden = !message;
}

function addPerson(container) {
  const group = document.createElement('fieldset');
  group.className = 'staff-field staff-consent';
  group.innerHTML = `<legend>Person shown</legend>
    <label class="staff-field">Full name<input maxlength="200" data-consent="subject" required></label>
    <label class="staff-check"><input type="checkbox" data-consent="minor">This person is a child</label>
    <label class="staff-field">Who gave consent?
      <select data-consent="role" required>
        <option value="">Select who gave consent</option>
        <option value="self">Person shown</option>
        <option value="guardian">Parent or guardian</option>
        <option value="authorized_representative">Authorized representative</option>
      </select></label>
    <label class="staff-field" hidden>Consent giver’s full name<input maxlength="200" data-consent="giver"></label>
    <label class="staff-field">Date and time consent was given (Solomon Islands time)
      <input type="datetime-local" data-consent="granted" required></label>
    <div><button class="button" type="button">Remove person</button></div>`;
  const role = group.querySelector('[data-consent="role"]');
  const minor = group.querySelector('[data-consent="minor"]');
  const giver = group.querySelector('[data-consent="giver"]');
  function updateRole() {
    if (minor.checked) role.value = 'guardian';
    for (const option of role.options) option.disabled = minor.checked && option.value !== 'guardian';
    giver.required = Boolean(role.value && role.value !== 'self');
    giver.parentElement.hidden = !giver.required;
  }
  role.addEventListener('change', updateRole);
  minor.addEventListener('change', updateRole);
  group.querySelector('button').addEventListener('click', () => {
    if (container.children.length === 1) {
      showPhotoStatus('Record at least one person or select that the photo has no identifiable people.');
      return;
    }
    group.remove();
    container.parentElement.querySelector('button[data-person]').focus();
  });
  container.append(group);
  return group;
}

function photoNameField(name) {
  const label = document.createElement('label');
  label.className = 'staff-field';
  label.textContent = 'Photo name (required)';
  const field = document.createElement('input');
  field.dataset.photoName = '';
  field.maxLength = 120;
  field.required = true;
  field.value = name.slice(0, 120);
  label.append(field);
  return label;
}

window.restoreVisitPhotos = (raw, entryId) => {
  photoInput.value = '';
  photoInput.setCustomValidity('');
  photoData.value = raw;
  const photos = raw ? JSON.parse(raw) : [];
  photoDetails.replaceChildren(...photos.map((photo, index) =>
    photoNameField(photo.name ?? `Photo-${entryId}-${index + 1}.jpg`)));
  clearPhotos.hidden = !photos.length;
  showPhotoStatus(photos.length ? 'Photos are attached. You can rename them before resubmitting.' : '');
};

function photoFields(file, index) {
  const group = document.createElement('fieldset');
  group.className = 'staff-panel staff-stack';
  group.innerHTML = `<legend>Photo ${index + 1}</legend>
    <label class="staff-field">Description for the public site (leave out names)<input data-alt maxlength="250" required></label>
    <label class="staff-field">Does this photo show identifiable people?
      <select data-identifiable required>
        <option value="">Select yes or no</option><option value="yes">Yes</option><option value="no">No</option>
      </select></label>
    <div class="staff-stack" data-people hidden><div class="staff-stack" data-people-list></div>
      <div><button type="button" class="button" data-person>Add another person</button></div>
    </div>
    <label class="staff-check"><input type="checkbox" data-confirmed required>
      I confirm that every identifiable person shown has consent for SRCA to publish this photo, or that no one is identifiable.</label>`;
  group.querySelector('legend').after(photoNameField(file.name));
  const people = group.querySelector('[data-people]');
  const list = group.querySelector('[data-people-list]');
  const identifiable = group.querySelector('[data-identifiable]');
  identifiable.addEventListener('change', () => {
    people.hidden = identifiable.value !== 'yes';
    if (people.hidden) list.replaceChildren();
    else if (!list.children.length) addPerson(list);
  });
  group.querySelector('[data-person]').addEventListener('click', () => {
    if (list.children.length >= 30) return showPhotoStatus('A photo supports up to 30 consent records.');
    addPerson(list).querySelector('input').focus();
  });
  return group;
}

photoInput.addEventListener('change', () => {
  photoData.value = '';
  photoDetails.replaceChildren();
  showPhotoStatus('');
  const files = Array.from(photoInput.files);
  clearPhotos.hidden = !files.length;
  if (files.length > 3 || files.some(file => file.size > 30000000)) {
    photoInput.value = '';
    showPhotoStatus('Choose up to three photos of 30 MB or less each.');
    photoInput.setCustomValidity('Choose up to three photos of 30 MB or less each, or clear the selection.');
    return;
  }
  photoInput.setCustomValidity('');
  files.forEach((file, index) => photoDetails.append(photoFields(file, index)));
});

clearPhotos.addEventListener('click', () => {
  photoData.value = '';
  photoInput.value = '';
  photoInput.dispatchEvent(new Event('change'));
  photoInput.focus();
});

async function jpegWithoutMetadata(blob) {
  const bytes = new DataView(await blob.arrayBuffer());
  const kept = [blob.slice(0, 2)];
  for (let offset = 2; offset + 4 <= bytes.byteLength;) {
    const marker = bytes.getUint16(offset);
    const length = bytes.getUint16(offset + 2);
    const end = offset + 2 + length;
    if (marker === 0xffda) {
      kept.push(blob.slice(offset));
      return new Blob(kept, { type: 'image/jpeg' });
    }
    if (length < 2 || end > bytes.byteLength) break;
    // Remove EXIF, GPS, and other APP/comment metadata before uploading.
    if ((marker < 0xffe0 || marker > 0xffef) && marker !== 0xfffe) kept.push(blob.slice(offset, end));
    offset = end;
  }
  throw new Error('Could not prepare that JPEG photo.');
}

async function jpegBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

async function compressedJpeg(file) {
  const blobUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = blobUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    let scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
    const context = canvas.getContext('2d', { alpha: false });
    for (const quality of [0.8, 0.65, 0.5, 0.35, 0.2]) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob?.size <= 250000) {
        const clean = await jpegWithoutMetadata(blob);
        if (clean.size <= 250000) return jpegBase64(clean);
      }
      scale *= 0.8;
    }
    throw new Error('The photo could not be compressed.');
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

document.getElementById('staff-photos').hidden = false;
visitForm.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = visitForm.querySelector('button[type="submit"]');
  const error = document.getElementById('visit-submit-error');
  if (submit.disabled) return;
  const names = Array.from(photoDetails.querySelectorAll('[data-photo-name]'), field => field.value.normalize('NFC').trim());
  if (names.some(name => !name) || new Set(names.map(name => name.toLowerCase())).size !== names.length) {
    showPhotoStatus('Give each photo a different name before submitting.');
    return;
  }
  submit.disabled = true;
  photoInput.disabled = true;
  clearPhotos.disabled = true;
  error.hidden = true;
  error.textContent = '';
  try {
    if (photoInput.files.length) {
      showPhotoStatus('Preparing photos…');
      const photos = [];
      const files = Array.from(photoInput.files);
      for (const [index, file] of files.entries()) {
        const fields = photoDetails.children[index];
        const value = name => fields.querySelector('[data-' + name + ']').value;
        const people = Array.from(fields.querySelectorAll('.staff-consent'), person => {
          const field = name => person.querySelector('[data-consent="' + name + '"]');
          return {
            subject: field('subject').value, giver: field('giver').value, minor: field('minor').checked,
            role: field('role').value, granted: field('granted').value,
          };
        });
        photos.push({
          jpeg: await compressedJpeg(file), people, alt: value('alt'), name: names[index],
          identifiable: value('identifiable') === 'yes', confirmed: fields.querySelector('[data-confirmed]').checked,
        });
      }
      photoData.value = JSON.stringify(photos);
    } else if (photoData.value) {
      photoData.value = JSON.stringify(JSON.parse(photoData.value).map((photo, index) => ({ ...photo, name: names[index] })));
    }
    await window.queueVisitFromForm();
  } catch (cause) {
    error.textContent = cause?.message || 'This visit could not be saved on this device. Keep the form open and try again.';
    error.hidden = false;
    showPhotoStatus('');
  } finally {
    submit.disabled = false;
    photoInput.disabled = false;
    clearPhotos.disabled = false;
  }
});
