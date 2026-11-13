// Tests for the trust rules. Run: npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allied-test-'));
process.env.DATA_DIR = dir;
process.env.ROOT_EMAIL = 'root@test';

let T, db, S;
before(async () => {
  db = await import('../src/db.js');
  T = await import('../src/trust.js');
  S = await import('../src/settings.js');
  S.setSite({ probationDays: 0 }); // most tests let brand-new members invite at once
  T.ensureRoot();
});

const root = () => db.get("SELECT * FROM users WHERE role = 'root'");
const user = name => T.getUserByName(name);
const status = name => user(name).status;
let n = 0;
// `sponsor` makes a code, a new member registers with it.
function join(sponsorName, name) {
  const s = sponsorName === 'root' ? root() : user(sponsorName);
  const code = T.createInvite(s);
  return T.registerUser(`${name}-${++n}@test`, name, code);
}
function vouchFor(sponsorName, name) {
  const s = sponsorName === 'root' ? root() : user(sponsorName);
  return T.vouch(user(name), T.createInvite(s));
}

test('a ban collapses the branch, a second vouch saves part of it', () => {
  join('root', 'alpha');
  join('root', 'bravo');
  join('alpha', 'a_one');
  join('alpha', 'a_two');
  join('a_one', 'a_one_kid');
  join('a_two', 'a_two_kid');
  join('bravo', 'b_one');
  vouchFor('bravo', 'a_two'); // a_two now has two sponsors: alpha and bravo

  const preview = T.previewBan(root(), user('alpha').id);
  assert.deepEqual(preview.collapsed.map(u => u.name).sort(), ['a_one', 'a_one_kid']);
  assert.equal(status('alpha'), 'active', 'preview changes nothing');

  const out = T.banUser(root(), user('alpha').id, 'spam');
  assert.deepEqual(out.banned.map(u => u.name), ['alpha']);
  assert.deepEqual(out.collapsed.map(u => u.name).sort(), ['a_one', 'a_one_kid']);
  assert.equal(out.struck.length, 0, 'root (alpha\'s sponsor) never gets strikes');
  assert.equal(status('a_two'), 'active');
  assert.equal(status('a_two_kid'), 'active', 'everyone below a_two is protected by bravo\'s vouch');
  assert.equal(status('bravo'), 'active');
});

test('the inviter of a banned user gets a strike; 3 strikes ban a user and collapse their tree', () => {
  join('root', 'carl');
  join('carl', 'x_c1');
  join('carl', 'x_c2');
  join('carl', 'x_c4');
  assert.throws(() => join('carl', 'x_c5'), /No invites left/, 'members get 3 codes per 2 weeks');
  join('x_c4', 'x_c4_kid');
  const admin = root();
  T.banUser(admin, user('x_c1').id, 'x');
  assert.equal(user('carl').strikes, 1);
  T.banUser(admin, user('x_c2').id, 'x');
  assert.equal(user('carl').strikes, 2);
  const out = T.giveStrike(admin, user('carl').id, 'third strike by an admin');
  assert.equal(status('carl'), 'banned');
  assert.equal(user('carl').ban_kind, 'strikes');
  assert.deepEqual(out.collapsed.map(u => u.name).sort(), ['x_c4', 'x_c4_kid']);
});

test('strike-bans chain upwards', () => {
  join('root', 'dora');
  join('dora', 'x_d1');
  join('dora', 'x_d2');
  join('x_d2', 'x_e1');
  join('x_d2', 'x_e2');
  join('x_d2', 'x_e3');
  const r = root();
  T.banUser(r, user('x_d1').id, 'x');           // dora: 1 strike
  T.giveStrike(r, user('dora').id, 'rude');   // dora: 2 strikes
  T.banUser(r, user('x_e1').id, 'x');           // d2: 1
  T.banUser(r, user('x_e2').id, 'x');           // d2: 2
  const out = T.banUser(r, user('x_e3').id, 'x'); // d2: 3 -> banned -> dora: 3 -> banned
  assert.deepEqual(out.banned.map(u => [u.name, u.kind]), [['x_e3', 'direct'], ['x_d2', 'strikes'], ['dora', 'strikes']]);
  assert.equal(status('dora'), 'banned');
});

test('admins need 10 strikes, root can never be banned', () => {
  join('root', 'adm');
  T.setRole(root(), user('adm').id, 'admin');
  for (let i = 0; i < 9; i++) T.giveStrike(root(), user('adm').id, `s${i}`);
  assert.equal(status('adm'), 'active');
  T.giveStrike(root(), user('adm').id, 'tenth');
  assert.equal(status('adm'), 'banned');
  assert.throws(() => T.banUser(root(), root().id, 'x'));
});

