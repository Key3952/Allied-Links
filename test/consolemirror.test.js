// Tests for the short console copy that goes to the Google Doc. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compact, redact, startMirror } from '../src/consolemirror.js';

test('login codes, login links and email addresses are hidden', () => {
  assert.equal(redact('[root login] Second-step code: 123456 (works 10 minutes)'),
    '[root login] Second-step code: ****** (works 10 minutes)');
  assert.equal(redact('open http://x.test/login?k=abcDEF-123 now'), 'open http://x.test/login?k=****** now');
  assert.equal(redact('[2026-10-25 10:00:00] EMAIL to anna.petrova@mail.ru: Your code 654321'),
    '[2026-10-25 10:00:00] EMAIL to a***@mail.ru: Your code ******');
  assert.equal(redact('user 123456 posted'), 'user 123456 posted'); // numbers that are not codes stay
});

test('an email block and an error stack become one line each', () => {
  const chunk = '[2026-10-25 10:00:00] \n===== EMAIL (SMTP not configured) =====\nTo: bob@yandex.ru\nSubject: Login code\n\nYour code: 111222\n=======\n'
    + '[2026-10-25 10:00:01] ERROR: Error: boom\n    at f (x.js:1:1)\n';
  assert.equal(compact(chunk),
    '[2026-10-25 10:00:00] EMAIL to b***@yandex.ru: Login code\n[2026-10-25 10:00:01] ERROR: Error: boom\n');
});

test('the mirror file starts with a header and gets each new line', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'allied-mirror-')), 'console.txt');
  const write = startMirror(file, msg => assert.fail(msg));
  write('[2026-10-25 10:00:00] started\n');
  write('[2026-10-25 10:00:02] code 999888 for root\n');
  await new Promise(r => setTimeout(r, 200));
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  assert.match(lines[0], /^# Allied Links console, started /);
  assert.deepEqual(lines.slice(1), ['[2026-10-25 10:00:00] started', '[2026-10-25 10:00:02] code ****** for root', '']);
});

test('emails of any shape are hidden: Cyrillic, no dot in the domain', () => {
  assert.equal(redact('EMAIL to Иван@почта.рф: hi'), 'EMAIL to И***@почта.рф: hi');
  assert.equal(redact('Root email changed to root@localhost'), 'Root email changed to r***@localhost');
});
