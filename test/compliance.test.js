// Tests for the legal requirements: Russian mail presets, account deletion, records and their rotation. Run: npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'allied-compliance-'));
process.env.ROOT_EMAIL = 'root@compliance.test';
process.env.SMTP_PRESET = 'mailru';
delete process.env.SMTP_HOST;

let T, D, R, S, db, C;
before(async () => {
  C = await import('../src/config.js');
  db = await import('../src/db.js');
  T = await import('../src/trust.js');
  D = await import('../src/deletion.js');
  R = await import('../src/retention.js');
  S = await import('../src/settings.js');
  S.setSite({ probationDays: 0 });
  T.ensureRoot();
});

const root = () => db.get("SELECT * FROM users WHERE role = 'root'");
const user = name => T.getUserByName(name);
let n = 0;
const join = (sponsor, name) => T.registerUser(`${name}-${++n}@compliance.test`, name, T.createInvite(sponsor === 'root' ? root() : user(sponsor)));

test('mail goes through a Russian service by preset; other hosts are warned about', () => {
  assert.equal(C.config.smtp.host, 'smtp.mail.ru');
  assert.equal(C.config.smtp.port, 465);
  for (const h of ['smtp.yandex.ru', 'smtp.resend-mail.ru', 'mail.example.su', '10.0.0.5', 'localhost']) assert.ok(C.russianSmtp(h), h);
  for (const h of ['smtp.gmail.com', 'smtp.mail.me.com', 'smtp.fastmail.com', 'mail.gmx.net', 'smtp.ru.example.com', '8.8.8.8']) assert.ok(!C.russianSmtp(h), h);
});

test('a member deletes their account: personal data goes at once, content stays hidden, invitees stay', () => {
  join('root', 'leaver');
  join('leaver', 'leaver_kid');
  const id = user('leaver').id;
  db.run("INSERT INTO posts (wall_id, author_id, body, status, created_at, bumped_at) VALUES (1, ?, 'my words', 'approved', ?, ?)", id, Date.now(), Date.now());
  db.run("INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES ('s-leaver', ?, 'x', 0, 9e15)", id);
  assert.throws(() => D.deleteAccount(user('leaver'), 'wrong name'), /Type your name/);
  assert.throws(() => D.deleteAccount(root(), 'root'), /Root cannot/);
  D.deleteAccount(user('leaver'), 'leaver', '10.0.0.9');
  const gone = db.get('SELECT * FROM users WHERE id = ?', id);
  assert.equal(gone.status, 'deleted');
  assert.ok(!gone.email.includes('compliance.test') && gone.name !== 'leaver' && !gone.password_hash);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', id).n, 0);
  const post = db.get('SELECT * FROM posts WHERE author_id = ?', id);
  assert.equal(post.status, 'deleted', 'hidden from the site');
  assert.equal(post.body, 'my words', 'but kept for the storage period');
  assert.equal(user('leaver_kid').status, 'active', 'nobody falls with them');
  assert.ok(T.sponsorsOf(user('leaver_kid').id).some(s => s.status === 'active'), 'someone active vouches for the invitee');
});

test('ORI mode records events with IP; rotation removes what is older than the storage period', () => {
  join('root', 'talker');
  const id = user('talker').id;
  R.recordAccess(id, '1.2.3.4', 'login');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM access_log WHERE user_id = ?', id).n, 0, 'off by default: no IP addresses kept');
  S.setSite({ oriMode: true, retentionDays: 30 });
  R.recordAccess(id, '1.2.3.4', 'login');
  R.recordAccess(id, '1.2.3.4', 'message', '1');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM access_log WHERE user_id = ?', id).n, 2);
  const old = Date.now() - 400 * 864e5;
  db.run('UPDATE access_log SET at = ? WHERE user_id = ? AND action = ?', old, id, 'login');
  db.run("INSERT INTO messages (group_id, author_id, body, created_at, deleted, deleted_at) VALUES (1, ?, 'old deleted', ?, 1, ?)", id, old, old);
  db.run("INSERT INTO messages (group_id, author_id, body, created_at, deleted, deleted_at) VALUES (1, ?, 'recent deleted', ?, 1, ?)", id, Date.now(), Date.now());
  const out = R.rotate();
  assert.equal(out.log, 1);
  assert.equal(db.get("SELECT body FROM messages WHERE body = 'recent deleted'").body, 'recent deleted', 'kept for the whole period');
  assert.ok(!db.get("SELECT 1 FROM messages WHERE body = 'old deleted'"), 'wiped after it');
  assert.equal(R.recordsOf(id).access.length, 1);
  S.setSite({ oriMode: false, retentionDays: 365 });
});

