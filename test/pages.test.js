// Starts the real server on a spare port and opens every page as a guest and as root:
// none of them may crash. Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allied-pages-'));
const port = 3900 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${port}`;
let server, rootCookie;

before(async () => {
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ROOT_EMAIL: 'root@pages.test', BASE_URL: base },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* starting */ }
    await new Promise(r => setTimeout(r, 100));
  }
  // A root session, a wall with a thread and a reply, and a chat group, written straight into the database.
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const sid = crypto.randomBytes(24).toString('base64url');
  const t = Date.now();
  db.prepare('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, 1, ?, ?, ?)')
    .run(crypto.createHash('sha256').update(sid).digest('hex'), 'x', t, t + 864e5);
  db.prepare("INSERT INTO walls (slug, title, description, created_at) VALUES ('b', 'Random', 'test wall', ?)").run(t);
  db.prepare("INSERT INTO posts (wall_id, author_id, subject, body, status, created_at, bumped_at) VALUES (1, 1, 'Hello', '>greentext', 'approved', ?, ?)").run(t, t);
  db.prepare("INSERT INTO posts (wall_id, thread_id, author_id, body, status, created_at, bumped_at) VALUES (1, 1, 1, '>>1 reply', 'pending', ?, ?)").run(t, t);
  db.prepare("INSERT INTO chat_groups (name, created_at) VALUES ('general', ?)").run(t);
  // The server made the admins' chat first; the tests want 'general' to be group 1.
  db.exec("UPDATE chat_groups SET id = 999 WHERE visibility = 'staff'; UPDATE chat_groups SET id = 1, visibility = 'open' WHERE name = 'general'");
  db.prepare("INSERT INTO messages (group_id, author_id, body, created_at) VALUES (1, 1, 'hi', ?)").run(t);
  db.close();
  rootCookie = `sid=${sid}`;
});

after(() => server?.kill());

const GUEST = ['/', '/rules', '/privacy', '/login', '/register', '/b/', '/b/catalog', '/b/thread/1', '/p/1'];
const ROOT = ['/', '/rules', '/tree', '/tree?all=1', '/tree?view=graph', '/tree?view=graph&all=1', '/invites', '/settings', '/chat', '/u/root', '/b/', '/b/thread/1', '/b/catalog',
  '/mod', '/admin', '/admin/users', '/admin/users?f=banned', '/admin/u/1', '/admin/admins', '/admin/walls', '/admin/groups',
  '/admin/chats', '/admin/chats/1', '/admin/automod', '/admin/automod?test=casino', '/admin/rules', '/admin/settings', '/admin/log', '/admin/reports', '/admin/appeals', '/appeals', '/admin/chatmedia', '/server', '/admin/server', '/admin/server/1', '/report/post/1', '/notifications',
  '/api/chat/groups/1/messages'];

for (const lang of ['en', 'ru']) {
  test(`guest pages open (${lang})`, async () => {
    for (const p of GUEST) {
      const res = await fetch(base + p, { headers: { Cookie: `lang=${lang}` }, redirect: 'manual' });
      assert.ok(res.status < 400, `${p} -> ${res.status}`);
    }
  });
  test(`root pages open (${lang})`, async () => {
    for (const p of ROOT) {
      const res = await fetch(base + p, { headers: { Cookie: `${rootCookie}; lang=${lang}` }, redirect: 'manual' });
      assert.ok(res.status < 400, `${p} -> ${res.status}`);
    }
  });
}

test('Russian is only for members: guests always get English and no language switch', async () => {
  const guest = await (await fetch(`${base}/rules`, { headers: { Cookie: 'lang=ru', 'Accept-Language': 'ru-RU,ru' } })).text();
  assert.match(guest, /<html lang="en">/);
  assert.ok(!guest.includes('/lang/ru'), 'no switch for guests');
  const member = await (await fetch(`${base}/rules`, { headers: { Cookie: `${rootCookie}; lang=ru` } })).text();
  assert.match(member, /<html lang="ru">/);
  assert.ok(member.includes('/lang/en'), 'members switch at the bottom');
});

test('admin pages are closed to guests', async () => {
  for (const p of ['/admin', '/admin/users', '/mod', '/admin/chats', '/settings']) {
    const res = await fetch(base + p, { redirect: 'manual' });
    assert.equal(res.status, 401, p);
  }
});

test('redirects stay on this site and never crash', async () => {
  for (const back of ['//evil.test', '/%5Cevil.test', '/%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82']) {
    const res = await fetch(`${base}/lang/ru?back=${back}`, { redirect: 'manual' });
    assert.ok(res.status < 400, `${back} -> ${res.status}`);
    assert.equal(res.headers.get('location'), '/', back);
  }
});

test('forms from sandboxed frames (Origin: null) are refused', async () => {
  const res = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual',
    headers: { Origin: 'null', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=a%40b.test' });
  assert.equal(res.status, 403);
});

test('logging out closes the open chat connection', async () => {
  const { default: WebSocket } = await import('ws');
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const sid = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, 1, ?, ?, ?)')
    .run(crypto.createHash('sha256').update(sid).digest('hex'), 'y', Date.now(), Date.now() + 864e5);
  db.close();
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Cookie: `sid=${sid}`, Origin: base } });
  await new Promise((resolve, reject) => { ws.once('message', resolve); ws.once('error', reject); });
  const closed = new Promise(resolve => ws.once('close', code => resolve(code)));
  await fetch(`${base}/logout`, { method: 'POST', redirect: 'manual',
    headers: { Cookie: `sid=${sid}`, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: '_csrf=y' });
  const code = await Promise.race([closed, new Promise(r => setTimeout(() => r('still open'), 3000))]);
  assert.equal(code, 4001);
});

test('a post rejected with a ready-made reason shows it in the reader\'s language', async () => {
  const res = await fetch(`${base}/mod/reject/2`, { method: 'POST', redirect: 'manual',
    headers: { Cookie: rootCookie, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: '_csrf=x&tpl=2&reason=see+FAQ&back=/mod' });
  assert.equal(res.status, 303);
  const page = await (await fetch(`${base}/u/root`, { headers: { Cookie: `${rootCookie}; lang=ru` } })).text();
  assert.match(page, /Не по теме этой стены\. — see FAQ/);
});

test('deleting posts: members delete their own replies, not threads others answered; admins delete anything', async () => {
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const t = Date.now();
  const eve = Number(db.prepare("INSERT INTO users (email, name, role, created_at) VALUES ('eve@pages.test', 'eve', 'user', ?)").run(t).lastInsertRowid);
  const sid = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(crypto.createHash('sha256').update(sid).digest('hex'), eve, 'z', t, t + 864e5);
  const add = (thread, author) => Number(db.prepare("INSERT INTO posts (wall_id, thread_id, author_id, body, status, created_at, bumped_at) VALUES (1, ?, ?, 'x', 'approved', ?, ?)")
    .run(thread, author, t, t).lastInsertRowid);
  const op = add(null, eve), rootReply = add(op, 1), eveReply = add(op, eve);
  const del = (id, cookie, csrf) => fetch(`${base}/post/${id}/delete`, { method: 'POST', redirect: 'manual',
    headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `_csrf=${csrf}` });
  const status = id => db.prepare('SELECT status FROM posts WHERE id = ?').get(id).status;

  assert.equal((await del(op, `sid=${sid}`, 'z')).status, 403, 'others replied: only an admin can delete the thread');
  assert.equal((await del(rootReply, `sid=${sid}`, 'z')).status, 403, 'not their reply');
  assert.equal((await del(eveReply, `sid=${sid}`, 'z')).status, 303);
  assert.equal(status(eveReply), 'deleted');
  assert.equal(status(op), 'approved', 'deleting a reply leaves the thread alone');
  assert.equal((await del(op, rootCookie, 'x')).status, 303);
  assert.equal(status(op), 'deleted');
  assert.equal(status(rootReply), 'deleted', 'the whole thread goes');
  assert.ok(db.prepare('SELECT 1 FROM server_messages WHERE user_id = ? AND author_id IS NULL').get(eve), 'the author is told in their server chat');
  db.close();
});

test('profiles: questionnaire is escaped; a closed profile hides posts from members, not from admins', async () => {
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const t = Date.now();
  const mk = (name, csrf) => {
    const id = Number(db.prepare("INSERT INTO users (email, name, role, created_at) VALUES (?, ?, 'user', ?)").run(`${name}@pages.test`, name, t).lastInsertRowid);
    const sid = crypto.randomBytes(24).toString('base64url');
    db.prepare('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(crypto.createHash('sha256').update(sid).digest('hex'), id, csrf, t, t + 864e5);
    return { id, cookie: `sid=${sid}` };
  };
  const fay = mk('fay', 'f'), gus = mk('gus', 'g');
  db.prepare("INSERT INTO posts (wall_id, author_id, subject, body, status, created_at, bumped_at) VALUES (1, ?, 'FaySecretSubject', 'x', 'approved', ?, ?)").run(fay.id, t, t);
  db.close();
  const save = body => fetch(`${base}/settings/profile`, { method: 'POST', redirect: 'manual',
    headers: { Cookie: fay.cookie, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  assert.equal((await save('_csrf=f&open=1&bg=ocean&about=%3Cscript%3Ex%3C%2Fscript%3E&interests=cats')).status, 303);
  const open = await (await fetch(`${base}/u/fay`, { headers: { Cookie: gus.cookie } })).text();
  assert.match(open, /bg-ocean/);
  assert.match(open, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.ok(!open.includes('<script>x</script>'));
  assert.match(open, /FaySecretSubject/);
  await save('_csrf=f&bg=ocean&interests=cats'); // no "open" box: closed
  const closed = await (await fetch(`${base}/u/fay`, { headers: { Cookie: gus.cookie } })).text();
  assert.ok(!closed.includes('FaySecretSubject') && !closed.includes('cats') && !closed.includes('bg-ocean'));
  const asAdmin = await (await fetch(`${base}/u/fay`, { headers: { Cookie: rootCookie } })).text();
  assert.match(asAdmin, /FaySecretSubject/);
  assert.match(asAdmin, /Statistics/);
});

test('search finds members and posts, Cyrillic case-insensitive, and escapes the query', async () => {
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const t = Date.now();
  db.prepare("INSERT INTO posts (wall_id, author_id, subject, body, status, created_at, bumped_at) VALUES (1, 1, 'Привет Мир', 'тело 100% правда', 'approved', ?, ?)").run(t, t);
  db.prepare("INSERT INTO posts (wall_id, author_id, subject, body, status, created_at, bumped_at) VALUES (1, 1, 'hidden draft', 'привет', 'pending', ?, ?)").run(t, t);
  db.close();
  const html = async (q, cookie = rootCookie) => (await fetch(`${base}/search?q=${encodeURIComponent(q)}`, { headers: { Cookie: cookie } })).text();
  const a = await html('ПРИВЕТ');
  assert.match(a, /<mark>Привет<\/mark> Мир/);
  assert.ok(!a.includes('hidden draft'), 'posts waiting for approval are not found');
  assert.match(await html('100%'), /100%<\/mark>/);
  assert.ok(!(await html('_')).includes('Привет Мир'), '_ is not a wildcard');
  assert.match(await html('roo'), /href="\/u\/root"/);
  assert.ok(!(await html('roo', '')).includes('href="/u/root"'), 'guests do not search members');
  const x = await html('<img src=x onerror=alert(1)>');
  assert.ok(!x.includes('<img src=x'));
});

test('posts take video, sound, and pictures with music; files are served with byte ranges', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c636000010000050001a5f645400000000049454e44ae426082', 'hex');
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2000, 7)]);
  const post = async (files, body = 'media test') => {
    const fd = new FormData();
    fd.set('_csrf', 'x');
    fd.set('body', body);
    for (const [field, name, data, type] of files) fd.set(field, new Blob([data], { type }), name);
    return fetch(`${base}/b/`, { method: 'POST', redirect: 'manual', headers: { Cookie: rootCookie, Origin: base }, body: fd });
  };
  assert.equal((await post([['file', 'song.mp3', mp3, 'audio/mpeg']])).status, 303);
  assert.equal((await post([['file', 'pic.png', png, 'image/png'], ['music', 'tune.mp3', mp3, 'audio/mpeg']], 'pic with music')).status, 303);
  const bad = await post([['file', 'song.mp3', mp3, 'audio/mpeg'], ['music', 'tune.mp3', mp3, 'audio/mpeg']]);
  assert.match(await bad.text(), /Music can only be attached to a picture/);
  const wall = await (await fetch(`${base}/b/`, { headers: { Cookie: rootCookie } })).text();
  assert.match(wall, /<audio class="postAudio" src="\/img\/[\w-]+\.mp3"/);
  assert.match(wall, /class="file withMusic"/);
  const src = /<audio class="postAudio" src="(\/img\/[\w-]+\.mp3)"/.exec(wall)[1];
  const part = await fetch(base + src, { headers: { Range: 'bytes=0-9' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 0-9/${mp3.length}`);
  assert.equal((await part.arrayBuffer()).byteLength, 10);
  const whole = await fetch(base + src);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-type'), 'audio/mpeg');
});

