import { get, run } from './db.js';
import { config } from './config.js';
import { UserError, now, randomId, sha256, sixDigits, timingSafeEq, parseCookies, cookie, fmtDate } from './util.js';
import { sendMail } from './mail.js';
import { t } from './i18n.js';
import { registerUser, getUser } from './trust.js';
import { checkPassword, hashPassword } from './password.js';
import { checkTotp } from './totp.js';
import { bus } from './events.js';
import { touchOnline } from './profile.js';
import { recordConsent } from './privacy.js';
import { recordAccess } from './retention.js';
import { phoneMode } from './phone.js';

const DAY = 864e5;
const SESSION_MS = config.sessionDays * DAY; // SESSION_DAYS in config.txt
const CODE_MS = 15 * 60e3;
const SECOND_STEP_MS = 10 * 60e3;

// Several cookies can be set in one response.
function addCookie(res, value) {
  const existing = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [...(Array.isArray(existing) ? existing : existing ? [existing] : []), value]);
}
const cookieOpts = ctx => ({ secure: ctx.secure ?? config.secureCookies });

function sessionFromSid(sid) {
  if (!sid) return null;
  const s = get('SELECT * FROM sessions WHERE id = ?', sha256(sid));
  if (!s || s.expires_at < now()) return null;
  const user = getUser(s.user_id);
  if (!user || user.status !== 'active') {
    run('DELETE FROM sessions WHERE id = ?', s.id);
    return null;
  }
  return { ...s, sid, user };
}

export const userFromCookieHeader = header => sessionFromSid(parseCookies(header).sid)?.user ?? null;
export const sessionFromCookieHeader = header => sessionFromSid(parseCookies(header).sid);
// Is this session (by its stored id) still logged in? Open chat sockets ask before every action.
export const sessionAlive = id => !!get('SELECT 1 FROM sessions WHERE id = ? AND expires_at > ?', id, now());

export function loadSession(ctx) {
  const s = sessionFromSid(ctx.cookies.sid);
  if (!s) return;
  ctx.session = s;
  ctx.user = s.user;
  touchOnline(s.user.id);
  // Sliding expiry: active users stay logged in.
  if (s.expires_at - now() < SESSION_MS - DAY) {
    run('UPDATE sessions SET expires_at = ? WHERE id = ?', now() + SESSION_MS, s.id);
    addCookie(ctx.res, cookie('sid', s.sid, SESSION_MS / 1000, cookieOpts(ctx)));
  }
}

