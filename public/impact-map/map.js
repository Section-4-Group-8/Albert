const byId = (id) => document.getElementById(id);
const viewport = byId('map-viewport');
const geography = byId('map-geography');
const pins = byId('map-pins');
const filter = byId('location-filter');
const list = byId('location-list');
const status = byId('location-status');
const detail = byId('location-detail');
const photo = byId('location-photo');
const zoomIn = byId('map-in');
const zoomOut = byId('map-out');
const tableRows = byId('location-rows');
const profile = byId('location-profile');
const compactMap = window.matchMedia('(max-width: 760px)');
const svgNS = 'http://www.w3.org/2000/svg';
const land = document.createElementNS(svgNS, 'g');
const leaders = document.createElementNS(svgNS, 'g');
geography.append(land, leaders);

const overview = { x: 4426, y: -6955, width: 11700, height: 6700 };
let camera = { ...overview, zoom: 1 };
let minZoom = 1;
let fitted = true;
let extent = mapExtent([]);
let locations = [];
let selectedId;
let markers = [];
let drag;

// The bundled coastline uses scaled WGS84 / UTM zone 57S coordinates.
function project(latitude, longitude) {
  const radians = Math.PI / 180;
  const phi = latitude * radians;
  const eccentricity = 0.00669437999014;
  const eccentricityPrime = eccentricity / (1 - eccentricity);
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const n = 6378137 / Math.sqrt(1 - eccentricity * sin ** 2);
  const t = Math.tan(phi) ** 2;
  const c = eccentricityPrime * cos ** 2;
  const a = (longitude - 159) * radians * cos;
  const e2 = eccentricity ** 2;
  const e3 = eccentricity ** 3;
  const meridian = 6378137 * (
    (1 - eccentricity / 4 - 3 * e2 / 64 - 5 * e3 / 256) * phi
    - (3 * eccentricity / 8 + 3 * e2 / 32 + 45 * e3 / 1024) * Math.sin(2 * phi)
    + (15 * e2 / 256 + 45 * e3 / 1024) * Math.sin(4 * phi)
    - 35 * e3 / 3072 * Math.sin(6 * phi)
  );
  const east = 500000 + 0.9996 * n * (
    a + (1 - t + c) * a ** 3 / 6 + (5 - 18 * t + t ** 2 + 72 * c - 58 * eccentricityPrime) * a ** 5 / 120
  );
  const north = 10000000 + 0.9996 * (meridian + n * Math.tan(phi) * (
    a ** 2 / 2 + (5 - t + 9 * c + 4 * c ** 2) * a ** 4 / 24
    + (61 - 58 * t + t ** 2 + 600 * c - 330 * eccentricityPrime) * a ** 6 / 720
  ));
  const scale = 0.000479797478364 * 15.5;
  return {
    x: (east - 114387.732678) * scale - 999,
    y: -((north - 9400293.04984) * scale + 9851),
  };
}

function scale() {
  return Math.min(viewport.clientWidth / overview.width, viewport.clientHeight / overview.height) * camera.zoom;
}

function mapExtent(currentMarkers) {
  const bounds = { left: overview.x - overview.width / 2, right: overview.x + overview.width / 2,
    top: overview.y - overview.height / 2, bottom: overview.y + overview.height / 2 };
  for (const { point } of currentMarkers) {
    if (!point) continue;
    bounds.left = Math.min(bounds.left, point.x);
    bounds.right = Math.max(bounds.right, point.x);
    bounds.top = Math.min(bounds.top, point.y);
    bounds.bottom = Math.max(bounds.bottom, point.y);
  }
  return bounds;
}

function fitMap() {
  fitted = true;
  const baseScale = Math.min(viewport.clientWidth / overview.width, viewport.clientHeight / overview.height);
  if (!baseScale) return;
  minZoom = Math.min(1, viewport.clientWidth * .88 / ((extent.right - extent.left) * baseScale),
    viewport.clientHeight * .88 / ((extent.bottom - extent.top) * baseScale));
  camera = { x: (extent.left + extent.right) / 2, y: (extent.top + extent.bottom) / 2, zoom: minZoom };
  draw();
}

function pinPosition(x, y, width, height, placed) {
  const inside = (x, y) => ({ x: Math.max(18, Math.min(width - 18, x)), y: Math.max(18, Math.min(height - 18, y)) });
  const available = point => placed.every(other => Math.hypot(point.x - other.x, point.y - other.y) >= 30);
  const center = inside(x, y);
  if (available(center)) return center;
  for (let radius = 34; radius <= 136; radius += 34) {
    for (let step = 0; step < 12; step++) {
      const angle = step * Math.PI / 6;
      const point = inside(x + radius * Math.cos(angle), y + radius * Math.sin(angle));
      if (available(point)) return point;
    }
  }
  return center;
}

