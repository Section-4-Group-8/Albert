const version = 'srca-field-shell-v16';
importScripts('/field/storage.js?v=' + version);
const assets = ['/field/shell.html','/field/workspace.css','/field/workspace.js','/field/storage.js',
  '/field/consent.js','/assets/icon-32.png','/assets/icon-192.png',
  // Public policy and its local assets only; staff APIs and records are never precached.
  '/field/privacy','/privacy.css','/site.css','/site.js',
  '/assets/srca-full-color.svg','/assets/srca-full-white.svg',
  '/assets/lato-regular.woff2','/assets/lato-bold.woff2','/assets/merriweather-bold.woff2'];
self.addEventListener('install', event => {
  const requests = assets.map(url => new Request(url,{cache:'reload'}));
  event.waitUntil(caches.open(version).then(cache => cache.addAll(requests)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('srca-field-shell-') && key !== version).map(key => caches.delete(key))))
    .then(() => self.clients.claim()));
});
// Serve the cached workspace shell for field navigation. API requests continue to use the
// network.
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (event.request.mode === 'navigate' && ['/field/','/field/new','/field/edit'].includes(url.pathname)) {
    event.respondWith(caches.match('/field/shell.html').then(shell => shell || fetch(event.request)));
  } else if (assets.includes(url.pathname)) {
    event.respondWith(caches.match(url.pathname).then(asset => asset || fetch(event.request)));
  }
});
// Run the shared upload queue and tell open field pages to refresh their status when entries
// change.
self.addEventListener('sync', event => {
  if (event.tag !== 'srca-field-entries') return;
  event.waitUntil(fieldStore.sync().then(async changed => {
    if (!changed) return;
    for (const client of await self.clients.matchAll({ type:'window' })) client.postMessage({ type:'field-sync-complete' });
  }));
});

