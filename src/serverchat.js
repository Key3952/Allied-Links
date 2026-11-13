// "Chat with the server": one private thread per member. Strikes, time bans, rejected posts and
// appeal answers arrive there as system messages; admins that root picked (and root) answer.
import { get, all, run, insert, tx } from './db.js';
import { UserError, now } from './util.js';
import { t, sys } from './i18n.js';
import { notify, flushNotices } from './notify.js';
import { bus } from './events.js';

const MAX = 2000;
const PER_HOUR = 20;

export const canAnswer = u => !!u && u.status === 'active' && (u.role === 'root' || ((u.role === 'admin' || u.role === 'senior') && !!u.answers_server));

const clean = s => (typeof s === 'string' ? s.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '');

function touch(uid, from) {
  run(`INSERT INTO server_threads (user_id, last_at, last_from) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET last_at = excluded.last_at, last_from = excluded.last_from`, uid, now(), from);
}

// A system message (stored with sys(), shown in the reader's language). Call flushNotices() afterwards.
export function serverSay(uid, text) {
  insert('INSERT INTO server_messages (user_id, author_id, body, created_at) VALUES (?, NULL, ?, ?)', uid, text, now());
  touch(uid, 'system');
  notify(uid, text, '/server');
  bus.emit('server-chat', uid);
}

export function memberWrites(user, body) {
  body = clean(body);
  if (!body) throw new UserError(t('Write something first.'));
  if (body.length > MAX) throw new UserError(t('Message too long (max {n} characters).', { n: MAX }));
  if (get('SELECT COUNT(*) AS n FROM server_messages WHERE user_id = ? AND author_id = ? AND created_at > ?', user.id, user.id, now() - 3600e3).n >= PER_HOUR) {
    throw new UserError(t('Too many messages. Wait a little: admins will answer.'), 429);
  }
  tx(() => {
    insert('INSERT INTO server_messages (user_id, author_id, body, created_at) VALUES (?, ?, ?, ?)', user.id, user.id, body, now());
    touch(user.id, 'member');
    markSeen(user.id, 'member');
  });
  bus.emit('server-chat', user.id);
}

export function staffAnswers(staff, uid, body) {
  if (!canAnswer(staff)) throw new UserError(t('Root has not asked you to answer the server chat.'), 403);
  const member = get('SELECT id, name, status FROM users WHERE id = ?', Number(uid) || 0);
  if (!member) throw new UserError(t('No such user.'), 404);
  if (member.status === 'deleted') throw new UserError(t('This account was deleted.'));
  if (member.id === staff.id) throw new UserError(t('This is your own thread: write there as a member.'));
  body = clean(body);
  if (!body) throw new UserError(t('Write something first.'));
  if (body.length > MAX) throw new UserError(t('Message too long (max {n} characters).', { n: MAX }));
  tx(() => {
    insert('INSERT INTO server_messages (user_id, author_id, body, created_at) VALUES (?, ?, ?, ?)', member.id, staff.id, body, now());
    touch(member.id, 'staff');
    markSeen(member.id, 'staff');
    notify(member.id, sys('The server chat has a new answer from {name}.', { name: staff.name }), '/server');
  });
  flushNotices();
  bus.emit('server-chat', member.id);
}

export const threadOf = uid => all(`SELECT m.*, a.name AS author_name, a.role AS author_role FROM server_messages m
  LEFT JOIN users a ON a.id = m.author_id WHERE m.user_id = ? ORDER BY m.id DESC LIMIT 200`, uid).reverse();

// "Seen" is the id of the newest message seen (times can repeat within a millisecond, ids cannot).
export function markSeen(uid, side) {
  // Opening your thread also clears the bell for the same messages.
  if (side !== 'staff') run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND link = '/server' AND read_at IS NULL", now(), uid);
  run(`UPDATE server_threads SET ${side === 'staff' ? 'staff_seen' : 'member_seen'} =
    (SELECT MAX(id) FROM server_messages WHERE user_id = ?) WHERE user_id = ?`, uid, uid);
}

// New messages the member has not seen yet (from the system or staff).
export const memberUnread = uid => get(`SELECT COUNT(*) AS n FROM server_messages m JOIN server_threads s ON s.user_id = m.user_id
  WHERE m.user_id = ? AND (m.author_id IS NULL OR m.author_id <> m.user_id) AND m.id > COALESCE(s.member_seen, 0)`, uid).n;

// Threads where the member wrote last and nobody answered yet.
export const waitingThreads = () => get(`SELECT COUNT(*) AS n FROM server_threads s JOIN users u ON u.id = s.user_id
  WHERE s.last_from = 'member' AND u.status <> 'deleted'`).n;

export const threadList = () => all(`SELECT s.*, u.name, u.role, u.status FROM server_threads s JOIN users u ON u.id = s.user_id
  WHERE u.status <> 'deleted' ORDER BY (s.last_from = 'member') DESC, s.last_at DESC LIMIT 300`);
