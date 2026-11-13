// Tests for config.txt: "NAME = value" lines, notes, quotes, bad numbers, and the environment winning. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'allied-config-')), 'config.txt');
fs.writeFileSync(file, '﻿# a note\nSITE_NAME = "My board"\nSTRIKES_TO_BAN_MEMBER = 5\nINVITES_MEMBER = lots\n  MAX_SPONSORS=3\n# STRIKES_TO_BAN_ADMIN = 1\nSMTP_PASS = a#b=c\nPORT = 4123   # a note after the value\nMAIL_FROM = "x #y" # quoted keeps it\n');
for (const k of ['PORT', 'SITE_NAME', 'STRIKES_TO_BAN_MEMBER', 'STRIKES_TO_BAN_ADMIN', 'INVITES_MEMBER', 'SMTP_PASS', 'MAIL_FROM']) {
  delete process.env[k];
}
process.env.CONFIG_FILE = file;
process.env.MAX_SPONSORS = '4';

test('config.txt sets the site; wrong numbers fall back to defaults; the environment wins', async () => {
  const { config } = await import('../src/config.js');
  assert.equal(config.siteName, 'My board');
  assert.equal(config.rules.strikeLimit.user, 5);
  assert.equal(config.rules.strikeLimit.admin, 10, 'a commented-out line does nothing');
  assert.equal(config.rules.invites.user.count, 3, 'not a number: the default');
  assert.equal(config.rules.maxSponsors, 4, 'the environment wins');
  assert.equal(config.smtp.pass, 'a#b=c', '# and = inside a value are kept');
  assert.equal(config.port, 4123, 'a note after a value is dropped');
  assert.equal(config.smtp.from, 'x #y');
  assert.equal(config.configFile, file);
});