test('a wall cannot take the name of a page (server, search, ...)', async () => {
  for (const slug of ['server', 'search', 'appeals']) {
    const res = await fetch(`${base}/admin/walls`, { method: 'POST', redirect: 'manual',
      headers: { Cookie: rootCookie, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `_csrf=x&slug=${slug}&title=T` });
    assert.match(decodeURIComponent(res.headers.get('location') || ''), /reserved/, slug);
  }
});

test('chat files: members wait for approval, an approved file is reused without a copy, a rejected one is refused', async () => {
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const t = Date.now();
  const mk = (name, csrf) => {
    const id = Number(db.prepare("INSERT INTO users (email, name, role, created_at) VALUES (?, ?, 'user', ?)").run(`${name}@pages.test`, name, t).lastInsertRowid);
    const sid = crypto.randomBytes(24).toString('base64url');
    db.prepare('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(crypto.createHash('sha256').update(sid).digest('hex'), id, csrf, t, t + 864e5);
    db.prepare('INSERT INTO chat_members (group_id, user_id) VALUES (1, ?)').run(id);
    return { id, cookie: `sid=${sid}`, csrf };
  };
  const ann = mk('ann', 'a1'), ben = mk('ben', 'b1');
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c636000010000050001a5f645400000000049454e44ae426082', 'hex');
  const png2 = Buffer.concat([png.subarray(0, 33), Buffer.from('0000000474455874610062', 'hex'), png.subarray(33)]); // other bytes, same picture
  const upload = async (who, data, body = 'look') => {
    const fd = new FormData();
    fd.set('_csrf', who.csrf); fd.set('group', '1'); fd.set('body', body); fd.set('file', new Blob([data], { type: 'image/png' }), 'p.png');
    const res = await fetch(`${base}/api/chat/upload`, { method: 'POST', headers: { Cookie: who.cookie, Origin: base }, body: fd });
    return { status: res.status, data: await res.json() };
  };
  const history = async who => (await (await fetch(`${base}/api/chat/groups/1/messages`, { headers: { Cookie: who.cookie } })).json()).messages;

  const first = await upload(ann, png);
  assert.equal(first.status, 200);
  assert.equal(first.data.pending, true);
  assert.ok((await history(ann)).some(m => m.file && m.pending), 'the uploader sees it, marked as waiting');
  assert.ok(!(await history(ben)).some(m => m.file), 'others do not see it yet');
  const fileRow = new DatabaseSync(path.join(dataDir, 'allied.db')).prepare('SELECT * FROM chat_files ORDER BY id DESC LIMIT 1').get();
  assert.equal((await fetch(`${base}/chatfile/${fileRow.file}`, { headers: { Cookie: ben.cookie } })).status, 404);

  const ok = await fetch(`${base}/admin/chatmedia/${fileRow.id}/approve`, { method: 'POST', redirect: 'manual',
    headers: { Cookie: rootCookie, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: '_csrf=x' });
  assert.equal(ok.status, 303);
  assert.ok((await history(ben)).some(m => m.file && !m.pending), 'after approval everyone sees it');
  assert.equal((await fetch(`${base}/chatfile/${fileRow.file}`, { headers: { Cookie: ben.cookie } })).status, 200);

  const again = await upload(ben, png, 'same picture');
  assert.equal(again.data.pending, false, 'the same file was approved before: no waiting');
  const count = () => new DatabaseSync(path.join(dataDir, 'allied.db')).prepare('SELECT COUNT(*) AS n FROM chat_files').get().n;
  assert.equal(count(), 1, 'and no second copy');

  const other = await upload(ann, png2, 'another');
  assert.equal(other.data.pending, true);
  const row2 = new DatabaseSync(path.join(dataDir, 'allied.db')).prepare('SELECT * FROM chat_files ORDER BY id DESC LIMIT 1').get();
  await fetch(`${base}/admin/chatmedia/${row2.id}/reject`, { method: 'POST', redirect: 'manual',
    headers: { Cookie: rootCookie, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: '_csrf=x&reason=nope' });
  assert.ok(!(await history(ann)).some(m => m.body === 'another'), 'the waiting message goes away');
  const retry = await upload(ann, png2);
  assert.equal(retry.status, 400);
  assert.match(retry.data.error, /turned this file down/);
  db.close();
});

test('>>123 in a chat message brings a card of that wall post', async () => {
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  db.prepare("INSERT INTO messages (group_id, author_id, body, created_at) VALUES (1, 1, 'see >>1 and >>999999', ?)").run(Date.now());
  db.close();
  const { messages } = await (await fetch(`${base}/api/chat/groups/1/messages`, { headers: { Cookie: rootCookie } })).json();
  const m = messages.find(x => x.body.startsWith('see >>1'));
  assert.equal(m.refs['1'].slug, 'b');
  assert.equal(m.refs['999999'], undefined, 'missing posts get no card');
  const wall = await (await fetch(`${base}/b/thread/1`, { headers: { Cookie: rootCookie } })).text();
  assert.match(wall, /href="\/chat\?ref=1"/);
});

test('the server remembers the last read chat message for every device', async () => {
  const { default: WebSocket } = await import('ws');
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const t = Date.now();
  const id = Number(db.prepare("INSERT INTO users (email, name, role, created_at) VALUES ('reader@pages.test', 'reader', 'user', 0)").run().lastInsertRowid);
  db.prepare('INSERT INTO chat_members (group_id, user_id) VALUES (1, ?)').run(id);
  const sid = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(crypto.createHash('sha256').update(sid).digest('hex'), id, 'r', t, t + 864e5);
  const newest = db.prepare('SELECT MAX(id) AS id FROM messages WHERE group_id = 1 AND deleted = 0').get().id;
  db.close();
  const hello = async () => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Cookie: `sid=${sid}`, Origin: base } });
    const m = await new Promise((resolve, reject) => { ws.once('message', d => resolve(JSON.parse(d))); ws.once('error', reject); });
    return { ws, group: m.groups.find(g => g.id === 1) };
  };
  const first = await hello();
  assert.ok(first.group.unread > 0, 'an account older than the messages starts with them unread');
  first.ws.send(JSON.stringify({ t: 'read', group: 1, id: newest }));
  await new Promise(r => setTimeout(r, 300));
  first.ws.close();
  const second = await hello();
  assert.equal(second.group.unread, 0);
  assert.equal(second.group.lastRead, newest);
  second.ws.close();
});

