import { get, all, run, insert, tx } from './db.js';
import { config } from './config.js';
import { UserError, now, fmtDate } from './util.js';
import { t, sys } from './i18n.js';
import { can, canPunish, getUser, isTimeBanned, isStaff, removeStrike, overturnBan, undoBanStrikes, liftTimeBan, log, sponsorsOf } from './trust.js';
import { flushNotices } from './notify.js';
import { serverSay } from './serverchat.js';

// From config.txt: after a rejection the same thing can be appealed again this many days later; appeals a day;
// how long a rejected post can be appealed (it stays stored, so it need not be written again).
const AGAIN_DAYS = config.appeals.againDays;
const PER_DAY = config.appeals.perDay;
const DAY = 864e5;
export const POST_APPEAL_DAYS = config.appeals.postDays;

// A rejected post that can still come back: a reply only while its thread is up.
const REJECTED_POST = `SELECT p.* FROM posts p WHERE p.status = 'rejected'
  AND (p.thread_id IS NULL OR (SELECT t.status FROM posts t WHERE t.id = p.thread_id) = 'approved')`;
export const rejectedPost = id => get(`${REJECTED_POST} AND p.id = ?`, Number(id) || 0);
const strikeOfPost = id => get('SELECT * FROM strikes WHERE cause_post = ? AND removed = 0', id);

// Text of an appeal or an answer: line breaks kept, nothing else.
const clean = (s, max) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

// `ref` names one punishment: the strike's id, or when the ban / time ban was given (so a new one is a new item).
function lastAppeal(uid, kind, ref) {
  return get('SELECT * FROM appeals WHERE user_id = ? AND kind = ? AND ref = ? ORDER BY id DESC LIMIT 1', uid, kind, ref);
}

// Why this punishment cannot be appealed right now (null = it can).
function blockedBy(last) {
  if (last?.status === 'open') return t('Your appeal is waiting for an answer.');
  if (last?.status === 'rejected' && last.decided_at > now() - AGAIN_DAYS * DAY) {
    return t('Rejected. You can appeal again from {date}.', { date: fmtDate(last.decided_at + AGAIN_DAYS * DAY) });
  }
  return null;
}

// What a member can appeal: their ban, or their time ban and each strike they still have.
export function appealable(user) {
  const items = [];
  if (user.status === 'banned') {
    items.push({ kind: 'ban', ref: user.banned_at, reason: user.ban_reason, banKind: user.ban_kind, at: user.banned_at });
  } else {
    if (isTimeBanned(user)) items.push({ kind: 'timeban', ref: user.timeban_until, reason: user.timeban_reason, until: user.timeban_until });
    for (const s of all('SELECT * FROM strikes WHERE user_id = ? AND removed = 0 ORDER BY id', user.id)) {
      items.push({ kind: 'strike', ref: s.id, reason: s.reason, at: s.created_at });
    }
    for (const p of all(`${REJECTED_POST} AND p.author_id = ? AND p.mod_at > ? ORDER BY p.id DESC LIMIT 20`, user.id, now() - POST_APPEAL_DAYS * DAY)) {
      items.push({ kind: 'post', ref: p.id, reason: p.mod_reason, at: p.mod_at, post: p });
    }
  }
  for (const it of items) it.blocked = blockedBy(lastAppeal(user.id, it.kind, it.ref));
  return items;
}

