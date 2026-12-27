'use strict';
// Altare Singapore node: VLESS+WS (Xray) behind a Node front door.
// - Public port serves a Clash subscription at /sub-<secret> and proxies
//   WebSocket upgrades to Xray on localhost.
// - /r-<secret>/... reverse-proxies to https://jarvisai.to/... (streaming,
//   SSE-safe) for clients whose exit IP is blocked by that site's CDN.
// - cloudflared quick tunnel gives a second, TLS entry on 443 in case the
//   direct plaintext port is blocked by the client network.
// - UUID/secret persist in state.json so restarts keep the same subscription.
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const DIR = __dirname;
const PORT = parseInt(process.env.SERVER_PORT || process.env.PORT || '8080', 10);
const XRAY_PORT = 10000;
const WS_PATH = '/cdn-assets';
const PUBLIC_HOST = process.env.PUBLIC_HOST || '';
const PUBLIC_PORT = process.env.PUBLIC_PORT || String(PORT);

let state;
try { state = JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8')); } catch (_) { state = {}; }
if (!state.uuid) state.uuid = crypto.randomUUID();
if (!state.secret) state.secret = crypto.randomBytes(16).toString('hex');
fs.writeFileSync(path.join(DIR, 'state.json'), JSON.stringify(state));

let tunnelHost = '';
let tunnelChild = null;
let tunnelFailures = 0;

function log(...a) { console.log(new Date().toISOString(), ...a); }

async function download(url, dest) {
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error('download ' + url + ' -> ' + r.status);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
}

async function ensureBinaries() {
  const xray = path.join(DIR, 'xray');
  if (!fs.existsSync(xray)) {
    log('downloading xray');
    const zip = path.join(DIR, 'xray.zip');
    await download('https://github.com/XTLS/Xray-core/releases/download/v26.11.9/Xray-linux-64.zip', zip);
    try { execFileSync('unzip', ['-o', zip, 'xray', '-d', DIR], { stdio: 'inherit' }); }
    catch (_) {
      execFileSync('python3', ['-c',
        'import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extract("xray", sys.argv[2])', zip, DIR],
        { stdio: 'inherit' });
    }
    fs.chmodSync(xray, 0o755);
    fs.unlinkSync(zip);
  }
  const cf = path.join(DIR, 'cloudflared');
  if (!fs.existsSync(cf)) {
    log('downloading cloudflared');
    await download('https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64', cf);
    fs.chmodSync(cf, 0o755);
  }
}

function writeXrayConfig() {
  const cfg = {
    log: { loglevel: 'warning' },
    inbounds: [{
      listen: '127.0.0.1', port: XRAY_PORT, protocol: 'vless',
      settings: { clients: [{ id: state.uuid }], decryption: 'none' },
      streamSettings: { network: 'ws', wsSettings: { path: WS_PATH } },
    }],
    outbounds: [{ protocol: 'freedom', tag: 'direct' }],
  };
  fs.writeFileSync(path.join(DIR, 'xray.json'), JSON.stringify(cfg));
}

function supervise(name, cmd, args, onLine) {
  const child = spawn(cmd, args, { cwd: DIR });
  const handle = (buf) => {
    const text = buf.toString();
    process.stdout.write('[' + name + '] ' + text);
    if (onLine) onLine(text);
  };
  child.stdout.on('data', handle);
  child.stderr.on('data', handle);
  child.on('exit', (code) => {
    log(name, 'exited', code, '- restarting in 3s');
    if (name === 'cloudflared') tunnelHost = '';
    setTimeout(() => { const c = supervise(name, cmd, args, onLine); if (name === 'cloudflared') tunnelChild = c; }, 3000);
  });
  return child;
}

function subscriptionYaml() {
  const nodes = [];
  if (PUBLIC_HOST) {
    nodes.push([
      '  - name: SG-Altare-direct',
      '    type: vless',
      '    server: ' + PUBLIC_HOST,
      '    port: ' + PUBLIC_PORT,
      '    uuid: ' + state.uuid,
      '    network: ws',
      '    tls: false',
      '    udp: true',
      '    ws-opts:',
      '      path: ' + WS_PATH,
      '      headers:',
      '        Host: ' + PUBLIC_HOST,
    ].join('\n'));
  }
  if (tunnelHost) {
    nodes.push([
      '  - name: SG-Altare-tunnel',
      '    type: vless',
      '    server: ' + tunnelHost,
      '    port: 443',
      '    uuid: ' + state.uuid,
      '    network: ws',
      '    tls: true',
      '    servername: ' + tunnelHost,
      '    udp: true',
      '    ws-opts:',
      '      path: ' + WS_PATH,
      '      headers:',
      '        Host: ' + tunnelHost,
    ].join('\n'));
  }
  const names = nodes.map((n) => n.match(/name: (.+)/)[1]);
  return [
    'mixed-port: 7890',
    'allow-lan: false',
    'mode: rule',
    'log-level: info',
    'ipv6: false',
    'dns:',
    '  enable: true',
    '  enhanced-mode: fake-ip',
    '  fake-ip-range: 198.18.0.1/16',
    '  nameserver:',
    '    - https://dns.google/dns-query',
    '    - https://cloudflare-dns.com/dns-query',
    'proxies:',
    nodes.join('\n'),
    'proxy-groups:',
    '  - name: SG',
    '    type: select',
    '    proxies:',
    names.map((n) => '      - ' + n).join('\n'),
    'rules:',
    '  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
    '  - IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
    '  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
    '  - IP-CIDR,172.16.0.0/12,DIRECT,no-resolve',
    '  - MATCH,SG',
    '',
  ].join('\n');
}

function relayJarvis(req, res, upstreamPath) {
  const headers = Object.assign({}, req.headers);
  delete headers.host;
  delete headers.connection;
  delete headers['transfer-encoding'];
  headers.host = 'jarvisai.to';
  const upstream = https.request({
    hostname: 'jarvisai.to',
    port: 443,
    path: upstreamPath,
    method: req.method,
    headers,
  }, (upRes) => {
    const outHeaders = Object.assign({}, upRes.headers);
    delete outHeaders.connection;
    delete outHeaders['transfer-encoding'];
    res.writeHead(upRes.statusCode, outHeaders);
    upRes.pipe(res);
    upRes.on('error', () => res.destroy());
  });
  upstream.setTimeout(0);
  upstream.on('error', (e) => {
    log('relay error', req.method, upstreamPath, e.message);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('relay upstream error');
    } else {
      res.destroy();
    }
  });
  req.on('aborted', () => upstream.destroy());
  req.on('error', () => upstream.destroy());
  req.pipe(upstream);
}