test('voice: an invisible admin is hidden from members; an admin can mute someone for everyone', async () => {
  const { default: WebSocket } = await import('ws');
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const t = Date.now();
  const id = Number(db.prepare("INSERT INTO users (email, name, role, created_at) VALUES ('voicer@pages.test', 'voicer', 'user', ?)").run(t).lastInsertRowid);
  db.prepare('INSERT INTO chat_members (group_id, user_id) VALUES (1, ?)').run(id);
  const sid = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(crypto.createHash('sha256').update(sid).digest('hex'), id, 'v', t, t + 864e5);
  db.close();
  const open = async cookie => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Cookie: cookie, Origin: base } });
    const inbox = [];
    ws.on('message', d => inbox.push(JSON.parse(d)));
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    await new Promise(r => setTimeout(r, 200));
    return { ws, inbox, send: o => ws.send(JSON.stringify(o)), last: kind => [...inbox].reverse().find(m => m.t === kind) };
  };
  const admin = await open(rootCookie);
  const member = await open(`sid=${sid}`);
  const room = admin.last('hello').voice['1'][0].id;
  admin.send({ t: 'vjoin', group: 1, room, hidden: true });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(admin.last('vjoined').hidden, true);
  const seenByMember = member.last('voice').rooms.flatMap(r => r.members);
  assert.equal(seenByMember.length, 0, 'the member does not see the invisible admin');
  assert.ok(admin.last('voice').rooms.flatMap(r => r.members).some(m => m.hidden), 'admins do see it');

  member.send({ t: 'vjoin', group: 1, room });
  await new Promise(r => setTimeout(r, 300));
  const myCid = member.last('hello').cid;
  assert.ok(member.last('vjoined').peers.length === 1, 'the member connects to the listener (so it can hear)');
  admin.send({ t: 'vforce', cid: myCid, on: true });
  await new Promise(r => setTimeout(r, 300));
  assert.equal(member.last('vforced').on, true);
  member.send({ t: 'vmute', muted: false });
  await new Promise(r => setTimeout(r, 200));
  const me = member.last('voice').rooms.flatMap(r => r.members).find(m => m.cid === myCid);
  assert.equal(me.forced, true);
  assert.equal(me.muted, true, 'an admin-muted member cannot unmute');
  admin.ws.close();
  member.ws.close();
});

