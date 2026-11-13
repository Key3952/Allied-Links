import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { get, all, run, insert, tx } from './db.js';
import { config } from './config.js';
import { UserError, now, fmtDate, parseCookies, noControl } from './util.js';
import { t, N, withLang, pickLang, sys, shown } from './i18n.js';
import { bus } from './events.js';
import { sessionFromCookieHeader, sessionAlive } from './auth.js';
import { getUser, isStaff, isTimeBanned, can, log, canPunish, chatTimeout, TIMEOUTS } from './trust.js';
import { checkChatMessage, addViolation, isChatMuted, bannedWordIn } from './automod.js';
import { createReport } from './reports.js';
import { newestUnread } from './notify.js';
import { touchOnline } from './profile.js';
import { getSite } from './settings.js';
import { recordAccess } from './retention.js';
import { mayRemovePostOf } from './posts.js';

const MAX_MESSAGE = 2000;
// Voice is peer-to-peer: everyone sends audio to everyone, so rooms stay smallish (size in the site settings).
const roomSize = () => Math.max(2, Math.min(25, getSite().voiceRoomSize || 12));
const MAX_PINS = 20;
export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '👎'];
const MAX_REACTIONS = 2; // per person per message

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
const conns = new Map();  // cid -> connection
const byUser = new Map(); // user id -> Set<connection>
const voice = new Map();  // group id -> [{ id, members: Map<cid, { uid, name, muted }> }]
let seq = 0, roomSeq = 0;

export function canAccessGroup(user, gid) {
  if (!user || !gid) return false;
  const g = get('SELECT visibility FROM chat_groups WHERE id = ?', gid);
  if (!g) return false;
  if (g.visibility === 'staff') return isStaff(user); // the admins' chat: every admin, and only admins
  if (can(user, 'all_chats')) return true;
  return !!get('SELECT 1 FROM chat_members WHERE group_id = ? AND user_id = ?', gid, user.id);
}

const STAFF_IDS = "SELECT id FROM users WHERE role IN ('admin', 'senior', 'root') AND status = 'active'";

// Open groups this member has not joined: they can join them themselves.
export const openGroupsFor = user => all(`SELECT g.id, g.name, (SELECT COUNT(*) FROM chat_members m WHERE m.group_id = g.id) AS n
  FROM chat_groups g WHERE g.visibility = 'open' AND g.id NOT IN (SELECT group_id FROM chat_members WHERE user_id = ?) ORDER BY g.name`, user.id);

export function joinGroup(user, gid) {
  requireCanChat(user);
  const g = get('SELECT * FROM chat_groups WHERE id = ?', Number(gid) || 0);
  if (!g || g.visibility !== 'open') throw new UserError(t('This group cannot be joined.'));
  run('INSERT OR IGNORE INTO chat_members (group_id, user_id) VALUES (?, ?)', g.id, user.id);
  // The history before joining is not "unread".
  run(`INSERT OR IGNORE INTO chat_reads (user_id, group_id, last_read)
    VALUES (?, ?, (SELECT COALESCE(MAX(id), 0) FROM messages WHERE group_id = ?))`, user.id, g.id, g.id);
  bus.emit('groups-changed', [user.id, ...audience(g.id)]);
}

export function leaveGroup(user, gid) {
  const g = get('SELECT * FROM chat_groups WHERE id = ?', Number(gid) || 0);
  if (!g || g.visibility === 'staff') throw new UserError(t('You cannot leave this group.'));
  if (!run('DELETE FROM chat_members WHERE group_id = ? AND user_id = ?', g.id, user.id).changes) throw new UserError(t('You are not in this group.'));
  bus.emit('groups-changed', [user.id, ...audience(g.id)]);
}

// Ids of the groups this member can open.
export const groupIdsFor = user => all(`SELECT id FROM chat_groups WHERE ? OR (visibility = 'staff' AND ?)
  OR (visibility <> 'staff' AND id IN (SELECT group_id FROM chat_members WHERE user_id = ?))`,
can(user, 'all_chats') ? 1 : 0, isStaff(user) ? 1 : 0, user.id).map(r => r.id);

// What a member has read in a group. Before their first visit, everything older than their account counts as read.
function readState(user, gid) {
  const row = get('SELECT last_read FROM chat_reads WHERE user_id = ? AND group_id = ?', user.id, gid);
  const lastRead = row ? row.last_read
    : get('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE group_id = ? AND created_at <= ?', gid, user.created_at).id;
  const unread = get('SELECT COUNT(*) AS n FROM messages WHERE group_id = ? AND id > ? AND deleted = 0 AND pending = 0 AND author_id <> ?',
    gid, lastRead, user.id).n;
  return { lastRead, unread };
}