test('admins can only punish ordinary members', () => {
  join('root', 'mod1');
  join('root', 'mod2');
  join('root', 'plain');
  T.setRole(root(), user('mod1').id, 'admin');
  T.setRole(root(), user('mod2').id, 'admin');
  assert.throws(() => T.giveStrike(user('mod1'), user('mod2').id, 'x'), /not allowed/);
  assert.throws(() => T.giveStrike(user('mod1'), root().id, 'x'), /not allowed/);
  T.giveStrike(user('mod1'), user('plain').id, 'ok');
  assert.equal(user('plain').strikes, 1);
});

test('time bans block posting but do not touch the tree', () => {
  join('root', 'tim');
  join('tim', 'tim_kid');
  T.timeBan(root(), user('tim').id, 24, 'cool down');
  assert.ok(T.isTimeBanned(user('tim')));
  assert.equal(status('tim_kid'), 'active');
  assert.equal(user('tim').strikes, 0);
  assert.throws(() => T.requireActive(user('tim'), 'post'), /time-banned/);
  assert.throws(() => T.createInvite(user('tim')), /time-banned/);
  T.liftTimeBan(root(), user('tim').id);
  assert.ok(!T.isTimeBanned(user('tim')));
});

test('invite limits: 3 per 2 weeks for members, 15 per week for admins, unlimited for root', () => {
  join('root', 'quota');
  for (let i = 0; i < 3; i++) T.createInvite(user('quota'));
  assert.throws(() => T.createInvite(user('quota')), /No invites left/);
  assert.ok(T.inviteQuota(user('quota')).nextFreeAt > Date.now());
  // pretend the codes are 15 days old
  db.run('UPDATE tokens SET created_at = created_at - ? WHERE creator_id = ?', 15 * 864e5, user('quota').id);
  assert.equal(T.inviteQuota(user('quota')).left, 3);

  join('root', 'quota_admin');
  T.setRole(root(), user('quota_admin').id, 'admin');
  for (let i = 0; i < 15; i++) T.createInvite(user('quota_admin'));
  assert.throws(() => T.createInvite(user('quota_admin')), /No invites left/);
  for (let i = 0; i < 40; i++) T.createInvite(root());
});

test('vouch rules', () => {
  join('root', 'v_top');
  join('v_top', 'v_mid');
  join('v_mid', 'v_low');
  join('root', 'v_other');
  join('root', 'v_third');
  assert.throws(() => vouchFor('v_low', 'v_mid'), /below you/);
  assert.throws(() => vouchFor('v_top', 'v_mid'), /already vouches/);
  assert.throws(() => T.vouch(user('v_mid'), T.createInvite(user('v_mid'))), /your own/);
  vouchFor('v_other', 'v_mid');
  assert.throws(() => vouchFor('v_third', 'v_mid'), /already have 2/);
  // used codes and codes from banned members are refused
  const code = T.createInvite(user('v_other'));
  T.registerUser('fresh@test', 'v_fresh', code);
  assert.throws(() => T.registerUser('fresh2@test', 'v_fresh2', code), /already used/);
  const code2 = T.createInvite(user('v_third'));
  T.banUser(root(), user('v_third').id, 'x');
  assert.throws(() => T.registerUser('fresh3@test', 'v_fresh3', code2), /void/);
});

test('root can unban and restore the collapsed branch', () => {
  join('root', 'u_top');
  join('u_top', 'u_kid');
  join('u_kid', 'u_grandkid');
  T.banUser(root(), user('u_top').id, 'mistake');
  assert.equal(status('u_grandkid'), 'banned');
  const restored = T.unbanUser(root(), user('u_top').id, true);
  assert.deepEqual(restored.sort(), ['u_grandkid', 'u_kid', 'u_top']);
  assert.equal(status('u_grandkid'), 'active');
});

test('banning a user rejects their pending posts', () => {
  join('root', 'poster');
  const wall = db.insert("INSERT INTO walls (slug, title, created_at) VALUES ('t', 'Test', 0)");
  db.insert("INSERT INTO posts (wall_id, author_id, body, status, created_at, bumped_at) VALUES (?, ?, 'hi', 'pending', 0, 0)", wall, user('poster').id);
  T.banUser(root(), user('poster').id, 'x');
  assert.equal(db.get('SELECT status FROM posts WHERE author_id = ?', user('poster').id).status, 'rejected');
});

test('new members join "everyone" chat groups automatically, and only those', () => {
  const everyone = db.insert("INSERT INTO chat_groups (name, auto_join, created_at) VALUES ('everyone', 1, 0)");
  const picked = db.insert("INSERT INTO chat_groups (name, auto_join, created_at) VALUES ('picked', 0, 0)");
  const u = join('root', 'newbie');
  const groups = db.all('SELECT group_id FROM chat_members WHERE user_id = ?', u.id).map(r => r.group_id);
  assert.ok(groups.includes(everyone));
  assert.ok(!groups.includes(picked));
});

