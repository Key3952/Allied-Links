import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { ensureTlsCert } from '../src/tls.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allied-deploy-'));
const httpPort = 4100 + Math.floor(Math.random() * 90);
const httpsPort = 4200 + Math.floor(Math.random() * 90);
let server, rootCookie;

function httpReq(port, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, headers }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function httpsReq(port, reqPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, path: reqPath, headers, rejectUnauthorized: false }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

before(async () => {
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(httpPort),
      HTTPS_PORT: String(httpsPort),
      TRUST_PROXY: '1',
      DOMAIN: 'algaming.party',
      BASE_URL: 'https://algaming.party',
      DATA_DIR: dataDir,
      ROOT_EMAIL: 'root@deploy.test',
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try {
      const r = await httpReq(httpPort, '/healthz');
      const rs = await httpsReq(httpsPort, '/healthz');
      if (r.status === 200 && rs.status === 200) break;
    } catch { /* starting */ }
    await new Promise(r => setTimeout(r, 100));
  }
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const sid = crypto.randomBytes(24).toString('base64url');
  const t = Date.now();
  db.prepare('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, 1, ?, ?, ?)')
    .run(crypto.createHash('sha256').update(sid).digest('hex'), 'csrf1', t, t + 864e5);
  db.close();
  rootCookie = `sid=${sid}`;
});

after(() => {
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('ensureTlsCert generates valid X.509v3 cert with SANs and preserves existing files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allied-tls-'));
  const certFile = path.join(dir, 'cert.pem');
  const keyFile = path.join(dir, 'key.pem');
  try {
    const first = ensureTlsCert({ certFile, keyFile, hosts: ['algaming.party', 'umbrel.local'] });
    assert.equal(first.generated, true);
    assert.ok(fs.existsSync(certFile) && fs.existsSync(keyFile));

    const second = ensureTlsCert({ certFile, keyFile, hosts: ['other.example'] });
    assert.equal(second.generated, false);
    assert.equal(second.cert, first.cert);
    assert.equal(second.key, first.key);

    const srv = https.createServer({ key: first.key, cert: first.cert }, (req, res) => res.end('ok'));
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const sock = tls.connect({ host: '127.0.0.1', port, servername: 'algaming.party', rejectUnauthorized: false });
    await new Promise((res, rej) => { sock.once('secureConnect', res); sock.once('error', rej); });
    const san = sock.getPeerCertificate().subjectaltname;
    assert.match(san, /DNS:algaming\.party/);
    assert.match(san, /DNS:\*\.algaming\.party/);
    assert.match(san, /DNS:umbrel\.local/);
    assert.match(san, /DNS:localhost/);
    assert.match(san, /IP Address:127\.0\.0\.1/);
    sock.destroy();
    await new Promise(r => srv.close(r));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('plain HTTP omits Secure cookie and HSTS so LAN access works', async () => {
  const res = await httpReq(httpPort, '/lang/en', { Host: `127.0.0.1:${httpPort}` });
  assert.equal(res.status, 302);
  const cookies = [].concat(res.headers['set-cookie'] || []);
  assert.ok(cookies.length >= 1);
  assert.ok(!cookies[0].includes('Secure'), `unexpected Secure flag on HTTP: ${cookies[0]}`);
  assert.equal(res.headers['strict-transport-security'], undefined);
});

test('proxied HTTPS via X-Forwarded-Proto or CF-Visitor sets Secure cookie and HSTS', async () => {
  for (const hdr of [
    { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'algaming.party' },
    { 'CF-Visitor': '{"scheme":"https"}', 'X-Forwarded-Host': 'algaming.party' },
  ]) {
    const res = await httpReq(httpPort, '/lang/en', { Host: `127.0.0.1:${httpPort}`, ...hdr });
    assert.equal(res.status, 302);
    const cookies = [].concat(res.headers['set-cookie'] || []);
    assert.ok(cookies[0].includes('Secure'), `expected Secure flag for ${JSON.stringify(hdr)}: ${cookies[0]}`);
    assert.ok(res.headers['strict-transport-security'], `expected HSTS for ${JSON.stringify(hdr)}`);
  }
});

test('direct HTTPS origin serves /healthz, Secure cookie, and WSS /ws hello', async () => {
  const hz = await httpsReq(httpsPort, '/healthz');
  assert.equal(hz.status, 200);
  assert.equal(hz.body, 'ok');
  assert.ok(hz.headers['strict-transport-security']);

  const lg = await httpsReq(httpsPort, '/lang/en');
  assert.equal(lg.status, 302);
  const cookies = [].concat(lg.headers['set-cookie'] || []);
  assert.ok(cookies[0].includes('Secure'), `expected Secure cookie on HTTPS: ${cookies[0]}`);

  const ws = new WebSocket(`wss://127.0.0.1:${httpsPort}/ws`, {
    rejectUnauthorized: false,
    headers: { Cookie: rootCookie, Origin: 'https://algaming.party' },
  });
  const msg = await new Promise((resolve, reject) => {
    ws.once('message', data => resolve(JSON.parse(data.toString())));
    ws.once('error', reject);
  });
  assert.equal(msg.t, 'hello');
  ws.close();
});

test('realClientIp prefers CF-Connecting-IP over spoofed X-Forwarded-For when TRUST_PROXY=1', async () => {
  const prev = process.env.TRUST_PROXY;
  process.env.TRUST_PROXY = '1';
  try {
    const { config } = await import('../src/config.js');
    const prevTrust = config.trustProxy;
    config.trustProxy = true;
    const { realClientIp } = await import('../src/util.js');
    try {
      const ip = realClientIp({
        headers: { 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': '203.0.113.99, 10.0.0.1' },
        socket: { remoteAddress: '127.0.0.1' },
      });
      assert.equal(ip, '198.51.100.7');
      const fallback = realClientIp({
        headers: { 'x-forwarded-for': '203.0.113.5, 10.0.0.1' },
        socket: { remoteAddress: '127.0.0.1' },
      });
      assert.equal(fallback, '203.0.113.5');
    } finally {
      config.trustProxy = prevTrust;
    }
  } finally {
    if (prev === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prev;
  }
});