function groupsFor(user) {
  const ids = groupIdsFor(user);
  if (!ids.length) return [];
  const groups = all(`SELECT id, name, visibility, auto_join FROM chat_groups WHERE id IN (${ids.map(() => '?').join(',')})
    ORDER BY (visibility = 'staff') DESC, name`, ...ids);
  return groups.map(g => {
    const members = g.visibility === 'staff'
      ? all(`SELECT id, name, role FROM users WHERE id IN (${STAFF_IDS}) ORDER BY name`)
      : all(`SELECT u.id, u.name, u.role FROM chat_members m JOIN users u ON u.id = m.user_id
        WHERE m.group_id = ? AND u.status = 'active' ORDER BY u.name`, g.id);
    return {
      id: g.id,
      name: g.name,
      visibility: g.visibility,
      everyone: !!g.auto_join,
      member: g.visibility === 'staff' || members.some(m => m.id === user.id),
      ...readState(user, g.id),
      members,
    };
  });
}

const publicMe = u => ({
  voice: getSite().voiceEnabled !== false,
  id: u.id, name: u.name, role: u.role, staff: isStaff(u), timebanned: isTimeBanned(u),
  mutedUntil: isChatMuted(u) ? u.chat_muted_until : null, timeouts: isStaff(u) ? TIMEOUTS : undefined,
});

// Everyone who can see a group: its members, root, and senior admins with the "all chats" power.
function audience(gid) {
  if (get('SELECT visibility FROM chat_groups WHERE id = ?', gid)?.visibility === 'staff') return all(STAFF_IDS).map(r => r.id);
  const ids = all('SELECT user_id FROM chat_members WHERE group_id = ?', gid).map(r => r.user_id);
  for (const u of all("SELECT id, role, perms FROM users WHERE role IN ('root', 'senior') AND status = 'active'")) {
    if (can(u, 'all_chats')) ids.push(u.id);
  }
  return ids;
}

function sendTo(c, obj) {
  if (c.ws.readyState === 1) c.ws.send(JSON.stringify(obj));
}
function sendToUsers(uids, obj) {
  const data = JSON.stringify(obj);
  for (const uid of new Set(uids)) {
    for (const c of byUser.get(uid) || []) if (c.ws.readyState === 1) c.ws.send(data);
  }
}
const broadcastGroup = (gid, obj) => sendToUsers(audience(gid), obj);
// A message whose file waits for approval: only its author and the admins among the group's audience see it.
function sendPending(gid, authorId, obj) {
  const staff = new Set(all("SELECT id FROM users WHERE role IN ('admin', 'senior', 'root') AND status = 'active'").map(r => r.id));
  sendToUsers([authorId, ...audience(gid).filter(id => staff.has(id))], obj);
}
// A notice in the language of the person it goes to.
const notice = (c, key) => withLang(c.lang, () => t(key));

function freshUser(c) {
  if (!sessionAlive(c.sess)) {
    c.ws.close(4001, 'logged out');
    throw new UserError(t('You were logged out.'));
  }
  const u = getUser(c.uid);
  if (!u || u.status !== 'active') {
    c.ws.close(4001, 'banned');
    throw new UserError(t('Your account is banned.'));
  }
  return u;
}

// ---------------------------------------------------------------------------
// Messages as the browser sees them
// ---------------------------------------------------------------------------
const MSG_SELECT = `SELECT m.*, u.id AS uid, u.name, u.role, f.file AS f_file, f.kind AS f_kind, f.name AS f_name, f.size AS f_size
  FROM messages m JOIN users u ON u.id = m.author_id LEFT JOIN chat_files f ON f.id = m.file_id`;

export function reactionsFor(ids) {
  const map = new Map();
  if (!ids.length) return map;
  const rows = all(`SELECT r.message_id, r.emoji, u.id, u.name FROM reactions r JOIN users u ON u.id = r.user_id
    WHERE r.message_id IN (${ids.map(() => '?').join(',')}) ORDER BY r.created_at`, ...ids);
  for (const r of rows) {
    if (!map.has(r.message_id)) map.set(r.message_id, []);
    const list = map.get(r.message_id);
    let entry = list.find(x => x.e === r.emoji);
    if (!entry) list.push((entry = { e: r.emoji, users: [] }));
    entry.users.push({ id: r.id, name: r.name });
  }
  return map;
}

// ">>123" in a chat message marks wall post No.123: the browser shows a small card for it.
const REF_RE = />>(\d{1,10})/g;
function postRefs(body) {
  const ids = [...new Set([...String(body || '').matchAll(REF_RE)].map(x => Number(x[1])))].slice(0, 5);
  if (!ids.length) return undefined;
  const refs = {};
  for (const p of all(`SELECT p.id, p.thread_id, p.subject, p.body, p.image, p.thumb, w.slug FROM posts p JOIN walls w ON w.id = p.wall_id
    WHERE p.status = 'approved' AND p.id IN (${ids.map(() => '?').join(',')})`, ...ids)) {
    refs[p.id] = { slug: p.slug, thread: p.thread_id || p.id, subject: p.subject || '', text: String(p.body || '').slice(0, 140),
      thumb: p.thumb ? `/img/${p.thumb}` : p.image && /\.(jpg|png|gif|webp)$/.test(p.image) ? `/img/${p.image}` : null };
  }
  return refs;
}

