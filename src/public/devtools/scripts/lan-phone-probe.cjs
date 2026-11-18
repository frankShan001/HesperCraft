'use strict';
// Bounded, credential-free LAN diagnostic. Never serves workspace files.
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const [host, expectedPhone, output] = process.argv.slice(2);
const root = path.resolve(__dirname, '../../../..');
const local = path.join(root, 'local') + path.sep;
const destination = path.resolve(output || '');
if (net.isIP(host) !== 4 || net.isIP(expectedPhone) !== 4 || !destination.startsWith(local) || fs.existsSync(destination)) {
  throw new Error('Explicit IPv4 addresses and a new local/ evidence file are required');
}
const nonce = crypto.randomBytes(20).toString('hex');
const route = '/probe/' + nonce;
const report = { host, expectedPhone, startedAt: new Date().toISOString(), getReceived: false, postReceived: false };
function save() { fs.writeFileSync(destination, JSON.stringify(report, null, 2), { mode: 0o600 }); }
const server = http.createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.socket.remoteAddress !== expectedPhone || req.url !== route) {
    res.writeHead(404); res.end(); return;
  }
  if (req.method === 'GET') {
    report.getReceived = true; save();
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><meta name="viewport" content="width=device-width"><title>LAN probe</title>' +
      '<h1>Connecting to your computer...</h1><script>fetch(location.pathname,{method:"POST",body:' + JSON.stringify(nonce) +
      '}).then(r=>{if(!r.ok)throw Error();document.querySelector("h1").textContent="LAN direct connection verified"})</script>');
  } else if (req.method === 'POST') {
    let body = '';
    req.on('data', data => { body += data; if (body.length > 100) req.destroy(); });
    req.on('end', () => {
      if (body !== nonce) { res.writeHead(400); res.end(); return; }
      report.postReceived = true; report.verifiedAt = new Date().toISOString(); save();
      res.end('OK');
    });
  } else { res.writeHead(405); res.end(); }
});
server.requestTimeout = 5000;
server.headersTimeout = 5000;
server.listen(0, host, () => {
  report.port = server.address().port; report.url = `http://${host}:${report.port}${route}`; save();
  console.log(JSON.stringify({ listening: true, port: report.port }));
});
function stop() {
  if (report.stoppedAt) return;
  report.stoppedAt = new Date().toISOString(); save();
  server.close(); server.closeAllConnections();
  console.log(JSON.stringify({ getReceived: report.getReceived, postReceived: report.postReceived, stopped: true }));
}
setTimeout(stop, 120000);
process.on('SIGINT', () => { stop(); process.exit(0); });
process.on('SIGTERM', () => { stop(); process.exit(0); });