test('senior admins get exactly the root powers they were given', () => {
  join('root', 'senior1');
  join('root', 'some_admin');
  join('root', 'plain2');
  T.setRole(root(), user('some_admin').id, 'admin');
  T.setRole(root(), user('senior1').id, 'senior', ['admins', 'unban', 'bogus']);
  const s = user('senior1');
  assert.deepEqual(T.permsOf(s), ['admins', 'unban'], 'unknown powers are dropped');
  assert.ok(T.can(s, 'admins') && !T.can(s, 'walls'));
  assert.ok(T.isStaff(s));
  // without punish_admins a senior cannot strike admins, but can strike members
  assert.equal(T.canPunish(s, user('some_admin')), false);
  assert.equal(T.canPunish(s, user('plain2')), true);
  // with the admins power they appoint admins, but cannot make seniors or touch other seniors
  T.setRole(s, user('plain2').id, 'admin');
  assert.equal(user('plain2').role, 'admin');
  assert.throws(() => T.setRole(s, user('plain2').id, 'senior', []), /not allowed to give or take/);
  // admins cannot punish a senior; root can
  assert.equal(T.canPunish(user('some_admin'), s), false);
  assert.equal(T.canPunish(root(), s), true);
  // senior with invites power has unlimited invites
  T.setRole(root(), s.id, 'senior', ['invites']);
  assert.ok(T.inviteQuota(user('senior1')).unlimited);
});

test('strikes and bans notify the people linked in the tree; a ban preview notifies nobody', () => {
  join('root', 'n_sponsor');
  join('n_sponsor', 'n_member');
  join('n_member', 'n_kid');
  const notes = name => db.all('SELECT text FROM notifications WHERE user_id = ?', user(name).id).length;
  T.giveStrike(root(), user('n_member').id, 'rude');
  assert.equal(notes('n_member'), 1, 'the member hears about their own strike');
  assert.equal(notes('n_sponsor'), 1, 'their sponsor hears about it');
  assert.equal(notes('n_kid'), 1, 'the person they invited hears about it');
  const before = db.get('SELECT COUNT(*) AS n FROM notifications').n;
  T.previewBan(root(), user('n_member').id);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM notifications').n, before, 'preview leaves nothing behind');
});

test('invite codes expire unused and give the slot back; new members are on probation', () => {
  join('root', 'expiry');
  const code = T.createInvite(user('expiry'));
  db.run('UPDATE tokens SET created_at = created_at - ? WHERE code = ?', 8 * 864e5, code); // older than the 7 days
  assert.throws(() => T.registerUser('late@test', 'late', code), /expired/);
  assert.equal(T.inviteQuota(user('expiry')).left, 3, 'the expired code does not use up a slot');
  S.setSite({ inviteDays: 0 });
  assert.equal(T.registerUser('late@test', 'late', code).name, 'late', '0 days = codes never expire');
  S.setSite({ inviteDays: 7 });

  S.setSite({ probationDays: 7 });
  try {
    join('root', 'rookie');
    assert.throws(() => T.createInvite(user('rookie')), /New members/);
    assert.ok(T.probationUntil(user('rookie')) > Date.now());
    db.run('UPDATE users SET created_at = created_at - ? WHERE id = ?', 8 * 864e5, user('rookie').id);
    assert.ok(T.createInvite(user('rookie')), 'after the probation they can invite');
    join('root', 'rookie_admin');
    T.setRole(root(), user('rookie_admin').id, 'admin');
    assert.ok(T.createInvite(user('rookie_admin')), 'admins are never on probation');
  } finally {
    S.setSite({ probationDays: 0 });
  }
});

test('unban with "restore the tree" brings back only that member\'s branch', () => {
  join('root', 'u_a');
  join('u_a', 'u_a_kid');
  join('root', 'u_e');
  join('u_e', 'u_e_kid');
  T.banUser(root(), user('u_a').id, 'test');
  T.unbanUser(root(), user('u_a').id, false); // ua_kid stays collapsed
  T.banUser(root(), user('u_e').id, 'test');
  const restored = T.unbanUser(root(), user('u_e').id, true);
  assert.deepEqual(restored.sort(), ['u_e', 'u_e_kid']);
  assert.equal(user('u_a_kid').status, 'banned');
});

test('unban with the tree also brings back people the unbanned member vouches for', () => {
  join('root', 'v_a');
  join('root', 'v_b');
  join('v_a', 'v_c');
  vouchFor('v_b', 'v_c');
  T.banUser(root(), user('v_a').id, 'x'); // vc survives thanks to vb
  T.banUser(root(), user('v_b').id, 'x'); // now vc collapses (cause: vb)
  assert.equal(user('v_c').status, 'banned');
  T.unbanUser(root(), user('v_a').id, true);
  assert.equal(user('v_c').status, 'active', 'va vouches for vc again');
});