export const msgOut = (m, reactions) => ({
  id: m.id, group: m.group_id, body: m.body, at: m.created_at, edited: !!m.edited_at, pinned: !!m.pinned_at,
  author: { id: m.uid, name: m.name, role: m.role }, reactions: reactions?.get(m.id) || [],
  file: m.f_file ? { url: `/chatfile/${m.f_file}`, kind: m.f_kind, name: m.f_name, size: m.f_size } : null, pending: !!m.pending,
  refs: postRefs(m.body),
});

// Messages waiting for approval are shown only to their author and to admins.
export function messagesBefore(gid, before, limit = 50, viewer = null) {
  const rows = all(`${MSG_SELECT} WHERE m.group_id = ? AND m.deleted = 0 AND m.id < ? AND (m.pending = 0 OR m.author_id = ? OR ?)
    ORDER BY m.id DESC LIMIT ?`, gid, before, viewer?.id ?? 0, isStaff(viewer) ? 1 : 0, limit + 1);
  const page = rows.slice(0, limit).reverse();
  const reactions = reactionsFor(page.map(m => m.id));
  return { more: rows.length > limit, messages: page.map(m => msgOut(m, reactions)) };
}

export const pinsOf = gid => all(`${MSG_SELECT} WHERE m.group_id = ? AND m.deleted = 0 AND m.pending = 0 AND m.pinned_at IS NOT NULL
  ORDER BY m.pinned_at DESC`, gid).map(m => msgOut(m));
const broadcastPins = gid => broadcastGroup(gid, { t: 'pins', group: gid, pins: pinsOf(gid) });

const loadMessage = mid => get(`${MSG_SELECT} WHERE m.id = ?`, (typeof mid === 'number' || typeof mid === 'string') ? Number(mid) || 0 : 0);
const groupName = gid => get('SELECT name FROM chat_groups WHERE id = ?', gid)?.name || '?';

function requireCanChat(user) {
  if (isTimeBanned(user)) throw new UserError(t('You are time-banned and cannot send messages.'));
  if (isChatMuted(user)) throw new UserError(t('You are muted in chat until {date}.', { date: fmtDate(user.chat_muted_until) }));
}

const cleanBody = body => (typeof body === 'string' ? noControl(body).replace(/\r\n?/g, '\n').trim() : '');

// A blocked message counts towards an automatic mute.
function block(c, user, reason) {
  addViolation(user);
  sendTo(c, { t: 'err', msg: t('Message blocked by auto-moderation: {reason}.', { reason }) });
}

// Before a file is even stored: can this member write, is the caption fine, and are they not flooding the queue?
const lastUpload = new Map();
export function checkBeforeUpload(user, caption) {
  requireCanChat(user);
  if (isStaff(user)) return;
  const text = cleanBody(caption).slice(0, MAX_MESSAGE);
  if (text) {
    const blocked = checkChatMessage(user, text);
    if (blocked) { addViolation(user); throw new UserError(t('Message blocked by auto-moderation: {reason}.', { reason: blocked })); }
  }
  const recent = (lastUpload.get(user.id) || []).filter(x => now() - x < 60e3);
  if (recent.length >= 6) throw new UserError(t('Wait a few seconds between files.'), 429);
  if (get("SELECT COUNT(*) AS n FROM chat_files WHERE uploader_id = ? AND status = 'pending'", user.id).n >= 5) {
    throw new UserError(t('You already have {n} files waiting for an admin. Wait until they are checked.', { n: 5 }), 429);
  }
  lastUpload.set(user.id, [...recent, now()]);
}

// A message with a file (uploaded over HTTP, or picked from the library).
// uploaded: the member just sent these very bytes (and the caption was already checked).
export function postFileMessage(user, gid, fileId, body, { uploaded = false, ip = '' } = {}) {
  requireCanChat(user);
  if (!canAccessGroup(user, gid)) throw new UserError(t('You are not in this group.'));
  const f = get('SELECT * FROM chat_files WHERE id = ?', fileId);
  const mine = f && (uploaded || f.uploader_id === user.id || isStaff(user));
  if (!f || f.status === 'rejected' || (f.status === 'pending' && !mine)) throw new UserError(t('That file is not available.'));
  if (f.status === 'approved' && !mine) {
    // Only files already seen in one of your groups can be re-sent.
    const ids = groupIdsFor(user);
    if (!get(`SELECT 1 FROM messages WHERE file_id = ? AND deleted = 0 AND group_id IN (${ids.map(() => '?').join(',') || 'NULL'}) LIMIT 1`, f.id, ...ids)) {
      throw new UserError(t('That file is not available.'));
    }
  }
  const text = cleanBody(body).slice(0, MAX_MESSAGE);
  if (text && !uploaded) {
    const blocked = checkChatMessage(user, text);
    if (blocked) { addViolation(user); throw new UserError(t('Message blocked by auto-moderation: {reason}.', { reason: blocked })); }
  }
  const pending = f.status === 'pending' ? 1 : 0;
  const id = insert('INSERT INTO messages (group_id, author_id, body, created_at, file_id, pending) VALUES (?, ?, ?, ?, ?, ?)',
    gid, user.id, text, now(), f.id, pending);
  recordAccess(user.id, ip, 'file', String(id));
  const msg = msgOut(loadMessage(id));
  if (pending) sendPending(gid, user.id, { t: 'msg', msg });
  else broadcastGroup(gid, { t: 'msg', msg });
  return msg;
}