test('the storage period is never shorter than a year', () => {
  S.setSite({ retentionDays: 10 });
  join('root', 'keeper');
  const id = user('keeper').id;
  const fiveMonths = Date.now() - 150 * 864e5;
  db.run("INSERT INTO messages (group_id, author_id, body, created_at, deleted, deleted_at) VALUES (1, ?, 'five months', ?, 1, ?)", id, fiveMonths, fiveMonths);
  R.rotate();
  assert.ok(db.get("SELECT 1 FROM messages WHERE body = 'five months'"));
  S.setSite({ retentionDays: 365 });
});

test('location data is cut from photos everywhere files come in (walls and chat use the same cleaner)', async () => {
  const I = await import('../src/images.js');
  const CF = await import('../src/chatfiles.js');
  const jpg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');
  const seg = (marker, text) => { const body = Buffer.from(text, 'latin1'); const h = Buffer.from([0xff, marker, 0, 0]); h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, body]); };
  const withGps = Buffer.concat([jpg.subarray(0, 2), seg(0xe1, 'Exif\0\0GPSLatitude 55.75'), seg(0xed, 'Photoshop 3.0\0City Moscow'), jpg.subarray(2)]);
  const wall = I.prepareMedia({ filename: 'p.jpg', data: withGps }).data;
  assert.ok(!wall.includes('GPSLatitude') && !wall.includes('Moscow'));
  join('root', 'chatter');
  const row = CF.storeChatFile(user('chatter'), { filename: 'c.jpg', data: withGps });
  const stored = fs.readFileSync(path.join(process.env.DATA_DIR, 'uploads', row.file));
  assert.ok(!stored.includes('GPSLatitude') && !stored.includes('Moscow'), 'the chat copy is clean too');
});

test('the phone field: off by default, numbers are normalised, one account per number', async () => {
  const P = await import('../src/phone.js');
  assert.equal(P.checkPhone('anything'), '', 'off: nothing is asked or stored');
  S.setSite({ phoneMode: 'optional' });
  assert.equal(P.checkPhone('8 (912) 345-67-89'), '+79123456789');
  assert.equal(P.checkPhone(''), '');
  assert.throws(() => P.checkPhone('12-34'), /does not look like/);
  join('root', 'phoner');
  db.run("UPDATE users SET phone = '+79123456789' WHERE id = ?", user('phoner').id);
  assert.throws(() => P.checkPhone('+7 912 345 67 89'), /another account/);
  S.setSite({ phoneMode: 'required' });
  assert.throws(() => P.checkPhone(''), /required/);
  S.setSite({ phoneMode: 'off' });
});

test('achievements: basic ones for everyone, secret ones earned quietly; each has its icon', async () => {
  const PR = await import('../src/profile.js');
  join('root', 'achiever');
  const id = user('achiever').id;
  db.run('UPDATE users SET created_at = ? WHERE id = ?', Date.now() - 40 * 864e5, id);
  const quiet = PR.achievements(PR.profileStats(id), id);
  assert.ok(quiet.basic.some(b => b.key === 'days' && b.icon === '📅' && b.n === 30), 'a month on the site');
  assert.ok(quiet.secret.some(b => b.key === 'silent' && b.icon === '🗿'), 'and silent so far');
  db.run("INSERT INTO appeals (user_id, kind, ref, text, status, created_at) VALUES (?, 'strike', 1, 'x', 'accepted', ?)", id, Date.now());
  const after = PR.achievements(PR.profileStats(id), id);
  assert.ok(after.secret.some(b => b.key === 'vindicated' && b.icon === '⚖'));
  const icons = [...after.basic, ...after.secret].map(b => b.icon);
  assert.equal(new Set(icons).size, icons.length, 'no two achievements share an icon');
});

