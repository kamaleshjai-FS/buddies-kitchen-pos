/**
 * Builds the installable HTTPS PWA distribution in ./vercel/ from the canonical
 * Google Apps Script source files (Index.html, Styles.html, Logo.html, etc.).
 *
 * Uses the existing finalized Buddies Kitchen logo from Logo.html to generate
 * 192x192, 512x512, 512x512 maskable, and 180x180 apple-touch-icon PNGs.
 */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const VERCEL_DIR = path.join(ROOT_DIR, 'vercel');
const ICONS_DIR = path.join(VERCEL_DIR, 'icons');

const DEFAULT_GAS_API_URL =
  process.env.TBK_GAS_API_URL ||
  'https://script.google.com/macros/s/AKfycbzbymsHtBAC-V3Chh-No-XrchKG0G_JdkrasWur_fd7lnoMOikfHoNuPFJ1wl2PAxZ3Pw/exec';

function findBrowserExecutable() {
  const candidates = [
    process.env.TBK_BROWSER_BIN,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

function readInclude(name) {
  return fs.readFileSync(path.join(ROOT_DIR, `${name}.html`), 'utf8');
}

function extractLogoDataUri() {
  const logoHtml = readInclude('Logo');
  const match = logoHtml.match(/window\.TBK_LOGO_SRC\s*=\s*'([^']+)'/);
  if (!match) {
    throw new Error('Could not locate window.TBK_LOGO_SRC in Logo.html');
  }
  return match[1];
}

function renderTemplateIndex(gasApiUrl) {
  let html = fs.readFileSync(path.join(ROOT_DIR, 'Index.html'), 'utf8');

  html = html.replace(/<\?!= include\('([^']+)'\); \?>/g, (_, name) => readInclude(name));

  const pwaHeadTags = [
    '<link rel="manifest" href="/manifest.webmanifest" />',
    '<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png" />',
    '<link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png" />',
    '<link rel="icon" type="image/png" sizes="512x512" href="/icons/icon-512.png" />'
  ].join('\n    ');

  const runtimeScript = `<script>window.TBK_GAS_API_URL = ${JSON.stringify(gasApiUrl)}; window.TBK_PWA_ENABLED = true;</script>`;

  html = html.replace('<!-- TBK_PWA_HEAD -->', pwaHeadTags);
  html = html.replace('<!-- TBK_PWA_RUNTIME_CONFIG -->', runtimeScript);

  return html;
}

function buildManifest() {
  return {
    id: '/',
    name: 'The Buddies Kitchen POS',
    short_name: 'Buddies POS',
    description: 'Smart counter billing, sequential bill numbering, and 58mm thermal printing for The Buddies Kitchen.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    theme_color: '#242321',
    background_color: '#F3EADF',
    categories: ['business', 'food'],
    icons: [
      {
        src: '/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any'
      },
      {
        src: '/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any'
      },
      {
        src: '/icons/icon-512-maskable.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable'
      }
    ]
  };
}

function buildServiceWorkerSource(buildHash) {
  const cacheName = `tbk-pos-shell-${buildHash}`;
  return `/**
 * The Buddies Kitchen — Smart POS Service Worker
 * Versioned build: ${cacheName}
 *
 * Caching rules:
 * - Static app shell, icons, manifest & UI libraries are cached for offline boot.
 * - Dynamic POS data (menu prices, orders, bill numbers, auth, sales) is STRICTLY network-only.
 */
var CACHE_VERSION = '${cacheName}';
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
`;
}

async function generatePngIconsFromLogo(logoDataUri) {
  fs.mkdirSync(ICONS_DIR, { recursive: true });
  const browserBin = findBrowserExecutable();
  if (!browserBin) {
    throw new Error('Edge/Chrome executable is required to rasterize Logo.html into PWA PNG icons.');
  }

  const iconSpecs = [
    { filename: 'icon-192.png', size: 192, bgColor: '#FFFFFF', paddingRatio: 0.08 },
    { filename: 'icon-512.png', size: 512, bgColor: '#FFFFFF', paddingRatio: 0.08 },
    { filename: 'icon-512-maskable.png', size: 512, bgColor: '#242321', paddingRatio: 0.16, innerPlateBg: '#FFFFFF' },
    { filename: 'apple-touch-icon.png', size: 180, bgColor: '#FFFFFF', paddingRatio: 0.08 }
  ];

  const html = `<!doctype html>
<html><body><script>
(function() {
  var img = new Image();
  img.onload = function() {
    var specs = ${JSON.stringify(iconSpecs)};
    var out = {};
    specs.forEach(function(spec) {
      var canvas = document.createElement('canvas');
      canvas.width = spec.size;
      canvas.height = spec.size;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = spec.bgColor;
      ctx.fillRect(0, 0, spec.size, spec.size);

      var pad = Math.round(spec.size * spec.paddingRatio);
      var boxW = spec.size - pad * 2;
      var boxH = spec.size - pad * 2;

      if (spec.innerPlateBg) {
        var r = Math.round(spec.size * 0.14);
        ctx.fillStyle = spec.innerPlateBg;
        ctx.beginPath();
        ctx.roundRect(pad * 0.72, pad * 0.72, spec.size - pad * 1.44, spec.size - pad * 1.44, r);
        ctx.fill();
      }

      var scale = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
      var drawW = Math.round(img.naturalWidth * scale);
      var drawH = Math.round(img.naturalHeight * scale);
      var x = Math.round((spec.size - drawW) / 2);
      var y = Math.round((spec.size - drawH) / 2);
      ctx.drawImage(img, x, y, drawW, drawH);
      out[spec.filename] = canvas.toDataURL('image/png');
    });
    fetch('/done', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out) });
  };
  img.src = ${JSON.stringify(logoDataUri)};
})();
</script></body></html>`;

  const generated = await new Promise((resolve, reject) => {
    let settled = false;
    let proc = null;
    const server = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      if (req.method === 'POST' && req.url === '/done') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          res.writeHead(200);
          res.end('ok');
          if (!settled) {
            settled = true;
            server.close();
            if (proc) {
              try { proc.kill('SIGKILL'); } catch (e) {}
            }
            try {
              resolve(JSON.parse(body));
            } catch (e) {
              reject(e);
            }
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        server.close();
        if (proc) try { proc.kill('SIGKILL'); } catch (e) {}
        reject(new Error('Timed out generating PNG icons'));
      }
    }, 15000);

    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      proc = spawn(browserBin, [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        `http://127.0.0.1:${port}/`
      ], { stdio: 'ignore' });
      proc.on('exit', () => clearTimeout(timeout));
    });
  });

  for (const spec of iconSpecs) {
    const dataUri = generated[spec.filename];
    if (!dataUri || !dataUri.startsWith('data:image/png;base64,')) {
      throw new Error(`Missing PNG output for ${spec.filename}`);
    }
    const buf = Buffer.from(dataUri.slice('data:image/png;base64,'.length), 'base64');
    fs.writeFileSync(path.join(ICONS_DIR, spec.filename), buf);
  }
}

