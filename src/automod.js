import { get, run } from './db.js';
import { now } from './util.js';
import { t, sys } from './i18n.js';
import { getAutomod } from './settings.js';
import { isStaff, log, autoStrike } from './trust.js';
import { bus } from './events.js';
import { ALLOWED_PARTS } from './wordlist.js';

// Cyrillic letters that look like latin ones are treated as the same letter,
// so "cаsino" typed with a Cyrillic "а" is still caught.
const LOOKALIKE = { а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x' };
const canon = s => String(s).toLowerCase().replace(/[авеёкмнорстух]/g, c => LOOKALIKE[c]);
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

let compiled = { source: null, list: [] };
function patterns(words) {
  if (compiled.source === words) return compiled.list;
  const list = [];
  for (const raw of words) {
    const w = String(raw).trim();
    if (!w) continue;
    const prefix = w.endsWith('*');        // "word*": the word may go on
    const inside = w.startsWith('*');      // "*word": the word may start earlier (a root inside a word)
    const base = canon(w.slice(inside ? 1 : 0, prefix ? -1 : undefined)).trim();
    if (!base) continue;
    const re = new RegExp(`${inside ? '' : '(?<![\\p{L}\\p{N}])'}${escapeRe(base)}${prefix ? '' : '(?![\\p{L}\\p{N}])'}`, 'u');
    list.push({ word: w, re });
  }
  compiled = { source: words, list };
  return list;
}

// The first banned word or phrase found in the text, or null.
const allowedRe = new RegExp(`[\\p{L}\\p{N}]*(?:${ALLOWED_PARTS.map(p => escapeRe(canon(p))).join('|')})[\\p{L}\\p{N}]*`, 'gu');

export function bannedWordIn(text) {
  const cfg = getAutomod();
  const s = canon(text).replace(allowedRe, ' ');
  // Also catch "х.у.й", "х-у-й" and "хууууй": dots and dashes between letters go, long letter runs shrink.
  const squeezed = s.replace(/(\p{L})[.\-_*·•]+(?=\p{L})/gu, '$1').replace(/(\p{L})\1{2,}/gu, '$1');
  return patterns(cfg.words).find(p => p.re.test(s) || p.re.test(squeezed))?.word ?? null;
}

const LINK_RE = /(https?:\/\/|www\.)\S|\b[\p{L}\p{N}-]+\.(com|ru|net|org|io|me|gg|xyz|info|su|рф|ly|link|top|site|online)\b/iu;
const recent = new Map();     // user id -> [{ body, at }] for repeat detection
const violations = new Map(); // user id -> [timestamps]

// Returns why a chat message must be blocked (already translated), or null if it is fine.
// `isNew` is false for edits, which skip the repeat and flood checks.
export function checkChatMessage(user, body, { isNew = true } = {}) {
  const cfg = getAutomod();
  if (!cfg.enabled || isStaff(user)) return null;
  const word = bannedWordIn(body);
  if (word) return t('it contains a banned word ("{word}")', { word });
  if (cfg.linkDays > 0 && now() - user.created_at < cfg.linkDays * 864e5 && LINK_RE.test(body)) {
    return t('new members can post links after {n} days', { n: cfg.linkDays });
  }
  if (!isNew) return null;
  const t0 = now();
  const mine = (recent.get(user.id) || []).filter(m => t0 - m.at < 120e3);
  const norm = body.toLowerCase().replace(/\s+/g, ' ');
  // The limit counts this message too; 1 would block everything, so it means 2.
  if (cfg.repeatLimit > 0 && mine.filter(m => m.body === norm).length >= Math.max(2, cfg.repeatLimit) - 1) return t('you are repeating the same message');
  if (cfg.floodLimit > 0 && mine.filter(m => t0 - m.at < 10e3).length >= cfg.floodLimit) return t('you are sending messages too fast');
  mine.push({ body: norm, at: t0 });
  recent.set(user.id, mine.slice(-20));
  return null;
}

// Counts a blocked message. Enough of them in 10 minutes mutes the sender in chat.
// Returns the mute end time, or null.
export function addViolation(user) {
  const cfg = getAutomod();
  if (!(cfg.violationsToMute > 0)) return null;
  const t0 = now();
  const list = (violations.get(user.id) || []).filter(x => t0 - x < 600e3);
  list.push(t0);
  violations.set(user.id, list);
  if (list.length < cfg.violationsToMute) return null;
  violations.delete(user.id);
  const until = t0 + cfg.muteMinutes * 60e3;
  run('UPDATE users SET chat_muted_until = ? WHERE id = ?', until, user.id);
  log(null, 'automute', user.id, sys('{min} min after {n} blocked messages', { min: cfg.muteMinutes, n: list.length }));
  bus.emit('user-changed', user.id);
  // Spam strikes: every N-th automatic mute within a day also gives a strike.
  if (cfg.mutesToStrike > 0) {
    const mutes = get("SELECT COUNT(*) AS n FROM modlog WHERE action = 'automute' AND target_id = ? AND at > ?", user.id, t0 - 864e5).n;
    if (mutes % cfg.mutesToStrike === 0) autoStrike(user.id, sys('spam in chat: muted {n} times in 24 hours by auto-moderation', { n: mutes }));
  }
  return until;
}

export const isChatMuted = u => !!u && !!u.chat_muted_until && u.chat_muted_until > now();

setInterval(() => {
  const t0 = now();
  for (const [k, v] of recent) if (!v.some(m => t0 - m.at < 120e3)) recent.delete(k);
  for (const [k, v] of violations) if (!v.some(x => t0 - x < 600e3)) violations.delete(k);
}, 600e3).unref();