function draw() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  const ratio = scale();
  const left = width / 2 - camera.x * ratio;
  const top = height / 2 - camera.y * ratio;
  land.setAttribute('transform', `translate(${left} ${top}) scale(${ratio})`);
  const placed = [];
  for (const { pin, point, leader } of markers) {
    if (!pin) continue;
    const x = left + point.x * ratio;
    const y = top + point.y * ratio;
    pin.hidden = x < 10 || x > width - 10 || y < 10 || y > height - 10;
    leader.setAttribute('visibility', 'hidden');
    if (pin.hidden) continue;
    const position = pinPosition(x, y, width, height, placed);
    placed.push(position);
    pin.style.left = position.x + 'px';
    pin.style.top = position.y + 'px';
    if (Math.hypot(position.x - x, position.y - y) > 8) {
      leader.setAttribute('d', `M${x},${y} L${position.x},${position.y}`);
      leader.setAttribute('visibility', 'visible');
    }
  }
  zoomOut.disabled = camera.zoom <= minZoom;
  zoomIn.disabled = camera.zoom >= 10;
}

function updateCamera() {
  fitted = false;
  camera.x = Math.max(extent.left, Math.min(extent.right, camera.x));
  camera.y = Math.max(extent.top, Math.min(extent.bottom, camera.y));
  draw();
}

function zoomBy(factor, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
  const before = scale();
  camera.zoom = Math.max(minZoom, Math.min(10, camera.zoom * factor));
  const delta = 1 / before - 1 / scale();
  camera.x += (x - viewport.clientWidth / 2) * delta;
  camera.y += (y - viewport.clientHeight / 2) * delta;
  updateCamera();
}

function showLocation(location, center = false) {
  selectedId = location?.id;
  detail.hidden = !location;
  for (const marker of markers) {
    const selected = marker.location.id === selectedId;
    marker.pin?.setAttribute('aria-pressed', String(selected));
    marker.button.setAttribute('aria-pressed', String(selected));
    marker.tableButton.setAttribute('aria-pressed', String(selected));
    marker.row.toggleAttribute('data-selected', selected);
    if (selected) {
      const item = marker.button.getBoundingClientRect();
      const menu = list.getBoundingClientRect();
      if (item.top < menu.top) list.scrollTop += item.top - menu.top - 4;
      else if (item.bottom > menu.bottom) list.scrollTop += item.bottom - menu.bottom + 4;
    }
  }
  if (!location) return;

  byId('location-name').textContent = location.name;
  byId('location-type').textContent = location.type === 'business' ? 'Business' : 'Project';
  byId('location-place').textContent = location.place;
  byId('location-description').textContent = location.description;
  profile.hidden = !location.profileUrl;
  if (location.profileUrl) profile.querySelector('a').href = location.profileUrl;
  photo.hidden = !location.photo?.url;
  if (!photo.hidden) {
    photo.alt = location.photo.alt || '';
    photo.src = location.photo.url;
  } else {
    photo.removeAttribute('src');
  }
  const point = markers.find(marker => marker.location.id === selectedId)?.point;
  if (center && point) {
    camera = { ...point, zoom: Math.max(camera.zoom, 2) };
    updateCamera();
  }
}

photo.addEventListener('error', () => { photo.hidden = true; });

function locationRow(location, point) {
  const row = document.createElement('tr');
  const name = document.createElement('th');
  name.scope = 'row';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = location.name;
  button.addEventListener('click', () => {
    showLocation(location, true);
    (compactMap.matches ? detail : viewport).scrollIntoView({ block: 'nearest' });
    detail.focus({ preventScroll: true });
  });
  const type = document.createElement('span');
  type.className = 'map-table-type';
  type.textContent = location.type === 'business' ? 'Business' : 'Project';
  name.append(button, type);
  row.append(name);

  const image = row.insertCell();
  image.textContent = 'No photo available';
  if (location.photo?.url) {
    const thumbnail = document.createElement('img');
    thumbnail.alt = location.photo.alt || '';
    thumbnail.loading = 'lazy';
    thumbnail.addEventListener('error', () => { image.textContent = 'Photo unavailable'; });
    thumbnail.src = location.photo.url;
    image.replaceChildren(thumbnail);
  }
  const place = row.insertCell();
  place.textContent = location.place;
  if (point) {
    const coordinates = document.createElement('span');
    coordinates.className = 'map-table-coordinates';
    coordinates.textContent = `${location.latitude.toFixed(5)}, ${location.longitude.toFixed(5)}`;
    place.append(coordinates);
  }
  const description = row.insertCell();
  description.className = 'map-table-description';
  description.textContent = location.description;
  tableRows.append(row);
  return { row, tableButton: button };
}

