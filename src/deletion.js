// A member deletes their own account (152-FZ: withdrawing consent). Personal data goes at once:
// email, name, password, keys, profile, phone, sessions. Posts and messages disappear from the site, but
// are kept hidden for the storage period (see retention.js) and wiped after it. In ORI mode the former
// name, email and phone are also kept hidden for that period (149-FZ art. 10.1: who sent what).
import { get, all, run, tx } from './db.js';
import { UserError, now, randomId } from './util.js';
import { t } from './i18n.js';
import { log, sponsorsOf, inviteesOf } from './trust.js';
import { bus } from './events.js';
import { recordAccess, keepIdentity } from './retention.js';

// "deleted_<id>", or with a random tail if an old account already has that name.
function freeName(id) {
  let name = `deleted_${id}`;
  while (get('SELECT 1 FROM users WHERE name = ?', name)) name = `deleted_${id}_${randomId(4)}`;
  return name;
}

export function deleteAccount(user, confirmName, ip) {
  if (!user) throw new UserError(t('You need to log in first.'), 401);
  if (user.role === 'root') throw new UserError(t('Root cannot delete the root account.'));
  if (String(confirmName || '').trim() !== user.name) throw new UserError(t('Type your name exactly to confirm.'));
  tx(() => {
    // Nobody falls with them: people they vouched for get their sponsor (or root) instead.
    const fallback = sponsorsOf(user.id).find(s => s.status === 'active')?.id || get("SELECT id FROM users WHERE role = 'root'").id;
    for (const c of inviteesOf(user.id)) {
      if (!sponsorsOf(c.id).some(s => s.status === 'active' && s.id !== user.id)) {
        run('INSERT OR IGNORE INTO sponsors (user_id, sponsor_id, created_at) VALUES (?, ?, ?)', c.id, fallback, now());
      }
    }
    recordAccess(user.id, ip, 'account-deleted');
    keepIdentity(user);
    const at = now();
    run(`UPDATE users SET status = 'deleted', deleted_at = ?, email = ?, name = ?, password_hash = NULL, totp_secret = NULL,
      totp_enabled = 0, profile_answers = NULL, profile_bg = NULL, profile_open = 0, phone = NULL, role = 'user', perms = NULL,
      answers_server = 0, timeban_until = NULL, chat_muted_until = NULL WHERE id = ?`, at, `deleted-${user.id}@deleted.invalid`, freeName(user.id), user.id);
    // Their threads go as a whole, as when an author deletes an opening post: replies under them would lead nowhere.
    run(`UPDATE posts SET status = 'deleted', mod_by = ?, mod_at = ? WHERE status <> 'deleted' AND (author_id = ?
      OR thread_id IN (SELECT id FROM posts WHERE author_id = ? AND thread_id IS NULL))`, user.id, at, user.id, user.id);
    run('UPDATE messages SET deleted = 1, deleted_by = ?, deleted_at = ? WHERE author_id = ? AND deleted = 0', user.id, at, user.id);
    // Nothing of theirs waits in the admins' queues any more.
    run("UPDATE reports SET status = 'dismissed', handled_by = ?, handled_at = ? WHERE reporter_id = ? AND status = 'open'", user.id, at, user.id);
    run("UPDATE appeals SET status = 'rejected', decided_by = ?, decided_at = ? WHERE user_id = ? AND status = 'open'", user.id, at, user.id);
    // Their waiting files are withdrawn, not turned down: someone else may still send the same picture.
    run("UPDATE chat_files SET status = 'withdrawn', decided_by = ?, decided_at = ? WHERE uploader_id = ? AND status = 'pending'", user.id, at, user.id);
    // Reports about their posts and messages are settled: there is nothing left to look at.
    run(`UPDATE reports SET status = 'removed', handled_by = ?, handled_at = ? WHERE status = 'open' AND (
      (kind = 'post' AND target_id IN (SELECT id FROM posts WHERE status = 'deleted' AND mod_by = ? AND mod_at = ?))
      OR (kind = 'message' AND target_id IN (SELECT id FROM messages WHERE author_id = ?)))`, user.id, at, user.id, at, user.id);
    for (const table of ['sessions', 'pending_logins', 'appeal_passes', 'notifications', 'chat_reads', 'chat_members']) {
      run(`DELETE FROM ${table} WHERE user_id = ?`, user.id);
    }
    run('DELETE FROM login_codes WHERE email = ?', user.email);
    run('DELETE FROM reactions WHERE user_id = ?', user.id);
    log(user.id, 'account deleted', user.id, null);
  });
  bus.emit('sessions-ended', user.id); // closes their chat connections
  bus.emit('groups-changed', null);
}

export const isDeleted = u => u?.status === 'deleted';
export const deletedCount = () => get("SELECT COUNT(*) AS n FROM users WHERE status = 'deleted'").n;
export const deletedIds = () => all("SELECT id FROM users WHERE status = 'deleted'").map(r => r.id);
