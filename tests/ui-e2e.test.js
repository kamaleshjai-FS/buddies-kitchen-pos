const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createGasSandbox } = require('./gas-mock');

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
      expression: `(function(){ ${expression} })()`,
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

async function launchHeadlessBrowser(port = 9339) {
  const exe = findBrowserExecutable();
  if (!exe) return null;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbk-pos-cdp-'));
  const proc = spawn(
    exe,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-allow-origins=*',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  let stderrLog = '';
  proc.stderr.on('data', (d) => { stderrLog += d.toString(); });

  // Poll /json/list until CDP is ready
  let target = null;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      target = list.find((t) => t.type === 'page');
      if (target && target.webSocketDebuggerUrl) break;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 150));
  }
  if (!target) {
    proc.kill();
    throw new Error('Failed to connect to headless browser CDP. stderr=' + stderrLog);
  }

  const cdp = new CdpClient(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('DOM.enable');
  return {
    cdp,
    async cleanup() {
      cdp.close();
      proc.kill();
      await new Promise((r) => setTimeout(r, 200));
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (e) {}
    }
  };
}

function startPosTestServer(env) {
  const html = env.ctx.doGet().getContent();
  const gasBridgeScript = `
<script>
(function() {
  window.print = function() { window.__tbkPrintCalls = (window.__tbkPrintCalls || 0) + 1; };
  function makeRunner(successCb, failureCb) {
    return new Proxy({}, {
      get: function(_, prop) {
        if (prop === 'withSuccessHandler') {
          return function(cb) { return makeRunner(cb, failureCb); };
        }
        if (prop === 'withFailureHandler') {
          return function(cb) { return makeRunner(successCb, cb); };
        }
        return function() {
          var args = Array.prototype.slice.call(arguments);
          fetch('/api/gas', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fn: prop, args: args })
          })
          .then(function(r) { return r.json(); })
          .then(function(data) {
            if (data.ok) {
              if (successCb) successCb(data.result);
            } else {
              if (failureCb) failureCb(new Error(data.error));
            }
          })
          .catch(function(err) {
            if (failureCb) failureCb(err);
          });
        };
      }
    });
  }
  window.google = { script: { run: makeRunner(null, null) } };
})();
</script>
`;
  const patchedHtml = html.replace('</head>', gasBridgeScript + '</head>');

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(patchedHtml);
      return;
    }
    if (req.method === 'POST' && req.url === '/api/gas') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        try {
          const { fn, args } = JSON.parse(body);
          if (typeof env.ctx[fn] !== 'function') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Unknown function: ' + fn }));
            return;
          }
          const result = env.ctx[fn](...(args || []));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, result }));
        } catch (err) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: err && err.message ? err.message : String(err) }));
        }
      });
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        url: `http://127.0.0.1:${server.address().port}`
      });
    });
  });
}