function updateLocations() {
  const visible = locations.filter((location) => filter.value === 'all' || location.type === filter.value);
  pins.replaceChildren();
  leaders.replaceChildren();
  list.replaceChildren();
  tableRows.replaceChildren();
  markers = visible.map((location) => {
    const point = Number.isFinite(location.latitude) && Number.isFinite(location.longitude)
      ? project(location.latitude, location.longitude) : null;
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = location.name;
    const place = document.createElement('small');
    place.textContent = location.place;
    button.append(place);
    button.addEventListener('click', () => showLocation(location, true));
    item.append(button);
    list.append(item);
    const marker = { location, point, button, ...locationRow(location, point) };
    if (point) {
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'map-pin';
      pin.dataset.type = location.type;
      pin.title = location.name;
      pin.setAttribute('aria-label', `${location.name}, ${location.place}`);
      pin.addEventListener('click', () => {
        showLocation(location);
        if (compactMap.matches) detail.focus();
      });
      pins.append(pin);
      marker.pin = pin;
      marker.leader = document.createElementNS(svgNS, 'path');
      marker.leader.setAttribute('class', 'map-pin-leader');
      leaders.append(marker.leader);
    }
    return marker;
  });
  extent = mapExtent(markers);
  const empty = byId('location-table-empty');
  empty.closest('section').hidden = false;
  empty.hidden = visible.length > 0;
  tableRows.closest('.map-table-scroll').hidden = !visible.length;
  status.textContent = visible.length ? `${visible.length} ${visible.length === 1 ? 'location' : 'locations'}` : 'No locations found.';
  showLocation(visible.find((location) => location.id === selectedId) || visible[0]);
  fitMap();
}

zoomIn.addEventListener('click', () => zoomBy(1.5));
zoomOut.addEventListener('click', () => zoomBy(1 / 1.5));
byId('map-reset').addEventListener('click', fitMap);

viewport.addEventListener('pointerdown', (event) => {
  if (drag || event.button !== 0 || event.target.closest('button')) return;
  viewport.setPointerCapture(event.pointerId);
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
});
viewport.addEventListener('pointermove', (event) => {
  if (drag?.id !== event.pointerId) return;
  camera.x -= (event.clientX - drag.x) / scale();
  camera.y -= (event.clientY - drag.y) / scale();
  Object.assign(drag, { x: event.clientX, y: event.clientY });
  updateCamera();
});
viewport.addEventListener('lostpointercapture', (event) => {
  if (drag?.id === event.pointerId) drag = undefined;
});
viewport.addEventListener('wheel', (event) => {
  if (!event.ctrlKey) return;
  event.preventDefault();
  const bounds = viewport.getBoundingClientRect();
  zoomBy(event.deltaY < 0 ? 1.25 : 0.8, event.clientX - bounds.left, event.clientY - bounds.top);
}, { passive: false });
viewport.addEventListener('keydown', (event) => {
  if (event.target !== viewport) return;
  const step = 40 / scale();
  switch (event.key) {
    case '+': case '=': zoomBy(1.5); break;
    case '-': zoomBy(1 / 1.5); break;
    case 'ArrowLeft': camera.x -= step; break;
    case 'ArrowRight': camera.x += step; break;
    case 'ArrowUp': camera.y -= step; break;
    case 'ArrowDown': camera.y += step; break;
    default: return;
  }
  event.preventDefault();
  updateCamera();
});
new ResizeObserver(() => fitted ? fitMap() : draw()).observe(viewport);

async function loadJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Unable to load ${url}`);
  return response.json();
}

loadJson('/impact-map/coastline.json').then(({ features }) => {
  for (const { geometry } of features) {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('class', 'map-land');
    path.setAttribute('fill-rule', 'evenodd');
    path.setAttribute('d', polygons.flat().map((ring) => (
      'M' + ring.map(([x, y]) => `${x},${-y}`).join('L') + 'Z'
    )).join(' '));
    land.append(path);
  }
  draw();
}).catch(() => {
  byId('map-controls-help').textContent = 'Map outlines are unavailable. You can still explore the location list.';
});

filter.disabled = true;
loadJson('/api/impact-locations').then((data) => {
  locations = data.locations;
  filter.disabled = false;
  filter.addEventListener('change', updateLocations);
  updateLocations();
}).catch(() => {
  status.textContent = 'Locations could not be loaded. Refresh the page to try again.';
});
