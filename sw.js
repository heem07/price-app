// App shell cache + data freshness.
//
// The shell is fetched network-first and only falls back to the cache when the network
// fails. The first version was cache-first with a fixed cache name, which pinned every
// browser that had already visited to the app.js it first downloaded. On 2026-12-07 the
// site shipped a new app.js that loads prices.json from the site itself, and cached
// browsers kept running the old one, which pulled the bundle from a GitHub release URL
// and died with "Failed to fetch". Bump CACHE when the shell files change shape.
const CACHE = 'priceapp-shell-v3';
const SHELL = ['./', './index.html', './app.js', './style.css', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png'];
// Large data files are never stored here: the browser's own HTTP cache already keeps
// them, and a 24 MB copy per visit would eat the storage quota.
const DATA = ['prices.json', 'version.json', 'data.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method !== 'GET') return;
  const isData = DATA.some((n) => url.pathname.endsWith(n));
  e.respondWith((async () => {
    try {
      const r = await fetch(e.request);
      if (!isData && r && r.ok) {
        const c = await caches.open(CACHE);
        c.put(e.request, r.clone());
      }
      return r;
    } catch (err) {
      const hit = await caches.match(e.request);
      if (hit) return hit;
      throw err;
    }
  })());
});
