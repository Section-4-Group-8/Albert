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
const compactMap = window.matchMedia('(max-width: 760px)');
const svgNS = 'http://www.w3.org/2000/svg';
const land = document.createElementNS(svgNS, 'g');
geography.append(land);

const overview = { x: 4426, y: -6955, width: 11700, height: 6700 };
function startingCamera() {
  return compactMap.matches ? { x: 2640, y: -7300, zoom: 2 } : { x: overview.x, y: overview.y, zoom: 1 };
}
let camera = startingCamera();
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

function draw() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  const ratio = scale();
  const left = width / 2 - camera.x * ratio;
  const top = height / 2 - camera.y * ratio;
  land.setAttribute('transform', `translate(${left} ${top}) scale(${ratio})`);
  for (const { pin, point } of markers) {
    const x = left + point.x * ratio;
    const y = top + point.y * ratio;
    pin.hidden = x < 10 || x > width - 10 || y < 10 || y > height - 10;
    pin.style.left = x + 'px';
    pin.style.top = y + 'px';
  }
  zoomOut.disabled = camera.zoom <= 1;
  zoomIn.disabled = camera.zoom >= 10;
}

function updateCamera() {
  camera.x = Math.max(-999, Math.min(9851, camera.x));
  camera.y = Math.max(-9851, Math.min(-4060, camera.y));
  draw();
}

function zoomBy(factor, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
  const before = scale();
  camera.zoom = Math.max(1, Math.min(10, camera.zoom * factor));
  const delta = 1 / before - 1 / scale();
  camera.x += (x - viewport.clientWidth / 2) * delta;
  camera.y += (y - viewport.clientHeight / 2) * delta;
  updateCamera();
}

function showLocation(location, center = false) {
  selectedId = location?.id;
  detail.hidden = !location;
  for (const marker of markers) {
    const pressed = String(marker.location.id === selectedId);
    marker.pin.setAttribute('aria-pressed', pressed);
    marker.button.setAttribute('aria-pressed', pressed);
  }
  if (!location) return;

  byId('location-name').textContent = location.name;
  byId('location-type').textContent = location.type === 'business' ? 'Business' : 'Project';
  byId('location-place').textContent = location.place;
  byId('location-description').textContent = location.description;
  photo.hidden = !location.photo?.url;
  if (!photo.hidden) {
    photo.alt = location.photo.alt;
    photo.src = location.photo.url;
  }
  if (center) {
    const point = project(location.latitude, location.longitude);
    camera = { ...point, zoom: Math.max(camera.zoom, 2) };
    updateCamera();
  }
}

function updateLocations() {
  const visible = locations.filter((location) => filter.value === 'all' || location.type === filter.value);
  pins.replaceChildren();
  list.replaceChildren();
  markers = visible.map((location) => {
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'map-pin';
    pin.dataset.type = location.type;
    pin.title = location.name;
    pin.setAttribute('aria-label', location.name + ', ' + location.place);
    pin.addEventListener('click', () => {
      showLocation(location);
      if (compactMap.matches) detail.focus();
    });
    pins.append(pin);

    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = location.name;
    button.addEventListener('click', () => showLocation(location, true));
    item.append(button);
    list.append(item);
    return { location, pin, button, point: project(location.latitude, location.longitude) };
  });
  status.textContent = visible.length ? `${visible.length} ${visible.length === 1 ? 'location' : 'locations'}` : 'No locations found.';
  showLocation(visible.find((location) => location.id === selectedId) || visible[0]);
  draw();
}

zoomIn.addEventListener('click', () => zoomBy(1.5));
zoomOut.addEventListener('click', () => zoomBy(1 / 1.5));
byId('map-reset').addEventListener('click', () => {
  camera = startingCamera();
  draw();
});
compactMap.addEventListener('change', () => {
  camera = startingCamera();
  draw();
});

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
new ResizeObserver(draw).observe(viewport);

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
  byId('map-demo').hidden = !data.demo;
  filter.disabled = false;
  filter.addEventListener('change', updateLocations);
  updateLocations();
}).catch(() => {
  status.textContent = 'Locations could not be loaded. Refresh the page to try again.';
});
