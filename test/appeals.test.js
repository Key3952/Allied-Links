// Tests for appeals against strikes, time bans and bans. Run: npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'allied-appeals-'));
process.env.ROOT_EMAIL = 'root@appeals.test';

let T, AP, A, db, P;
before(async () => {
  db = await import('../src/db.js');
  T = await import('../src/trust.js');
  AP = await import('../src/appeals.js');
  A = await import('../src/auth.js');
  P = await import('../src/password.js');
  (await import('../src/settings.js')).setSite({ probationDays: 0 });
  T.ensureRoot();
});

const root = () => db.get("SELECT * FROM users WHERE role = 'root'");
const user = name => T.getUserByName(name);
let n = 0;
function join(sponsorName, name) {
  const s = sponsorName === 'root' ? root() : user(sponsorName);
  return T.registerUser(`${name}-${++n}@appeals.test`, name, T.createInvite(s));
}
const item = (name, kind) => AP.appealable(user(name)).find(it => it.kind === kind);

test('a strike appeal: one at a time, decided by root, the strike goes away', () => {
  join('root', 'moddy');
  T.setRole(root(), user('moddy').id, 'admin');
  join('root', 'striker');
  T.giveStrike(user('moddy'), user('striker').id, 'rude');
  const it = item('striker', 'strike');
  assert.ok(it && !it.blocked);
  assert.throws(() => AP.createAppeal(user('striker'), 'strike', it.ref, 'short'), /few sentences/);
  const id = AP.createAppeal(user('striker'), 'strike', it.ref, 'I was quoting someone else, read the thread.');
  assert.throws(() => AP.createAppeal(user('striker'), 'strike', it.ref, 'Again, please look at it.'), /waiting/);
  assert.equal(AP.openAppealCount(), 1);

  const a = db.get('SELECT * FROM appeals WHERE id = ?', id);
  assert.equal(AP.mayDecide(user('moddy'), a), false, 'an ordinary admin cannot remove strikes');
  assert.throws(() => AP.decideAppeal(user('moddy'), id, true, ''), /not allowed/);
  AP.decideAppeal(root(), id, true, '');
  assert.equal(user('striker').strikes, 0);
  assert.equal(AP.openAppealCount(), 0);
  assert.ok(db.get("SELECT 1 FROM notifications WHERE user_id = ? AND text LIKE '%accepted%'", user('striker').id));
});

test('a rejected appeal needs an answer and can be repeated only a week later', () => {
  join('root', 'nagger');
  T.giveStrike(root(), user('nagger').id, 'spam');
  const it = item('nagger', 'strike');
  const id = AP.createAppeal(user('nagger'), 'strike', it.ref, 'It was not spam, it was an announcement.');
  assert.throws(() => AP.decideAppeal(root(), id, false, ''), /Write why/);
  AP.decideAppeal(root(), id, false, 'Five identical posts are spam.');
  assert.equal(user('nagger').strikes, 1);
  assert.match(item('nagger', 'strike').blocked, /again from/);
  db.run('UPDATE appeals SET decided_at = decided_at - ? WHERE id = ?', 8 * 864e5, id);
  assert.equal(item('nagger', 'strike').blocked, null);
});

test('admins decide time-ban appeals of members', () => {
  join('root', 'mod2');
  T.setRole(root(), user('mod2').id, 'admin');
  join('root', 'loud');
  T.timeBan(user('mod2'), user('loud').id, 24, 'caps');
  const it = item('loud', 'timeban');
  const id = AP.createAppeal(user('loud'), 'timeban', it.ref, 'I had caps lock stuck, sorry.');
  AP.decideAppeal(user('mod2'), id, true, 'OK, be careful.');
  assert.equal(T.isTimeBanned(user('loud')), false);
});

test('a banned member logs in to an appeal page; accepting unbans them and their branch', () => {
  join('root', 'fallen');
  join('fallen', 'fallen_kid');
  db.run('UPDATE users SET password_hash = ? WHERE id = ?', P.hashPassword('long password'), user('fallen').id);
  T.banUser(root(), user('fallen').id, 'mistake');
  assert.equal(user('fallen_kid').status, 'banned');

  const headers = {};
  const ctx = { ip: '10.9.9.9', cookies: {}, res: { getHeader: k => headers[k], setHeader: (k, v) => { headers[k] = v; } } };
  assert.equal(A.loginWithPassword(ctx, 'fallen', 'long password'), 'appeal');
  const set = [].concat(headers['Set-Cookie']);
  assert.ok(!set.some(c => c.startsWith('sid=')), 'no real session for a banned member');
  const ap = decodeURIComponent(set.find(c => c.startsWith('ap=')).split(';')[0].slice(3));
  const pass = A.appealPass({ cookies: { ap } });
  assert.equal(pass.user.name, 'fallen');

  const it = item('fallen', 'ban');
  const id = AP.createAppeal(pass.user, 'ban', it.ref, 'Root banned me by mistake, see the log.');
  AP.decideAppeal(root(), id, true, '');
  assert.equal(user('fallen').status, 'active');
  assert.equal(user('fallen_kid').status, 'active', 'the collapsed branch comes back');
  assert.equal(A.appealPass({ cookies: { ap } }), null, 'the pass ends once they are unbanned');
});

