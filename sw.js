'use strict';

/* GlucoCuisine — secours hors-ligne de l’app shell uniquement.
   Les réponses Firebase/Auth/Firestore et tout le trafic tiers ne sont jamais mis en cache. */
const CACHE_VERSION = 'glucocuisine-v16';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './logo.png',
  './icon-192-maskable.png',
  './icon-512-maskable.png'
];
const NEVER_CACHE_HOSTS = [
  'firebaseio.com',
  'firebaseapp.com',
  'firebasestorage.app',
  'googleapis.com',
  'gstatic.com',
  'google.com',
  'openfoodfacts.org'
];

function isNeverCache(url) {
  return NEVER_CACHE_HOSTS.some(host => url.hostname === host || url.hostname.endsWith('.' + host)) ||
    url.pathname.includes('/__/auth/') ||
    url.pathname.includes('/__/firebase/');
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    await Promise.all(APP_SHELL.map(async path => {
      try { await cache.add(path); } catch (e) { /* un asset manquant ne bloque pas l’installation */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith('glucocuisine-') && name !== CACHE_VERSION)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  let url;
  try { url = new URL(request.url); } catch (e) { return; }

  /* Hors origine ou services d’authentification/données : réseau direct, aucun cache. */
  if (url.origin !== self.location.origin || isNeverCache(url)) return;

  const isIndex = request.mode === 'navigate' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('/index.html');

  if (isIndex) {
    /* Réseau d’abord : les mises à jour GitHub Pages arrivent dès qu’il y a du réseau. */
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response && response.ok) {
          const cache = await caches.open(CACHE_VERSION);
          await cache.put('./index.html', response.clone());
        }
        return response;
      } catch (e) {
        const cached = await caches.match('./index.html', { ignoreSearch: true });
        if (cached) return cached;
        throw e;
      }
    })());
    return;
  }

  const isShellAsset = /(?:manifest\.webmanifest|icon-(?:192|512)\.png)$/.test(url.pathname) || /\/images\/recipes\/[a-z-]+\.webp$/.test(url.pathname) || /\/media\/exercises\/[a-z-]+\.(?:webp|mp4)$/.test(url.pathname);
  if (!isShellAsset) return;

  /* Manifeste, icônes et photos de recettes : cache d’abord, rafraîchissement en arrière-plan.
     Les photos ne sont pas pré-cachées à l’installation (léger) : elles entrent en cache
     à leur première visite, puis restent disponibles hors-ligne. */
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const cached = await cache.match(request, { ignoreSearch: true });
    const network = fetch(request).then(async response => {
      /* 200 seulement : les réponses partielles (206, lecture vidéo) ne se mettent pas en cache. */
      if (response && response.status === 200) await cache.put(request, response.clone());
      return response;
    }).catch(() => null);
    return cached || network;
  })());
});
