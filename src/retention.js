// Keeping and rotating records (149-FZ art. 10.1, for a site in the register of "information distribution
// organisers"): who sent what and when, from which IP, kept on this server for a set time, then removed.
// Content is never removed early: deleted posts, messages and files stay stored (hidden) for the whole
// period, whoever deleted them. The law asks for a year of records and six months of content; this site
// keeps both for at least a year.
import { all, get, run, insert } from './db.js';
import { now } from './util.js';
import { getSite } from './settings.js';
import { removePostFiles, removeImage } from './images.js';

const DAY = 864e5;
export const MIN_RETENTION_DAYS = 365;
export const retentionDays = () => Math.max(MIN_RETENTION_DAYS, getSite().retentionDays || MIN_RETENTION_DAYS);

// One event: login, post, message, file, edit, account-deleted. Only kept when "ORI mode" is on (IP addresses are personal data).
export function recordAccess(userId, ip, action, target = null) {
  if (!getSite().oriMode || !userId) return;
  insert('INSERT INTO access_log (at, user_id, ip, action, target) VALUES (?, ?, ?, ?, ?)', now(), userId, String(ip || '').slice(0, 64), action, target);
}

// In ORI mode a deleted account's name, email and phone stay findable for lawful requests until the period ends.
export function keepIdentity(user) {
  if (!getSite().oriMode) return;
  run(`INSERT OR REPLACE INTO deleted_identities (user_id, name, email, phone, deleted_at) VALUES (?, ?, ?, ?, ?)`,
    user.id, user.name, user.email, user.phone || null, now());
}

// Runs daily: old records go, and content that was deleted (or belongs to deleted accounts) is wiped once the period is over.
export function rotate() {
  const cutoff = now() - retentionDays() * DAY;
  const out = {};
  out.log = Number(run('DELETE FROM access_log WHERE at < ?', cutoff).changes);
  out.identities = Number(run('DELETE FROM deleted_identities WHERE deleted_at < ?', cutoff).changes);
  out.messages = Number(run(`UPDATE messages SET body = '', file_id = NULL WHERE deleted = 1 AND (body <> '' OR file_id IS NOT NULL)
    AND COALESCE(deleted_at, created_at) < ?`, cutoff).changes);
  const posts = all(`SELECT id, image, thumb, audio FROM posts WHERE status IN ('deleted', 'rejected') AND COALESCE(mod_at, created_at) < ?
    AND (body <> '' OR image IS NOT NULL OR audio IS NOT NULL)`, cutoff);
  removePostFiles(posts);
  for (const p of posts) run("UPDATE posts SET body = '', subject = '', image = NULL, thumb = NULL, audio = NULL WHERE id = ?", p.id);
  out.posts = posts.length;
  // Rejected or withdrawn files, and approved ones that no stored message uses any more.
  const files = all(`SELECT f.id, f.file FROM chat_files f WHERE f.file <> '' AND COALESCE(f.decided_at, f.created_at) < ?
    AND (f.status IN ('rejected', 'withdrawn') OR (f.status = 'approved' AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.file_id = f.id)))`, cutoff);
  for (const f of files) { removeImage(f.file); run("UPDATE chat_files SET file = '' WHERE id = ?", f.id); }
  out.files = files.length;
  out.edits = Number(run('DELETE FROM message_edits WHERE message_id IN (SELECT id FROM messages WHERE deleted = 1 AND body = \'\')').changes);
  return out;
}

// Everyone a lawful request may be about: accounts with this name or email now, and deleted accounts that had
// it (ORI mode). A name or email freed by a deletion can belong to a new member, so all of them are listed.
export function findRecordsUsers(q) {
  const key = String(q || '').trim();
  if (!key) return [];
  const ids = [
    ...all('SELECT id FROM users WHERE name = ? COLLATE NOCASE OR email = ?', key, key.toLowerCase()).map(r => r.id),
    ...all('SELECT user_id FROM deleted_identities WHERE name = ? COLLATE NOCASE OR email = ? ORDER BY deleted_at DESC', key, key.toLowerCase()).map(r => r.user_id),
  ];
  return [...new Set(ids)];
}

// Everything kept about one member, for a lawful request (root only).
export function recordsOf(uid) {
  const user = get('SELECT id, name, email, role, status, created_at, deleted_at, consent_at, consent_version, phone FROM users WHERE id = ?', uid);
  if (!user) return { user: null };
  const messages = all('SELECT id, group_id, body, file_id, pending, deleted, created_at, edited_at, deleted_at FROM messages WHERE author_id = ? ORDER BY id', uid);
  return {
    user,
    formerIdentity: get('SELECT name, email, phone, deleted_at FROM deleted_identities WHERE user_id = ?', uid) || null,
    access: all('SELECT at, ip, action, target FROM access_log WHERE user_id = ? ORDER BY at', uid),
    sponsors: all('SELECT s.sponsor_id AS id, u.name, s.created_at FROM sponsors s JOIN users u ON u.id = s.sponsor_id WHERE s.user_id = ? ORDER BY s.created_at', uid),
    invited: all('SELECT s.user_id AS id, u.name, s.created_at FROM sponsors s JOIN users u ON u.id = s.user_id WHERE s.sponsor_id = ? ORDER BY s.created_at', uid),
    posts: all('SELECT id, wall_id, thread_id, subject, body, image, audio, status, created_at, mod_at FROM posts WHERE author_id = ? ORDER BY id', uid),
    messages,
    messageEdits: all(`SELECT e.message_id, e.body, e.edited_at FROM message_edits e JOIN messages m ON m.id = e.message_id
      WHERE m.author_id = ? ORDER BY e.id`, uid),
    chatFiles: all('SELECT id, file, kind, name, size, status, created_at FROM chat_files WHERE uploader_id = ? ORDER BY id', uid),
    reports: all('SELECT id, kind, target_id, reason, status, created_at FROM reports WHERE reporter_id = ? ORDER BY id', uid),
    appeals: all('SELECT id, kind, text, status, answer, created_at, decided_at FROM appeals WHERE user_id = ? ORDER BY id', uid),
    serverMessages: all('SELECT id, author_id, body, created_at FROM server_messages WHERE user_id = ? ORDER BY id', uid),
  };
}

let timer = null;
export function startRotation() {
  if (timer) return;
  const tick = () => { try { rotate(); } catch (e) { console.error('Rotation failed:', e.message); } };
  setTimeout(tick, 60e3).unref();
  timer = setInterval(tick, DAY);
  timer.unref();
}
