import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

// A new id for a wall or chat group that no deleted one ever had: their rows go, but their posts and messages
// stay stored with the old id, so a reused id would mix them into the new one.
export const freshId = (table, refTable, refCol) => 1 + Math.max(
  db.prepare(`SELECT COALESCE(MAX(id), 0) AS n FROM ${table}`).get().n,
  db.prepare(`SELECT COALESCE(MAX(${refCol}), 0) AS n FROM ${refTable}`).get().n);

export const uploadsDir = path.join(config.dataDir, 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

// The project used to be called "trustchan": move an old database file to the new name once.
const dbFile = path.join(config.dataDir, 'allied.db');
const oldFile = path.join(config.dataDir, 'trustchan.db');
if (!fs.existsSync(dbFile) && fs.existsSync(oldFile)) {
  const old = new DatabaseSync(oldFile);
  old.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  old.close();
  fs.renameSync(oldFile, dbFile);
  for (const ext of ['-wal', '-shm']) fs.rmSync(oldFile + ext, { force: true });
}

export const db = new DatabaseSync(dbFile);
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
// SQLite's own lower() only knows latin letters; search needs Cyrillic too.
db.function('ulower', { deterministic: true }, s => (s == null ? null : String(s).toLowerCase()));

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'user',          -- root | admin | user
  status TEXT NOT NULL DEFAULT 'active',      -- active | banned
  ban_kind TEXT,                              -- direct | strikes | collapse
  ban_reason TEXT,
  banned_at INTEGER,
  banned_by INTEGER,
  ban_cause INTEGER,                          -- the user whose ban collapsed this one
  timeban_until INTEGER,
  timeban_reason TEXT,
  strikes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- who vouches for whom: every user except root has 1 or 2 sponsors
CREATE TABLE IF NOT EXISTS sponsors (
  user_id INTEGER NOT NULL,
  sponsor_id INTEGER NOT NULL,
  token_id INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, sponsor_id)
);
CREATE INDEX IF NOT EXISTS sponsors_by_sponsor ON sponsors(sponsor_id);

CREATE TABLE IF NOT EXISTS tokens (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  creator_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  used_by INTEGER,
  used_at INTEGER,
  used_as TEXT                                -- register | vouch
);
CREATE INDEX IF NOT EXISTS tokens_by_creator ON tokens(creator_id, created_at);

