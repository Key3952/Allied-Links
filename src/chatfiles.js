// Pictures, videos and sounds in chat groups. A member's file waits for an admin; a file that was
// approved once can be sent again at once, and the same file is never stored twice (it is found by its hash).
import crypto from 'node:crypto';
import { get, all, run, insert } from './db.js';
import { UserError, now } from './util.js';
import { t, sys } from './i18n.js';
import { isStaff, log } from './trust.js';
import { prepareMedia, writeMedia, removeImage } from './images.js';
import { bus } from './events.js';
import { serverSay } from './serverchat.js';
import { flushNotices } from './notify.js';

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

// Returns the chat_files row for this upload: an existing one with the same content, or a new one.
export function storeChatFile(user, upload) {
  const prep = prepareMedia(upload);
  const hash = sha256(prep.data);
  const same = get('SELECT * FROM chat_files WHERE hash = ?', hash);
  if (same) {
    if (same.status === 'rejected') throw new UserError(t('Admins already turned this file down.'));
    if (same.status === 'withdrawn') {
      // Its first sender deleted their account: it waits again, now for this sender (stored again if it was wiped).
      const file = same.file || writeMedia(prep);
      run('UPDATE chat_files SET status = ?, uploader_id = ?, decided_by = ?, decided_at = NULL, file = ?, created_at = ? WHERE id = ?',
        isStaff(user) ? 'approved' : 'pending', user.id, isStaff(user) ? user.id : null, file, now(), same.id);
      return get('SELECT * FROM chat_files WHERE id = ?', same.id);
    }
    if (same.status === 'pending' && isStaff(user)) approveChatFile(user, same.id);
    return get('SELECT * FROM chat_files WHERE id = ?', same.id);
  }
  const file = writeMedia(prep);
  const id = insert(`INSERT INTO chat_files (hash, file, kind, name, size, uploader_id, status, decided_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, hash, file, prep.kind, prep.name, prep.data.length, user.id,
  isStaff(user) ? 'approved' : 'pending', isStaff(user) ? user.id : null, now());
  return get('SELECT * FROM chat_files WHERE id = ?', id);
}

export function approveChatFile(staff, id) {
  if (!isStaff(staff)) throw new UserError(t('Admins only.'), 403);
  const f = get("SELECT * FROM chat_files WHERE id = ? AND status = 'pending'", Number(id) || 0);
  if (!f) throw new UserError(t('That file is no longer waiting.'));
  run("UPDATE chat_files SET status = 'approved', decided_by = ? WHERE id = ?", staff.id, f.id);
  log(staff.id, 'chat file approved', f.uploader_id, f.name);
  bus.emit('chatfile-approved', f.id);
}

export function rejectChatFile(staff, id, reason) {
  if (!isStaff(staff)) throw new UserError(t('Admins only.'), 403);
  const f = get("SELECT * FROM chat_files WHERE id = ? AND status = 'pending'", Number(id) || 0);
  if (!f) throw new UserError(t('That file is no longer waiting.'));
  // The row stays, so the same file is refused next time; the file is hidden and wiped after the storage period.
  run("UPDATE chat_files SET status = 'rejected', decided_by = ?, decided_at = ? WHERE id = ?", staff.id, now(), f.id);
  log(staff.id, 'chat file rejected', f.uploader_id, reason || f.name);
  serverSay(f.uploader_id, reason ? sys('Admins did not allow your file "{name}" in the chat: {reason}', { name: f.name, reason })
    : sys('Admins did not allow your file "{name}" in the chat.', { name: f.name }));
  flushNotices();
  bus.emit('chatfile-rejected', f.id);
}

export const pendingChatFiles = () => all(`SELECT f.*, u.name AS uploader, u.role AS uploader_role FROM chat_files f
  JOIN users u ON u.id = f.uploader_id WHERE f.status = 'pending' ORDER BY f.id`);
export const pendingChatFileCount = () => get("SELECT COUNT(*) AS n FROM chat_files WHERE status = 'pending'").n;

// Approved files from groups this member can see, newest first: they can be sent again without uploading.
export function libraryFor(groupIds) {
  if (!groupIds.length) return [];
  return all(`SELECT f.id, f.file, f.kind, f.name, f.size, MAX(m.id) AS last FROM chat_files f JOIN messages m ON m.file_id = f.id
    WHERE f.status = 'approved' AND m.deleted = 0 AND m.group_id IN (${groupIds.map(() => '?').join(',')})
    GROUP BY f.id ORDER BY last DESC LIMIT 60`, ...groupIds);
}

// May this member open the file? Approved: if it is in a group they can see. Waiting: uploader and admins.
export function mayOpenChatFile(user, name, groupIds) {
  const f = get('SELECT * FROM chat_files WHERE file = ?', name);
  if (!f || !user) return null;
  if (f.status === 'pending') return f.uploader_id === user.id || isStaff(user) ? f : null;
  if (f.status !== 'approved') return null;
  if (isStaff(user)) return f;
  if (!groupIds.length) return null;
  const seen = get(`SELECT 1 FROM messages WHERE file_id = ? AND deleted = 0 AND group_id IN (${groupIds.map(() => '?').join(',')}) LIMIT 1`, f.id, ...groupIds);
  return seen ? f : null;
}