// ---------------------------------------------------------------------------
// Message actions. Delete and pin are also used from the admin chat history page.
// ---------------------------------------------------------------------------
export function deleteMessage(user, id) {
  const m = loadMessage(id);
  if (!m || m.deleted) throw new UserError(t('That message is already gone.'));
  const own = m.author_id === user.id;
  if (!own && !isStaff(user)) throw new UserError(t('You can only delete your own messages.'));
  if (!own && !mayRemovePostOf(user, getUser(m.author_id))) throw new UserError(t('You are not allowed to do that to this user.'), 403);
  if (own && !isStaff(user) && !canAccessGroup(user, m.group_id)) throw new UserError(t('You are not in this group.'));
  run('UPDATE messages SET deleted = 1, deleted_by = ?, deleted_at = ?, pinned_at = NULL, pinned_by = NULL WHERE id = ?', user.id, now(), m.id);
  if (!own) log(user.id, 'msgdelete', m.author_id, sys('message in {group}: {text}', { group: groupName(m.group_id), text: m.body.slice(0, 120) }));
  broadcastGroup(m.group_id, { t: 'del', group: m.group_id, id: m.id });
  if (m.pinned_at) broadcastPins(m.group_id);
}

export function setPinned(user, id, on) {
  if (!isStaff(user)) throw new UserError(t('Only admins can pin messages.'));
  const m = loadMessage(id);
  if (!m || m.deleted) throw new UserError(t('That message is already gone.'));
  if (m.pending) throw new UserError(t('This message is still waiting for approval.'));
  if (on && !m.pinned_at) {
    const n = get('SELECT COUNT(*) AS n FROM messages WHERE group_id = ? AND deleted = 0 AND pinned_at IS NOT NULL', m.group_id).n;
    if (n >= MAX_PINS) throw new UserError(t('A group can have at most {n} pinned messages. Unpin one first.', { n: MAX_PINS }));
    run('UPDATE messages SET pinned_at = ?, pinned_by = ? WHERE id = ?', now(), user.id, m.id);
  } else if (!on && m.pinned_at) {
    run('UPDATE messages SET pinned_at = NULL, pinned_by = NULL WHERE id = ?', m.id);
  } else {
    return;
  }
  log(user.id, on ? 'pin' : 'unpin', m.author_id, sys('message in {group}: {text}', { group: groupName(m.group_id), text: m.body.slice(0, 120) }));
  broadcastGroup(m.group_id, { t: 'pinned', group: m.group_id, id: m.id, on: !!on });
  broadcastPins(m.group_id);
}

function editMessage(c, user, id, body) {
  const m = loadMessage(id);
  if (!m || m.deleted) throw new UserError(t('That message is already gone.'));
  if (m.author_id !== user.id) throw new UserError(t('You can only edit your own messages.'));
  if (!canAccessGroup(user, m.group_id)) throw new UserError(t('You are not in this group.'));
  requireCanChat(user);
  body = cleanBody(body);
  if (!body) throw new UserError(t('A message cannot be empty. Delete it instead.'));
  if (body.length > MAX_MESSAGE) throw new UserError(t('Message too long (max {n} characters).', { n: MAX_MESSAGE }));
  if (body === m.body) return;
  const blocked = checkChatMessage(user, body, { isNew: false });
  if (blocked) return block(c, user, blocked);
  tx(() => {
    run('INSERT INTO message_edits (message_id, body, edited_at) VALUES (?, ?, ?)', m.id, m.body, now());
    run('UPDATE messages SET body = ?, edited_at = ? WHERE id = ?', body, now(), m.id);
  });
  recordAccess(user.id, c.ip, 'edit', String(m.id));
  const update = { t: 'edit', group: m.group_id, id: m.id, body, refs: postRefs(body) };
  if (m.pending) sendPending(m.group_id, m.author_id, update);
  else broadcastGroup(m.group_id, update);
  if (m.pinned_at) broadcastPins(m.group_id);
}

