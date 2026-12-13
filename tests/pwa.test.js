const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createGasSandbox } = require('./gas-mock');
const { renderTemplateIndex, buildManifest, buildServiceWorkerSource } = require('../scripts/build-pwa');

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = buf.subarray(0, 8);
  assert.deepEqual(
    Array.from(sig),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    `${path.basename(filePath)} must be a valid PNG`
  );
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bytes: buf.length
  };
}

function findBrowserExecutable() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    });
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(async function(){ ${expression} })()`,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error('Browser eval exception: ' + JSON.stringify(res.exceptionDetails));
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    try { this.ws.close(); } catch (e) {}
  }
}

async function launchBrowser(port = 9341) {
  const exe = findBrowserExecutable();
  if (!exe) return null;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbk-pwa-cdp-'));
  const proc = spawn(
    exe,
    [
      '--headless=new',
      '--disable-gpu',
      '--disable-extensions',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-allow-origins=*',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      'about:blank'
    ],
    { stdio: 'ignore' }
  );

  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 150));
    try {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
      const pageTarget = Array.isArray(list)
        ? list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
        : null;
      if (pageTarget) {
        return { proc, userDataDir, port, wsUrl: pageTarget.webSocketDebuggerUrl };
      }
    } catch (e) {}
  }
  proc.kill('SIGKILL');
  return null;
}

describe('PWA Manifest, Icons, Service Worker & Offline E2E', () => {
  it('generates valid manifest, headers config, and genuine logo PNG icons', () => {
    const vercelDir = path.resolve(__dirname, '..', 'vercel');
    const manifestPath = path.join(vercelDir, 'manifest.webmanifest');
    const swPath = path.join(vercelDir, 'sw.js');
    const indexPath = path.join(vercelDir, 'index.html');
    const vercelJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'vercel.json'), 'utf8'));

    assert.equal(fs.existsSync(manifestPath), true);
    assert.equal(fs.existsSync(swPath), true);
    assert.equal(fs.existsSync(indexPath), true);
    assert.equal(Boolean(vercelJson.redirects), false, 'vercel.json must not redirect / away from the PWA');

    const swHeaderRule = vercelJson.headers.find((h) => h.source === '/sw.js');
    assert.ok(swHeaderRule);
    assert.ok(swHeaderRule.headers.some((x) => x.key === 'Service-Worker-Allowed' && x.value === '/'));

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.name, 'The Buddies Kitchen POS');
    assert.equal(manifest.short_name, 'Buddies POS');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.theme_color, '#242321');
    assert.equal(manifest.background_color, '#F3EADF');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');

    const dims192 = readPngDimensions(path.join(vercelDir, 'icons', 'icon-192.png'));
    const dims512 = readPngDimensions(path.join(vercelDir, 'icons', 'icon-512.png'));
    const dimsMask = readPngDimensions(path.join(vercelDir, 'icons', 'icon-512-maskable.png'));
    const dimsApple = readPngDimensions(path.join(vercelDir, 'icons', 'apple-touch-icon.png'));

    assert.equal(dims192.width, 192);
    assert.equal(dims192.height, 192);
    assert.equal(dims512.width, 512);
    assert.equal(dims512.height, 512);
    assert.equal(dimsMask.width, 512);
    assert.equal(dimsMask.height, 512);
    assert.equal(dimsApple.width, 180);
    assert.equal(dimsApple.height, 180);
  });

  it('installs Service Worker, runs live RPC billing, works offline read-only without local order creation, never caches API POSTs, and handles SW updates', async () => {
    const env = createGasSandbox({ spreadsheetId: 'PWA-E2E-SHEET' });
    env.ctx.initializeSpreadsheet({ demoMode: true });

    let serverPort = 0;
    let currentSwHash = 'v1hash01';
    const vercelDir = path.resolve(__dirname, '..', 'vercel');
    let serverOfflineMode = false;

    const server = http.createServer((req, res) => {
      if (req.url === '/' || req.url === '/index.html') {
        const html = renderTemplateIndex(`http://127.0.0.1:${serverPort}/api/gas`);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(html);
        return;
      }
      if (req.url === '/manifest.webmanifest') {
        res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
        res.end(JSON.stringify(buildManifest()));
        return;
      }
      if (req.url === '/sw.js') {
        res.writeHead(200, {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Service-Worker-Allowed': '/'
        });
        res.end(buildServiceWorkerSource(currentSwHash));
        return;
      }
      if (req.url.startsWith('/icons/')) {
        const filePath = path.join(vercelDir, req.url);
        if (fs.existsSync(filePath)) {
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(fs.readFileSync(filePath));
          return;
        }
      }
      if (req.method === 'POST' && req.url === '/api/gas') {
        if (serverOfflineMode) {
          res.destroy();
          return;
        }
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          const out = env.ctx.doPost({ postData: { contents: body } });
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(out.getContent());
        });
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    serverPort = server.address().port;
    const baseUrl = `http://127.0.0.1:${serverPort}/`;

    const browser = await launchBrowser(9341);
    assert.ok(browser, 'Headless browser required for PWA Service Worker verification');
    const cdp = new CdpClient(browser.wsUrl);

    try {
      await cdp.send('Page.enable');
      await cdp.send('Network.enable');
      await cdp.send('ServiceWorker.enable');

      const consoleErrors = [];
      cdp.ws.addEventListener('message', (ev) => {
        try {
          const m = JSON.parse(ev.data);
          if (m.method === 'Runtime.exceptionThrown') {
            consoleErrors.push(JSON.stringify(m.params));
          }
        } catch (e) {}
      });
      await cdp.send('Runtime.enable');

      const waitFor = (condExpr, label, timeoutMs = 6000) =>
        cdp.evaluate(`
          return new Promise((resolve, reject) => {
            const start = Date.now();
            const check = () => {
              try {
                if (${condExpr}) return resolve(true);
              } catch (e) {}
              if (Date.now() - start > ${timeoutMs}) {
                const dbg = {
                  href: window.location.href,
                  readyState: document.readyState,
                  bodyLen: document.body ? document.body.innerHTML.length : -1,
                  err: document.getElementById('loginErrorBox') ? document.getElementById('loginErrorBox').textContent : null
                };
                return reject(new Error('Timed out waiting for: ' + ${JSON.stringify(label)} + ' | ' + JSON.stringify(dbg)));
              }
              setTimeout(check, 60);
            };
            check();
          });
        `);

      await cdp.send('Page.navigate', { url: baseUrl });
      await waitFor("Boolean(window.TBKPosApp) && document.getElementById('staffLoginForm') && !document.getElementById('staffLoginForm').classList.contains('d-none')", 'login form');

      // 1. Verify manifest link + SW active controller after reload
      await cdp.evaluate(`
        const reg = await navigator.serviceWorker.ready;
        return Boolean(reg && reg.active);
      `);
      // Reload once so SW controls the client window
      await cdp.send('Page.reload', { ignoreCache: false });
      await waitFor("Boolean(window.TBKPosApp) && document.getElementById('staffLoginForm') && !document.getElementById('staffLoginForm').classList.contains('d-none') && Boolean(navigator.serviceWorker.controller)", 'SW controller');

      const swStatus = await cdp.evaluate(`return {
        hasController: Boolean(navigator.serviceWorker.controller),
        manifestHref: document.querySelector('link[rel="manifest"]')?.getAttribute('href'),
        isPwaEnabled: Boolean(window.TBK_PWA_ENABLED)
      };`);
      assert.equal(swStatus.hasController, true);
      assert.equal(swStatus.manifestHref, '/manifest.webmanifest');
      assert.equal(swStatus.isPwaEnabled, true);

      // 2. Verify beforeinstallprompt captures cleanly and shows Install buttons
      const installState = await cdp.evaluate(`
        const fakeEvent = {
          preventDefault() {},
          prompt() { return Promise.resolve(); },
          userChoice: Promise.resolve({ outcome: 'accepted' })
        };
        window.TBKPosApp.TBKPwaManager._setDeferredPromptForTest(fakeEvent);
        return {
          loginBtnVisible: !document.getElementById('loginInstallAppRow').classList.contains('d-none'),
          headerBtnVisible: !document.getElementById('headerInstallAppBtn').classList.contains('d-none')
        };
      `);
      assert.equal(installState.loginBtnVisible, true);
      assert.equal(installState.headerBtnVisible, true);

      // 3. Sign in via GAS doPost RPC bridge, configure RawBT, save Order #001
      await cdp.evaluate(`
        document.getElementById('loginIdentifierInput').value = 'TBK';
        document.getElementById('loginPasswordInput').value = '2030';
        document.getElementById('staffLoginForm').dispatchEvent(new Event('submit', { cancelable: true }));
      `);
      await waitFor("!document.getElementById('tbkAppShell').classList.contains('d-none')", 'app shell after login');

      // Verify zero plaintext passwords stored in localStorage/sessionStorage
      const storageDump = await cdp.evaluate(`return JSON.stringify({ ls: localStorage, ss: sessionStorage });`);
      assert.equal(storageDump.includes('2030'), false);
      assert.equal(storageDump.includes('1020'), false);

      await cdp.evaluate(`
        window.TBKPrinterService.savePreferences({ method: 'ANDROID_APP', paperWidth: '58mm', copies: 2 });
        document.getElementById('itemNumberInput').value = '21';
        document.getElementById('itemNumberInput').dispatchEvent(new Event('input'));
        document.getElementById('addItemBtn').click();
        document.getElementById('payUpiBtn').click();
        document.getElementById('upiStatusPaidBtn').click();
        document.getElementById('savePrintBtn').click();
      `);
      await waitFor("document.getElementById('receiptModal').classList.contains('show')", 'receipt modal open');

      const billPreview = await cdp.evaluate(`return document.getElementById('headerNextBillPreview').textContent;`);
      assert.ok(billPreview.includes('#002'));

      // Close receipt modal, add draft item #22, verify cart persists
      await cdp.evaluate(`
        bootstrap.Modal.getInstance(document.getElementById('receiptModal')).hide();
        document.getElementById('itemNumberInput').value = '22';
        document.getElementById('itemNumberInput').dispatchEvent(new Event('input'));
        document.getElementById('addItemBtn').click();
      `);

      // 4. Verify SW NEVER cached any /api/gas requests
      const cachedUrls = await cdp.evaluate(`
        const keys = await caches.keys();
        const urls = [];
        for (const k of keys) {
          const c = await caches.open(k);
          const reqs = await c.keys();
          reqs.forEach(r => urls.push(r.url));
        }
        return urls;
      `);
      assert.equal(cachedUrls.some((u) => u.includes('/api/gas')), false);
      assert.equal(cachedUrls.some((u) => u.endsWith('/index.html')), true);
      assert.equal(cachedUrls.some((u) => u.endsWith('/manifest.webmanifest')), true);

      // 5. Go OFFLINE, reload page -> verify shell opens offline cleanly, draft preserved, Save & Print disabled
      await cdp.send('Network.emulateNetworkConditions', {
        offline: true,
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0
      });
      await cdp.send('Page.reload', { ignoreCache: false });
      await waitFor("window.TBKPosApp && !document.getElementById('tbkAppShell').classList.contains('d-none')", 'offline shell reload');

      const offlineState = await cdp.evaluate(`return {
        bannerVisible: !document.getElementById('globalOfflineBanner').classList.contains('d-none'),
        statusText: document.getElementById('connectionStatusText').textContent,
        saveDisabled: document.getElementById('savePrintBtn').disabled,
        mobileSaveDisabled: document.getElementById('mobileSavePrintBtn').disabled,
        cartLen: window.TBKPosApp.state.cart.length,
        menuCount: window.TBKPosApp.state.menuItems.length,
        printerMethod: window.TBKPrinterService.getPreferences().method
      };`);
      assert.equal(offlineState.bannerVisible, true);
      assert.equal(offlineState.statusText, 'Offline');
      assert.equal(offlineState.saveDisabled, true);
      assert.equal(offlineState.mobileSaveDisabled, true);
      assert.equal(offlineState.cartLen, 1);
      assert.ok(offlineState.menuCount >= 6);
      assert.equal(offlineState.printerMethod, 'ANDROID_APP');

      // 6. Come back ONLINE and test SW update detection + non-disruptive Update Now banner
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1
      });
      currentSwHash = 'v2hash02';
      await cdp.evaluate(`
        window.dispatchEvent(new Event('online'));
        const reg = await navigator.serviceWorker.getRegistration('/');
        await reg.update();
      `);
      await waitFor("!document.getElementById('pwaUpdateBanner').classList.contains('d-none')", 'update banner visible');

      // Verify active draft cart was NOT auto-reloaded away while billing!
      assert.equal(await cdp.evaluate(`return window.TBKPosApp.state.cart.length;`), 1);

      // Click Update Now -> SW skips waiting & page reloads preserving cart + printer prefs!
      await cdp.evaluate(`document.getElementById('pwaUpdateNowBtn').click();`);
      await new Promise((r) => setTimeout(r, 400));
      await waitFor("window.TBKPosApp && !document.getElementById('tbkAppShell').classList.contains('d-none') && document.getElementById('pwaUpdateBanner').classList.contains('d-none')", 'post-update reload');

      const postUpdateCart = await cdp.evaluate(`return {
        cartLen: window.TBKPosApp.state.cart.length,
        printerMethod: window.TBKPrinterService.getPreferences().method
      };`);
      assert.equal(postUpdateCart.cartLen, 1);
      assert.equal(postUpdateCart.printerMethod, 'ANDROID_APP');
    } finally {
      try {
        cdp.close();
      } catch (e) {}
      try {
        browser.proc.kill('SIGKILL');
      } catch (e) {}
      await new Promise((r) => setTimeout(r, 250));
      try {
        fs.rmSync(browser.userDataDir, { recursive: true, force: true });
      } catch (e) {}
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close();
    }
  });
});