describe('The Buddies Kitchen POS — Browser E2E & Responsive UI Suite', () => {
  let browserCleanup = null;
  let httpServer = null;

  after(async () => {
    if (browserCleanup) await browserCleanup();
    if (httpServer) httpServer.close();
  });

  it('completes real billing, keyboard shortcuts, receipts, history reprint, sales dashboard, reset, offline guard, and all responsive viewports', async () => {
    const env = createGasSandbox({ activeUserEmail: 'owner@thebuddieskitchen.in' });
    env.ctx.initializeSpreadsheet({ demoMode: true });
    const srv = await startPosTestServer(env);
    httpServer = srv.server;

    const browser = await launchHeadlessBrowser(9339);
    if (!browser) {
      assert.fail('Headless Edge/Chrome not found for UI E2E verification');
    }
    browserCleanup = browser.cleanup;
    const { cdp } = browser;

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });

    await cdp.send('Page.navigate', { url: srv.url });
    // Wait until standard login form becomes visible and confirm it never auto-opens without credentials
    await cdp.evaluate(`return new Promise((resolve) => {
      const iv = setInterval(() => {
        const f = document.getElementById('staffLoginForm');
        if (f && !f.classList.contains('d-none')) { clearInterval(iv); resolve(true); }
      }, 50);
    })`);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(await cdp.evaluate(`return document.getElementById('tbkLoginView').classList.contains('d-none')`), false);
    assert.equal(await cdp.evaluate(`return document.getElementById('tbkAppShell').classList.contains('d-none')`), true);

    // Verify browser password saving is disabled & no passwords exist in HTML/storage
    const secCheck = await cdp.evaluate(`return {
      formAuto: document.getElementById('staffLoginForm').getAttribute('autocomplete'),
      pwdAuto: document.getElementById('loginPasswordInput').getAttribute('autocomplete'),
      htmlHas1020: document.documentElement.innerHTML.includes('1020'),
      htmlHas2030: document.documentElement.innerHTML.includes('2030')
    }`);
    assert.equal(secCheck.formAuto, 'off');
    assert.equal(secCheck.pwdAuto, 'new-password');
    assert.equal(secCheck.htmlHas1020, false);
    assert.equal(secCheck.htmlHas2030, false);

    // 1A. Sign in as TBK + 2030 -> must redirect to Ordering Page (viewBilling)
    await cdp.evaluate(`
      document.getElementById('loginIdentifierInput').value = 'TBK';
      document.getElementById('loginPasswordInput').value = '2030';
      document.getElementById('staffLoginForm').dispatchEvent(new Event('submit', { cancelable: true }));
    `);
    await cdp.evaluate(`return new Promise((resolve) => {
      const iv = setInterval(() => {
        const shell = document.getElementById('tbkAppShell');
        if (shell && !shell.classList.contains('d-none')) { clearInterval(iv); resolve(true); }
      }, 50);
    })`);
    assert.equal(await cdp.evaluate(`return document.getElementById('viewBilling').classList.contains('d-none')`), false);
    assert.equal(await cdp.evaluate(`return document.getElementById('viewSettings').classList.contains('d-none')`), true);
    // Ensure password input cleared and no password stored in localStorage or sessionStorage payload
    assert.equal(await cdp.evaluate(`return document.getElementById('loginPasswordInput').value`), '');
    const staffStorageCheck = await cdp.evaluate(`
      const tok = sessionStorage.getItem('tbk_pos_session_token') || '';
      const payload = tok ? JSON.parse(atob(tok.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))) : {};
      return {
        sKeys: Object.keys(sessionStorage),
        hasPwdInPayload: 'password' in payload || JSON.stringify(payload).includes('2030'),
        hasPwdInLocal: JSON.stringify(localStorage).includes('2030')
      };
    `);
    assert.deepEqual(staffStorageCheck.sKeys, ['tbk_pos_session_token']);
    assert.equal(staffStorageCheck.hasPwdInPayload, false);
    assert.equal(staffStorageCheck.hasPwdInLocal, false);

    // Logout and sign in as ADMIN-TBK + 1020 -> must redirect to Admin Page (viewSettings)
    await cdp.evaluate(`document.getElementById('logoutBtn').click();`);
    await cdp.evaluate(`return new Promise((resolve) => {
      const iv = setInterval(() => {
        const login = document.getElementById('tbkLoginView');
        if (login && !login.classList.contains('d-none')) { clearInterval(iv); resolve(true); }
      }, 50);
    })`);
    await cdp.evaluate(`
      document.getElementById('loginIdentifierInput').value = 'ADMIN-TBK';
      document.getElementById('loginPasswordInput').value = '1020';
      document.getElementById('staffLoginForm').dispatchEvent(new Event('submit', { cancelable: true }));
    `);
    await cdp.evaluate(`return new Promise((resolve) => {
      const iv = setInterval(() => {
        const shell = document.getElementById('tbkAppShell');
        if (shell && !shell.classList.contains('d-none')) { clearInterval(iv); resolve(true); }
      }, 50);
    })`);
    assert.equal(await cdp.evaluate(`return document.getElementById('viewSettings').classList.contains('d-none')`), false);
    assert.equal(await cdp.evaluate(`return document.getElementById('viewBilling').classList.contains('d-none')`), true);
    assert.equal(await cdp.evaluate(`return document.getElementById('loginPasswordInput').value`), '');
    const adminStorageCheck = await cdp.evaluate(`
      const tok = sessionStorage.getItem('tbk_pos_session_token') || '';
      const payload = tok ? JSON.parse(atob(tok.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))) : {};
      return {
        sKeys: Object.keys(sessionStorage),
        hasPwdInPayload: 'password' in payload || JSON.stringify(payload).includes('1020'),
        hasPwdInLocal: JSON.stringify(localStorage).includes('1020')
      };
    `);
    assert.deepEqual(adminStorageCheck.sKeys, ['tbk_pos_session_token']);
    assert.equal(adminStorageCheck.hasPwdInPayload, false);
    assert.equal(adminStorageCheck.hasPwdInLocal, false);

    // Navigate from Admin Console to Ordering Page for billing E2E checks
    await cdp.evaluate(`document.querySelector('[data-view="billing"]').click();`);
    await new Promise((r) => setTimeout(r, 80));

    // 2. Test Instant Item Lookup & Keyboard flow (23 Double Chicken Burger, Qty 2, Extra spicy)
    await cdp.evaluate(`
      const itemEl = document.getElementById('itemNumberInput');
      itemEl.value = '23';
      itemEl.dispatchEvent(new Event('input'));
    `);
    const lookupText = await cdp.evaluate(`return document.getElementById('itemLookupCard').textContent`);
    assert.ok(lookupText.includes('Double Chicken Burger'));
    assert.ok(lookupText.includes('Rs.159'));

    // Enter on itemNumberInput moves focus to itemQtyInput
    await cdp.evaluate(`
      document.getElementById('itemNumberInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    `);
    const activeAfterItemEnter = await cdp.evaluate(`return document.activeElement.id`);
    assert.equal(activeAfterItemEnter, 'itemQtyInput');

    // Set qty = 2, note = Extra spicy, Enter on qty adds item & refocuses itemNumberInput
    await cdp.evaluate(`
      document.getElementById('itemQtyInput').value = '2';
      document.getElementById('itemInstructionsInput').value = 'Extra spicy';
      document.getElementById('itemQtyInput').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    `);
    await new Promise((r) => setTimeout(r, 80));
    const activeAfterAdd = await cdp.evaluate(`return document.activeElement.id`);
    assert.equal(activeAfterAdd, 'itemNumberInput');

    // Add same item #23 with DIFFERENT note -> separate cart line!
    await cdp.evaluate(`
      const itemEl = document.getElementById('itemNumberInput');
      itemEl.value = '23';
      itemEl.dispatchEvent(new Event('input'));
      document.getElementById('itemQtyInput').value = '1';
      document.getElementById('itemInstructionsInput').value = 'No mayonnaise';
      document.getElementById('addItemBtn').click();
    `);

    const cartTotalText = await cdp.evaluate(`return document.getElementById('cartGrandTotalText').textContent`);
    assert.equal(cartTotalText, 'Rs.477'); // (2 * 159) + (1 * 159)
    const cartLineCount = await cdp.evaluate(`return document.querySelectorAll('.tbk-cart-line').length`);
    assert.equal(cartLineCount, 2);

    // 3. Select UPI + Confirm Paid, press F4 to Save & Print
    await cdp.evaluate(`
      document.getElementById('payUpiBtn').click();
      document.getElementById('upiStatusPaidBtn').click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'F4', bubbles: true }));
    `);

    // Wait for Receipt Preview modal to open
    await cdp.evaluate(`return new Promise((resolve) => {
      const iv = setInterval(() => {
        const m = document.getElementById('receiptModal');
        if (m && m.classList.contains('show')) { clearInterval(iv); resolve(true); }
      }, 50);
    })`);

    const tickets = await cdp.evaluate(`
      return Array.from(document.querySelectorAll('#receiptPreviewStage .tbk-thermal-ticket')).map(el => el.textContent);
    `);
    assert.equal(tickets.length, 2);
    // Customer bill checks (Redesigned thermal layout)
    assert.ok(tickets[0].includes('CUSTOMER BILL'));
    assert.ok(tickets[0].includes('ORDER NO.'));
    assert.ok(tickets[0].includes('001'));
    assert.ok(tickets[0].includes('477.00'));
    assert.ok(tickets[0].includes('UPI'));
    // KOT checks (Redesigned thermal layout): ITEM #, uppercase food name, QTY, NOTE:, TOTAL QTY, KITCHEN COPY, NO prices/payment!
    assert.ok(tickets[1].includes('KITCHEN ORDER'));
    assert.ok(tickets[1].includes('ORDER NO.'));
    assert.ok(tickets[1].includes('001'));
    assert.ok(tickets[1].includes('ITEM #23'));
    assert.ok(tickets[1].includes('NOTE: EXTRA SPICY'));
    assert.ok(tickets[1].includes('NOTE: NO MAYONNAISE'));
    assert.ok(tickets[1].includes('TOTAL QTY'));
    assert.ok(tickets[1].includes('KITCHEN COPY'));
    assert.equal(tickets[1].includes('Rs.'), false);
    assert.equal(tickets[1].includes('TOTAL:'), false);
    assert.equal(tickets[1].includes('UPI'), false);

    // Verify TBKPrinterService 58mm & 80mm text/ESC-POS generation, long-name wrapping, and zero auto-cutter bytes
    const escPosAudit = await cdp.evaluate(`
      const longOrder = {
        isReprint: false,
        order: {
          orderId: 'ORD-LONG-1',
          billNumber: '009',
          displayDate: '12-12-2026',
          displayTime: '05:15 PM',
          paymentMethod: 'CASH',
          paymentStatus: 'PAID',
          grandTotal: 348,
          items: [
            { itemNumber: '23', foodName: 'Super Extra Crispy Loaded Double Chicken Peri Peri Burger', quantity: 2, lineTotal: 348, cookingInstructions: 'Less spicy' }
          ]
        },
        restaurant: { name: 'THE BUDDIES KITCHEN', footer: 'THANK YOU! VISIT AGAIN' }
      };
      const txt58 = window.TBKPrinterService.formatCustomerReceiptText(longOrder, '58mm');
      const txt80 = window.TBKPrinterService.formatCustomerReceiptText(longOrder, '80mm');
      const kot58 = window.TBKPrinterService.formatKitchenReceiptText(longOrder, '58mm');
      const bytes = window.TBKPrinterService.buildEscPosJobBytes(longOrder, 'BOTH', {
        method: 'ANDROID_APP', paperWidth: '58mm', copies: 1, customerEnabled: true, kitchenEnabled: true
      });
      let hasCutterCmd = false;
      for (let i = 0; i < bytes.length - 1; i++) {
        if (bytes[i] === 0x1d && bytes[i + 1] === 0x56) hasCutterCmd = true;
      }
      const maxLine58 = Math.max(...txt58.split('\\n').map(l => l.length));
      const maxLine80 = Math.max(...txt80.split('\\n').map(l => l.length));
      const maxKot58 = Math.max(...kot58.split('\\n').map(l => l.length));
      const decodedStr = Array.from(bytes).map(b => (b >= 32 && b <= 126) || b === 10 ? String.fromCharCode(b) : '').join('');
      return { maxLine58, maxLine80, maxKot58, hasCutterCmd, kotHasPrice: kot58.includes('348'), decodedStr };
    `);
    assert.ok(escPosAudit.maxLine58 <= 32, '58mm lines must fit 32 chars, got ' + escPosAudit.maxLine58);
    assert.ok(escPosAudit.maxKot58 <= 32, '58mm KOT lines must fit 32 chars, got ' + escPosAudit.maxKot58);
    assert.ok(escPosAudit.maxLine80 <= 48, '80mm lines must fit 48 chars, got ' + escPosAudit.maxLine80);
    assert.equal(escPosAudit.hasCutterCmd, false, 'Must not emit automatic cutter commands');
    assert.equal(escPosAudit.kotHasPrice, false, 'KOT plain text must not contain prices');
    assert.ok(escPosAudit.decodedStr.includes('TEAR HERE'), 'Combined job should include manual tear feed');
    assert.ok(escPosAudit.decodedStr.includes('ORDER NO.'));
    assert.ok(escPosAudit.decodedStr.includes('009'));
    assert.ok(escPosAudit.decodedStr.includes('ITEM #23'));

    // Verify receipt modal button alignment & visibility on 360x640 mobile viewport
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 360,
      height: 640,
      deviceScaleFactor: 1,
      mobile: true
    });
    await new Promise((r) => setTimeout(r, 80));
    const receiptBtnMetrics = await cdp.evaluate(`
      const both = document.getElementById('printBothBtn').getBoundingClientRect();
      const cust = document.getElementById('printCustomerBtn').getBoundingClientRect();
      const kot = document.getElementById('printKotBtn').getBoundingClientRect();
      const conf = document.getElementById('confirmPrintedBtn').getBoundingClientRect();
      return {
        winW: window.innerWidth,
        winH: window.innerHeight,
        bothH: both.height, bothW: both.width, bothTop: both.top, bothBottom: both.bottom, bothRight: both.right,
        custH: cust.height, custW: cust.width, custTop: cust.top, custBottom: cust.bottom,
        kotH: kot.height, kotW: kot.width, kotTop: kot.top, kotBottom: kot.bottom, kotRight: kot.right,
        confH: conf.height, confBottom: conf.bottom
      };
    `);
    assert.ok(receiptBtnMetrics.bothH > receiptBtnMetrics.custH, 'Print Both Bills must be taller than other buttons');
    assert.ok(receiptBtnMetrics.bothW > receiptBtnMetrics.custW, 'Print Both Bills must be wider than secondary buttons');
    assert.ok(receiptBtnMetrics.bothH > receiptBtnMetrics.confH, 'Print Both Bills must be taller than Confirm Printed');
    assert.ok(Math.abs(receiptBtnMetrics.custTop - receiptBtnMetrics.kotTop) <= 2, 'Customer & KOT print buttons must align horizontally');
    assert.ok(Math.abs(receiptBtnMetrics.custH - receiptBtnMetrics.kotH) <= 2, 'Customer & KOT print buttons must have equal height');
    assert.ok(receiptBtnMetrics.bothBottom <= receiptBtnMetrics.winH, 'Print Both must be visible in 640px mobile height');
    assert.ok(receiptBtnMetrics.custBottom <= receiptBtnMetrics.winH, 'Print Customer must be visible in 640px mobile height');
    assert.ok(receiptBtnMetrics.kotBottom <= receiptBtnMetrics.winH, 'Print KOT must be visible in 640px mobile height');
    assert.ok(receiptBtnMetrics.bothRight <= receiptBtnMetrics.winW && receiptBtnMetrics.kotRight <= receiptBtnMetrics.winW);

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });

    // Trigger Print Both and Confirm Printed
    await cdp.evaluate(`
      document.getElementById('printBothBtn').click();
      document.getElementById('confirmPrintedBtn').click();
    `);
    const printCalls = await cdp.evaluate(`return window.__tbkPrintCalls`);
    assert.equal(printCalls, 1);

    // Close modal if still open
    await cdp.evaluate(`
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    `);
    await new Promise((r) => setTimeout(r, 200));

    // 4. Verify History & Sales Dashboard & Admin Reset views load data
    await cdp.evaluate(`document.querySelector('[data-view="history"]').click();`);
    await cdp.evaluate(`return new Promise((resolve) => {
      const iv = setInterval(() => {
        const html = document.getElementById('historyTableContainer').textContent;
        if (html.includes('#001')) { clearInterval(iv); resolve(true); }
      }, 50);
    })`);

    await cdp.evaluate(`document.querySelector('[data-view="sales"]').click();`);
    await cdp.evaluate(`return new Promise((resolve) => {
      const iv = setInterval(() => {
        if (document.getElementById('kpiCollectedRevenue').textContent === 'Rs.477') {
          clearInterval(iv); resolve(true);
        }
      }, 50);
    })`);

    await cdp.evaluate(`document.querySelector('[data-view="settings"]').click();`);
    await cdp.evaluate(`return new Promise((resolve) => {
      const iv = setInterval(() => {
        if (document.getElementById('counterCurrentSession').textContent === 'SESSION-0001') {
          clearInterval(iv); resolve(true);
        }
      }, 50);
    })`);

    // Test Printer Settings persistence in LocalStorage, accurate config status (not falsely Connected), and Test Print
    await cdp.evaluate(`
      document.getElementById('printerMethodSelect').value = 'ANDROID_APP';
      document.getElementById('printerMethodSelect').dispatchEvent(new Event('change'));
      document.getElementById('printerPaperWidthSelect').value = '80mm';
      document.getElementById('printerCopiesInput').value = '2';
      document.getElementById('devicePrinterForm').dispatchEvent(new Event('submit', { cancelable: true }));
    `);
    const printerSavedCheck = await cdp.evaluate(`
      const prefs = window.TBKPrinterService.getPreferences();
      const status = window.TBKPrinterService.getConfigurationStatus(prefs);
      return {
        prefs,
        badge: document.getElementById('printerConfigStatusBadge').textContent,
        verifiedConnected: status.verifiedConnected
      };
    `);
    assert.equal(printerSavedCheck.prefs.method, 'ANDROID_APP');
    assert.equal(printerSavedCheck.prefs.paperWidth, '80mm');
    assert.equal(printerSavedCheck.prefs.copies, 2);
    assert.equal(printerSavedCheck.verifiedConnected, false, 'External app must show configured status, not false connected');
    assert.ok(printerSavedCheck.badge.includes('Configured'));

    // Test Printer Error Handling when BLE is selected without BLE hardware/support
    await cdp.evaluate(`
      document.getElementById('printerMethodSelect').value = 'WEB_BLUETOOTH_BLE';
      document.getElementById('printerTestBtn').click();
    `);
    await cdp.evaluate(`return new Promise((resolve) => {
      const iv = setInterval(() => {
        const fb = document.getElementById('printerTestFeedback');
        if (fb && !fb.classList.contains('d-none')) { clearInterval(iv); resolve(true); }
      }, 50);
    })`);
    const bleErrText = await cdp.evaluate(`return document.getElementById('printerTestFeedback').textContent`);
    assert.ok(bleErrText.includes('Test print could not be completed') || bleErrText.includes('BLE'));

    // Restore System Print 58mm for clean viewport & print assertions
    await cdp.evaluate(`
      document.getElementById('printerMethodSelect').value = 'SYSTEM_PRINT';
      document.getElementById('printerPaperWidthSelect').value = '58mm';
      document.getElementById('printerCopiesInput').value = '1';
      document.getElementById('devicePrinterForm').dispatchEvent(new Event('submit', { cancelable: true }));
    `);

    // Test Reset Bill Number modal & confirmation in UI
    await cdp.evaluate(`document.getElementById('resetBillNumberBtn').click();`);
    await cdp.evaluate(`return new Promise((resolve) => {
      const iv = setInterval(() => {
        const m = document.getElementById('resetConfirmModal');
        if (m && m.classList.contains('show')) { clearInterval(iv); resolve(true); }
      }, 50);
    })`);
    await cdp.evaluate(`document.getElementById('confirmResetBillBtn').click();`);
    await cdp.evaluate(`return new Promise((resolve) => {
      const iv = setInterval(() => {
        if (document.getElementById('counterCurrentSession').textContent === 'SESSION-0002') {
          clearInterval(iv); resolve(true);
        }
      }, 50);
    })`);

    // Switch back to billing & verify offline state disables Save & Print
    await cdp.evaluate(`document.querySelector('[data-view="billing"]').click();`);
    await cdp.evaluate(`
      const itemEl = document.getElementById('itemNumberInput');
      itemEl.value = '21';
      itemEl.dispatchEvent(new Event('input'));
      document.getElementById('addItemBtn').click();
      document.getElementById('payCashBtn').click();
    `);
    assert.equal(await cdp.evaluate(`return document.getElementById('savePrintBtn').disabled`), false);

    await cdp.evaluate(`
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      window.dispatchEvent(new Event('offline'));
    `);
    assert.equal(await cdp.evaluate(`return document.getElementById('globalOfflineBanner').classList.contains('d-none')`), false);
    assert.equal(await cdp.evaluate(`return document.getElementById('savePrintBtn').disabled`), true);
    assert.equal(await cdp.evaluate(`return document.getElementById('mobileSavePrintBtn').disabled`), true);

    await cdp.evaluate(`
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
      window.dispatchEvent(new Event('online'));
    `);

    // 5. Responsive layout checks across all required viewports (no horizontal overflow!)
    const viewports = [
      { width: 320, height: 568, mobile: true },
      { width: 360, height: 640, mobile: true },
      { width: 390, height: 844, mobile: true },
      { width: 430, height: 932, mobile: true },
      { width: 768, height: 1024, mobile: true },
      { width: 1024, height: 768, mobile: false },
      { width: 1440, height: 900, mobile: false },
      { width: 1920, height: 1080, mobile: false }
    ];

    for (const vp of viewports) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.mobile
      });
      await new Promise((r) => setTimeout(r, 80));
      const metrics = await cdp.evaluate(`return {
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        mobileNavVisible: getComputedStyle(document.querySelector('.tbk-mobile-nav')).display !== 'none',
        mobileSaveVisible: getComputedStyle(document.getElementById('mobileStickySaveBar')).display !== 'none'
      }`);
      assert.ok(
        metrics.scrollWidth <= metrics.innerWidth,
        `Horizontal overflow at ${vp.width}px: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`
      );
      if (vp.width < 992) {
        assert.equal(metrics.mobileNavVisible, true, `Mobile nav should be visible at ${vp.width}px`);
        assert.equal(metrics.mobileSaveVisible, true, `Mobile sticky save should be visible at ${vp.width}px`);
      } else {
        assert.equal(metrics.mobileNavVisible, false, `Mobile nav should be hidden at ${vp.width}px`);
      }
    }

    // Verify mobile-first grid ordering and zero overflow across History, Sales & Admin Settings at 320px
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 320,
      height: 568,
      deviceScaleFactor: 1,
      mobile: true
    });
    await new Promise((r) => setTimeout(r, 80));
    const gridRects = await cdp.evaluate(`
      const itemRect = document.getElementById('itemNumberInput').getBoundingClientRect();
      const qtyRect = document.getElementById('itemQtyInput').getBoundingClientRect();
      const plusRect = document.getElementById('qtyPlusBtn').getBoundingClientRect();
      const entryRect = document.querySelector('.tbk-area-entry').getBoundingClientRect();
      const cartRect = document.querySelector('.tbk-area-cart').getBoundingClientRect();
      const menuRect = document.querySelector('.tbk-area-menu').getBoundingClientRect();
      return {
        entryTop: entryRect.top,
        cartTop: cartRect.top,
        menuTop: menuRect.top,
        entryRight: Math.round(entryRect.right),
        cartRight: Math.round(cartRect.right),
        menuRight: Math.round(menuRect.right),
        itemBottom: Math.round(itemRect.bottom),
        qtyBottom: Math.round(qtyRect.bottom),
        qtyHeight: Math.round(qtyRect.height),
        itemHeight: Math.round(itemRect.height),
        plusRight: Math.round(plusRect.right)
      };
    `);
    assert.ok(gridRects.entryTop < gridRects.cartTop, 'Entry should appear above Cart on mobile');
    assert.ok(gridRects.cartTop < gridRects.menuTop, 'Cart should appear above Menu Reference on mobile');
    assert.ok(Math.abs(gridRects.itemBottom - gridRects.qtyBottom) <= 2, 'Item # and Qty inputs must align on bottom edge');
    assert.equal(gridRects.itemHeight, gridRects.qtyHeight, 'Item # and Qty inputs must have equal height');
    assert.ok(gridRects.plusRight <= 320, 'Qty stepper must fit inside 320px viewport: ' + JSON.stringify(gridRects));
    assert.ok(gridRects.entryRight <= 320, 'Entry card must fit inside 320px: ' + JSON.stringify(gridRects));
    assert.ok(gridRects.cartRight <= 320, 'Cart card must fit inside 320px: ' + JSON.stringify(gridRects));
    assert.ok(gridRects.menuRight <= 320, 'Menu card must fit inside 320px: ' + JSON.stringify(gridRects));

    for (const v of ['history', 'sales', 'settings']) {
      await cdp.evaluate(`document.querySelector('[data-view="${v}"]').click();`);
      await new Promise((r) => setTimeout(r, 150));
      const ov = await cdp.evaluate(`return {
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth
      }`);
      assert.ok(ov.scrollWidth <= ov.innerWidth, `Horizontal overflow on ${v} at 320px: ${ov.scrollWidth} > ${ov.innerWidth}`);
    }
  });
});