export function createAppeal(user, kind, ref, text) {
  if (!user) throw new UserError(t('You need to log in first.'), 401);
  const item = appealable(user).find(it => it.kind === kind && it.ref === Number(ref));
  if (!item) throw new UserError(t('There is nothing to appeal here any more.'));
  if (item.blocked) throw new UserError(item.blocked);
  text = clean(text, 2000);
  if (text.length < 10) throw new UserError(t('Explain in a few sentences why the decision is wrong.'));
  if (get('SELECT COUNT(*) AS n FROM appeals WHERE user_id = ? AND created_at > ?', user.id, now() - DAY).n >= PER_DAY) {
    throw new UserError(t('Too many appeals today. Try again tomorrow.'), 429);
  }
  return insert('INSERT INTO appeals (user_id, kind, ref, about, text, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    user.id, kind, item.ref, item.reason ?? null, text, now());
}

// Does the punishment the appeal is about still stand?
export function stillStands(a, target = getUser(a.user_id)) {
  if (!target) return false;
  if (a.kind === 'ban') return target.status === 'banned' && target.banned_at === a.ref;
  if (a.kind === 'timeban') return target.status === 'active' && isTimeBanned(target) && target.timeban_until === a.ref;
  if (a.kind === 'post') return rejectedPost(a.ref)?.author_id === a.user_id;
  return !!get('SELECT 1 FROM strikes WHERE id = ? AND user_id = ? AND removed = 0', a.ref, a.user_id);
}

// Lifting bans and strikes needs the "unban" power; lifting a time ban, the right to punish that member.
export function mayDecide(actor, a, target = getUser(a.user_id)) {
  if (!actor || !target || actor.id === target.id) return false;
  if (target.role === 'senior' && actor.role !== 'root') return false; // senior admins: root decides
  // A rejected post: any admin, unless a strike came with it (taking that back needs the unban power).
  if (a.kind === 'post') return isStaff(actor) && (!strikeOfPost(a.ref) || can(actor, 'unban'));
  // Whoever vouches for the member would clear their own automatic strike by accepting: root decides then.
  if (actor.role !== 'root' && a.kind === 'ban' && sponsorsOf(target.id).some(s => s.id === actor.id)) return false;
  return a.kind === 'timeban' ? canPunish(actor, target) : can(actor, 'unban');
}

export function decideAppeal(actor, id, accept, answer) {
  const a = get("SELECT * FROM appeals WHERE id = ? AND status = 'open'", Number(id) || 0);
  if (!a) throw new UserError(t('This appeal was already answered.'));
  const target = getUser(a.user_id);
  if (!mayDecide(actor, a, target)) throw new UserError(t('You are not allowed to decide this appeal.'), 403);
  answer = clean(answer, 1000);
  if (!accept && !answer) throw new UserError(t('Write why the appeal is rejected: the member will see it.'));
  tx(() => {
    if (accept && stillStands(a, target)) {
      if (a.kind === 'ban') overturnBan(actor, target.id);
      else if (a.kind === 'strike') removeStrike(actor, a.ref);
      else if (a.kind === 'post') restorePost(actor, a.ref);
      else liftTimeBan(actor, target.id);
    } else if (accept && a.kind === 'ban') {
      undoBanStrikes(actor, target.id, a.ref); // lifted already (an unban): the strikes it gave still go
    }
    run('UPDATE appeals SET status = ?, answer = ?, decided_by = ?, decided_at = ? WHERE id = ?',
      accept ? 'accepted' : 'rejected', answer || null, actor.id, now(), a.id);
    log(actor.id, accept ? 'appeal accepted' : 'appeal rejected', target.id, answer || null);
    const text = accept
      ? (answer ? sys('Your appeal was accepted: {answer}', { answer }) : sys('Your appeal was accepted.'))
      : sys('Your appeal was rejected: {answer}', { answer });
    serverSay(target.id, text);
  });
  flushNotices();
}

// The rejection was a mistake: the post is shown again and a strike given with it goes. Replies that were
// rejected together with an opening post go back to the approval queue.
function restorePost(actor, id) {
  const p = rejectedPost(id);
  if (!p) return;
  run("UPDATE posts SET status = 'approved', mod_by = ?, mod_at = ?, mod_reason = NULL WHERE id = ?", actor.id, now(), p.id);
  if (!p.thread_id) {
    run("UPDATE posts SET status = 'pending', mod_by = NULL, mod_at = NULL, mod_reason = NULL WHERE thread_id = ? AND status = 'rejected' AND mod_at = ?", p.id, p.mod_at);
  }
  const s = strikeOfPost(p.id);
  if (s) removeStrike(actor, s.id);
  log(actor.id, 'approve', p.author_id, sys('post No.{id} (appeal)', { id: p.id }));
}

export const openAppealCount = () => get("SELECT COUNT(*) AS n FROM appeals WHERE status = 'open'").n;
export const appealsOf = uid => all('SELECT * FROM appeals WHERE user_id = ? ORDER BY id DESC LIMIT 50', uid);
export const openAppeals = () => all(`SELECT a.*, u.name, u.role, u.status AS user_status FROM appeals a JOIN users u ON u.id = a.user_id
  WHERE a.status = 'open' ORDER BY a.id`);
export const decidedAppeals = () => all(`SELECT a.*, u.name, u.role, d.name AS decider_name, d.role AS decider_role FROM appeals a
  JOIN users u ON u.id = a.user_id LEFT JOIN users d ON d.id = a.decided_by WHERE a.status <> 'open' ORDER BY a.decided_at DESC LIMIT 30`);