test('deleting an account works even when "deleted_<id>" is taken; nobody can register such a name', () => {
  assert.throws(() => T.validateName('deleted_7'), /reserved/);
  assert.throws(() => T.validateName('Deleted-x'), /reserved/);
  join('root', 'clash');
  const id = user('clash').id;
  db.run("INSERT INTO users (email, name, role, created_at) VALUES ('squat@compliance.test', ?, 'user', 0)", `deleted_${id}`);
  D.deleteAccount(user('clash'), 'clash', '10.0.0.1');
  const gone = db.get('SELECT * FROM users WHERE id = ?', id);
  assert.equal(gone.status, 'deleted');
  assert.match(gone.name, new RegExp(`^deleted_${id}_`));
  assert.throws(() => T.giveStrike(root(), id, 'x'), /deleted/, 'staff cannot act on a deleted account');
});

test('ORI mode: a deleted account stays findable for lawful requests until the period ends', () => {
  S.setSite({ oriMode: true });
  join('root', 'ghost');
  const before = user('ghost');
  D.deleteAccount(before, 'ghost', '10.0.0.2');
  assert.deepEqual(R.findRecordsUsers(before.email), [before.id]);
  assert.deepEqual(R.findRecordsUsers('GHOST'), [before.id], 'any case');
  join('root', 'ghost'); // the freed name is taken again: both are listed
  assert.equal(R.findRecordsUsers('ghost').length, 2);
  assert.equal(R.recordsOf(before.id).formerIdentity.email, before.email);
  db.run('UPDATE deleted_identities SET deleted_at = ? WHERE user_id = ?', Date.now() - 400 * 864e5, before.id);
  R.rotate();
  assert.deepEqual(R.findRecordsUsers('ghost'), [user('ghost').id], 'the deleted one is gone after the storage period');
  S.setSite({ oriMode: false });
});

test('a deleted post keeps its file hidden until the storage period ends', async () => {
  const P = await import('../src/posts.js');
  join('root', 'poster');
  const id = user('poster').id;
  const file = 'keepme123456.png';
  const full = path.join(process.env.DATA_DIR, 'uploads', file);
  fs.writeFileSync(full, 'x');
  const pid = db.insert("INSERT INTO posts (wall_id, author_id, body, image, status, created_at, bumped_at) VALUES (1, ?, 'pic', ?, 'approved', ?, ?)", id, file, Date.now(), Date.now());
  P.deletePost(root(), { ...db.get('SELECT * FROM posts WHERE id = ?', pid), slug: 'b' });
  assert.ok(fs.existsSync(full), 'kept for lawful requests');
  db.run('UPDATE posts SET mod_at = ? WHERE id = ?', Date.now() - 400 * 864e5, pid);
  R.rotate();
  await new Promise(r => setTimeout(r, 100));
  assert.ok(!fs.existsSync(full), 'wiped after the period');
});

test('HEIF/AVIF photos are refused under any brand; MP4 sound and video are told apart by their tracks', async () => {
  const I = await import('../src/images.js');
  const box = (type, ...parts) => {
    const body = Buffer.concat(parts.map(p => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p)));
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length + 8, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, body]);
  };
  const zero = n => Buffer.alloc(n);
  const hdlr = kind => box('hdlr', zero(8), kind, zero(12), 'x\0');
  const mp4 = (major, compat, kind) => Buffer.concat([box('ftyp', major, zero(4), ...compat), box('moov', box('trak', box('mdia', hdlr(kind)))), box('mdat', 'data')]);
  for (const [major, compat] of [['mif2', ['mif2', 'heix']], ['isom', ['isom', 'avif']], ['hevx', ['hevx']], ['avio', ['avio']]]) {
    assert.throws(() => I.prepareMedia({ filename: 'a.m4a', data: mp4(major, compat, 'pict') }), /Allowed files/, major);
  }
  assert.throws(() => I.prepareMedia({ filename: 'a.mp4', data: mp4('isom', ['isom', 'mif1'], 'vide') }), /Allowed files/, 'a photo brand among compatible ones');
  assert.equal(I.prepareMedia({ filename: 'a.m4a', data: mp4('M4A ', ['M4A ', 'isom'], 'soun') }).ext, 'm4a');
  assert.equal(I.prepareMedia({ filename: 'a.mp4', data: mp4('isom', ['isom', 'avc1'], 'vide') }).ext, 'mp4');
});