test('voice: members see one empty room even while an admin listens invisibly', async () => {
  const { default: WebSocket } = await import('ws');
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const t = Date.now();
  db.prepare("INSERT INTO chat_groups (name, created_at) VALUES ('quiet', ?)").run(t);
  const gid = db.prepare("SELECT id FROM chat_groups WHERE name = 'quiet'").get().id;
  const id = Number(db.prepare("INSERT INTO users (email, name, role, created_at) VALUES ('quiet@pages.test', 'quietone', 'user', ?)").run(t).lastInsertRowid);
  db.prepare('INSERT INTO chat_members (group_id, user_id) VALUES (?, ?)').run(gid, id);
  const sid = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(crypto.createHash('sha256').update(sid).digest('hex'), id, 'q', t, t + 864e5);
  db.close();
  const open = async cookie => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Cookie: cookie, Origin: base } });
    const inbox = [];
    ws.on('message', d => inbox.push(JSON.parse(d)));
    await new Promise(r => ws.once('open', r));
    await new Promise(r => setTimeout(r, 200));
    return { ws, inbox, last: k => [...inbox].reverse().find(m => m.t === k && (!m.group || m.group === gid)) };
  };
  const admin = await open(rootCookie), member = await open(`sid=${sid}`);
  const room = admin.last('hello').voice[gid][0].id;
  admin.ws.send(JSON.stringify({ t: 'vjoin', group: gid, room, hidden: true }));
  await new Promise(r => setTimeout(r, 300));
  const rooms = member.last('voice').rooms;
  assert.equal(rooms.length, 1, 'still just one room');
  assert.equal(rooms[0].id, room, 'and it is the one where the admin listens');
  assert.equal(rooms[0].members.length, 0);
  admin.ws.close();
  member.ws.close();
});

