import { all, get, run, insert } from './db.js';
import { now } from './util.js';
import { bus } from './events.js';

// Notices are written inside the same transaction as the event that caused them. The live
// "you have a notice" push waits for flushNotices(), so a ban preview (which is rolled back) sends nothing.
const pending = new Set();

export function notify(userId, text, link = null) {
  insert('INSERT INTO notifications (user_id, text, link, created_at) VALUES (?, ?, ?, ?)', userId, text, link, now());
  pending.add(userId);
}

export function flushNotices() {
  if (pending.size) bus.emit('notified', [...pending]);
  pending.clear();
}
export const dropNotices = () => pending.clear();

export const unreadCount = uid => get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', uid).n;
export const latestNotices = (uid, limit = 100) => all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?', uid, limit);
export const markAllRead = uid => run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), uid);
export const newestUnread = uid => get('SELECT * FROM notifications WHERE user_id = ? AND read_at IS NULL ORDER BY id DESC LIMIT 1', uid);
