import { get, all, run, insert } from './db.js';
import { UserError, now, line } from './util.js';
import { t, sys } from './i18n.js';
import { getRules, ruleText } from './settings.js';
import { log, isStaff } from './trust.js';

const PER_DAY = 20;

// A reason from a picked site rule (kept in both languages) and/or free text.
export function reasonFrom(rule, text) {
  const extra = line(text, 300);
  const n = Number(rule) || 0;
  const en = getRules('en')[n - 1] && ruleText(getRules('en')[n - 1]), ru = getRules('ru')[n - 1] && ruleText(getRules('ru')[n - 1]);
  if (!n || (!en && !ru)) return extra;
  return sys('@rule', { n, en: en || ru, ru: ru || en, extra });
}

function target(kind, id, user) {
  if (kind === 'post') {
    return get(`SELECT id, author_id, status FROM posts WHERE id = ? AND ${isStaff(user) ? "status IN ('approved', 'pending')" : "status = 'approved'"}`, id);
  }
  if (kind === 'message') return get('SELECT id, author_id, group_id FROM messages WHERE id = ? AND deleted = 0', id);
  return null;
}

export function createReport(user, kind, id, rule, text) {
  if (!user) throw new UserError(t('You need to log in first.'), 401);
  const item = target(kind, Number(id) || 0, user);
  if (!item) throw new UserError(t('That is already gone.'));
  if (item.author_id === user.id) throw new UserError(t('You cannot report yourself.'));
  const reason = reasonFrom(rule, text);
  if (!reason) throw new UserError(t('Pick a rule or write what is wrong.'));
  if (get("SELECT 1 FROM reports WHERE kind = ? AND target_id = ? AND reporter_id = ? AND status = 'open'", kind, item.id, user.id)) {
    throw new UserError(t('You already reported this. Admins will look at it.'));
  }
  if (get('SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ? AND created_at > ?', user.id, now() - 864e5).n >= PER_DAY) {
    throw new UserError(t('You sent too many reports today. Try again tomorrow.'), 429);
  }
  insert('INSERT INTO reports (kind, target_id, reporter_id, reason, created_at) VALUES (?, ?, ?, ?, ?)', kind, item.id, user.id, reason, now());
}

export const openReportCount = () => get("SELECT COUNT(DISTINCT kind || ':' || target_id) AS n FROM reports WHERE status = 'open'").n;

// All open reports, one entry per reported post or message.
export function openReports() {
  const rows = all(`SELECT r.*, u.name AS reporter FROM reports r JOIN users u ON u.id = r.reporter_id
    WHERE r.status = 'open' ORDER BY r.created_at`);
  const byTarget = new Map();
  for (const r of rows) {
    const key = `${r.kind}:${r.target_id}`;
    if (!byTarget.has(key)) byTarget.set(key, { kind: r.kind, id: r.target_id, first: r.created_at, reports: [] });
    byTarget.get(key).reports.push(r);
  }
  return [...byTarget.values()];
}

// Closes every open report about one post or message. `removed` = the content was deleted.
export function closeReports(actor, kind, id, removed) {
  const n = run("UPDATE reports SET status = ?, handled_by = ?, handled_at = ? WHERE kind = ? AND target_id = ? AND status = 'open'",
    removed ? 'removed' : 'dismissed', actor.id, now(), kind, id).changes;
  if (n && !removed) log(actor.id, 'dismiss', null, kind === 'post' ? sys('Post No.{id}', { id }) : sys('message No.{id}', { id }));
  return n;
}