test('a member puts at most two reactions on one message', async () => {
  const { default: WebSocket } = await import('ws');
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const mid = Number(db.prepare("INSERT INTO messages (group_id, author_id, body, created_at) VALUES (1, 1, 'react to me', ?)").run(Date.now()).lastInsertRowid);
  db.close();
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Cookie: rootCookie, Origin: base } });
  const inbox = [];
  ws.on('message', d => inbox.push(JSON.parse(d)));
  await new Promise(r => ws.once('open', r));
  const hello = await new Promise(r => { const tick = () => (inbox.find(m => m.t === 'hello') ? r(inbox.find(m => m.t === 'hello')) : setTimeout(tick, 20)); tick(); });
  for (const e of hello.reactions.slice(0, 3)) ws.send(JSON.stringify({ t: 'react', id: mid, emoji: e }));
  await new Promise(r => setTimeout(r, 400));
  assert.ok(inbox.some(m => m.t === 'err' && /At most 2/.test(m.msg)), 'the third one is refused');
  const count = new DatabaseSync(path.join(dataDir, 'allied.db')).prepare('SELECT COUNT(*) AS n FROM reactions WHERE message_id = ?').get(mid).n;
  assert.equal(count, 2);
  ws.close();
});

test('groups: members join open groups themselves; hidden groups stay hidden; the admins\' chat is for admins only', async () => {
  const { default: WebSocket } = await import('ws');
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const t = Date.now();
  const openId = Number(db.prepare("INSERT INTO chat_groups (name, visibility, created_at) VALUES ('openclub', 'open', ?)").run(t).lastInsertRowid);
  const hiddenId = Number(db.prepare("INSERT INTO chat_groups (name, visibility, created_at) VALUES ('secretclub', 'hidden', ?)").run(t).lastInsertRowid);
  const staffId = db.prepare("SELECT id FROM chat_groups WHERE visibility = 'staff'").get().id;
  const id = Number(db.prepare("INSERT INTO users (email, name, role, created_at) VALUES ('joiner@pages.test', 'joiner', 'user', ?)").run(t).lastInsertRowid);
  const sid = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO sessions (id, user_id, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .run(crypto.createHash('sha256').update(sid).digest('hex'), id, 'j', t, t + 864e5);
  db.close();
  const cookie = `sid=${sid}`;
  const browse = await (await fetch(`${base}/api/chat/browse`, { headers: { Cookie: cookie } })).json();
  assert.ok(browse.groups.some(g => g.id === openId));
  assert.ok(!browse.groups.some(g => g.id === hiddenId || g.id === staffId), 'hidden and admin groups are not listed');

  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { Cookie: cookie, Origin: base } });
  const inbox = [];
  ws.on('message', d => inbox.push(JSON.parse(d)));
  await new Promise(r => ws.once('open', r));
  await new Promise(r => setTimeout(r, 200));
  assert.ok(!inbox.find(m => m.t === 'hello').groups.some(g => g.id === staffId), 'members do not get the admins\' chat');
  ws.send(JSON.stringify({ t: 'gjoin', group: hiddenId }));
  ws.send(JSON.stringify({ t: 'gjoin', group: staffId }));
  ws.send(JSON.stringify({ t: 'gjoin', group: openId }));
  await new Promise(r => setTimeout(r, 400));
  assert.equal(inbox.filter(m => m.t === 'err').length, 2, 'hidden and admin groups cannot be joined');
  const groups = [...inbox].reverse().find(m => m.t === 'groups').groups;
  assert.ok(groups.some(g => g.id === openId && g.member));
  ws.send(JSON.stringify({ t: 'gleave', group: openId }));
  await new Promise(r => setTimeout(r, 300));
  assert.ok(![...inbox].reverse().find(m => m.t === 'groups').groups.some(g => g.id === openId), 'and left again');
  ws.close();
  const asRoot = await (await fetch(`${base}/api/chat/groups/${staffId}/messages`, { headers: { Cookie: rootCookie } })).status;
  const asMember = await (await fetch(`${base}/api/chat/groups/${staffId}/messages`, { headers: { Cookie: cookie } })).status;
  assert.equal(asRoot, 200);
  assert.equal(asMember, 403);
});

