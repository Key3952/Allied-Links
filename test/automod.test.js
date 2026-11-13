// Tests for chat auto-moderation. Run: npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'allied-automod-'));
process.env.ROOT_EMAIL = 'root@automod.test';

let A, S, db;
before(async () => {
  db = await import('../src/db.js');
  S = await import('../src/settings.js');
  A = await import('../src/automod.js');
  S.setAutomod({ ...S.AUTOMOD_DEFAULTS, words: ['scam', 'дурак*'], linkDays: 3, repeatLimit: 3, violationsToMute: 3, muteMinutes: 15 });
});

const oldUser = (id = 1) => ({ id, role: 'user', created_at: Date.now() - 30 * 864e5 });

test('banned words: whole word, prefix with *, and look-alike letters', () => {
  assert.equal(A.bannedWordIn('this is a scam'), 'scam');
  assert.equal(A.bannedWordIn('scamper away'), null, 'whole-word entry does not match inside a longer word');
  assert.equal(A.bannedWordIn('ты дураками всех считаешь'), 'дурак*');
  assert.equal(A.bannedWordIn('sсаm'), 'scam', 'Cyrillic с and а look like latin c and a');
  assert.equal(A.bannedWordIn('hello'), null);
});

test('new members cannot post links, older members can', () => {
  const fresh = { id: 2, role: 'user', created_at: Date.now() };
  assert.match(A.checkChatMessage(fresh, 'look https://example.com'), /links/);
  assert.equal(A.checkChatMessage(oldUser(3), 'look https://example.com'), null);
});

test('repeating the same message is blocked on the third time', () => {
  const u = oldUser(4);
  assert.equal(A.checkChatMessage(u, 'hi'), null);
  assert.equal(A.checkChatMessage(u, 'HI'), null);
  assert.match(A.checkChatMessage(u, 'hi'), /repeating/);
});

test('staff are never blocked', () => {
  assert.equal(A.checkChatMessage({ id: 5, role: 'admin', created_at: Date.now() }, 'scam https://x.com'), null);
});

test('three blocked messages in 10 minutes mute the sender', () => {
  db.run("INSERT INTO users (id, email, name, created_at) VALUES (6, 'm@test', 'muteme', 0)");
  const u = oldUser(6);
  assert.equal(A.addViolation(u), null);
  assert.equal(A.addViolation(u), null);
  const until = A.addViolation(u);
  assert.ok(until > Date.now());
  assert.ok(A.isChatMuted(db.get('SELECT * FROM users WHERE id = 6')));
});

test('every second automatic mute in a day gives a spam strike', async () => {
  const T = await import('../src/trust.js');
  const A = await import('../src/automod.js');
  const S = await import('../src/settings.js');
  const db = await import('../src/db.js');
  S.setSite({ probationDays: 0 });
  T.ensureRoot();
  const root = db.get("SELECT * FROM users WHERE role = 'root'");
  const u = T.registerUser('spammer@automod.test', 'spammer', T.createInvite(root));
  const cfg = S.getAutomod();
  const mute = () => { for (let i = 0; i < cfg.violationsToMute; i++) A.addViolation(T.getUser(u.id)); };
  mute();
  assert.equal(T.getUser(u.id).strikes, 0, 'the first mute is only a mute');
  mute();
  assert.equal(T.getUser(u.id).strikes, 1, 'the second mute in a day is a strike');
  assert.ok(db.get("SELECT 1 FROM strikes WHERE user_id = ? AND given_by IS NULL", u.id));
});

test('the built-in list catches swear-word families and disguises, but not ordinary words', async () => {
  const { DEFAULT_WORDS } = await import('../src/wordlist.js');
  const before = S.getAutomod();
  S.setAutomod({ ...before, words: DEFAULT_WORDS });
  for (const bad of ['ну нахуй', 'охуеть', 'распиздяй', 'заебал', 'х.у.й', 'хууууй', 'motherfucker', 'XYЙ']) assert.ok(A.bannedWordIn(bad), bad);
  for (const ok of ['хлеба купил', 'загребать листья', 'мудрый совет', 'мандарины', 'застрахуйте машину', 'тебе привет', 'сукно']) {
    assert.equal(A.bannedWordIn(ok), null, ok);
  }
  S.setAutomod(before);
});

test('ordinary words with listed roots inside are not blocked', async () => {
  const { DEFAULT_WORDS } = await import('../src/wordlist.js');
  const before = S.getAutomod();
  S.setAutomod({ ...before, words: DEFAULT_WORDS });
  for (const ok of ['главная героиня', 'героини романа', 'педикюр', 'Fukushima', 'escorted', 'AirDrop', 'сучки на дереве', 'Иван Хохлов', 'a chink in the armor']) {
    assert.equal(A.bannedWordIn(ok), null, ok);
  }
  assert.ok(A.bannedWordIn('купить героин'));
  S.setAutomod(before);
});

test('photos from phones in HEIC are refused; JPEG data after the picture is cut off', async () => {
  const I = await import('../src/images.js');
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(16)]);
  assert.throws(() => I.prepareMedia({ filename: 'a.heic', data: heic }), /Allowed files/);
  const jpg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');
  const hidden = Buffer.concat([jpg, Buffer.from('ffd8ffe1001045786966000047505320444154414141', 'hex')]); // a second picture with "EXIF"
  const out = I.prepareMedia({ filename: 'x.jpg', data: hidden }).data;
  assert.equal(out.length, jpg.length, 'everything after the end marker goes');
});

test('the built-in list also catches VPN and gambling ads, drug sales and suicide groups', async () => {
  const { DEFAULT_WORDS } = await import('../src/wordlist.js');
  const before = S.getAutomod();
  S.setAutomod({ ...before, words: DEFAULT_WORDS });
  for (const bad of ['скачай VPN тут', 'лучшее онлайн-казино', 'купить закладку недорого', 'как покончить с собой']) assert.ok(A.bannedWordIn(bad), bad);
  for (const ok of ['у меня не работает vpn на работе', 'обсуждаем закон о блокировках']) assert.equal(A.bannedWordIn(ok), null, ok);
  S.setAutomod(before);
});

test('everyday words the sixth check found blocked now pass; the real thing is still caught', async () => {
  const { DEFAULT_WORDS } = await import('../src/wordlist.js');
  const before = S.getAutomod();
  S.setAutomod({ ...before, words: DEFAULT_WORDS });
  for (const ok of ['тихую ночь', 'плохую погоду', 'сухую траву', 'глухую стену', 'выиграли всухую', 'не психуй', 'психуя',
    'Нигерия', 'река Нигер', 'нигерийский', 'звоните +7 912 345 14 88', 'берёзовых чурок', 'рисую pin-up']) {
    assert.equal(A.bannedWordIn(ok), null, ok);
  }
  for (const bad of ['хуй', 'хуйня', 'нигеры', 'ниггер', '14/88', 'pin-up casino', 'чурка']) assert.ok(A.bannedWordIn(bad), bad);
  S.setAutomod(before);
});
