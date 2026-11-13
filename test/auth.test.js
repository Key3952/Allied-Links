// Tests for password login and the second login step. Run: npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'allied-auth-'));
process.env.ROOT_EMAIL = 'root@test.test';

let A, T, db, P, TOTP;
before(async () => {
  db = await import('../src/db.js');
  T = await import('../src/trust.js');
  A = await import('../src/auth.js');
  P = await import('../src/password.js');
  TOTP = await import('../src/totp.js');
  T.ensureRoot();
});

let ip = 0;
function fakeCtx() {
  const headers = {};
  return {
    ip: `10.0.0.${++ip}`,
    cookies: {},
    res: { getHeader: k => headers[k], setHeader: (k, v) => { headers[k] = v; } },
    cookiesSet() { return [].concat(headers['Set-Cookie'] || []); },
  };
}
// Copy cookies the server set into the next request, like a browser.
function carry(ctx) {
  const next = fakeCtx();
  for (const c of ctx.cookiesSet()) {
    const [pair] = c.split(';');
    const [k, v] = pair.split('=');
    next.cookies[k] = decodeURIComponent(v);
  }
  return next;
}
const root = () => db.get("SELECT * FROM users WHERE role = 'root'");

test('member logs in with name or email and password', () => {
  const u = T.registerUser('pw@test.test', 'pwuser', T.createInvite(root()));
  db.run('UPDATE users SET password_hash = ? WHERE id = ?', P.hashPassword('correct horse'), u.id);
  const ctx = fakeCtx();
  assert.equal(A.loginWithPassword(ctx, 'PWUSER', 'correct horse'), 'done');
  assert.ok(ctx.cookiesSet().some(c => c.startsWith('sid=')));
  assert.equal(A.loginWithPassword(fakeCtx(), 'pw@test.test', 'correct horse'), 'done');
  assert.throws(() => A.loginWithPassword(fakeCtx(), 'pwuser', 'wrong'), /Wrong name or password/);
});

test('five wrong passwords lock the account for a while', () => {
  const u = T.registerUser('lock@test.test', 'lockme', T.createInvite(root()));
  db.run('UPDATE users SET password_hash = ? WHERE id = ?', P.hashPassword('right one'), u.id);
  for (let i = 0; i < 5; i++) assert.throws(() => A.loginWithPassword(fakeCtx(), 'lockme', 'bad'));
  assert.throws(() => A.loginWithPassword(fakeCtx(), 'lockme', 'right one'), /Too many wrong passwords/);
});

test('root needs the second step: a code printed in the console', () => {
  db.run('UPDATE users SET password_hash = ? WHERE id = ?', P.hashPassword('root pass 1'), root().id);
  const printed = [];
  const original = console.log;
  console.log = (...a) => printed.push(a.join(' '));
  const ctx = fakeCtx();
  const result = A.loginWithPassword(ctx, 'root', 'root pass 1');
  console.log = original;
  assert.equal(result, 'second-step');
  assert.ok(!ctx.cookiesSet().some(c => c.startsWith('sid=')), 'no session before the second step');
  const code = /code: (\d{6})/.exec(printed.join('\n'))[1];
  const step = carry(ctx);
  assert.throws(() => A.verifySecondStep(step, '000000'), /Wrong code/);
  A.verifySecondStep(step, code);
  assert.ok(step.cookiesSet().some(c => c.startsWith('sid=')));
});

test('Google Authenticator codes work once', () => {
  const u = T.registerUser('totp@test.test', 'totpuser', T.createInvite(root()));
  const secret = TOTP.newSecret();
  db.run('UPDATE users SET password_hash = ?, totp_secret = ?, totp_enabled = 1 WHERE id = ?', P.hashPassword('pass word'), secret, u.id);
  const ctx = fakeCtx();
  assert.equal(A.loginWithPassword(ctx, 'totpuser', 'pass word'), 'second-step');
  const code = TOTP.currentCode(secret);
  A.verifySecondStep(carry(ctx), code);
  const again = fakeCtx();
  A.loginWithPassword(again, 'totpuser', 'pass word');
  assert.throws(() => A.verifySecondStep(carry(again), code), /Wrong code/, 'the same code cannot be used twice');
});