function startSession(ctx, userId) {
  recordAccess(userId, ctx.ip, 'login');
  const sid = randomId(32);
  run('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    sha256(sid), userId, randomId(18), now(), now() + SESSION_MS);
  addCookie(ctx.res, cookie('sid', sid, SESSION_MS / 1000, cookieOpts(ctx)));
}

export function endSession(ctx) {
  if (ctx.session) {
    run('DELETE FROM sessions WHERE id = ?', ctx.session.id);
    bus.emit('sessions-ended', ctx.session.user_id);
  }
  addCookie(ctx.res, cookie('sid', '', 0, cookieOpts(ctx)));
}

// ---------------------------------------------------------------------------
// Second step. Root always needs it: a code printed in the server console, or a code from
// Google Authenticator if root turned that on. Anyone else needs it once they turn on Authenticator.
// ---------------------------------------------------------------------------
export const needsSecondStep = u => u.role === 'root' || !!u.totp_enabled;

// Called after the first step (email code or password) succeeded. Returns 'done' or 'second-step'.
function firstStepDone(ctx, user) {
  if (!needsSecondStep(user)) {
    if (user.status === 'banned') {
      startAppealPass(ctx, user.id);
      return 'appeal';
    }
    startSession(ctx, user.id);
    return 'done';
  }
  const id = randomId(24);
  let consoleHash = null;
  if (user.role === 'root') {
    const code = sixDigits();
    consoleHash = sha256(id + code);
    console.log(`[root login] Second-step code: ${code} (works 10 minutes)`);
  }
  run('DELETE FROM pending_logins WHERE user_id = ?', user.id);
  run('INSERT INTO pending_logins (id, user_id, console_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    sha256(id), user.id, consoleHash, now(), now() + SECOND_STEP_MS);
  addCookie(ctx.res, cookie('p2', id, SECOND_STEP_MS / 1000, cookieOpts(ctx)));
  return 'second-step';
}

// Banned members who proved who they are can read why and appeal, for an hour.
const APPEAL_MS = 3600e3;
function startAppealPass(ctx, userId) {
  const id = randomId(24);
  run('DELETE FROM appeal_passes WHERE user_id = ?', userId);
  run('INSERT INTO appeal_passes (id, user_id, csrf, expires_at) VALUES (?, ?, ?, ?)', sha256(id), userId, randomId(18), now() + APPEAL_MS);
  addCookie(ctx.res, cookie('ap', id, APPEAL_MS / 1000, cookieOpts(ctx)));
}

export function appealPass(ctx) {
  const id = ctx.cookies.ap;
  if (!id) return null;
  const p = get('SELECT * FROM appeal_passes WHERE id = ?', sha256(id));
  if (!p || p.expires_at < now()) return null;
  const user = getUser(p.user_id);
  return user?.status === 'banned' ? { user, csrf: p.csrf, id: p.id } : null;
}

export function endAppealPass(ctx) {
  const pass = appealPass(ctx);
  if (pass) run('DELETE FROM appeal_passes WHERE id = ?', pass.id);
  addCookie(ctx.res, cookie('ap', '', 0, cookieOpts(ctx)));
}

export function pendingUser(ctx) {
  const id = ctx.cookies.p2;
  if (!id) return null;
  const p = get('SELECT * FROM pending_logins WHERE id = ?', sha256(id));
  if (!p || p.expires_at < now()) return null;
  const user = getUser(p.user_id);
  return user ? { pending: p, user, id } : null;
}

export function verifySecondStep(ctx, code) {
  const found = pendingUser(ctx);
  if (!found) throw new UserError(t('This login has expired. Start again.'));
  const { pending, user, id } = found;
  if (pending.attempts >= 5) throw new UserError(t('Too many wrong tries. Start again.'));
  const clean = String(code).replace(/\D/g, '');
  let ok = false;
  if (user.totp_enabled) {
    const step = checkTotp(user.totp_secret, clean, user.totp_last);
    if (step) {
      run('UPDATE users SET totp_last = ? WHERE id = ?', step, user.id);
      ok = true;
    }
  }
  if (!ok && pending.console_hash && timingSafeEq(sha256(id + clean), pending.console_hash)) ok = true;
  if (!ok) {
    run('UPDATE pending_logins SET attempts = attempts + 1 WHERE id = ?', pending.id);
    throw new UserError(t('Wrong code.'), 400, { retry: true });
  }
  run('DELETE FROM pending_logins WHERE id = ?', pending.id);
  addCookie(ctx.res, cookie('p2', '', 0, cookieOpts(ctx)));
  // A banned member with Google Authenticator gets to the appeal page only after this step too.
  if (getUser(user.id).status !== 'active') {
    startAppealPass(ctx, user.id);
    return 'appeal';
  }
  startSession(ctx, user.id);
  return 'done';
}

// ---------------------------------------------------------------------------
// Name (or email) + password
// ---------------------------------------------------------------------------
const DUMMY_HASH = hashPassword(randomId(12)); // keeps unknown names as slow as real ones
const LOCK_MS = 15 * 60e3;
const ghostFails = new Map();
setInterval(() => {
  for (const [k, g] of ghostFails) if (g.until < now() - LOCK_MS) ghostFails.delete(k);
}, 600e3).unref();

export function loginWithPassword(ctx, login, password) {
  limitIp(ctx.ip);
  const key = String(login || '').trim();
  const user = get('SELECT * FROM users WHERE name = ? OR email = ?', key, key.toLowerCase());
  // Names that do not exist lock the same way, so the lock message does not tell who has an account.
  const ghost = user ? null : ghostFails.get(key.toLowerCase()) || { fails: 0, until: 0 };
  const lockedUntil = user ? user.locked_until : ghost.until;
  if (lockedUntil && lockedUntil > now()) {
    throw new UserError(t('Too many wrong passwords. Try again after {date}.', { date: fmtDate(lockedUntil) }), 429);
  }
  const good = checkPassword(password, user?.password_hash || DUMMY_HASH) && !!user?.password_hash;
  if (!good) {
    // Root and Authenticator users are not locked: a password alone does not let anyone in,
    // and a lock would let a stranger keep them out.
    if (user && !needsSecondStep(user)) {
      const fails = user.login_fails + 1;
      if (fails >= 5) run('UPDATE users SET login_fails = 0, locked_until = ? WHERE id = ?', now() + LOCK_MS, user.id);
      else run('UPDATE users SET login_fails = ? WHERE id = ?', fails, user.id);
    } else if (!user) {
      ghost.fails++;
      if (ghost.fails >= 5) Object.assign(ghost, { fails: 0, until: now() + LOCK_MS });
      ghostFails.set(key.toLowerCase(), ghost);
    }
    throw new UserError(t('Wrong name or password. No password yet? Log in with an email code and set one in your settings.'));
  }
  run('UPDATE users SET login_fails = 0, locked_until = NULL WHERE id = ?', user.id);
  return firstStepDone(ctx, user);
}

// ---------------------------------------------------------------------------
// Email codes. purpose: login | register | none (unknown email: nothing is sent,
// but the page looks the same so nobody can probe which emails have accounts).
// ---------------------------------------------------------------------------
const ipHits = new Map();
function limitIp(ip) {
  const t0 = now();
  const hits = (ipHits.get(ip) || []).filter(x => t0 - x < 3600e3);
  if (hits.length >= 15) throw new UserError(t('Too many attempts from your network. Try again in an hour.'), 429);
  hits.push(t0);
  ipHits.set(ip, hits);
}
// Registration: 15 tries an hour from one network, 10 with one invite code.
const codeHits = new Map();
export function limitRegister(ip, code) {
  limitIp(ip);
  const key = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!key) return;
  const t0 = now();
  const hits = (codeHits.get(key) || []).filter(x => t0 - x < 3600e3);
  if (hits.length >= 10) throw new UserError(t('Too many attempts with this invite code. Try again in an hour.'), 429);
  hits.push(t0);
  codeHits.set(key, hits);
}

setInterval(() => {
  const t0 = now();
  for (const [k, hits] of codeHits) if (!hits.some(x => t0 - x < 3600e3)) codeHits.delete(k);
  for (const [ip, hits] of ipHits) if (!hits.some(x => t0 - x < 3600e3)) ipHits.delete(ip);
}, 600e3).unref();

export async function sendLoginCode(ctx, email, purpose, payload = {}) {
  limitIp(ctx.ip);
  const recent = get('SELECT COUNT(*) AS n, MAX(created_at) AS last FROM login_codes WHERE email = ? AND created_at > ?', email, now() - 3600e3);
  if (recent.n >= 6) throw new UserError(t('Too many codes were requested for this email. Try again in an hour.'), 429);
  if (recent.last && now() - recent.last < 45e3) throw new UserError(t('A code was sent less than a minute ago. Check your inbox (and spam), or wait a minute.'), 429);

  const rid = randomId(16), code = sixDigits(), link = randomId(24);
  run(`INSERT INTO login_codes (id, email, code_hash, link_hash, purpose, payload, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, rid, email, sha256(rid + code), sha256(link), purpose, JSON.stringify(payload), now(), now() + CODE_MS);
  if (purpose === 'none') return rid;

  const site = config.siteName;
  const intro = purpose === 'register'
    ? t('Your code to finish registering on {site}: {code}', { site, code })
    : t('Your code to log in on {site}: {code}', { site, code });
  try {
    await sendMail(email, t('{site}: your code is {code}', { site, code }),
      `${intro}\n\n${t('Or open this link:')}\n${config.baseUrl}/auth/link?k=${link}\n\n` +
      t('The code works for 15 minutes. If you did not ask for it, just ignore this email.'));
  } catch (e) {
    console.error('Email sending failed:', e.message);
    run('DELETE FROM login_codes WHERE id = ?', rid);
    throw new UserError(t('Could not send the email right now. Try again in a few minutes.'), 503);
  }
  return rid;
}

function complete(ctx, row) {
  run('UPDATE login_codes SET used = 1 WHERE id = ?', row.id);
  let user;
  if (row.purpose === 'login') {
    user = get('SELECT * FROM users WHERE email = ?', row.email);
    if (!user) throw new UserError(t('No account with this email.'));
  } else if (row.purpose === 'register') {
    const { name, code, passwordHash, consentAt, phone } = JSON.parse(row.payload);
    if (!consentAt) throw new UserError(t('Tick the box to agree to the processing of your personal data.'));
    // The number may have been taken since the form was sent; when the site requires one, that stops the registration.
    const freePhone = phone && !get('SELECT 1 FROM users WHERE phone = ?', phone) ? phone : '';
    if (phoneMode() === 'required' && !freePhone) {
      throw new UserError(phone ? t('This phone number already belongs to another account.') : t('A phone number is required on this site.'));
    }
    user = registerUser(row.email, name, code);
    if (passwordHash) run('UPDATE users SET password_hash = ? WHERE id = ?', passwordHash, user.id);
    recordConsent(user.id, consentAt);
    if (freePhone) run('UPDATE users SET phone = ? WHERE id = ?', freePhone, user.id);
  } else {
    throw new UserError(t('Wrong code.'), 400, { retry: true });
  }
  return firstStepDone(ctx, user);
}

function usable(row) {
  if (!row || row.used || row.expires_at < now()) throw new UserError(t('This code has expired or was already used. Request a new one.'));
  if (row.attempts >= 5) throw new UserError(t('Too many wrong tries. Request a new code.'));
}

// Both return 'done', 'second-step' or 'appeal' (a banned member).
export function verifyCode(ctx, rid, code) {
  const row = get('SELECT * FROM login_codes WHERE id = ?', String(rid));
  usable(row);
  if (!timingSafeEq(sha256(row.id + String(code).replace(/\D/g, '')), row.code_hash)) {
    run('UPDATE login_codes SET attempts = attempts + 1 WHERE id = ?', row.id);
    throw new UserError(t('Wrong code.'), 400, { retry: true });
  }
  return complete(ctx, row);
}

export function verifyLink(ctx, key) {
  const row = get('SELECT * FROM login_codes WHERE link_hash = ?', sha256(String(key)));
  usable(row);
  return complete(ctx, row);
}

export function cleanupAuth() {
  run('DELETE FROM sessions WHERE expires_at < ?', now());
  run('DELETE FROM login_codes WHERE created_at < ?', now() - DAY);
  run('DELETE FROM pending_logins WHERE expires_at < ?', now());
  run('DELETE FROM appeal_passes WHERE expires_at < ?', now());
}
