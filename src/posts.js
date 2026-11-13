// Deleting a post (and, for an opening post, its whole thread) — from the wall or from the report queue.
import { all, run } from './db.js';
import { now } from './util.js';
import { sys } from './i18n.js';
import { log, isStaff, isRoot, can } from './trust.js';
import { serverSay } from './serverchat.js';
import { flushNotices } from './notify.js';

// Staff remove members' posts; admins' posts only with the "strike and ban admins" power; root's and senior admins' only root.
export function mayRemovePostOf(actor, author) {
  if (!isStaff(actor) || !author) return false;
  if (isRoot(actor)) return true;
  if (author.role === 'root' || author.role === 'senior') return false;
  if (author.role === 'admin') return can(actor, 'punish_admins');
  return true;
}

// p: the post row with its wall slug. Returns how many posts went.
export function deletePost(actor, p) {
  const victims = all("SELECT id FROM posts WHERE (id = ? OR thread_id = ?) AND status <> 'deleted'", p.id, p.id);
  run("UPDATE posts SET status = 'deleted', mod_by = ?, mod_at = ? WHERE (id = ? OR thread_id = ?) AND status <> 'deleted'", actor.id, now(), p.id, p.id);
  // Files stay hidden on the server until the storage period ends (retention.js wipes them).
  // Reports about these posts are settled: there is nothing left to look at.
  const ids = victims.map(v => v.id);
  if (ids.length) {
    run(`UPDATE reports SET status = 'removed', handled_by = ?, handled_at = ? WHERE kind = 'post' AND status = 'open'
      AND target_id IN (${ids.map(() => '?').join(',')})`, actor.id, now(), ...ids);
  }
  if (p.author_id !== actor.id) {
    log(actor.id, 'delete', p.author_id, p.thread_id ? sys('post No.{id} on /{wall}/', { id: p.id, wall: p.slug })
      : sys('post No.{id} on /{wall}/ (whole thread)', { id: p.id, wall: p.slug }));
    serverSay(p.author_id, sys('An admin deleted your post No.{id} on /{wall}/.', { id: p.id, wall: p.slug }));
    flushNotices();
  }
  return victims.length;
}