async function buildPwa(options = {}) {
  const gasApiUrl = options.gasApiUrl || DEFAULT_GAS_API_URL;
  fs.mkdirSync(VERCEL_DIR, { recursive: true });
  fs.mkdirSync(ICONS_DIR, { recursive: true });

  const logoDataUri = extractLogoDataUri();
  const iconsAlreadyPresent = ['icon-192.png', 'icon-512.png', 'icon-512-maskable.png', 'apple-touch-icon.png']
    .every((f) => fs.existsSync(path.join(ICONS_DIR, f)));

  if (!iconsAlreadyPresent || options.regenerateIcons) {
    await generatePngIconsFromLogo(logoDataUri);
  }

  const indexHtml = renderTemplateIndex(gasApiUrl);
  const manifestJson = JSON.stringify(buildManifest(), null, 2);

  fs.writeFileSync(path.join(VERCEL_DIR, 'index.html'), indexHtml, 'utf8');
  fs.writeFileSync(path.join(VERCEL_DIR, 'manifest.webmanifest'), manifestJson + '\n', 'utf8');

  const hash = crypto
    .createHash('sha256')
    .update(indexHtml)
    .update(manifestJson)
    .digest('hex')
    .slice(0, 8);

  const swSource = buildServiceWorkerSource(hash);
  fs.writeFileSync(path.join(VERCEL_DIR, 'sw.js'), swSource, 'utf8');

  return {
    outputDir: VERCEL_DIR,
    buildHash: hash,
    gasApiUrl
  };
}

if (require.main === module) {
  const regenerateIcons = process.argv.includes('--icons');
  buildPwa({ regenerateIcons })
    .then((res) => {
      console.log(`Built PWA assets in ${res.outputDir} (build hash: ${res.buildHash})`);
    })
    .catch((err) => {
      console.error('PWA build failed:', err);
      process.exit(1);
    });
}

module.exports = { buildPwa, renderTemplateIndex, buildManifest, buildServiceWorkerSource };