test('pages, scripts and styles go out gzipped; pictures get small thumbnails', async () => {
  const page = await fetch(`${base}/rules`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(page.headers.get('content-encoding'), 'gzip');
  const css = await fetch(`${base}/static/style.css?v=1`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(css.headers.get('content-encoding'), 'gzip');
  assert.ok((await css.text()).includes('.homegrid'), 'still readable after unpacking');
  const plain = await fetch(`${base}/static/style.css`, { headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(plain.headers.get('content-encoding'), null);

  // A tiny JPEG as the "thumbnail" (what the browser makes) next to the real picture.
  const jpg = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c636000010000050001a5f645400000000049454e44ae426082', 'hex');
  const fd = new FormData();
  fd.set('_csrf', 'x'); fd.set('body', 'with a thumbnail');
  fd.set('file', new Blob([png], { type: 'image/png' }), 'big.png');
  fd.set('thumb', new Blob([jpg], { type: 'image/jpeg' }), 'thumb.jpg');
  assert.equal((await fetch(`${base}/b/`, { method: 'POST', redirect: 'manual', headers: { Cookie: rootCookie, Origin: base }, body: fd })).status, 303);
  const wall = await (await fetch(`${base}/b/`, { headers: { Cookie: rootCookie } })).text();
  const m = /<img src="(\/img\/[\w-]+\.jpg)" data-full="(\/img\/[\w-]+\.png)"/.exec(wall);
  assert.ok(m, 'the wall shows the thumbnail and keeps the full picture for opening');
  assert.equal((await fetch(base + m[1])).status, 200);
});

test('pages and static files load nothing from other servers (no foreign CDN, fonts, analytics)', async () => {
  const offsite = /(?:src|href)\s*=\s*["'](?:https?:)?\/\/(?!127\.0\.0\.1)|@import|fonts\.googleapis|googletagmanager|google-analytics|recaptcha|hcaptcha|cdnjs|jsdelivr|unpkg/i;
  for (const p of ['/', '/rules', '/privacy', '/login', '/register', '/b/']) {
    const html = await (await fetch(base + p)).text();
    assert.ok(!offsite.test(html.replace(/href="mailto:[^"]*"/g, '')), p);
  }
  for (const f of ['style.css', 'site.js', 'chat.js', 'tree.js']) {
    const text = await (await fetch(`${base}/static/${f}`)).text();
    assert.ok(!/https?:\/\/(?!localhost)[a-z0-9.-]+\.[a-z]{2,}/i.test(text.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')), f);
  }
  const csp = (await fetch(`${base}/`)).headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/, 'and the browser is told to refuse anything else');
});

test('consent to the privacy policy is recorded with its time and version, and asked again when missing', async () => {
  const before = await (await fetch(`${base}/rules`, { headers: { Cookie: rootCookie } })).text();
  assert.match(before, /consentNotice/, 'root never agreed in this test database: the site asks');
  const res = await fetch(`${base}/privacy/accept`, { method: 'POST', redirect: 'manual',
    headers: { Cookie: rootCookie, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: '_csrf=x&back=/rules' });
  assert.equal(res.status, 303);
  const row = new DatabaseSync(path.join(dataDir, 'allied.db')).prepare('SELECT consent_at, consent_version FROM users WHERE id = 1').get();
  assert.ok(row.consent_at > Date.now() - 60e3);
  assert.match(row.consent_version, /^\d{4}-\d\d-\d\d(\.\d+)?$/); // a date, plus the edition when it changed twice that day
  const after = await (await fetch(`${base}/rules`, { headers: { Cookie: rootCookie } })).text();
  assert.ok(!after.includes('consentNotice'));
  assert.match(await (await fetch(`${base}/privacy`, { headers: { Cookie: rootCookie } })).text(), /agreed to this version/);
});

test('"18+" is on every page, including login, registration and error pages', async () => {
  for (const p of ['/login', '/register', '/privacy', '/rules', '/no-such-page-at-all', '/b/thread/999999']) {
    const html = await (await fetch(base + p)).text();
    assert.match(html, /class="age"[^>]*>18\+</, p);
  }
});

test('a senior admin profile offers no "make admin"; root removes strikes right from a profile', async () => {
  const db = new DatabaseSync(path.join(dataDir, 'allied.db'));
  const t0 = Date.now();
  const id = Number(db.prepare("INSERT INTO users (email, name, role, created_at, strikes) VALUES ('sen@pages.test', 'seniorx', 'senior', ?, 2)").run(t0).lastInsertRowid);
  db.prepare('INSERT INTO sponsors (user_id, sponsor_id, created_at) VALUES (?, 1, ?)').run(id, t0);
  for (const r of ['first', 'second']) db.prepare('INSERT INTO strikes (user_id, given_by, reason, created_at) VALUES (?, 1, ?, ?)').run(id, r, t0);
  db.close();
  const page = await (await fetch(`${base}/u/seniorx`, { headers: { Cookie: `${rootCookie}; lang=en` } })).text();
  assert.ok(!page.includes('Make admin'), 'no button that would take their powers away');
  assert.ok(page.includes('Demote to member') && page.includes('change powers'));
  assert.ok(page.includes(`/admin/strike/`) && page.includes('Remove all strikes'));
  const res = await fetch(`${base}/admin/u/${id}/strikes/clear`, { method: 'POST', redirect: 'manual',
    headers: { Cookie: rootCookie, Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: '_csrf=x&back=/u/seniorx' });
  assert.equal(res.status, 303);
  const after = new DatabaseSync(path.join(dataDir, 'allied.db'));
  assert.equal(after.prepare('SELECT strikes FROM users WHERE id = ?').get(id).strikes, 0);
  after.close();
});
