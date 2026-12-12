/**
 * The Buddies Kitchen — Smart POS Service Worker
 * Versioned build: tbk-pos-shell-b5437bd3
 *
 * Caching rules:
 * - Static app shell, icons, manifest & UI libraries are cached for offline boot.
 * - Dynamic POS data (menu prices, orders, bill numbers, auth, sales) is STRICTLY network-only.
 */
var CACHE_VERSION = 'tbk-pos-shell-b5437bd3';
var PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-512-maskable.png',
  '/icons/apple-touch-icon.png'
];
var OPTIONAL_EXTERNAL_ASSETS = [
  'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css',
  'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js',
  'https://fonts.googleapis.com/css2?family=DM+Sans:wght@500;700&family=Inter:wght@400;500;600;700&display=swap'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(function (cache) {
      return cache.addAll(PRECACHE_URLS).then(function () {
        return Promise.all(
          OPTIONAL_EXTERNAL_ASSETS.map(function (assetUrl) {
            return cache.add(assetUrl).catch(function () {
              return null;
            });
          })
        );
      });
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.map(function (key) {
          if (key !== CACHE_VERSION && key.indexOf('tbk-pos-') === 0) {
            return caches.delete(key);
          }
          return null;
        })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('message', function (event) {
  if (event && event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isDynamicPosRequest(url, request) {
  if (request.method !== 'GET') return true;
  if (url.hostname.indexOf('script.google.com') !== -1) return true;
  if (url.hostname.indexOf('script.googleusercontent.com') !== -1) return true;
  if (url.pathname.indexOf('/api/') === 0) return true;
  if (url.pathname === '/sw.js') return true;
  return false;
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  var url = new URL(request.url);

  // Never cache RPC / Apps Script calls, POST order submissions, or the Service Worker itself
  if (isDynamicPosRequest(url, request)) {
    return;
  }

  // App Shell HTML: Network-first so updates arrive fast without incognito, falling back to cache offline
  if (
    request.mode === 'navigate' ||
    (url.origin === self.location.origin && (url.pathname === '/' || url.pathname === '/index.html'))
  ) {
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then(function (networkRes) {
          if (networkRes && networkRes.ok) {
            var copy = networkRes.clone();
            caches.open(CACHE_VERSION).then(function (cache) {
              cache.put('/index.html', copy);
            });
          }
          return networkRes;
        })
        .catch(function () {
          return caches.match('/index.html');
        })
    );
    return;
  }

  // Local static shell assets (icons, manifest): Cache-first + background revalidate
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request).then(function (cached) {
        if (cached) return cached;
        return fetch(request).then(function (networkRes) {
          if (networkRes && networkRes.ok) {
            var copy = networkRes.clone();
            caches.open(CACHE_VERSION).then(function (cache) {
              cache.put(request, copy);
            });
          }
          return networkRes;
        });
      })
    );
    return;
  }

  // CDN fonts/Bootstrap CSS+JS: Stale-While-Revalidate for crisp offline boot
  if (
    url.hostname === 'cdn.jsdelivr.net' ||
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com'
  ) {
    event.respondWith(
      caches.match(request).then(function (cached) {
        var fetchPromise = fetch(request).then(function (networkRes) {
          if (networkRes && (networkRes.ok || networkRes.type === 'opaque')) {
            var copy = networkRes.clone();
            caches.open(CACHE_VERSION).then(function (cache) {
              cache.put(request, copy);
            });
          }
          return networkRes;
        }).catch(function () {
          return cached;
        });
        return cached || fetchPromise;
      })
    );
  }
});
