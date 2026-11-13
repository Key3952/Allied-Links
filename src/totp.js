// Time-based one-time codes (RFC 6238), the same codes Google Authenticator shows.
import crypto from 'node:crypto';
import qrcode from 'qrcode-generator';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newSecret() {
  const bytes = crypto.randomBytes(20);
  let bits = '', out = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}

function decode(secret) {
  let bits = '';
  for (const ch of secret.toUpperCase().replace(/[^A-Z2-7]/g, '')) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function codeAt(key, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}

// Returns the time step that matched (so it cannot be used twice), or null.
export function checkTotp(secret, code, lastStep = 0) {
  const clean = String(code).replace(/\D/g, '');
  if (clean.length !== 6 || !secret) return null;
  const key = decode(secret);
  const step = Math.floor(Date.now() / 30000);
  for (const s of [step, step - 1, step + 1]) {
    if (s <= lastStep) continue;
    if (crypto.timingSafeEqual(Buffer.from(codeAt(key, s)), Buffer.from(clean))) return s;
  }
  return null;
}

export const otpauthUrl = (secret, account, issuer) =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

// QR code as a data: URL image (allowed by the site's content policy).
export function qrDataUrl(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createDataURL(5, 4);
}

// For tests: the code a phone would show right now.
export const currentCode = secret => codeAt(decode(secret), Math.floor(Date.now() / 30000));