test('an accepted ban appeal takes back the sponsor\'s strike and lifts the strike ban it caused', () => {
  join('root', 'spon');
  join('spon', 'kid_a');
  join('spon', 'kid_b');
  join('kid_b', 'kid_b_kid');
  T.giveStrike(root(), user('spon').id, 'one');
  T.giveStrike(root(), user('spon').id, 'two');
  T.banUser(root(), user('kid_a').id, 'mistake'); // third strike for spon: spon is strike-banned, kid_b's branch collapses
  assert.equal(user('spon').status, 'banned');
  assert.equal(user('kid_b_kid').status, 'banned');
  const it = AP.appealable(user('kid_a')).find(x => x.kind === 'ban');
  const id = AP.createAppeal(user('kid_a'), 'ban', it.ref, 'This was clearly a mistake, check the log.');
  AP.decideAppeal(root(), id, true, '');
  assert.equal(user('kid_a').status, 'active');
  assert.equal(user('spon').status, 'active', 'the strike ban caused by the wrong ban is lifted');
  assert.equal(user('spon').strikes, 2, 'only the automatic strike goes; the two real ones stay');
  assert.equal(user('kid_b').status, 'active');
  assert.equal(user('kid_b_kid').status, 'active', 'and the branch that fell with spon comes back');
});

test('an accepted strike appeal also lifts the strike ban', () => {
  join('root', 'three');
  T.giveStrike(root(), user('three').id, 'first');
  const it = AP.appealable(user('three')).find(x => x.kind === 'strike');
  const id = AP.createAppeal(user('three'), 'strike', it.ref, 'The first strike was for a joke everyone got.');
  T.giveStrike(root(), user('three').id, 'second');
  T.giveStrike(root(), user('three').id, 'third');
  assert.equal(user('three').status, 'banned');
  AP.decideAppeal(root(), id, true, '');
  assert.equal(user('three').status, 'active');
  assert.equal(user('three').strikes, 2);
});

test('nobody removes their own strikes', () => {
  join('root', 'selfish');
  T.setRole(root(), user('selfish').id, 'senior', ['unban']);
  T.giveStrike(root(), user('selfish').id, 'test');
  const sid = db.get('SELECT id FROM strikes WHERE user_id = ? AND removed = 0', user('selfish').id).id;
  assert.throws(() => T.removeStrike(user('selfish'), sid), /your own strikes/);
});

test('a rejected post can be appealed: accepting shows it again and takes back the strike given with it', () => {
  join('root', 'writer');
  join('root', 'checker');
  T.setRole(root(), user('checker').id, 'admin');
  const now = Date.now();
  const pid = db.insert("INSERT INTO posts (wall_id, author_id, subject, body, status, created_at, bumped_at, mod_at, mod_reason) VALUES (1, ?, 'Hi', 'my long text', 'rejected', ?, ?, ?, 'spam')",
    user('writer').id, now, now, now);
  T.giveStrike(user('checker'), user('writer').id, 'spam', { post: pid });
  const it = item('writer', 'post');
  assert.equal(it.ref, pid);
  assert.equal(it.post.body, 'my long text', 'the text is kept, nothing has to be written again');
  const id = AP.createAppeal(user('writer'), 'post', pid, 'It is not spam, it is my own story.');
  const a = db.get('SELECT * FROM appeals WHERE id = ?', id);
  assert.equal(AP.mayDecide(user('checker'), a), false, 'a strike came with it: only those who may remove strikes decide');
  AP.decideAppeal(root(), id, true, '');
  assert.equal(db.get('SELECT status FROM posts WHERE id = ?', pid).status, 'approved');
  assert.equal(user('writer').strikes, 0, 'the strike tied to the post is gone');
  assert.ok(!item('writer', 'post'), 'nothing left to appeal');
});

test('the strikes a ban gave the sponsors go when the ban is lifted, also by an appeal decided after an unban', () => {
  join('root', 'sponsorA');
  join('sponsorA', 'kidA');
  T.banUser(root(), user('kidA').id, 'bad');
  assert.equal(user('sponsorA').strikes, 1);
  T.unbanUser(root(), user('kidA').id, false);
  assert.equal(user('sponsorA').strikes, 0, 'unbanning takes back the strike it caused');

  T.banUser(root(), user('kidA').id, 'bad again');
  const ref = user('kidA').banned_at;
  const id = AP.createAppeal(user('kidA'), 'ban', ref, 'Please look at this ban again, it was a mistake.');
  db.run('UPDATE strikes SET removed = 0 WHERE cause_ban_at = ?', ref); // as in old data
  db.run("UPDATE users SET status = 'active', banned_at = NULL WHERE id = ?", user('kidA').id); // lifted some other way
  AP.decideAppeal(root(), id, true, '');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM strikes WHERE cause_ban_at = ? AND removed = 0', ref).n, 0, 'the accepted appeal still takes them back');
});