test('admins can mute a member in chat for a chosen time, not other admins', () => {
  join('root', 'loudmouth');
  join('root', 'timeout_mod');
  T.setRole(root(), user('timeout_mod').id, 'admin');
  assert.throws(() => T.chatTimeout(user('timeout_mod'), user('loudmouth').id, 7, ''), /duration/);
  const until = T.chatTimeout(user('timeout_mod'), user('loudmouth').id, 15, 'calm down');
  assert.ok(until > Date.now() + 14 * 60e3);
  assert.equal(user('loudmouth').chat_muted_until, until);
  assert.throws(() => T.chatTimeout(user('loudmouth'), user('timeout_mod').id, 5, ''), /not allowed/);
});

test('an invite code works however it is typed (case, spaces, missing dashes) and only once', () => {
  const code = T.createInvite(root());
  const messy = ` ${code.toLowerCase().replace(/-/g, ' ')} `;
  const u = T.registerUser('messy@test', 'messy_typer', messy);
  assert.equal(u.name, 'messy_typer');
  assert.throws(() => T.registerUser('again@test', 'again_typer', code), /already used/);
});

test('senior admins come back only through root; admins cannot lift their own chat mute', () => {
  join('root', 'sen_one');
  join('root', 'sen_two');
  T.setRole(root(), user('sen_one').id, 'senior', ['unban']);
  T.setRole(root(), user('sen_two').id, 'senior', []);
  for (let i = 0; i < 10; i++) T.giveStrike(root(), user('sen_two').id, `s${i}`);
  assert.equal(user('sen_two').status, 'banned');
  const sid = db.get('SELECT id FROM strikes WHERE user_id = ? AND removed = 0', user('sen_two').id).id;
  assert.throws(() => T.removeStrike(user('sen_one'), sid), /Only root/);
  assert.equal(user('sen_two').status, 'banned');

  join('root', 'muted_admin');
  T.setRole(root(), user('muted_admin').id, 'admin');
  T.chatTimeout(root(), user('muted_admin').id, 60, 'cool off');
  assert.throws(() => T.liftChatMute(user('muted_admin'), user('muted_admin').id), /not allowed/);
  const long = user('muted_admin').chat_muted_until;
  join('root', 'mod_three');
  T.setRole(root(), user('mod_three').id, 'senior', ['punish_admins']);
  T.chatTimeout(user('mod_three'), user('muted_admin').id, 5, '');
  assert.equal(user('muted_admin').chat_muted_until, long, 'a shorter timeout never replaces a longer one');
});

test('a senior admin who unbans someone above them in the tree does not become their sponsor', () => {
  join('root', 'cy_p');
  join('cy_p', 'cy_t');
  join('cy_t', 'cy_s');
  join('root', 'cy_x');
  vouchFor('cy_x', 'cy_s');
  T.setRole(root(), user('cy_s').id, 'senior', ['unban']);
  T.banUser(root(), user('cy_p').id, 'x'); // cy_t collapses; cy_s survives thanks to cy_x
  assert.equal(user('cy_t').status, 'banned');
  T.unbanUser(user('cy_s'), user('cy_t').id, false);
  const sponsors = T.sponsorsOf(user('cy_t').id).filter(s => s.status === 'active').map(s => s.name);
  assert.ok(!sponsors.includes('cy_s'), 'no loop');
  assert.ok(sponsors.includes('root'));
});

test('unbanning brings a strike-banned sponsor back first, so the unbanning admin does not become an extra sponsor', () => {
  join('root', 'bobu');
  join('bobu', 'ginau');
  join('root', 'samu');
  T.setRole(root(), user('samu').id, 'senior', ['unban']);
  T.giveStrike(root(), user('bobu').id, 'one');
  T.giveStrike(root(), user('bobu').id, 'two');
  T.banUser(root(), user('ginau').id, 'bad');
  assert.equal(user('bobu').status, 'banned', 'the third strike banned the sponsor');
  T.unbanUser(user('samu'), user('ginau').id, true);
  assert.equal(user('bobu').status, 'active');
  assert.deepEqual(T.sponsorsOf(user('ginau').id).map(s => s.name), ['bobu']);
});

test('a new wall or chat group never gets the id of a deleted one', () => {
  const t0 = Date.now();
  const gid = db.insert("INSERT INTO chat_groups (name, auto_join, visibility, created_at) VALUES ('temp', 0, 'open', ?)", t0);
  db.run("INSERT INTO messages (group_id, author_id, body, created_at, deleted) VALUES (?, 1, 'old', ?, 1)", gid, t0);
  db.run('DELETE FROM chat_groups WHERE id = ?', gid);
  assert.ok(db.freshId('chat_groups', 'messages', 'group_id') > gid);
});
