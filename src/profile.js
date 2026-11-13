// Profiles: open or closed, a background, a short questionnaire, achievements, time online.
import { get, run } from './db.js';
import { now, line } from './util.js';
import { N } from './i18n.js';

export const BACKGROUNDS = {
  none: N('plain'), paper: N('paper'), dots: N('dots'), stripes: N('stripes'), grid: N('grid'),
  sunset: N('sunset'), ocean: N('ocean'), forest: N('forest'), night: N('night'),
};

// The questionnaire: field -> [label, max length].
export const FIELDS = {
  about: [N('About me'), 500],
  interests: [N('Interests'), 200],
  location: [N('Where I am from'), 60],
  quote: [N('Favourite quote'), 200],
};

export function profileOf(u) {
  let answers = {};
  try { answers = JSON.parse(u.profile_answers || '{}'); } catch { /* broken: start empty */ }
  return { open: u.profile_open !== 0, bg: BACKGROUNDS[u.profile_bg] ? u.profile_bg : 'none', answers };
}

export function saveProfile(uid, body) {
  const answers = {};
  for (const [key, [, max]] of Object.entries(FIELDS)) {
    const v = key === 'about' ? String(body[key] ?? '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max) : line(body[key], max);
    if (v) answers[key] = v;
  }
  run('UPDATE users SET profile_open = ?, profile_bg = ?, profile_answers = ? WHERE id = ?',
    body.open === '1' ? 1 : 0, BACKGROUNDS[body.bg] ? body.bg : 'none', JSON.stringify(answers), uid);
}

// Time online: every request and every chat heartbeat moves "last seen"; gaps up to 5 minutes count as online.
const GAP = 5 * 60e3;
export function touchOnline(uid) {
  const u = get('SELECT last_seen FROM users WHERE id = ?', uid);
  if (!u) return;
  const t0 = now();
  const gap = u.last_seen ? t0 - u.last_seen : Infinity;
  if (gap < 60e3) return; // at most one write a minute
  run('UPDATE users SET last_seen = ?, online_ms = online_ms + ? WHERE id = ?', t0, gap <= GAP ? gap : 0, uid);
}

export function profileStats(uid) {
  const s = get(`SELECT
    (SELECT COUNT(*) FROM posts WHERE author_id = ? AND thread_id IS NULL AND status = 'approved') AS threads,
    (SELECT COUNT(*) FROM posts WHERE author_id = ? AND thread_id IS NOT NULL AND status = 'approved') AS replies,
    (SELECT online_ms FROM users WHERE id = ?) AS online_ms`, uid, uid, uid);
  return { threads: s.threads, replies: s.replies, hours: Math.floor((s.online_ms || 0) / 3600e3) };
}

// Achievements. Basic ones (counters with steps) are shown to everyone, even on closed profiles;
// secret ones are earned quietly and only admins see them. Each has its own icon.
const BASIC = [
  ['threads', '📝', N('{n} thread|{n} threads'), [1, 10, 50, 100, 500, 1000]],
  ['replies', '💬', N('{n} comment|{n} comments'), [1, 10, 50, 100, 500, 1000]],
  ['hours', '⏱', N('{n} hour online|{n} hours online'), [1, 10, 50, 100, 500, 1000]],
  ['messages', '🗨', N('{n} chat message|{n} chat messages'), [10, 100, 1000, 10000]],
  ['invited', '🤝', N('{n} member invited|{n} members invited'), [1, 5, 10, 25]],
  ['days', '📅', N('{n} day on the site|{n} days on the site'), [7, 30, 100, 365, 1000]],
  ['reactions', '❤️', N('{n} reaction received|{n} reactions received'), [10, 50, 100, 500]],
];

const SECRET = [
  ['owl', '🦉', N('Night owl'), N('10 posts or messages between 2 and 5 at night')],
  ['survivor', '🛡', N('Survivor'), N('stayed when a sponsor was banned, thanks to a second vouch')],
  ['vindicated', '⚖', N('Vindicated'), N('won an appeal')],
  ['pioneer', '🚩', N('Pioneer'), N('wrote the first post on a wall')],
  ['clean', '🕊', N('Clean record'), N('100 approved posts and never a strike')],
  ['hot', '🔥', N('Hot thread'), N('started a thread with 50 replies')],
  ['silent', '🗿', N('Silent watcher'), N('a month on the site without a single post or message')],
];

export function achievementStats(uid) {
  return get(`SELECT
    (SELECT COUNT(*) FROM messages WHERE author_id = ? AND deleted = 0) AS messages,
    (SELECT COUNT(*) FROM sponsors s JOIN tokens k ON k.id = s.token_id WHERE s.sponsor_id = ?) AS invited,
    (SELECT COUNT(*) FROM reactions r JOIN messages m ON m.id = r.message_id WHERE m.author_id = ? AND r.user_id <> ?) AS reactions,
    (SELECT created_at FROM users WHERE id = ?) AS created_at`, uid, uid, uid, uid, uid);
}

// Night hours in the site's time zone (TZ in .env, for example Europe/Moscow), not the database's.
const hourOf = col => `CAST(strftime('%H', ${col} / 1000 + ?, 'unixepoch') AS INTEGER)`;

function secretEarned(uid, s) {
  const shift = -new Date().getTimezoneOffset() * 60;
  const night = get(`SELECT
    (SELECT COUNT(*) FROM posts WHERE author_id = ? AND status = 'approved' AND ${hourOf('created_at')} BETWEEN 2 AND 4)
    + (SELECT COUNT(*) FROM messages WHERE author_id = ? AND deleted = 0 AND ${hourOf('created_at')} BETWEEN 2 AND 4) AS n`, uid, shift, uid, shift).n;
  return {
    owl: night >= 10,
    // A sponsor is banned and another one still vouches: the second vouch is what kept them (not an unban).
    survivor: !!get(`SELECT 1 FROM users u WHERE u.id = ? AND u.status = 'active'
      AND EXISTS (SELECT 1 FROM sponsors x JOIN users p ON p.id = x.sponsor_id WHERE x.user_id = u.id AND p.status = 'banned')
      AND EXISTS (SELECT 1 FROM sponsors x JOIN users p ON p.id = x.sponsor_id WHERE x.user_id = u.id AND p.status = 'active')`, uid),
    vindicated: !!get("SELECT 1 FROM appeals WHERE user_id = ? AND status = 'accepted'", uid),
    // The first thread that was ever shown on a wall, even if it was deleted later.
    pioneer: !!get(`SELECT 1 FROM walls w WHERE (SELECT author_id FROM posts WHERE wall_id = w.id AND thread_id IS NULL
      AND (status = 'approved' OR (status = 'deleted' AND mod_reason IS NULL)) ORDER BY id LIMIT 1) = ?`, uid),
    clean: s.threads + s.replies >= 100 && !get('SELECT 1 FROM strikes WHERE user_id = ?', uid),
    hot: !!get(`SELECT 1 FROM posts p WHERE p.author_id = ? AND p.thread_id IS NULL AND p.status = 'approved'
      AND (SELECT COUNT(*) FROM posts r WHERE r.thread_id = p.id AND r.status = 'approved') >= 50`, uid),
    silent: Date.now() - s.created_at > 30 * 864e5 && s.threads + s.replies + s.messages === 0,
  };
}

// stats: from profileStats(). Returns { basic: [...], secret: [...] }.
export function achievements(stats, uid = null) {
  const s = uid ? { ...stats, ...achievementStats(uid) } : stats;
  if (uid) s.days = Math.floor((Date.now() - s.created_at) / 864e5);
  const basic = [];
  for (const [key, icon, label, steps] of BASIC) {
    const step = [...steps].reverse().find(x => (s[key] || 0) >= x);
    if (step) basic.push({ key, icon, label, n: step, level: Math.min(6, steps.indexOf(step) + 1 + (steps[0] > 1 ? 1 : 0)) });
  }
  const earned = uid ? secretEarned(uid, s) : {};
  const secret = SECRET.filter(([key]) => earned[key]).map(([key, icon, label, how]) => ({ key, icon, label, how }));
  return { basic, secret };
}

// What admins see on a profile.
export const adminStats = uid => get(`SELECT
  (SELECT COUNT(*) FROM posts WHERE author_id = ? AND status = 'approved') AS approved,
  (SELECT COUNT(*) FROM posts WHERE author_id = ? AND status = 'pending') AS pending,
  (SELECT COUNT(*) FROM posts WHERE author_id = ? AND status = 'rejected') AS rejected,
  (SELECT COUNT(*) FROM posts WHERE author_id = ? AND status = 'deleted') AS deleted,
  (SELECT COUNT(*) FROM messages WHERE author_id = ? AND deleted = 0) AS messages,
  (SELECT COUNT(*) FROM reports WHERE reporter_id = ?) AS reports_made,
  (SELECT COUNT(*) FROM reports r WHERE (r.kind = 'post' AND r.target_id IN (SELECT id FROM posts WHERE author_id = ?))
     OR (r.kind = 'message' AND r.target_id IN (SELECT id FROM messages WHERE author_id = ?))) AS reports_against,
  (SELECT COUNT(*) FROM strikes WHERE user_id = ?) AS strikes_ever,
  (SELECT COUNT(*) FROM tokens WHERE creator_id = ?) AS invites_made,
  (SELECT COUNT(*) FROM tokens WHERE creator_id = ? AND used_by IS NOT NULL) AS invites_used,
  (SELECT COUNT(*) FROM appeals WHERE user_id = ?) AS appeals,
  (SELECT last_seen FROM users WHERE id = ?) AS last_seen,
  (SELECT online_ms FROM users WHERE id = ?) AS online_ms`, ...Array(14).fill(uid));
