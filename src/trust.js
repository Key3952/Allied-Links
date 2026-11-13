import { get, all, run, insert, tx, simulate } from './db.js';
import { config } from './config.js';
import { UserError, now, inviteCode, normalizeInviteCode, fmtDate, line } from './util.js';
import { t, N, sys, isSys } from './i18n.js';
import { bus } from './events.js';
import { notify, flushNotices, dropNotices } from './notify.js';
import { getSite } from './settings.js';
import { serverSay } from './serverchat.js';

// ---------------------------------------------------------------------------
// The rules of the trust system. Change the numbers here.
// ---------------------------------------------------------------------------
// Strikes until a ban (root can never be banned), invite codes per period (root: unlimited), sponsors per member
// (first invite + extra vouches). Set in config.txt: STRIKES_TO_BAN_MEMBER, INVITES_MEMBER, MAX_SPONSORS…
export const RULES = config.rules;
const DAY = 864e5;

// Senior admins sit between admins and root: root gives each of them any of these root powers.
export const PERMS = ['walls', 'groups', 'admins', 'rules', 'unban', 'punish_admins', 'emails', 'invites', 'all_chats'];
export const PERM_NAMES = {
  walls: N('manage walls'),
  groups: N('manage chat groups and their members'),
  admins: N('appoint and remove admins'),
  rules: N('edit the rules and site settings'),
  unban: N('unban and remove strikes'),
  punish_admins: N('strike and ban admins'),
  emails: N("see members' emails"),
  invites: N('unlimited invite codes'),
  all_chats: N('read and write in every chat group'),
};

export const isStaff = u => !!u && (u.role === 'admin' || u.role === 'senior' || u.role === 'root');
export const isRoot = u => !!u && u.role === 'root';
export function permsOf(u) {
  try { return JSON.parse(u?.perms || '[]').filter(p => PERMS.includes(p)); } catch { return []; }
}
// Root can do everything; a senior admin can do what root gave them.
export const can = (u, perm) => !!u && (u.role === 'root' || (u.role === 'senior' && permsOf(u).includes(perm)));
export const isTimeBanned = u => !!u && !!u.timeban_until && u.timeban_until > now();
export const strikeLimit = role => RULES.strikeLimit[role] ?? Infinity;
export const getUser = id => get('SELECT * FROM users WHERE id = ?', Number(id) || 0);
export const getUserByName = name => get('SELECT * FROM users WHERE name = ?', String(name));

// Reasons typed by staff are cleaned up; reasons built by the site (a picked rule) are kept whole.
const cleanReason = r => (isSys(r) ? r : line(r, 300));

export function log(actorId, action, targetId, detail) {
  run('INSERT INTO modlog (at, actor_id, action, target_id, detail) VALUES (?, ?, ?, ?, ?)',
    now(), actorId ?? null, action, targetId ?? null, detail ?? null);
}

// `what` is an already translated verb phrase, e.g. t('post').
export function requireActive(user, what) {
  if (!user) throw new UserError(t('You need to log in first.'), 401);
  if (isTimeBanned(user)) throw new UserError(t('You are time-banned until {date} and cannot {what}.', { date: fmtDate(user.timeban_until), what }), 403);
}

// Admins punish ordinary users. Senior admins too, and admins if root allowed it.
// Only root punishes senior admins; nobody can touch root.
export function canPunish(actor, target) {
  if (!actor || !target || target.role === 'root' || actor.id === target.id) return false;
  if (actor.role === 'root') return true;
  if (target.role === 'senior') return false;
  if (target.role === 'admin') return can(actor, 'punish_admins');
  return isStaff(actor);
}
function requirePunish(actor, target) {
  if (!target) throw new UserError(t('No such user.'), 404);
  if (target.status === 'deleted') throw new UserError(t('This account was deleted.'));
  if (!canPunish(actor, target)) throw new UserError(t('You are not allowed to do that to this user.'), 403);
  if (target.status !== 'active') throw new UserError(t('{name} is already banned.', { name: target.name }));
}

