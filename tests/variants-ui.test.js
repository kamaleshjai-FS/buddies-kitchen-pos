const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createGasSandbox } = require('./gas-mock');
const { renderTemplateIndex } = require('../scripts/build-pwa');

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

async function launchBrowser(port = 9345) {
  const exe = findBrowserExecutable();
  if (!exe) return null;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbk-var-cdp-'));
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

describe('Shawarma Roll & Mug Variant Billing UI E2E', () => {
  it('enforces conditional Roll/Mug selection, auto-selects Mug for Loaded Shawarma #5, separates cart entries, blocks unpriced #61, and prints variants cleanly', async () => {
    const env = createGasSandbox({ spreadsheetId: 'VARIANTS-UI-SHEET' });
    env.ctx.initializeSpreadsheet({ demoMode: true });
    const adminToken = env.ctx.authenticateStaff('ADMIN-TBK', '1020').session.token;

    const menuSheet = env.spreadsheet.getSheetByName('Menu');
    const now = new Date().toISOString();
    menuSheet._rows = [
      ['Item_Number', 'Food_Name', 'Category', 'Unit_Price', 'Available', 'Active', 'Updated_At'],
      ['1', 'Buddies Shawarma Roll', 'Shawarma', 120, true, true, now],
      ['5', 'Loaded Shawarma Mug', 'Shawarma', 160, true, true, now],
      ['6', 'Classic Shawarma Roll', 'Shawarma', 100, true, true, now],
      ['10', 'Schezwan Shawarma Roll', 'Shawarma', 100, true, true, now],
      ['11', 'Buddies Shawarma Mug', 'Shawarma', 160, true, true, now],
      ['15', 'Classic Shawarma Mug', 'Shawarma', 150, true, true, now],
      ['19', 'Schezwan Shawarma Mug', 'Shawarma', 150, true, true, now],
      ['21', 'American Smash', 'Burgers', 140, true, true, now],
      ['41', 'Crispy Chicken Full', 'Crispy & Smoky', 400, true, true, now],
      ['48', 'Tree Chicken', 'Crispy & Smoky', 80, true, true, now],
      ['61', 'Green Mint Mojito', 'Mojitos', '', true, true, now]
    ];
    env.ctx.migrateMenuToVariantsAdmin(adminToken);
    env.ctx.logoutStaff(adminToken);

    let serverPort = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/' || req.url === '/index.html') {
        const html = renderTemplateIndex(`http://127.0.0.1:${serverPort}/api/gas`);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      if (req.method === 'POST' && req.url === '/api/gas') {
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

    const browser = await launchBrowser(9345);
    assert.ok(browser, 'Headless browser required');
    const cdp = new CdpClient(browser.wsUrl);

    try {
      await cdp.send('Page.enable');
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${serverPort}/` });

      const waitFor = (expr, label, timeoutMs = 15000) =>
        cdp.evaluate(`
          return new Promise((resolve, reject) => {
            const start = Date.now();
            const tick = () => {
              try { if (${expr}) return resolve(true); } catch (e) {}
              if (Date.now() - start > ${timeoutMs}) return reject(new Error('Timeout: ' + ${JSON.stringify(label)}));
              setTimeout(tick, 50);
            };
            tick();
          });
        `);

      await waitFor("Boolean(window.TBKPosApp) && document.getElementById('staffLoginForm') && !document.getElementById('staffLoginForm').classList.contains('d-none')", 'login form');
      await cdp.evaluate(`
        document.getElementById('loginIdentifierInput').value = 'TBK';
        document.getElementById('loginPasswordInput').value = '2030';
        document.getElementById('staffLoginForm').dispatchEvent(new Event('submit', { cancelable: true }));
      `);
      await waitFor("!document.getElementById('tbkAppShell').classList.contains('d-none')", 'billing view');

      const enterItem = (num) => cdp.evaluate(`
        const el = document.getElementById('itemNumberInput');
        el.value = ${JSON.stringify(String(num))};
        el.dispatchEvent(new Event('input'));
        return {
          variantBoxVisible: !document.getElementById('variantSelectorBox').classList.contains('d-none'),
          rollText: document.getElementById('variantRollPriceText').textContent,
          mugText: document.getElementById('variantMugPriceText').textContent,
          rollDisabled: document.getElementById('variantRollBtn').disabled,
          mugDisabled: document.getElementById('variantMugBtn').disabled,
          rollActive: document.getElementById('variantRollBtn').classList.contains('active'),
          mugActive: document.getElementById('variantMugBtn').classList.contains('active'),
          addDisabled: document.getElementById('addItemBtn').disabled,
          lookupText: document.getElementById('itemLookupCard').textContent
        };
      `);

      // Item 1: Roll Rs.120 & Mug Rs.160, requires selection before adding
      const s1 = await enterItem('1');
      assert.equal(s1.variantBoxVisible, true);
      assert.equal(s1.rollText, 'Rs.120');
      assert.equal(s1.mugText, 'Rs.160');
      assert.equal(s1.rollDisabled, false);
      assert.equal(s1.mugDisabled, false);
      assert.equal(s1.addDisabled, true);

      // Select Roll, set qty = 2, Add -> Rs.240
      await cdp.evaluate(`
        document.getElementById('variantRollBtn').click();
        document.getElementById('itemQtyInput').value = '2';
        document.getElementById('itemQtyInput').dispatchEvent(new Event('input'));
        document.getElementById('addItemBtn').click();
      `);

      // Select Item 1 Mug x 1 -> creates SEPARATE cart row -> Rs.400 total
      await enterItem('1');
      await cdp.evaluate(`
        document.getElementById('variantMugBtn').click();
        document.getElementById('addItemBtn').click();
      `);

      const cartAfterS1 = await cdp.evaluate(`return {
        len: window.TBKPosApp.state.cart.length,
        totalText: document.getElementById('cartGrandTotalText').textContent
      };`);
      assert.equal(cartAfterS1.len, 2);
      assert.equal(cartAfterS1.totalText, 'Rs.400');

      // Item 5 (Loaded Shawarma): Roll disabled, Mug Rs.160 auto-selected
      const s5 = await enterItem('5');
      assert.equal(s5.variantBoxVisible, true);
      assert.equal(s5.rollDisabled, true);
      assert.equal(s5.rollText, 'Unavailable');
      assert.equal(s5.mugDisabled, false);
      assert.equal(s5.mugActive, true);
      assert.equal(s5.mugText, 'Rs.160');
      assert.equal(s5.addDisabled, false);

      // Item 6 & 10 show Roll Rs.100 & Mug Rs.150
      const s6 = await enterItem('6');
      assert.equal(s6.variantBoxVisible, true);
      assert.equal(s6.rollText, 'Rs.100');
      assert.equal(s6.mugText, 'Rs.150');

      const s10 = await enterItem('10');
      assert.equal(s10.variantBoxVisible, true);
      assert.equal(s10.rollText, 'Rs.100');
      assert.equal(s10.mugText, 'Rs.150');

      // Items 11..19 removed -> not found
      const s11 = await enterItem('11');
      assert.equal(s11.variantBoxVisible, false);
      assert.equal(s11.addDisabled, true);

      // Items 21, 41, 48 NO variant selector; #48 = Tree Chicken Rs.80
      const s21 = await enterItem('21');
      assert.equal(s21.variantBoxVisible, false);
      assert.equal(s21.addDisabled, false);

      const s41 = await enterItem('41');
      assert.equal(s41.variantBoxVisible, false);
      assert.equal(s41.addDisabled, false);

      const s48 = await enterItem('48');
      assert.equal(s48.variantBoxVisible, false);
      assert.ok(s48.lookupText.includes('Tree Chicken'));
      assert.ok(s48.lookupText.includes('Rs.80'));
      assert.equal(s48.addDisabled, false);

      // Item 61 NO variant selector & disabled until price configured
      const s61 = await enterItem('61');
      assert.equal(s61.variantBoxVisible, false);
      assert.equal(s61.addDisabled, true);
      assert.ok(s61.lookupText.includes('Price not configured'));

      // Complete order save & inspect Customer + Kitchen receipt previews
      await cdp.evaluate(`
        document.getElementById('payUpiBtn').click();
        document.getElementById('upiStatusPaidBtn').click();
        document.getElementById('savePrintBtn').click();
      `);
      await waitFor("document.getElementById('receiptModal').classList.contains('show')", 'receipt modal');

      const previewTexts = await cdp.evaluate(`
        return Array.from(document.querySelectorAll('#receiptPreviewStage .tbk-thermal-ticket')).map(el => el.textContent);
      `);
      assert.equal(previewTexts.length, 2);
      assert.ok(previewTexts[0].includes('Buddies Shawarma (Roll)'));
      assert.ok(previewTexts[0].includes('Buddies Shawarma (Mug)'));
      assert.ok(previewTexts[0].includes('400.00'));
      assert.ok(previewTexts[1].includes('BUDDIES SHAWARMA'));
      assert.ok(previewTexts[1].includes('ROLL'));
      assert.ok(previewTexts[1].includes('MUG'));
    } finally {
      try { cdp.close(); } catch (e) {}
      try { browser.proc.kill('SIGKILL'); } catch (e) {}
      await new Promise((r) => setTimeout(r, 200));
      try { fs.rmSync(browser.userDataDir, { recursive: true, force: true }); } catch (e) {}
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close();
    }
  });
});
