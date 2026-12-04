const byId = (id) => document.getElementById(id);
const viewport = byId('map-viewport');
const geography = byId('map-geography');
const pins = byId('map-pins');
const filter = byId('location-filter');
const selector = byId('location-selector');
const status = byId('location-status');
const detail = byId('location-detail');
const directory = byId('location-list');
const gallery = byId('location-photos');
const noPhotos = byId('location-photos-empty');
const zoomIn = byId('map-in');
const zoomOut = byId('map-out');
const profile = byId('location-profile');
const numberFormat = new Intl.NumberFormat();
const compactMap = window.matchMedia('(max-width: 760px)');
const svgNS = 'http://www.w3.org/2000/svg';
const land = document.createElementNS(svgNS, 'g');
const leaders = document.createElementNS(svgNS, 'g');
geography.append(land, leaders);

const overview = { x: 4426, y: -6955, width: 11700, height: 6700 };
const extent = {
  left: overview.x - overview.width / 2, right: overview.x + overview.width / 2,
  top: overview.y - overview.height / 2, bottom: overview.y + overview.height / 2,
};
const minZoom = 0.88;
let camera = { ...overview, zoom: 1 };
let fitted = true;
let locations = [];
let selectedId;
let markers = [];
const directoryButtons = new Map();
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

function hasCoordinates({ latitude, longitude }) {
  return Number.isFinite(latitude) && Number.isFinite(longitude);
}

function mapPoint(location) {
  if (!hasCoordinates(location)) return null;
  const point = project(location.latitude, location.longitude);
  return point.x >= extent.left && point.x <= extent.right && point.y >= extent.top && point.y <= extent.bottom
    ? point : null;
}

function fitMap() {
  fitted = true;
  camera = { x: overview.x, y: overview.y, zoom: minZoom };
  draw();
}

// Move crowded markers apart on screen. Leader lines can still point to their original map
// coordinates.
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

// Keep the map marker, selector, directory, and details panel in sync through one selection
// state.
function showLocation(location, center = false) {
  selectedId = location?.id;
  detail.hidden = !location;
  status.hidden = Boolean(location);
  for (const marker of markers) {
    marker.pin?.setAttribute('aria-pressed', String(marker.location.id === selectedId));
  }
  for (const [id, button] of directoryButtons) {
    button.setAttribute('aria-pressed', String(id === selectedId));
  }
  if (!location) return;

  selector.value = selectedId;
  byId('location-name').textContent = location.name;
  byId('location-type').textContent = location.type === 'business' ? 'Business' : 'Project';
  byId('location-place').textContent = location.place;
  byId('location-description').textContent = location.description?.trim() || 'No description available.';
  profile.hidden = !location.profileUrl;
  if (location.profileUrl) {
    profile.href = location.profileUrl;
    profile.textContent = location.type === 'project' ? 'View project profile' : 'View business profile';
  }

  const { peopleServed, employees } = location.stats;
  for (const [id, value] of [['location-people-served', peopleServed], ['location-employees', employees]]) {
    const count = byId(id);
    count.toggleAttribute('data-unreported', value == null);
    count.textContent = value == null ? 'Not reported' : numberFormat.format(value);
  }

  renderPhotos(location);
  const point = markers.find(marker => marker.location.id === selectedId)?.point;
  if (center && point) {
    camera = { ...point, zoom: Math.max(camera.zoom, 2) };
    updateCamera();
  }
}

function renderDirectory() {
  directory.replaceChildren(...locations.map(location => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const name = document.createElement('strong');
    const place = document.createElement('span');
    button.type = 'button';
    name.textContent = location.name;
    place.textContent = (location.type === 'business' ? 'Business' : 'Project') + ' · ' + location.place;
    button.append(name, place);
    button.addEventListener('click', () => {
      if (filter.value !== 'all' && filter.value !== location.type) {
        filter.value = 'all';
        updateLocations();
      }
      showLocation(location, true);
      detail.focus({ preventScroll: true });
      detail.closest('.map-details').scrollIntoView({ block: 'start' });
    });
    directoryButtons.set(location.id, button);
    item.append(button);
    return item;
  }));
  directory.closest('.map-directory').hidden = !locations.length;
}

function renderPhotos(location) {
  const photos = location.photos ?? (location.photo ? [location.photo] : []);
  gallery.replaceChildren(...photos.map(({ url, alt }, index) => {
    const item = document.createElement('li');
    const image = document.createElement('img');
    image.alt = alt || `Photo ${index + 1} of ${location.name}`;
    image.loading = 'lazy';
    image.addEventListener('error', () => {
      item.remove();
      noPhotos.hidden = Boolean(gallery.childElementCount);
    }, { once: true });
    image.src = url;
    item.append(image);
    return item;
  }));
  noPhotos.hidden = Boolean(photos.length);
}

function updateLocations() {
  const visible = locations.filter(location => filter.value === 'all' || location.type === filter.value);
  pins.replaceChildren();
  leaders.replaceChildren();
  selector.replaceChildren();
  selector.disabled = !visible.length;
  markers = visible.map(location => {
    const point = mapPoint(location);
    const option = document.createElement('option');
    option.value = location.id;
    option.textContent = `${location.name} - ${location.place}`;
    selector.append(option);
    const marker = { location, point };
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
  status.textContent = 'No locations match this filter.';
  const selected = markers.find(marker => marker.location.id === selectedId) ?? markers.find(marker => marker.point) ?? markers[0];
  showLocation(selected?.location);
  fitMap();
}

selector.addEventListener('change', () => {
  const marker = markers.find(({ location }) => location.id === selector.value);
  if (marker) showLocation(marker.location, true);
});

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
  byId('map-controls-help').textContent = 'Map outlines are unavailable. Use the location selector to explore.';
});

filter.disabled = true;
loadJson('/api/impact-locations').then((data) => {
  locations = data.locations;
  renderDirectory();
  filter.disabled = false;
  filter.addEventListener('change', updateLocations);
  updateLocations();
}).catch(() => {
  status.textContent = 'Locations could not be loaded. Refresh the page to try again.';
});
