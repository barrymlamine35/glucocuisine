'use strict';

/* GlucoCuisine — secours hors-ligne de l’app shell uniquement.
   Les réponses Firebase/Auth/Firestore et tout le trafic tiers ne sont jamais mis en cache. */
const CACHE_VERSION = 'glucocuisine-v21';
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

/* Vidéos MP4 (lot 4) : GitHub Pages répond aux requêtes Range des lecteurs
   vidéo par des 206, qui ne peuvent pas entrer tels quels dans le Cache
   Storage — les démos n'étaient donc jamais disponibles hors-ligne.
   Stratégie : on récupère le fichier complet SANS en-tête Range (les démos
   font ~130–280 Ko), on le met en cache en 200, puis on sert au lecteur la
   tranche demandée en synthétisant un vrai 206 (Content-Range). Hors-ligne,
   la même synthèse sert depuis le cache. Si le fichier n'est ni en cache ni
   joignable, la requête échoue et l'app retombe sur les images de l'exercice
   (aucune promesse « vidéo hors-ligne » avant première lecture en ligne). */
async function serveVideo(request, url) {
  const cache = await caches.open(CACHE_VERSION);
  const cacheKey = new Request(url.href);
  let full = await cache.match(cacheKey, { ignoreSearch: true });
  if (!full) {
    const response = await fetch(cacheKey); /* sans Range : réponse 200 complète */
    if (!response || response.status !== 200) return response;
    await cache.put(cacheKey, response.clone());
    full = response;
  }
  const range = request.headers.get('range');
  if (!range) return full;
  const blob = await full.blob();
  const total = blob.size;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match || (match[1] === '' && match[2] === '')) return new Response(blob, { status: 200, headers: videoHeaders(full, total) });
  let start, end;
  if (match[1] === '') { /* suffixe : derniers N octets */
    const suffix = parseInt(match[2], 10);
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = parseInt(match[1], 10);
    end = match[2] === '' ? total - 1 : Math.min(parseInt(match[2], 10), total - 1);
  }
  if (start > end || start >= total) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + total } });
  }
  const headers = videoHeaders(full, end - start + 1);
  headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + total;
  return new Response(blob.slice(start, end + 1), { status: 206, headers });
}
function videoHeaders(full, length) {
  return {
    'Content-Type': (full.headers && full.headers.get('Content-Type')) || 'video/mp4',
    'Content-Length': String(length),
    'Accept-Ranges': 'bytes'
  };
}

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

  const isVideo = /\/media\/exercises\/[a-z-]+\.mp4$/.test(url.pathname);
  if (isVideo) {
    event.respondWith(serveVideo(request, url));
    return;
  }

  const isImage = /\/images\/recipes\/[a-z-]+\.webp$/.test(url.pathname) ||
    /\/media\/exercises\/[a-z-]+\.webp$/.test(url.pathname) ||
    /(?:icon-(?:192|512)(?:-maskable)?\.png|logo\.png)$/.test(url.pathname);
  if (isImage) {
    /* Cache d’abord SANS revalidation (lot 4) : une photo déjà cachée est
       servie telle quelle, sans requête réseau à chaque affichage. Les
       photos ne sont pas pré-cachées à l’installation (léger) : elles
       entrent en cache à leur première visite, puis restent hors-ligne.
       Un changement de photo passe par un bump de CACHE_VERSION. */
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_VERSION);
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      const response = await fetch(request);
      if (response && response.status === 200) await cache.put(request, response.clone());
      return response;
    })());
    return;
  }

  const isShellAsset = /(?:manifest\.webmanifest)$/.test(url.pathname);
  if (!isShellAsset) return;

  /* Manifeste : cache d’abord, rafraîchissement en arrière-plan. */
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const cached = await cache.match(request, { ignoreSearch: true });
    const network = fetch(request).then(async response => {
      if (response && response.status === 200) await cache.put(request, response.clone());
      return response;
    }).catch(() => null);
    return cached || network;
  })());
});
