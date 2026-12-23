import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

function lenBytes(n) {
  if (n < 128) return Buffer.from([n]);
  const b = [];
  for (let x = n; x > 0; x >>= 8) b.unshift(x & 0xff);
  return Buffer.from([0x80 | b.length, ...b]);
}

const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), lenBytes(body.length), body]);
const seq = (...items) => tlv(0x30, Buffer.concat(items));
const set = (...items) => tlv(0x31, Buffer.concat(items));

function oid(s) {
  const p = s.split('.').map(Number);
  const out = [40 * p[0] + p[1]];
  for (let i = 2; i < p.length; i++) {
    let v = p[i];
    const bytes = [v & 0x7f];
    while ((v = Math.floor(v / 128)) > 0) bytes.unshift(0x80 | (v & 0x7f));
    out.push(...bytes);
  }
  return tlv(0x06, Buffer.from(out));
}

const intBuf = buf => tlv(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf);
const utf8 = s => tlv(0x0c, Buffer.from(s, 'utf8'));
const bitStr = buf => tlv(0x03, Buffer.concat([Buffer.from([0]), buf]));
const octStr = buf => tlv(0x04, buf);
const boolTrue = Buffer.from([0x01, 0x01, 0xff]);

function asn1Time(d) {
  const stamp = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z';
  if (d.getUTCFullYear() < 2050) {
    return tlv(0x17, Buffer.from(stamp.slice(2), 'ascii')); // UTCTime
  }
  return tlv(0x18, Buffer.from(stamp, 'ascii')); // GeneralizedTime
}

function normalizeHosts(hosts) {
  const dns = new Set();
  const ips = new Set();
  const add = raw => {
    const h = String(raw || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!h) return;
    if (net.isIP(h) === 4) {
      ips.add(h);
      return;
    }
    if (net.isIP(h) === 6) return;
    dns.add(h);
    // Add wildcard for multi-label domains (e.g. algaming.party -> *.algaming.party)
    if (!h.startsWith('*.') && h.includes('.') && !h.endsWith('.local')) {
      dns.add(`*.${h}`);
    }
  };
  for (const h of hosts || []) add(h);
  if (!dns.has('localhost')) dns.add('localhost');
  if (!ips.has('127.0.0.1')) ips.add('127.0.0.1');
  const primary = [...dns].find(h => !h.startsWith('*.')) || 'localhost';
  return { dns: [...dns], ips: [...ips], primary };
}

export function generateSelfSignedCert(hosts = ['localhost']) {
  const { dns, ips, primary } = normalizeHosts(hosts);
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const ecdsaWithSHA256 = seq(oid('1.2.840.10045.4.3.2'));
  const name = seq(set(seq(oid('2.5.4.3'), utf8(primary))));

  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  if (!serial[0]) serial[0] = 1;

  const now = new Date();
  const notBefore = new Date(now.getTime() - 86400e3);
  const notAfter = new Date(now.getTime() + 3650 * 86400e3);

  const sanItems = [
    ...dns.map(h => tlv(0x82, Buffer.from(h, 'ascii'))),
    ...ips.map(ip => tlv(0x87, Buffer.from(ip.split('.').map(Number)))),
  ];

  const extBasic = seq(oid('2.5.29.19'), boolTrue, octStr(seq())); // critical CA:FALSE
  const extSan = seq(oid('2.5.29.17'), octStr(seq(...sanItems)));
  const exts = tlv(0xa3, seq(extBasic, extSan));

  const tbs = seq(
    tlv(0xa0, intBuf(Buffer.from([2]))), // X.509 v3
    intBuf(serial),
    ecdsaWithSHA256,
    name,
    seq(asn1Time(notBefore), asn1Time(notAfter)),
    name,
    spki,
    exts,
  );

  const sig = crypto.sign('sha256', tbs, privateKey);
  const certDer = seq(tbs, ecdsaWithSHA256, bitStr(sig));
  const cert = `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
  return { key, cert };
}

export function ensureTlsCert({ certFile, keyFile, hosts = [] }) {
  if (fs.existsSync(certFile) && fs.existsSync(keyFile)) {
    return {
      cert: fs.readFileSync(certFile, 'utf8'),
      key: fs.readFileSync(keyFile, 'utf8'),
      generated: false,
    };
  }
  fs.mkdirSync(path.dirname(certFile), { recursive: true });
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  const { key, cert } = generateSelfSignedCert(hosts);
  fs.writeFileSync(keyFile, key, { mode: 0o600 });
  fs.writeFileSync(certFile, cert, { mode: 0o644 });
  return { key, cert, generated: true };
}