function toggleReaction(user, id, emoji) {
  if (!REACTIONS.includes(emoji)) return;
  const m = loadMessage(id);
  if (!m || m.deleted || !canAccessGroup(user, m.group_id)) return;
  if (m.pending && m.author_id !== user.id && !isStaff(user)) return;
  requireCanChat(user);
  const had = get('SELECT 1 FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', m.id, user.id, emoji);
  if (!had && get('SELECT COUNT(*) AS n FROM reactions WHERE message_id = ? AND user_id = ?', m.id, user.id).n >= MAX_REACTIONS) {
    throw new UserError(t('At most {n} reactions per message: take one back first.', { n: MAX_REACTIONS }));
  }
  if (had) run('DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', m.id, user.id, emoji);
  else run('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)', m.id, user.id, emoji, now());
  broadcastGroup(m.group_id, { t: 'react', group: m.group_id, id: m.id, reactions: reactionsFor([m.id]).get(m.id) || [] });
}

// ---------------------------------------------------------------------------
// Voice rooms. Rule: rooms with people in them, then exactly one empty room at the bottom.
// Entering the empty room makes a new empty one appear below; rooms that empty out disappear.
// ---------------------------------------------------------------------------
function rooms(gid) {
  let list = voice.get(gid);
  if (!list) voice.set(gid, (list = [{ id: ++roomSeq, members: new Map() }]));
  return list;
}

function normalize(gid) {
  const list = rooms(gid);
  const busy = list.filter(r => r.members.size);
  const empty = list.filter(r => !r.members.size).pop() || { id: ++roomSeq, members: new Map() };
  voice.set(gid, [...busy, empty]);
}

// Invisible admins (listening only) are shown to admins, never to members.
// Members always see exactly one empty-looking room at the bottom; if an invisible admin listens somewhere,
// that is the room they see as empty, so nothing gives the listener away.
function roomsSeenBy(gid, staff) {
  const list = rooms(gid);
  if (staff) return list;
  const seen = r => [...r.members.values()].some(m => !m.hidden);
  const empty = list.filter(r => !seen(r));
  return [...list.filter(seen), empty.find(r => r.members.size) || empty[empty.length - 1]].filter(Boolean);
}
const voiceState = (gid, staff) => roomsSeenBy(gid, staff).map((r, i) => ({
  id: r.id,
  n: i + 1,
  members: [...r.members].filter(([, m]) => staff || !m.hidden)
    .map(([cid, m]) => ({ cid, uid: m.uid, name: m.name, muted: m.muted, forced: m.forced, screen: m.screen, hidden: staff ? m.hidden : undefined })),
}));
const snapshot = (groups, staff) => Object.fromEntries(groups.map(g => [g.id, voiceState(g.id, staff)]));
function broadcastVoice(gid) {
  const uids = new Set(audience(gid));
  for (const c of conns.values()) {
    if (uids.has(c.uid)) sendTo(c, { t: 'voice', group: gid, rooms: voiceState(gid, c.staff) });
  }
}
const forcedMutes = new Set(); // "group:user" muted in voice by an admin
const voiceMember = c => (c.voice ? rooms(c.voice.gid).find(x => x.id === c.voice.room)?.members.get(c.cid) : null);