function saveState() {
  fs.writeFileSync(path.join(DIR, 'state.json'), JSON.stringify(state));
}

// GemLatch fixed-address redirector: Gemini holds a stable URL on this
// container's HTTPS domain; we 307 to the PC's current quick-tunnel host.
// Targets are updated by the PC watchdog via POST /gl-set-<secret>.
function handleGl(req, res) {
  const setPath = '/gl-set-' + state.secret;
  if (req.url === setPath && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 4096) req.destroy(); });
    req.on('end', () => {
      try {
        const { name, target } = JSON.parse(body);
        if (!/^[a-z0-9-]{1,32}$/.test(name || '')) throw new Error('bad name');
        const u = new URL(target);
        if (u.protocol !== 'https:' || !u.hostname.endsWith('.trycloudflare.com')) {
          throw new Error('bad target');
        }
        state.glTargets = state.glTargets || {};
        state.glTargets[name] = 'https://' + u.hostname;
        saveState();
        log('gl target', name, '->', u.hostname);
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('ok');
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('bad request: ' + e.message);
      }
    });
    return true;
  }
  const m = req.url.match(/^\/gl-([a-z0-9-]{1,32})-([0-9a-f]{32})(\/.*)?$/);
  if (m && m[2] === state.secret) {
    const target = (state.glTargets || {})[m[1]];
    if (!target) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('no target registered');
      return true;
    }
    // Reverse-proxy (Gemini's MCP client does not follow redirects).
    const t = new URL(target);
    const headers = Object.assign({}, req.headers, { host: t.hostname });
    delete headers['content-length'];
    const upstream = https.request({
      hostname: t.hostname,
      port: 443,
      path: m[3] || '/',
      method: req.method,
      headers,
    }, (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    });
    upstream.on('error', (e) => {
      log('gl proxy error', m[1], e.message);
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('upstream error');
    });
    req.pipe(upstream);
    return true;
  }
  return false;
}

