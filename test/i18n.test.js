// Every phrase the server shows must have a Russian translation with the same {placeholders}.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RU } from '../src/lang/ru.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

// Phrases picked at run time: statuses, ban kinds and log actions.
export const DYNAMIC = [
  'active', 'banned', 'pending', 'approved', 'rejected', 'deleted', 'direct', 'strikes', 'collapse',
  'ban', 'strike', 'unstrike', 'timeban', 'untimeban', 'unban', 'promote', 'demote', 'vouch', 'wall', 'group',
  'delete', 'automute', 'unmute', 'rules', 'automod', 'msgdelete', 'pin', 'unpin', 'password', 'totp', 'totp-off', 'senior', 'dismiss', 'appeal accepted', 'appeal rejected', 'server chat', 'chat file approved', 'chat file rejected', 'chat timeout', 'voice mute', 'voice unmute', 'account deleted', 'records exported',
];

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'lang') yield* walk(p); } else if (e.name.endsWith('.js')) yield p;
  }
}

export function usedPhrases() {
  const keys = new Set(DYNAMIC);
  const str = String.raw`(['"])((?:\\.|(?!\1).)*)\1`;
  const patterns = [new RegExp(String.raw`\b(?:t|N|sys)\(\s*${str}`, 'g'), new RegExp(String.raw`\btn\([^,]+,\s*${str}`, 'g')];
  for (const file of walk(SRC)) {
    const code = fs.readFileSync(file, 'utf8');
    for (const re of patterns) for (const m of code.matchAll(re)) keys.add(m[2].replace(/\\(['"\\])/g, '$1'));
  }
  keys.delete('@rule');
  keys.delete('@list');
  keys.delete('@text');
  return [...keys].sort();
}

const holes = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');

test('every phrase has a Russian translation', () => {
  const missing = usedPhrases().filter(k => !(k in RU));
  assert.deepEqual(missing, [], `missing Russian for:\n${missing.join('\n')}`);
});

test('translations keep the same placeholders and plural forms', () => {
  for (const [en, ru] of Object.entries(RU)) {
    if (en.includes('|')) {
      assert.equal(ru.split('|').length, 3, `Russian plural needs 3 forms: ${en}`);
      for (const form of ru.split('|')) assert.equal(holes(form), holes(en.split('|')[1]), `placeholders differ: ${en}`);
    } else {
      assert.equal(holes(ru), holes(en), `placeholders differ: ${en}`);
    }
  }
});