const NAME_RE = /^[A-Za-z0-9_-]{3,20}$/;
const RESERVED = new Set(['root', 'admin', 'admins', 'mod', 'mods', 'moderator', 'system', 'anonymous', 'null', 'undefined']);
export function validateName(name) {
  if (!NAME_RE.test(name)) throw new UserError(t('Name must be 3–20 characters: latin letters, digits, _ or -.'));
  // "deleted_…" is how deleted accounts are named: nobody may take it or pose as one.
  if (RESERVED.has(name.toLowerCase()) || /^deleted[_-]/i.test(name)) throw new UserError(t('That name is reserved.'));
}

// ---------------------------------------------------------------------------
// Root account (created from ROOT_EMAIL on start)
// ---------------------------------------------------------------------------
export function ensureRoot() {
  if (!config.rootEmail) {
    console.warn('WARNING: ROOT_EMAIL is not set, nobody can log in as root.');
    return;
  }
  const root = get("SELECT * FROM users WHERE role = 'root'");
  if (!root) {
    const other = get('SELECT * FROM users WHERE email = ?', config.rootEmail);
    if (other) {
      run("UPDATE users SET role = 'root', status = 'active' WHERE id = ?", other.id);
    } else {
      const name = getUserByName(config.rootName) ? `root${Date.now() % 10000}` : config.rootName;
      run("INSERT INTO users (email, name, role, created_at) VALUES (?, ?, 'root', ?)", config.rootEmail, name, now());
    }
    console.log(`Root account ready: ${config.rootEmail}`);
  } else if (root.email !== config.rootEmail) {
    if (get('SELECT 1 FROM users WHERE email = ? AND id <> ?', config.rootEmail, root.id)) {
      console.error(`ROOT_EMAIL ${config.rootEmail} already belongs to another account; root email left unchanged.`);
    } else {
      run('UPDATE users SET email = ? WHERE id = ?', config.rootEmail, root.id);
      console.log(`Root email changed to ${config.rootEmail}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Invites and vouches
// ---------------------------------------------------------------------------
// When an unused code stops working (null = never). The current setting counts, also for old codes.
export function inviteExpiresAt(tok) {
  const days = getSite().inviteDays;
  return days > 0 ? tok.created_at + days * DAY : null;
}
export const isInviteExpired = tok => !tok.used_by && (inviteExpiresAt(tok) ?? Infinity) <= now();

// New members cannot make invite codes until this time (null = they can). Staff are never on probation.
export function probationUntil(user) {
  const days = getSite().probationDays;
  if (!days || user.role !== 'user') return null;
  const until = user.created_at + days * DAY;
  return until > now() ? until : null;
}

export function inviteQuota(user) {
  const rule = RULES.invites[user.role];
  if (!rule || can(user, 'invites')) return { unlimited: true };
  // Codes made inside the window count, except those that expired unused: they give the slot back.
  const rows = all('SELECT created_at, used_by FROM tokens WHERE creator_id = ? AND created_at > ?', user.id, now() - rule.days * DAY)
    .filter(tok => !isInviteExpired(tok));
  const left = Math.max(0, rule.count - rows.length);
  // A slot frees up when its code leaves the window, or expires if nobody uses it.
  const freeAt = rows.map(tok => Math.min(tok.created_at + rule.days * DAY, (!tok.used_by && inviteExpiresAt(tok)) || Infinity))
    .sort((a, b) => a - b);
  const nextFreeAt = left === 0 ? freeAt[rows.length - rule.count] : null;
  return { limit: rule.count, days: rule.days, used: rows.length, left, nextFreeAt };
}

export function createInvite(user) {
  requireActive(user, t('create invites'));
  const until = probationUntil(user);
  if (until) throw new UserError(t('New members can make invite codes from {date}.', { date: fmtDate(until) }));
  return tx(() => {
    const q = inviteQuota(user);
    if (!q.unlimited && q.left <= 0) throw new UserError(t('No invites left. The next one frees up on {date}.', { date: fmtDate(q.nextFreeAt) }));
    let code;
    do code = inviteCode(); while (get('SELECT 1 FROM tokens WHERE code = ?', code));
    insert('INSERT INTO tokens (code, creator_id, created_at) VALUES (?, ?, ?)', code, user.id, now());
    return code;
  });
}

// Returns the token row if the code can be used right now.
export function checkToken(code) {
  const tok = get(`SELECT t.*, u.name AS creator_name, u.status AS creator_status
                   FROM tokens t JOIN users u ON u.id = t.creator_id WHERE t.code = ?`, normalizeInviteCode(code));
  if (!tok) throw new UserError(t('That invite code does not exist. Check for typos.'));
  if (tok.used_by) throw new UserError(t('That invite code was already used.'));
  if (tok.creator_status === 'deleted') throw new UserError(t('That invite is void: the person who made it deleted their account.'));
  if (tok.creator_status !== 'active') throw new UserError(t('That invite is void: the person who made it is banned.'));
  if (isInviteExpired(tok)) throw new UserError(t('That invite code has expired. Ask for a new one.'));
  return tok;
}

export const sponsorsOf = uid => all(`SELECT u.id, u.name, u.role, u.status, s.created_at FROM sponsors s
  JOIN users u ON u.id = s.sponsor_id WHERE s.user_id = ? ORDER BY s.created_at`, uid);
export const inviteesOf = uid => all(`SELECT u.id, u.name, u.role, u.status, s.created_at FROM sponsors s
  JOIN users u ON u.id = s.user_id WHERE s.sponsor_id = ? ORDER BY s.created_at`, uid);

// Is `id` somewhere below `topId` in the invite tree?
function isBelow(topId, id) {
  const seen = new Set([topId]);
  const stack = [topId];
  while (stack.length) {
    for (const { user_id } of all('SELECT user_id FROM sponsors WHERE sponsor_id = ?', stack.pop())) {
      if (user_id === id) return true;
      if (!seen.has(user_id)) { seen.add(user_id); stack.push(user_id); }
    }
  }
  return false;
}

export function registerUser(email, name, code) {
  validateName(name);
  const user = tx(() => {
    const tok = checkToken(code);
    if (get('SELECT 1 FROM users WHERE email = ?', email)) throw new UserError(t('This email already has an account. Log in instead.'));
    if (getUserByName(name)) throw new UserError(t('That name is taken.'));
    const id = insert("INSERT INTO users (email, name, role, created_at) VALUES (?, ?, 'user', ?)", email, name, now());
    run('INSERT INTO sponsors (user_id, sponsor_id, token_id, created_at) VALUES (?, ?, ?, ?)', id, tok.creator_id, tok.id, now());
    run("UPDATE tokens SET used_by = ?, used_at = ?, used_as = 'register' WHERE id = ?", id, now(), tok.id);
    // Chat groups marked "everyone" take every new member in.
    run('INSERT OR IGNORE INTO chat_members (group_id, user_id) SELECT id, ? FROM chat_groups WHERE auto_join = 1', id);
    return getUser(id);
  });
  bus.emit('groups-changed', null); // so open chats show the new member
  return user;
}

// A member redeems a second code: its creator becomes their second sponsor.
export function vouch(user, code) {
  requireActive(user, t('redeem invites'));
  if (user.role === 'root') throw new UserError(t('Root does not need sponsors.'));
  return tx(() => {
    const sponsors = sponsorsOf(user.id);
    if (sponsors.length >= RULES.maxSponsors) throw new UserError(t('You already have {n} sponsors.', { n: RULES.maxSponsors }));
    const tok = checkToken(code);
    if (tok.creator_id === user.id) throw new UserError(t('You cannot use your own invite.'));
    if (sponsors.some(s => s.id === tok.creator_id)) throw new UserError(t('{name} already vouches for you. You need a code from someone else.', { name: tok.creator_name }));
    if (isBelow(user.id, tok.creator_id)) throw new UserError(t('{name} is below you in the invite tree, so their vouch would not protect you. Ask someone outside your branch.', { name: tok.creator_name }));
    run('INSERT INTO sponsors (user_id, sponsor_id, token_id, created_at) VALUES (?, ?, ?, ?)', user.id, tok.creator_id, tok.id, now());
    run("UPDATE tokens SET used_by = ?, used_at = ?, used_as = 'vouch' WHERE id = ?", user.id, now(), tok.id);
    log(user.id, 'vouch', tok.creator_id, sys('{sponsor} now vouches for {name}', { sponsor: tok.creator_name, name: user.name }));
    return tok.creator_name;
  });
}

// ---------------------------------------------------------------------------
// Strikes and bans
// ---------------------------------------------------------------------------
const newOutcome = () => ({ banned: [], collapsed: [], struck: [] });

// Tells the member and everyone directly linked to them in the invite tree (their sponsors and
// the people they invited) what happened. Texts are stored as phrases, shown in each reader's language.
const NOTICE = {
  strike: ['You got a strike ({n}/{max}): {reason}', '{name}, whom you vouched for, got a strike ({n}/{max}): {reason}', '{name}, who vouched for you, got a strike ({n}/{max}): {reason}'],
  timeban: ['You were time-banned until {date}: {reason}', '{name}, whom you vouched for, was time-banned until {date}: {reason}', '{name}, who vouched for you, was time-banned until {date}: {reason}'],
  ban: [null, '{name}, whom you vouched for, was banned: {reason}', '{name}, who vouched for you, was banned: {reason}'],
};
function tellLinked(u, kind, params) {
  const [self, toSponsor, toInvitee] = NOTICE[kind];
  const values = { name: u.name, ...params };
  const link = `/u/${encodeURIComponent(u.name)}`;
  if (self && u.status === 'active') serverSay(u.id, sys(self, values)); // lands in their server chat, with a notification
  for (const s of sponsorsOf(u.id)) if (s.status === 'active') notify(s.id, sys(toSponsor, values), link);
  for (const c of inviteesOf(u.id)) if (c.status === 'active') notify(c.id, sys(toInvitee, values), link);
}

// cause: for automatic strikes, { user, at } of the ban that caused them (so overturning that ban can take them back).
function addStrikeRow(uid, byId, reason, cause = null) {
  run('INSERT INTO strikes (user_id, given_by, reason, created_at, cause_user, cause_ban_at, cause_post) VALUES (?, ?, ?, ?, ?, ?, ?)',
    uid, byId ?? null, reason, now(), cause?.user ?? null, cause?.at ?? null, cause?.post ?? null);
  run('UPDATE users SET strikes = strikes + 1 WHERE id = ?', uid);
  const u = getUser(uid);
  tellLinked(u, 'strike', { n: u.strikes, max: strikeLimit(u.role), reason });
  return u.strikes;
}

function markBanned(uid, kind, reason, byId, causeId) {
  run(`UPDATE users SET status = 'banned', ban_kind = ?, ban_reason = ?, banned_at = ?, banned_by = ?, ban_cause = ?,
       timeban_until = NULL, timeban_reason = NULL WHERE id = ?`, kind, reason, now(), byId ?? null, causeId ?? null, uid);
  run('DELETE FROM sessions WHERE user_id = ?', uid);
  run("UPDATE posts SET status = 'rejected', mod_reason = ?, mod_at = ? WHERE author_id = ? AND status = 'pending'", sys('author banned'), now(), uid);
}

// Active users (not root) who have sponsors, but none of them is active any more.
const ORPHANS = `SELECT u.id, u.name, u.role FROM users u
  WHERE u.status = 'active' AND u.role <> 'root'
    AND EXISTS (SELECT 1 FROM sponsors s WHERE s.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM sponsors s JOIN users p ON p.id = s.sponsor_id WHERE s.user_id = u.id AND p.status = 'active')`;

// Permanently bans a user, collapses everyone who depended only on them, and gives a strike
// to each of their sponsors. A sponsor who reaches the strike limit is banned the same way.
function cascadeBan(targetId, actorId, reason, kind, out) {
  const queue = [{ id: targetId, reason, kind, cause: null }];
  while (queue.length) {
    const item = queue.shift();
    const u = getUser(item.id);
    if (!u || u.status !== 'active' || u.role === 'root') continue;
    markBanned(u.id, item.kind, item.reason, actorId, item.cause);
    log(actorId, 'ban', u.id, sys('{kind}: {reason}', { kind: sys(item.kind), reason: item.reason }));
    out.banned.push({ id: u.id, name: u.name, role: u.role, kind: item.kind, reason: item.reason });

    let collapsedHere = 0;
    for (;;) {
      const orphans = all(ORPHANS);
      if (!orphans.length) break;
      for (const o of orphans) {
        markBanned(o.id, 'collapse', sys('invite tree collapsed: {name} was banned', { name: u.name }), actorId, u.id);
        out.collapsed.push({ id: o.id, name: o.name, role: o.role, cause: u.name });
        collapsedHere++;
      }
    }
    if (collapsedHere) log(actorId, 'collapse', u.id, sys('{n} users collapsed under {name}', { n: collapsedHere, name: u.name }));
    tellLinked(getUser(u.id), 'ban', { reason: item.reason });

    for (const s of sponsorsOf(u.id)) {
      if (s.status !== 'active' || s.role === 'root') continue;
      const why = sys('invitee {name} was banned', { name: u.name });
      const total = addStrikeRow(s.id, null, why, { user: u.id, at: getUser(u.id).banned_at });
      out.struck.push({ id: s.id, name: s.name, role: s.role, total, limit: strikeLimit(s.role) });
      if (total >= strikeLimit(s.role)) {
        queue.push({ id: s.id, kind: 'strikes', reason: sys('{n} strikes (last: {reason})', { n: total, reason: why }), cause: u.id });
      }
    }
  }
}

function announce(out) {
  const ids = [...out.banned, ...out.collapsed].map(u => u.id);
  if (ids.length) bus.emit('banned', ids);
  flushNotices();
}

export function previewBan(actor, targetId) {
  const target = getUser(targetId);
  requirePunish(actor, target);
  try {
    return simulate(() => {
      const out = newOutcome();
      cascadeBan(target.id, actor.id, 'preview', 'direct', out);
      return out;
    });
  } finally {
    dropNotices(); // the preview was rolled back, its notices never existed
  }
}

export function banUser(actor, targetId, reason) {
  const target = getUser(targetId);
  requirePunish(actor, target);
  reason = cleanReason(reason);
  if (!reason) throw new UserError(t('Write a reason for the ban.'));
  const out = newOutcome();
  tx(() => cascadeBan(target.id, actor.id, reason, 'direct', out));
  announce(out);
  return out;
}

// post: the rejected post this strike comes with (an accepted appeal of the post takes the strike back too).
export function giveStrike(actor, targetId, reason, { post = null } = {}) {
  const target = getUser(targetId);
  requirePunish(actor, target);
  reason = cleanReason(reason);
  if (!reason) throw new UserError(t('Write a reason for the strike.'));
  const out = newOutcome();
  tx(() => {
    const total = addStrikeRow(target.id, actor.id, reason, post ? { post } : null);
    log(actor.id, 'strike', target.id, reason);
    out.struck.push({ id: target.id, name: target.name, role: target.role, total, limit: strikeLimit(target.role) });
    if (total >= strikeLimit(target.role)) cascadeBan(target.id, actor.id, sys('{n} strikes (last: {reason})', { n: total, reason }), 'strikes', out);
  });
  announce(out);
  return out;
}

// A strike from auto-moderation (nobody behind it). Staff are never struck automatically.
export function autoStrike(targetId, reason) {
  const target = getUser(targetId);
  if (!target || target.status !== 'active' || isStaff(target)) return null;
  const out = newOutcome();
  tx(() => {
    const total = addStrikeRow(target.id, null, reason);
    log(null, 'strike', target.id, reason);
    out.struck.push({ id: target.id, name: target.name, role: target.role, total, limit: strikeLimit(target.role) });
    if (total >= strikeLimit(target.role)) cascadeBan(target.id, null, sys('{n} strikes (last: {reason})', { n: total, reason }), 'strikes', out);
  });
  announce(out);
  return out;
}

export function removeStrike(actor, strikeId) {
  if (!can(actor, 'unban')) throw new UserError(t('Only root, or a senior admin with that power, can remove strikes.'), 403);
  return tx(() => {
    const s = get('SELECT * FROM strikes WHERE id = ? AND removed = 0', Number(strikeId));
    if (!s) throw new UserError(t('No such strike.'));
    if (s.user_id === actor.id) throw new UserError(t('You cannot remove your own strikes.'), 403);
    if (getUser(s.user_id)?.role === 'senior' && !isRoot(actor)) throw new UserError(t('Only root can change the strikes of a senior admin.'), 403);
    run('UPDATE strikes SET removed = 1 WHERE id = ?', s.id);
    run('UPDATE users SET strikes = MAX(0, strikes - 1) WHERE id = ?', s.user_id);
    log(actor.id, 'unstrike', s.user_id, s.reason);
    // If that strike is what banned them, the ban goes too.
    liftStrikeBanIfUnder(actor, s.user_id, []);
    return s.user_id;
  });
}

// ---------------------------------------------------------------------------
// Undoing bans
// ---------------------------------------------------------------------------
const reactivate = uid => run(`UPDATE users SET status = 'active', ban_kind = NULL, ban_reason = NULL, banned_at = NULL,
  banned_by = NULL, ban_cause = NULL WHERE id = ?`, uid);

// Brings back people whose branch collapsed because of one of `startIds` (or of someone brought back
// with them), or whom one of those vouches for, as long as they have an active sponsor again.
function restoreBranch(actor, startIds, restored, byName) {
  const backIds = new Set(startIds);
  for (;;) {
    const back = all(`SELECT u.id, u.name, u.role, u.ban_cause FROM users u WHERE u.status = 'banned' AND u.ban_kind = 'collapse'
      AND EXISTS (SELECT 1 FROM sponsors s JOIN users p ON p.id = s.sponsor_id WHERE s.user_id = u.id AND p.status = 'active')`)
      .filter(b => b.role !== 'senior' || isRoot(actor)) // only root brings back senior admins
      .filter(b => backIds.has(b.ban_cause) || all('SELECT sponsor_id FROM sponsors WHERE user_id = ?', b.id).some(s => backIds.has(s.sponsor_id)));
    if (!back.length) break;
    for (const b of back) {
      reactivate(b.id);
      backIds.add(b.id);
      restored.push(b.name);
      log(actor.id, 'unban', b.id, sys("restored with {name}'s tree", { name: byName }));
    }
  }
}

// A member banned for reaching the strike limit comes back once they are under it again.
function liftStrikeBanIfUnder(actor, uid, restored) {
  const u = getUser(uid);
  if (!u || u.status !== 'banned' || u.ban_kind !== 'strikes' || u.strikes >= strikeLimit(u.role)) return;
  if (u.role === 'senior' && !isRoot(actor)) return;
  const at = u.banned_at;
  reactivate(u.id);
  restored.push(u.name);
  log(actor.id, 'unban', u.id, sys('back under the strike limit'));
  restoreBranch(actor, [u.id], restored, u.name);
  undoAutoStrikes(actor, u.id, at, restored);
}

// Takes back the automatic strikes one ban gave to sponsors (and what those strikes caused in turn).
function undoAutoStrikes(actor, causeId, causeAt, restored) {
  if (!causeAt) return;
  for (const s of all('SELECT * FROM strikes WHERE cause_user = ? AND cause_ban_at = ? AND removed = 0', causeId, causeAt)) {
    run('UPDATE strikes SET removed = 1 WHERE id = ?', s.id);
    run('UPDATE users SET strikes = MAX(0, strikes - 1) WHERE id = ?', s.user_id);
    log(actor.id, 'unstrike', s.user_id, s.reason);
    liftStrikeBanIfUnder(actor, s.user_id, restored);
  }
}

// A ban that was a mistake (an accepted appeal): unban with the tree (unbanning also takes back the strikes it gave).
export const overturnBan = (actor, targetId) => unbanUser(actor, targetId, true);

// An accepted appeal of a ban that was already lifted: the strikes it gave the sponsors still go.
export function undoBanStrikes(actor, uid, bannedAt) {
  const restored = [];
  tx(() => undoAutoStrikes(actor, uid, bannedAt, restored));
  return restored;
}

// Time bans: read-only for a while. They never collapse the tree and give nobody a strike.
export function timeBan(actor, targetId, hours, reason) {
  const target = getUser(targetId);
  requirePunish(actor, target);
  hours = Number(hours);
  if (!(hours > 0 && hours <= 24 * 366)) throw new UserError(t('Pick a duration.'));
  reason = cleanReason(reason);
  if (!reason) throw new UserError(t('Write a reason for the time ban.'));
  const until = now() + hours * 3600e3;
  run('UPDATE users SET timeban_until = ?, timeban_reason = ? WHERE id = ?', until, reason, target.id);
  log(actor.id, 'timeban', target.id, sys('until {date}: {reason}', { date: fmtDate(until), reason }));
  tellLinked(getUser(target.id), 'timeban', { date: fmtDate(until), reason });
  flushNotices();
  bus.emit('user-changed', target.id);
}

export function liftTimeBan(actor, targetId) {
  const target = getUser(targetId);
  requirePunish(actor, target);
  run('UPDATE users SET timeban_until = NULL, timeban_reason = NULL WHERE id = ?', target.id);
  log(actor.id, 'untimeban', target.id, null);
  bus.emit('user-changed', target.id);
}

// Chat timeout: an admin stops someone writing in chat for a while (reading still works).
export const TIMEOUTS = [5, 15, 60, 360, 1440, 10080]; // minutes
export function chatTimeout(actor, targetId, minutes, reason) {
  const target = getUser(targetId);
  if (!target) throw new UserError(t('No such user.'), 404);
  if (target.status === 'deleted') throw new UserError(t('This account was deleted.'));
  if (!canPunish(actor, target)) throw new UserError(t('You are not allowed to do that to this user.'), 403);
  minutes = Number(minutes);
  if (!TIMEOUTS.includes(minutes)) throw new UserError(t('Pick a duration.'));
  reason = cleanReason(reason);
  const until = Math.max(now() + minutes * 60e3, target.chat_muted_until || 0);
  run('UPDATE users SET chat_muted_until = ? WHERE id = ?', until, target.id);
  log(actor.id, 'chat timeout', target.id, sys('until {date}: {reason}', { date: fmtDate(until), reason: reason || '—' }));
  serverSay(target.id, reason ? sys('An admin muted you in chat until {date}: {reason}', { date: fmtDate(until), reason })
    : sys('An admin muted you in chat until {date}.', { date: fmtDate(until) }));
  flushNotices();
  bus.emit('user-changed', target.id);
  return until;
}

export function liftChatMute(actor, targetId) {
  const target = getUser(targetId);
  if (target?.status === 'deleted') throw new UserError(t('This account was deleted.'));
  if (!target || !canPunish(actor, target)) throw new UserError(t('You are not allowed to do that to this user.'), 403);
  run('UPDATE users SET chat_muted_until = NULL WHERE id = ?', target.id);
  log(actor.id, 'unmute', target.id, null);
  bus.emit('user-changed', target.id);
}

// Root can undo a ban. Strikes are cleared. If nobody active vouches for the user any more,
// root becomes their sponsor. Optionally brings back everyone who collapsed and now has an active sponsor again.
export function unbanUser(actor, targetId, restoreTree) {
  if (!can(actor, 'unban')) throw new UserError(t('Only root, or a senior admin with that power, can unban.'), 403);
  const target = getUser(targetId);
  if (!target || target.status !== 'banned') throw new UserError(t('That user is not banned.'));
  if (target.role === 'senior' && !isRoot(actor)) throw new UserError(t('Only root can unban a senior admin.'), 403);
  const restored = [target.name];
  const bannedAt = target.banned_at;
  tx(() => {
    reactivate(target.id);
    run('UPDATE users SET strikes = 0 WHERE id = ?', target.id);
    run('UPDATE strikes SET removed = 1 WHERE user_id = ?', target.id);
    // The sponsors' strikes for this ban go with it (and any strike ban they caused), so such a sponsor is back first.
    undoAutoStrikes(actor, target.id, bannedAt, restored);
    if (!sponsorsOf(target.id).some(s => s.status === 'active')) {
      // The unbanning admin vouches for them, unless that admin sits below them in the tree (that would be a loop): then root does.
      const sponsor = isBelow(target.id, actor.id) ? get("SELECT id FROM users WHERE role = 'root'").id : actor.id;
      run('INSERT OR IGNORE INTO sponsors (user_id, sponsor_id, created_at) VALUES (?, ?, ?)', target.id, sponsor, now());
    }
    log(actor.id, 'unban', target.id, null);
    if (restoreTree) restoreBranch(actor, [target.id], restored, target.name);
  });
  return restored;
}

// Root sets any role (and a senior admin's powers). A senior admin with the "admins" power
// can turn members into admins and back, but cannot touch senior admins.
export function setRole(actor, targetId, role, perms = []) {
  const target = getUser(targetId);
  if (!target || target.role === 'root') throw new UserError(t('Cannot change this user.'));
  if (!['user', 'admin', 'senior'].includes(role)) throw new UserError(t('Unknown role.'));
  if (target.status === 'deleted') throw new UserError(t('This account was deleted.'));
  if (target.status !== 'active') throw new UserError(t('{name} is already banned.', { name: target.name }));
  const byRoot = isRoot(actor);
  if (!byRoot && !(can(actor, 'admins') && role !== 'senior' && target.role !== 'senior' && target.id !== actor.id)) {
    throw new UserError(t('You are not allowed to give or take this role.'), 403);
  }
  const kept = role === 'senior' ? JSON.stringify(perms.filter(p => PERMS.includes(p))) : null;
  run('UPDATE users SET role = ?, perms = ? WHERE id = ?', role, kept, target.id);
  const action = role === 'user' ? 'demote' : role === 'senior' ? 'senior' : 'promote';
  log(actor.id, action, target.id, role === 'senior' ? sys('@list', permsOf({ perms: kept }).map(p => sys(PERM_NAMES[p]))) : null);
  bus.emit('user-changed', target.id);
  bus.emit('groups-changed', null); // the "all chats" power changes which groups they see
}

// ---------------------------------------------------------------------------
// The whole invite tree, for the tree page.
// ---------------------------------------------------------------------------
export function inviteTree({ includeBanned }) {
  const users = all('SELECT id, name, role, status, strikes, ban_kind, timeban_until, created_at FROM users ORDER BY id');
  const byId = new Map(users.map(u => [u.id, { ...u, sponsors: [], children: [] }]));
  for (const e of all('SELECT user_id, sponsor_id FROM sponsors ORDER BY created_at')) {
    const u = byId.get(e.user_id), s = byId.get(e.sponsor_id);
    if (u && s && s.status !== 'deleted') u.sponsors.push(s); // a deleted account vouches for nobody any more
  }
  const visible = u => u.status === 'active' || (includeBanned && u.status === 'banned');
  const roots = [];
  for (const u of byId.values()) {
    if (!visible(u)) continue;
    // Shown under the first sponsor that is still visible; the others are listed as extra vouches.
    const parent = u.sponsors.find(visible);
    u.parentId = parent?.id ?? null;
    if (parent) parent.children.push(u);
    else roots.push(u);
  }
  roots.sort((a, b) => (a.role === 'root' ? -1 : b.role === 'root' ? 1 : a.id - b.id));
  return roots;
}