function startFrontDoor() {
  const relayPrefix = '/r-' + state.secret + '/';
  const server = http.createServer((req, res) => {
    if (handleGl(req, res)) {
      return;
    } else if (req.url === relayPrefix + 'tunnel-host') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(tunnelHost || '');
    } else if (req.url.startsWith(relayPrefix)) {
      relayJarvis(req, res, '/' + req.url.slice(relayPrefix.length));
    } else if (req.url === '/sub-' + state.secret) {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8' });
      res.end(subscriptionYaml());
    } else if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok tunnel=' + (tunnelHost || 'pending'));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><title>field notes</title><p>field notes</p>');
    }
  });
  server.on('upgrade', (req, socket, head) => {
    const upstream = net.connect(XRAY_PORT, '127.0.0.1', () => {
      const lines = [req.method + ' ' + req.url + ' HTTP/' + req.httpVersion];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        lines.push(req.rawHeaders[i] + ': ' + req.rawHeaders[i + 1]);
      }
      upstream.write(lines.join('\r\n') + '\r\n\r\n');
      if (head && head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  server.listen(PORT, '0.0.0.0', () => {
    log('front door listening on', PORT);
    if (PUBLIC_HOST) log('SUB_URL http://' + PUBLIC_HOST + ':' + PUBLIC_PORT + '/sub-' + state.secret);
  });
}

(async () => {
  await ensureBinaries();
  writeXrayConfig();
  supervise('xray', path.join(DIR, 'xray'), ['run', '-c', path.join(DIR, 'xray.json')]);
  startFrontDoor();
  if (process.env.DISABLE_TUNNEL === '1') return;
  tunnelChild = supervise('cloudflared', path.join(DIR, 'cloudflared'),
    ['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:' + PORT],
    (text) => {
      const m = text.match(/https:\/\/([a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com)/);
      if (m && m[1] !== tunnelHost) {
        tunnelHost = m[1];
        log('TUNNEL_HOST', tunnelHost);
        log('SUB_URL_TUNNEL https://' + tunnelHost + '/sub-' + state.secret);
      }
    });
  // Watchdog: quick tunnels can hang (QUIC timeout) without the process
  // exiting. Probe our own health endpoint through the tunnel; after 3
  // consecutive failures kill cloudflared so supervise() restarts it with
  // a fresh hostname, which clients resolve via /r-<secret>/tunnel-host.
  setInterval(async () => {
    if (!tunnelHost) return;
    try {
      const r = await fetch('https://' + tunnelHost + '/healthz',
        { signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error('status ' + r.status);
      tunnelFailures = 0;
    } catch (e) {
      tunnelFailures++;
      log('tunnel watchdog failure', tunnelFailures, e.message);
      if (tunnelFailures >= 3 && tunnelChild) {
        log('tunnel watchdog: restarting cloudflared');
        tunnelFailures = 0;
        tunnelHost = '';
        tunnelChild.kill('SIGTERM');
      }
    }
  }, 60000);
})().catch((e) => { console.error(e); process.exit(1); });
