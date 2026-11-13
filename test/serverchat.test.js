// Tests for the chat with the server. Run: npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'allied-server-'));
process.env.ROOT_EMAIL = 'root@server.test';

let T, SC, db;
before(async () => {
  db = await import('../src/db.js');
  T = await import('../src/trust.js');
  SC = await import('../src/serverchat.js');
  (await import('../src/settings.js')).setSite({ probationDays: 0 });
  T.ensureRoot();
});

const root = () => db.get("SELECT * FROM users WHERE role = 'root'");
const user = name => T.getUserByName(name);
let n = 0;
const join = name => T.registerUser(`${name}-${++n}@server.test`, name, T.createInvite(root()));

test('strikes land in the member\'s server chat; only picked admins answer', () => {
  join('helper');
  T.setRole(root(), user('helper').id, 'admin');
  join('member1');
  T.giveStrike(user('helper'), user('member1').id, 'too loud');
  const rows = SC.threadOf(user('member1').id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].author_id, null, 'a system message');
  assert.equal(SC.memberUnread(user('member1').id), 1);

  SC.memberWrites(user('member1'), 'Sorry, it will not happen again.');
  assert.equal(SC.waitingThreads(), 1);
  assert.throws(() => SC.staffAnswers(user('helper'), user('member1').id, 'ok'), /has not asked you/);
  db.run('UPDATE users SET answers_server = 1 WHERE id = ?', user('helper').id);
  SC.staffAnswers(user('helper'), user('member1').id, 'Thanks, noted.');
  assert.equal(SC.waitingThreads(), 0);
  assert.equal(SC.threadOf(user('member1').id).length, 3);
  SC.markSeen(user('member1').id, 'member');
  assert.equal(SC.memberUnread(user('member1').id), 0);
  SC.staffAnswers(root(), user('member1').id, 'Root sees it too.');
  assert.equal(SC.memberUnread(user('member1').id), 1);
});

test('empty and oversized messages are refused', () => {
  join('member2');
  assert.throws(() => SC.memberWrites(user('member2'), '   '), /Write something/);
  assert.throws(() => SC.memberWrites(user('member2'), 'x'.repeat(2001)), /too long/);
  assert.throws(() => SC.memberWrites(user('member2'), { toString: 1 }), /Write something/);
});
