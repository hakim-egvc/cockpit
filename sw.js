/* Garde l'appli sur le téléphone pour l'ouvrir sans réseau.
   Réseau d'abord (pour toujours avoir la dernière version), copie locale si le réseau ne répond pas en 3 s. */
const VERSION = 'cockpit-2026-12-18-1';
const ASSETS = ['./', './index.html', './sync.js', './lock.js', './supabase.js', './manifest.webmanifest', './icon-192-v2.png', './icon-512-v2.png', './apple-touch-icon-v2.png', './icon-maskable-512-v2.png', './favicon.png', './logo.svg',
  './fonts/inter-latin-400-normal.woff2', './fonts/inter-latin-500-normal.woff2', './fonts/inter-latin-600-normal.woff2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const timeout = (p, ms) => new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('timeout')), ms); p.then(v => { clearTimeout(t); res(v); }, e => { clearTimeout(t); rej(e); }); });

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;   // Supabase et le reste : pas touchés
  const isPage = req.mode === 'navigate';
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const net = fetch(req, { cache: 'no-cache' }).then(res => { if (res && res.ok) cache.put(isPage ? './index.html' : req, res.clone()); return res; });
    try { return await timeout(net, 3000); }
    catch (err) {
      const hit = await cache.match(isPage ? './index.html' : req, { ignoreSearch: true });
      if (hit) { net.catch(() => {}); return hit; }
      return net;
    }
  })());
});
