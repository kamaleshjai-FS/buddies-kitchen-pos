/**
 * Local development & demonstration preview server for The Buddies Kitchen POS.
 * Uses the in-memory GAS/Sheets sandbox (tests/gas-mock.js) — NOT for production use.
 */
const http = require('node:http');
const { createGasSandbox } = require('./gas-mock');

const PORT = Number(process.env.PORT || 3456);
const env = createGasSandbox({ spreadsheetId: 'LOCAL-DEMO-PREVIEW' });
env.ctx.initializeSpreadsheet({ demoMode: true });

const html = env.ctx.doGet().getContent();
const gasBridgeScript = `
<script>
(function() {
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

const previewBanner = `
<div style="background:#B54708;color:#fff;font-size:12px;font-weight:600;text-align:center;padding:6px 10px;">
  LOCAL DEMO PREVIEW (127.0.0.1) — In-memory only; does NOT read or write your Google Sheet. Use your Google Apps Script /exec URL for live Google Sheets.
</div>
`;
const patchedHtml = html
  .replace('</head>', gasBridgeScript + '</head>')
  .replace('<body>', '<body>' + previewBanner);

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

server.listen(PORT, '127.0.0.1', () => {
  console.log(`The Buddies Kitchen POS (Demo Preview) running at http://127.0.0.1:${PORT}`);
});
