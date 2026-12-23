import crypto from 'node:crypto';
import { config } from './config.js';
import { t } from './i18n.js';

// An error whose message is safe to show to the user.
export class UserError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}

export const now = () => Date.now();

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ESC[c]);

export const randomId = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
export const sixDigits = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

export function timingSafeEq(a, b) {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}

// Invite codes look like K7QM-2XPA-9DTE (no 0/O/1/I to avoid typos).
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function inviteCode() {
  const bytes = crypto.randomBytes(12);
  let s = '';
  for (let i = 0; i < 12; i++) {
    s += ALPHABET[bytes[i] % 32];
    if (i % 4 === 3 && i < 11) s += '-';
  }
  return s;
}
export function normalizeInviteCode(code) {
  const c = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (c.match(/.{1,4}/g) || []).join('-');
}

const pad = n => String(n).padStart(2, '0');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Plain text date for messages: 2026-10-23 14:02 UTC
export function fmtDate(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

// <time> tag in imageboard format; site.js rewrites it into the reader's local time.
export function timeTag(ms) {
  const d = new Date(ms);
  const text = `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/${String(d.getUTCFullYear()).slice(2)}(${DAYS[d.getUTCDay()]})${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  return `<time datetime="${d.toISOString()}">${text} UTC</time>`;
}

export function fmtDuration(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} days`;
}

export const fmtSize = n => (n < 1024 * 1024 ? t('{n} KB', { n: Math.max(1, Math.round(n / 1024)) }) : t('{n} MB', { n: (n / 1048576).toFixed(1) }));

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore broken cookie */ }
  }
  return out;
}

export function isSecureReq(req) {
  if (!req) return config.secureCookies;
  if (req.socket?.encrypted) return true;
  if (config.trustProxy) {
    const proto = req.headers?.['x-forwarded-proto'];
    if (proto) return String(proto).split(',')[0].trim().toLowerCase() === 'https';
    const cfv = req.headers?.['cf-visitor'];
    if (cfv) return /"scheme"\s*:\s*"https"/i.test(String(cfv));
  }
  return false;
}

export function realClientIp(req) {
  if (config.trustProxy) {
    const cfIp = req?.headers?.['cf-connecting-ip'];
    if (cfIp) return String(cfIp).split(',')[0].trim();
    const xff = req?.headers?.['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim();
  }
  return req?.socket?.remoteAddress || '?';
}

export function cookie(name, value, maxAgeSec, { httpOnly = true, secure = config.secureCookies } = {}) {
  const sameSite = secure && process.env.APP_URL ? 'None; Secure; Partitioned' : (secure ? 'Lax; Secure' : 'Lax');
  let c = `${name}=${encodeURIComponent(value)}; Path=/; SameSite=${sameSite}; Max-Age=${maxAgeSec}`;
  if (httpOnly) c += '; HttpOnly';
  return c;
}

// One-line text input: trim, collapse whitespace, cut to length.
// Control characters never belong in typed text (and \u0001 marks stored system phrases).
export const noControl = s => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
export const line = (s, max) => noControl(s).replace(/\s+/g, ' ').trim().slice(0, max);