CREATE TABLE IF NOT EXISTS strikes (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  given_by INTEGER,                           -- NULL = automatic (an invitee was banned)
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  removed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS strikes_by_user ON strikes(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,                        -- sha256 of the cookie value
  user_id INTEGER NOT NULL,
  csrf TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS login_codes (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  link_hash TEXT NOT NULL,
  purpose TEXT NOT NULL,                      -- login | register | none
  payload TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_codes_by_email ON login_codes(email, created_at);
CREATE INDEX IF NOT EXISTS login_codes_by_link ON login_codes(link_hash);

CREATE TABLE IF NOT EXISTS walls (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY,
  wall_id INTEGER NOT NULL,
  thread_id INTEGER,                          -- NULL for the opening post of a thread
  author_id INTEGER NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  image TEXT,
  image_name TEXT,
  image_size INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',     -- pending | approved | rejected | deleted
  mod_by INTEGER,
  mod_at INTEGER,
  mod_reason TEXT,
  created_at INTEGER NOT NULL,
  bumped_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_wall ON posts(wall_id, thread_id, bumped_at);
CREATE INDEX IF NOT EXISTS posts_thread ON posts(thread_id, id);
CREATE INDEX IF NOT EXISTS posts_status ON posts(status, id);
CREATE INDEX IF NOT EXISTS posts_author ON posts(author_id, id);
CREATE INDEX IF NOT EXISTS posts_image ON posts(image);

CREATE TABLE IF NOT EXISTS chat_groups (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  auto_join INTEGER NOT NULL DEFAULT 0,       -- 1 = every new member is added on registration
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_members (
  group_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS chat_members_by_user ON chat_members(user_id);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  group_id INTEGER NOT NULL,
  author_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS messages_by_group ON messages(group_id, id);

-- old versions of edited chat messages (admins can see them)
CREATE TABLE IF NOT EXISTS message_edits (
  id INTEGER PRIMARY KEY,
  message_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  edited_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS message_edits_by_message ON message_edits(message_id);

CREATE TABLE IF NOT EXISTS reactions (
  message_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, emoji)
);

-- site settings that root and admins change on the site (rules, auto-moderation)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS modlog (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_id INTEGER,
  action TEXT NOT NULL,
  target_id INTEGER,
  detail TEXT
);
`);

// Columns added after the first version: databases created earlier get them here.
// Returns true when the column was just added (so old rows can be filled in).
function addColumn(table, column, definition) {
  if (db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}
addColumn('chat_groups', 'auto_join', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'chat_muted_until', 'INTEGER');       // set by chat auto-moderation
// Group visibility: open (anyone joins and leaves), hidden (not listed; root adds people), staff (all admins, nobody else).
if (addColumn('chat_groups', 'visibility', "TEXT NOT NULL DEFAULT 'open'")) {
  // Groups made before this were private unless they were "everyone" groups.
  db.exec("UPDATE chat_groups SET visibility = CASE WHEN auto_join = 1 THEN 'open' ELSE 'hidden' END");
}
// There is always an admins' chat.
if (!db.prepare("SELECT 1 FROM chat_groups WHERE visibility = 'staff'").get()) {
  db.prepare("INSERT INTO chat_groups (name, auto_join, visibility, created_at) VALUES ('Admins', 0, 'staff', ?)").run(Date.now());
}
addColumn('messages', 'edited_at', 'INTEGER');
addColumn('messages', 'pinned_at', 'INTEGER');
addColumn('messages', 'pinned_by', 'INTEGER');
addColumn('messages', 'deleted_by', 'INTEGER');
addColumn('messages', 'deleted_at', 'INTEGER');
addColumn('users', 'password_hash', 'TEXT');                      // optional: log in with name/email + password
addColumn('users', 'totp_secret', 'TEXT');                        // Google Authenticator key
addColumn('users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'totp_last', 'INTEGER NOT NULL DEFAULT 0');    // last used code step, so a code works once
addColumn('users', 'login_fails', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'locked_until', 'INTEGER');
addColumn('users', 'perms', 'TEXT');
addColumn('users', 'answers_server', 'INTEGER NOT NULL DEFAULT 0');   // root picked this admin to answer the server chat
addColumn('users', 'profile_open', 'INTEGER NOT NULL DEFAULT 1');     // others see posts and decoration
addColumn('users', 'profile_bg', 'TEXT');
addColumn('users', 'profile_answers', 'TEXT');                        // questionnaire, JSON
addColumn('users', 'last_seen', 'INTEGER');
addColumn('users', 'online_ms', 'INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'consent_at', 'INTEGER');                          // when they agreed to the privacy policy...
addColumn('users', 'consent_version', 'TEXT');                        // ...and to which version of it
addColumn('users', 'deleted_at', 'INTEGER');                          // the member deleted their account (status 'deleted')
addColumn('users', 'phone', 'TEXT');                                  // optional; asked only if the site settings say so
addColumn('strikes', 'cause_user', 'INTEGER');                        // automatic strike: whose ban caused it...
addColumn('strikes', 'cause_ban_at', 'INTEGER');                      // ...and when that ban happened
addColumn('strikes', 'cause_post', 'INTEGER');                        // given together with rejecting this post
addColumn('messages', 'file_id', 'INTEGER');                        // a picture, video or sound (chat_files)
addColumn('messages', 'pending', 'INTEGER NOT NULL DEFAULT 0');       // 1 while its file waits for an admin
addColumn('posts', 'thumb', 'TEXT');                                  // small JPEG preview of the picture
addColumn('posts', 'audio', 'TEXT');                                  // music attached to a picture
addColumn('posts', 'audio_name', 'TEXT');
addColumn('posts', 'audio_size', 'INTEGER');                              // senior admins: JSON list of root powers

// Notices for one member: strikes and bans of people linked to them in the invite tree, and so on.
db.exec(`CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  text TEXT NOT NULL,                         -- stored with sys(), shown in the reader's language
  link TEXT,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX IF NOT EXISTS notifications_by_user ON notifications(user_id, id)`);

// Complaints about posts and chat messages, handled by admins on /admin/reports.
db.exec(`CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,                         -- post | message
  target_id INTEGER NOT NULL,
  reporter_id INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',        -- open | removed | dismissed
  handled_by INTEGER,
  handled_at INTEGER
);
CREATE INDEX IF NOT EXISTS reports_open ON reports(status, kind, target_id)`);

// After the first login step (email code or password), accounts that need a second step wait here.
db.exec(`CREATE TABLE IF NOT EXISTS pending_logins (
  id TEXT PRIMARY KEY,                        -- sha256 of the cookie value
  user_id INTEGER NOT NULL,
  console_hash TEXT,                          -- root: code printed in the server console
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
)`);

// Appeals against strikes, time bans and bans, answered by admins on /admin/appeals.
db.exec(`CREATE TABLE IF NOT EXISTS appeals (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,                         -- ban | timeban | strike
  ref INTEGER NOT NULL,                       -- the strike's id, or when the ban / time ban was given
  about TEXT,                                 -- the punishment's reason when the appeal was made
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',        -- open | accepted | rejected
  answer TEXT,
  decided_by INTEGER,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
);
CREATE INDEX IF NOT EXISTS appeals_by_user ON appeals(user_id, kind, ref);
CREATE INDEX IF NOT EXISTS appeals_open ON appeals(status, id)`);

// "Chat with the server": one thread per member (system notices + staff answers).
db.exec(`CREATE TABLE IF NOT EXISTS server_messages (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,                   -- whose thread
  author_id INTEGER,                          -- NULL = the system
  body TEXT NOT NULL,                         -- system messages are stored with sys()
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS server_messages_by_user ON server_messages(user_id, id);
CREATE TABLE IF NOT EXISTS server_threads (
  user_id INTEGER PRIMARY KEY,
  last_at INTEGER NOT NULL,
  last_from TEXT NOT NULL,                    -- system | member | staff
  member_seen INTEGER,                        -- id of the newest message the member has seen
  staff_seen INTEGER                          -- ... and staff
)`);

// The newest chat message each member has seen in each group (so every device knows what is new).
db.exec(`CREATE TABLE IF NOT EXISTS chat_reads (
  user_id INTEGER NOT NULL,
  group_id INTEGER NOT NULL,
  last_read INTEGER NOT NULL,
  PRIMARY KEY (user_id, group_id)
)`);

// "ORI mode" records: who did what, when, from which IP. Rotated after the storage period (retention.js).
db.exec(`CREATE TABLE IF NOT EXISTS access_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  ip TEXT,
  action TEXT NOT NULL,                       -- login | post | message | file | account-deleted
  target TEXT
);
CREATE INDEX IF NOT EXISTS access_log_by_user ON access_log(user_id, at);
CREATE INDEX IF NOT EXISTS access_log_by_time ON access_log(at)`);

// ORI mode: who a deleted account was, kept hidden until the storage period ends (then rotation removes it).
db.exec(`CREATE TABLE IF NOT EXISTS deleted_identities (
  user_id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  deleted_at INTEGER NOT NULL
)`);

// One account per phone number. Old data with a repeated number keeps working (the check in phone.js still applies).
try {
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_phone ON users(phone) WHERE phone IS NOT NULL');
} catch (e) {
  console.warn(`Two accounts share a phone number, so it is not enforced in the database: ${e.message}`);
}

// Files sent in chat groups, stored once per content (hash).
db.exec(`CREATE TABLE IF NOT EXISTS chat_files (
  id INTEGER PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,                  -- sha256 of the stored bytes
  file TEXT NOT NULL,                         -- name in the uploads folder
  kind TEXT NOT NULL,                         -- image | video | audio
  name TEXT NOT NULL,                         -- original file name
  size INTEGER NOT NULL,
  uploader_id INTEGER NOT NULL,
  status TEXT NOT NULL,                       -- pending | approved | rejected
  decided_by INTEGER,
  created_at INTEGER NOT NULL
)`);
addColumn('chat_files', 'decided_at', 'INTEGER');                     // when an admin approved or rejected it

// A banned member who passed the first login step may use /appeals for a while, and nothing else.
db.exec(`CREATE TABLE IF NOT EXISTS appeal_passes (
  id TEXT PRIMARY KEY,                        -- sha256 of the cookie value
  user_id INTEGER NOT NULL,
  csrf TEXT NOT NULL,
  expires_at INTEGER NOT NULL
)`);

const cache = new Map();
function stmt(sql) {
  let s = cache.get(sql);
  if (!s) cache.set(sql, (s = db.prepare(sql)));
  return s;
}
export const get = (sql, ...p) => stmt(sql).get(...p);
export const all = (sql, ...p) => stmt(sql).all(...p);
export const run = (sql, ...p) => stmt(sql).run(...p);
export const insert = (sql, ...p) => Number(stmt(sql).run(...p).lastInsertRowid);

// Transactions; nested calls become savepoints.
let depth = 0;
export function tx(fn) {
  const sp = `sp${depth}`;
  db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  depth++;
  try {
    const result = fn();
    depth--;
    db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${sp}`);
    return result;
  } catch (e) {
    depth--;
    db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
    throw e;
  }
}

// Runs fn and always rolls everything back: used to preview what a ban would do.
export function simulate(fn) {
  const sp = `sim${depth}`;
  db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
  depth++;
  try {
    return fn();
  } finally {
    depth--;
    db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
  }
}