function iceServers(uid) {
  const list = [];
  if (config.stunUrls.length) list.push({ urls: config.stunUrls });
  if (config.turnUrls.length && config.turnSecret) {
    // coturn "use-auth-secret" credentials, valid for 12 hours
    const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${uid}`;
    const credential = crypto.createHmac('sha1', config.turnSecret).update(username).digest('base64');
    list.push({ urls: config.turnUrls, username, credential });
  }
  return list;
}

// reasonKey: an English phrase, translated for this person.
function leaveVoice(c, reasonKey) {
  if (!c.voice) return;
  const { gid, room } = c.voice;
  c.voice = null;
  const r = rooms(gid).find(x => x.id === room);
  if (r) {
    r.members.delete(c.cid);
    for (const cid of r.members.keys()) {
      const peer = conns.get(cid);
      if (peer) sendTo(peer, { t: 'vpeer-left', cid: c.cid });
    }
  }
  if (reasonKey) sendTo(c, { t: 'vkicked', reason: notice(c, reasonKey) });
  normalize(gid);
  broadcastVoice(gid);
}

function joinVoice(c, gid, roomId, hidden = false) {
  const user = freshUser(c);
  const refuse = reason => sendTo(c, { t: 'vkicked', reason });
  if (getSite().voiceEnabled === false) return refuse(t('Voice rooms are turned off on this site.'));
  if (hidden && !isStaff(user)) return refuse(t('Only admins can listen invisibly.'));
  if (isTimeBanned(user) && !hidden) return refuse(t('You are time-banned and cannot join voice.'));
  if (!canAccessGroup(user, gid)) return refuse(t('You are not in this group.'));
  // One voice connection per person: leave wherever this account is right now.
  for (const other of byUser.get(user.id) || []) {
    if (other.voice) leaveVoice(other, other === c ? null : N('You joined voice from another tab.'));
  }
  const r = rooms(gid).find(x => x.id === roomId);
  if (!r) return refuse(t('That room just disappeared. Pick another one.'));
  const visible = [...r.members.values()].filter(m => !m.hidden).length;
  if (!hidden && visible >= roomSize()) return refuse(t('This room is full ({n} people). Use the empty room below.', { n: roomSize() }));
  const peers = [...r.members.keys()];
  const forced = forcedMutes.has(`${gid}:${user.id}`);
  r.members.set(c.cid, { uid: user.id, name: user.name, muted: hidden || forced, forced, screen: false, hidden });
  c.voice = { gid, room: r.id };
  sendTo(c, { t: 'vjoined', group: gid, room: r.id, peers, ice: iceServers(user.id), hidden, forced });
  normalize(gid);
  broadcastVoice(gid);
}

// ---------------------------------------------------------------------------
// Messages from the browser
// ---------------------------------------------------------------------------
// Per-connection safety net on top of auto-moderation (which staff skip).
function rateLimit(c, key, max, windowMs) {
  const t0 = now();
  c.rate[key] = (c.rate[key] || []).filter(x => t0 - x < windowMs);
  if (c.rate[key].length >= max) throw new UserError(t('Slow down a little.'));
  c.rate[key].push(t0);
}

// An id sent by the browser: a number or a string of digits, otherwise 0.
const asId = v => ((typeof v === 'number' || typeof v === 'string') && /^\d{1,15}$/.test(String(v)) ? Number(v) : 0);

function handle(c, m) {
  if (!m || typeof m !== 'object') return;
  switch (m.t) {
    case 'send': {
      const u = freshUser(c);
      requireCanChat(u);
      const gid = asId(m.group);
      if (!canAccessGroup(u, gid)) throw new UserError(t('You are not in this group.'));
      const body = cleanBody(m.body);
      if (!body) return;
      if (body.length > MAX_MESSAGE) throw new UserError(t('Message too long (max {n} characters).', { n: MAX_MESSAGE }));
      rateLimit(c, 'send', 20, 10e3);
      const blocked = checkChatMessage(u, body);
      if (blocked) return block(c, u, blocked);
      const id = insert('INSERT INTO messages (group_id, author_id, body, created_at) VALUES (?, ?, ?, ?)', gid, u.id, body, now());
      recordAccess(u.id, c.ip, 'message', String(id));
      broadcastGroup(gid, { t: 'msg', msg: msgOut(loadMessage(id)) });
      break;
    }
    case 'gjoin':
      rateLimit(c, 'group', 10, 60e3);
      sendTo(c, { t: 'joined', group: asId(m.group) }); // first, so the browser opens the group when the new list arrives
      joinGroup(freshUser(c), asId(m.group));
      break;
    case 'gleave':
      rateLimit(c, 'group', 10, 60e3);
      leaveGroup(freshUser(c), asId(m.group));
      break;
    case 'read': {
      // The member has seen everything up to this message.
      try { rateLimit(c, 'read', 30, 10e3); } catch { return; } // too many: skip quietly, a later one will do
      const u = freshUser(c);
      const gid = asId(m.group), last = asId(m.id);
      if (!last || !canAccessGroup(u, gid)) return;
      run(`INSERT INTO chat_reads (user_id, group_id, last_read) VALUES (?, ?, ?)
        ON CONFLICT(user_id, group_id) DO UPDATE SET last_read = MAX(last_read, excluded.last_read)`, u.id, gid, last);
      for (const other of byUser.get(u.id) || []) if (other !== c) sendTo(other, { t: 'read', group: gid, id: last });
      break;
    }
    case 'timeout': {
      // An admin mutes the author of a message in chat for a while.
      const u = freshUser(c);
      const msg = loadMessage(m.id);
      if (!msg || !canAccessGroup(u, msg.group_id)) throw new UserError(t('That message is already gone.'));
      chatTimeout(u, msg.author_id, m.minutes, typeof m.reason === 'string' ? m.reason : '');
      sendTo(c, { t: 'info', msg: t('{name} cannot write in chat for a while.', { name: msg.name }) });
      break;
    }
    case 'sendfile': {
      // A file from the library (approved before): posted at once, no upload.
      rateLimit(c, 'send', 20, 10e3);
      postFileMessage(freshUser(c), asId(m.group), asId(m.file), m.body, { ip: c.ip });
      break;
    }
    case 'edit':
      rateLimit(c, 'edit', 10, 10e3);
      editMessage(c, freshUser(c), m.id, m.body);
      break;
    case 'del':
      deleteMessage(freshUser(c), m.id);
      break;
    case 'react':
      rateLimit(c, 'react', 20, 10e3);
      toggleReaction(freshUser(c), m.id, String(m.emoji));
      break;
    case 'pin': {
      const u = freshUser(c);
      const msg = loadMessage(m.id);
      if (!msg || !canAccessGroup(u, msg.group_id)) return;
      setPinned(u, m.id, !!m.on);
      break;
    }
    case 'report': {
      rateLimit(c, 'report', 5, 60e3);
      const u = freshUser(c);
      const msg = loadMessage(m.id);
      // Same answer as for a missing message, so nobody learns what is in other groups.
      if (!msg || msg.deleted || !canAccessGroup(u, msg.group_id) || (msg.pending && msg.author_id !== u.id && !isStaff(u))) throw new UserError(t('That is already gone.'));
      createReport(u, 'message', msg.id, typeof m.rule === 'string' || typeof m.rule === 'number' ? m.rule : '', typeof m.reason === 'string' ? m.reason : '');
      sendTo(c, { t: 'reported' });
      break;
    }
    case 'vjoin':
      joinVoice(c, asId(m.group), asId(m.room), !!m.hidden);
      break;
    case 'vleave':
      leaveVoice(c);
      break;
    case 'vmute': {
      const member = voiceMember(c);
      // Admin-muted or invisible: the microphone stays off.
      if (member && !member.forced && !member.hidden) {
        member.muted = !!m.muted;
        broadcastVoice(c.voice.gid);
      }
      break;
    }
    case 'vforce': {
      // An admin mutes (or unmutes) someone in their voice room's group.
      const u = freshUser(c);
      const target = conns.get(String(m.cid));
      const member = target && voiceMember(target);
      if (!member || !canAccessGroup(u, target.voice.gid)) return;
      if (!canPunish(u, getUser(target.uid))) throw new UserError(t('You are not allowed to do that to this user.'));
      member.forced = !!m.on;
      if (member.forced) member.muted = true;
      // Remembered per group and person, so leaving and rejoining does not lift it (until the server restarts).
      if (member.forced) forcedMutes.add(`${target.voice.gid}:${target.uid}`);
      else forcedMutes.delete(`${target.voice.gid}:${target.uid}`);
      sendTo(target, { t: 'vforced', on: member.forced, by: u.name });
      log(u.id, member.forced ? 'voice mute' : 'voice unmute', target.uid, null);
      broadcastVoice(target.voice.gid);
      break;
    }
    case 'vscreen': {
      if (getSite().voiceEnabled === false) return;
      const member = voiceMember(c);
      if (member && !member.hidden) {
        member.screen = !!m.on;
        broadcastVoice(c.voice.gid);
      }
      break;
    }
    case 'rtc': {
      // WebRTC signalling is only relayed between two people in the same room, and only while voice is on.
      if (getSite().voiceEnabled === false) return;
      const peer = conns.get(String(m.to));
      if (!peer || !c.voice || !peer.voice || peer.voice.gid !== c.voice.gid || peer.voice.room !== c.voice.room) return;
      sendTo(peer, { t: 'rtc', from: c.cid, data: m.data });
      break;
    }
    default:
  }
}

function onConnect(ws, user, lang, sess, ip) {
  const c = { cid: `c${++seq}${crypto.randomBytes(3).toString('hex')}`, ws, uid: user.id, staff: isStaff(user), sess, ip, lang, voice: null, rate: {}, alive: true };
  conns.set(c.cid, c);
  if (!byUser.has(user.id)) byUser.set(user.id, new Set());
  byUser.get(user.id).add(c);

  const groups = groupsFor(user);
  sendTo(c, { t: 'hello', cid: c.cid, me: publicMe(user), groups, voice: snapshot(groups, c.staff), reactions: REACTIONS });

  ws.on('pong', () => { c.alive = true; });
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    withLang(c.lang, () => {
      try {
        handle(c, m);
      } catch (e) {
        if (!(e instanceof UserError)) console.error(e);
        sendTo(c, { t: 'err', msg: e instanceof UserError ? e.message : t('Server error.') });
      }
    });
  });
  ws.on('close', () => {
    leaveVoice(c);
    conns.delete(c.cid);
    const set = byUser.get(c.uid);
    set?.delete(c);
    if (set && !set.size) byUser.delete(c.uid);
  });
  ws.on('error', () => {});
}

// ---------------------------------------------------------------------------
// Reactions to things that happen elsewhere on the site
// ---------------------------------------------------------------------------
bus.on('banned', ids => {
  for (const uid of ids) {
    for (const c of [...(byUser.get(uid) || [])]) {
      leaveVoice(c);
      sendTo(c, { t: 'kicked', reason: notice(c, N('Your account was banned.')) });
      c.ws.close(4001, 'banned');
    }
  }
});

// Logout, or a password change that logged out other devices.
bus.on('sessions-ended', uid => {
  for (const c of [...(byUser.get(uid) || [])]) {
    if (sessionAlive(c.sess)) continue;
    leaveVoice(c);
    sendTo(c, { t: 'kicked', reason: notice(c, N('You were logged out.')) });
    c.ws.close(4001, 'logged out');
  }
});

// An admin decided about a chat file: its waiting messages appear for everyone, or disappear.
bus.on('chatfile-approved', fid => {
  for (const m of all('SELECT id, group_id FROM messages WHERE file_id = ? AND pending = 1 AND deleted = 0', fid)) {
    run('UPDATE messages SET pending = 0 WHERE id = ?', m.id);
    broadcastGroup(m.group_id, { t: 'msg', msg: msgOut(loadMessage(m.id)) });
  }
});
bus.on('chatfile-rejected', fid => {
  for (const m of all('SELECT id, group_id, author_id FROM messages WHERE file_id = ? AND deleted = 0', fid)) {
    run('UPDATE messages SET deleted = 1, deleted_at = ? WHERE id = ?', now(), m.id);
    sendPending(m.group_id, m.author_id, { t: 'del', group: m.group_id, id: m.id });
  }
});

bus.on('user-changed', uid => {
  const u = getUser(uid);
  if (!u) return;
  for (const c of byUser.get(uid) || []) {
    c.staff = isStaff(u);
    if (!c.staff && voiceMember(c)?.hidden) leaveVoice(c, N('You are no longer an admin.'));
    sendTo(c, { t: 'me', me: publicMe(u) });
    if (isTimeBanned(u) && c.voice) leaveVoice(c, N('You were time-banned.'));
  }
});

// Root turned voice rooms off (or on): everyone in a room is let go, and every open chat learns it at once.
bus.on('voice-switched', on => {
  for (const c of [...conns.values()]) {
    if (!on && c.voice) leaveVoice(c, N('Voice rooms were turned off.'));
    const u = getUser(c.uid);
    if (u) sendTo(c, { t: 'me', me: publicMe(u) });
  }
});

bus.on('group-deleted', gid => {
  for (const c of conns.values()) if (c.voice?.gid === gid) leaveVoice(c, N('This group was deleted.'));
  voice.delete(gid);
});

// Membership or names changed: send a fresh group list to those users (or to everyone).
bus.on('groups-changed', uids => {
  const only = Array.isArray(uids) ? new Set(uids) : null;
  for (const [uid, set] of byUser) {
    if (only && !only.has(uid)) continue;
    const u = getUser(uid);
    if (!u) continue;
    const groups = groupsFor(u);
    const ids = new Set(groups.map(g => g.id));
    for (const c of set) {
      if (c.voice && !ids.has(c.voice.gid)) leaveVoice(c, N('You were removed from that group.'));
      sendTo(c, { t: 'groups', groups, voice: snapshot(groups, c.staff) });
    }
  }
});

export function attachRealtime(server) {
  server.on('upgrade', (req, socket, head) => {
    const deny = code => {
      socket.write(`HTTP/1.1 ${code} Denied\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    let path;
    try { path = new URL(req.url, 'http://x').pathname; } catch { return deny(400); }
    if (path !== '/ws') return deny(404);
    let originHost = null;
    try { originHost = new URL(req.headers.origin).host; } catch { /* no origin */ }
    const fwdHost = req.headers['x-forwarded-host'] ? String(req.headers['x-forwarded-host']).split(',')[0].trim() : '';
    let baseHost = '';
    try { baseHost = new URL(config.baseUrl).host; } catch { /* ignore */ }
    if (originHost !== req.headers.host && (!fwdHost || originHost !== fwdHost) && (!baseHost || originHost !== baseHost)) return deny(403); // blocks other sites from opening a socket with your cookie
    const session = sessionFromCookieHeader(req.headers.cookie);
    if (!session) return deny(401);
    const lang = pickLang(parseCookies(req.headers.cookie), req.headers['accept-language']);
    const ip = config.trustProxy && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.socket.remoteAddress;
    wss.handleUpgrade(req, socket, head, ws => onConnect(ws, session.user, lang, session.id, ip));
  });

  // Drop dead connections so ghosts do not stay in voice rooms.
  setInterval(() => {
    for (const uid of byUser.keys()) touchOnline(uid); // an open chat counts as time online
    for (const c of conns.values()) {
      if (!c.alive) { c.ws.terminate(); continue; }
      c.alive = false;
      try { c.ws.ping(); } catch { /* closing */ }
    }
  }, 25e3).unref();
}

// A new notice (a strike or ban of someone linked to you): shown at once in open chats.
bus.on('notified', uids => {
  for (const uid of uids) {
    const n = newestUnread(uid);
    if (!n) continue;
    for (const c of byUser.get(uid) || []) sendTo(c, { t: 'notice', text: withLang(c.lang, () => shown(n.text)), link: n.link });
  }
});
