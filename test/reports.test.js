// Tests for reports (complaints about posts and chat messages). Run: npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'allied-reports-'));
process.env.ROOT_EMAIL = 'root@reports.test';

let R, T, db;
before(async () => {
  db = await import('../src/db.js');
  T = await import('../src/trust.js');
  R = await import('../src/reports.js');
  T.ensureRoot();
});

test('members report posts and messages once each; admins close them', () => {
  const root = db.get("SELECT * FROM users WHERE role = 'root'");
  const a = T.registerUser('a@r.test', 'reporter', T.createInvite(root));
  const b = T.registerUser('b@r.test', 'author', T.createInvite(root));
  const wall = db.insert("INSERT INTO walls (slug, title, created_at) VALUES ('r', 'R', 0)");
  const post = db.insert("INSERT INTO posts (wall_id, author_id, body, status, created_at, bumped_at) VALUES (?, ?, 'x', 'approved', 0, 0)", wall, b.id);
  const group = db.insert("INSERT INTO chat_groups (name, created_at) VALUES ('g', 0)");
  const msg = db.insert('INSERT INTO messages (group_id, author_id, body, created_at) VALUES (?, ?, ?, 0)', group, b.id, 'spam');

  assert.throws(() => R.createReport(b, 'post', post, 1, ''), /yourself/);
  assert.throws(() => R.createReport(a, 'post', post, 0, ''), /Pick a rule/);
  R.createReport(a, 'post', post, 5, 'ads');
  assert.throws(() => R.createReport(a, 'post', post, 5, 'again'), /already reported/);
  R.createReport(a, 'message', msg, 0, 'spam in chat');
  R.createReport(root, 'message', msg, 0, 'yes, spam');
  assert.equal(R.openReportCount(), 2, 'counted per reported item');
  const items = R.openReports();
  assert.equal(items.find(i => i.kind === 'message').reports.length, 2);

  assert.equal(R.closeReports(root, 'message', msg, true), 2);
  assert.equal(R.openReportCount(), 1);
  R.closeReports(root, 'post', post, false);
  assert.equal(R.openReportCount(), 0);
});
