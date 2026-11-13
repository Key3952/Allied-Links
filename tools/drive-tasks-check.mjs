// Checks whether the task documents on Google Drive changed since the last run.
// 1) Lists G:\Мой диск so Google Drive for desktop refreshes its view of the folder.
// 2) Reads a copy of Drive's local metadata database (the original is never touched).
// 3) Prints each document's last change time and whether it changed since the previous run.
// Run: node tools/drive-tasks-check.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const DOCS = {
  'задачи': '1pBPHKp8Ygh75ZLtAjIxMF_y2clGIXo1S0DVJSQB6BT8',
  'твои задачи': '1DCdaNsrg-ArOg3TuLaYhm4yybijdqLFf83NLI8vc3Wg',
  'Консоль сайтика': '1GZtjfeS5eh_GK2c6dIMMjdnQ3B12s9vYhYBQnP2ozGw',
};
const DRIVE_DIR = 'G:\\Мой диск';
const STATE = path.join(path.dirname(fileURLToPath(import.meta.url)), '.drive-tasks-state.json');

try { fs.readdirSync(DRIVE_DIR); } catch (e) { console.log(`Cannot open ${DRIVE_DIR}: ${e.message}`); }

const driveFs = path.join(process.env.LOCALAPPDATA, 'Google', 'DriveFS');
const account = fs.readdirSync(driveFs).find(n => /^\d+$/.test(n) && fs.existsSync(path.join(driveFs, n, 'metadata_sqlite_db')));
if (!account) { console.log('Google Drive for desktop database not found.'); process.exit(1); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drivefs-check-'));
const src = path.join(driveFs, account, 'metadata_sqlite_db');
fs.copyFileSync(src, path.join(tmp, 'meta.db'));
if (fs.existsSync(`${src}-wal`)) fs.copyFileSync(`${src}-wal`, path.join(tmp, 'meta.db-wal'));
const db = new DatabaseSync(path.join(tmp, 'meta.db'));

const before = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {};
const now = {};
for (const [title, id] of Object.entries(DOCS)) {
  const row = db.prepare('SELECT modified_date, trashed FROM items WHERE id = ?').get(id);
  if (!row) { console.log(`${title}: not found in Drive`); continue; }
  now[id] = row.modified_date;
  const changed = before[id] === undefined ? 'first check' : before[id] !== row.modified_date ? 'CHANGED' : 'unchanged';
  console.log(`${title}: ${new Date(row.modified_date).toLocaleString('ru-RU')}${row.trashed ? ' (in trash)' : ''} — ${changed}`);
}
db.close();
fs.rmSync(tmp, { recursive: true, force: true });
fs.writeFileSync(STATE, JSON.stringify({ ...before, ...now }, null, 1));
