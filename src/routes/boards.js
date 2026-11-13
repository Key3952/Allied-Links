import path from 'node:path';
import { get, all, run, insert, tx, uploadsDir } from '../db.js';
import { redirect, send, safeBack, sendFile } from '../http.js';
import { config } from '../config.js';
import { esc, now, UserError, line, timeTag } from '../util.js';
import { t, tn, sys } from '../i18n.js';
import { page, banner, box, renderPost, postForm, userLink } from '../views.js';
import { isStaff, requireActive, log, getUser } from '../trust.js';
import { saveMedia, saveThumb, removeImage, removePostFiles, MEDIA_TYPES, MEDIA_NAME_RE, kindOf, isAnimated } from '../images.js';
import { serverSay } from '../serverchat.js';
import { deletePost, mayRemovePostOf } from '../posts.js';
import { recordAccess } from '../retention.js';
import { searchForm } from './search.js';
import { flushNotices } from '../notify.js';

const THREADS_PER_PAGE = 10;
const PREVIEW_REPLIES = 3;
const MAX_PENDING = 5;
const MAX_BODY = 4000;

export const RESERVED_SLUGS = new Set(['login', 'logout', 'register', 'auth', 'admin', 'mod', 'chat', 'api', 'ws', 'static',
  'img', 'u', 'p', 'post', 'tree', 'invites', 'vouch', 'rules', 'lang', 'healthz', 'favicon.ico', 'robots.txt',
  'settings', 'report', 'appeals', 'notifications', 'search']);

const POST_COLS = 'p.*, u.name AS author_name, u.role AS author_role, w.slug AS slug';
const POST_JOIN = 'FROM posts p JOIN users u ON u.id = p.author_id JOIN walls w ON w.id = p.wall_id';

// Everyone sees approved posts; authors also see their own pending posts; staff see the whole queue inline.
function visibility(ctx) {
  if (isStaff(ctx.user)) return { sql: "p.status IN ('approved', 'pending')", args: [] };
  if (ctx.user) return { sql: "(p.status = 'approved' OR (p.status = 'pending' AND p.author_id = ?))", args: [ctx.user.id] };
  return { sql: "p.status = 'approved'", args: [] };
}

function getWall(slug) {
  const w = get('SELECT * FROM walls WHERE slug = ?', String(slug).toLowerCase());
  if (!w) throw new UserError(t('There is no such wall.'), 404);
  return w;
}

// What a moderation action on this wall said (approved, rejected, or why it could not be done).
const flash = ctx => `${ctx.query.ok ? `<div class="okmsg">${esc(ctx.query.ok)}</div>` : ''}${ctx.query.err ? `<div class="errmsg">${esc(ctx.query.err)}</div>` : ''}`;

function wallHeader(ctx, wall) {
  return `${banner(`/${wall.slug}/ - ${wall.title}`, esc(wall.description))}${flash(ctx)}<div class="center">${searchForm('', wall.slug)}</div>`;
}

function threadPreview(ctx, op, back) {
  const vis = visibility(ctx);
  const replies = all(`SELECT ${POST_COLS} ${POST_JOIN} WHERE p.thread_id = ? AND ${vis.sql} ORDER BY p.id DESC LIMIT ?`,
    op.id, ...vis.args, PREVIEW_REPLIES).reverse();
  const total = get(`SELECT COUNT(*) AS n FROM posts p WHERE p.thread_id = ? AND ${vis.sql}`, op.id, ...vis.args).n;
  const omitted = total - replies.length;
  return `<div class="thread" id="t${op.id}">${renderPost(ctx, op, { back })}${
    omitted > 0 ? `<span class="summary">${tn(omitted, '{n} reply omitted.|{n} replies omitted.')} ${
      t('<a href="{url}">Click here</a> to view.', { url: `/${esc(op.slug)}/thread/${op.id}` })}</span>` : ''}${
    replies.map(p => renderPost(ctx, p, { back })).join('')}</div><hr>`;
}

async function createPost(ctx, wall, threadId) {
  const u = ctx.user;
  requireActive(u, t('post'));
  const subject = line(ctx.body.subject, 100);
  const body = String(ctx.body.body || '').replace(/\r\n?/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
  const file = ctx.files.file;
  const music = ctx.files.music;
  if (body.length > MAX_BODY) throw new UserError(t('Comment is too long (max {n} characters).', { n: MAX_BODY }));
  if (!body && !file) throw new UserError(t('Write a comment or attach a file.'));
  const staff = isStaff(u);
  if (!staff) {
    const pending = get("SELECT COUNT(*) AS n FROM posts WHERE author_id = ? AND status = 'pending'", u.id).n;
    if (pending >= MAX_PENDING) throw new UserError(t('You already have {n} posts waiting for approval. Wait until an admin reviews them.', { n: MAX_PENDING }));
    const last = get('SELECT MAX(created_at) AS t FROM posts WHERE author_id = ?', u.id).t;
    if (last && now() - last < 15e3) throw new UserError(t('You are posting too fast. Wait a few seconds.'));
  }
  const main = file ? saveMedia(file) : null;
  let tune = null;
  if (music) {
    if (main?.kind !== 'image') {
      if (main) removeImage(main.file);
      throw new UserError(t('Music can only be attached to a picture.'));
    }
    try { tune = saveMedia(music, ['audio']); } catch (e) { removeImage(main.file); throw e; }
  }
  const thumb = main?.kind === 'image' && !isAnimated(main.file) ? saveThumb(ctx.files.thumb) : null; // GIFs and animated WEBP keep moving
  const at = now();
  const status = staff ? 'approved' : 'pending';
  const id = tx(() => {
    const newId = insert(`INSERT INTO posts (wall_id, thread_id, author_id, subject, body, image, image_name, image_size, thumb, audio, audio_name, audio_size,
      status, mod_by, mod_at, created_at, bumped_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    wall.id, threadId, u.id, subject, body, main?.file ?? null, main?.name ?? null, main?.size ?? null, thumb, tune?.file ?? null, tune?.name ?? null, tune?.size ?? null,
    status, staff ? u.id : null, staff ? at : null, at, at);
    if (staff && threadId) run('UPDATE posts SET bumped_at = ? WHERE id = ?', at, threadId);
    return newId;
  });
  recordAccess(u.id, ctx.ip, 'post', String(id));
  redirect(ctx.res, `/${wall.slug}/thread/${threadId || id}#p${id}`);
}

export default function boardRoutes(r) {
  r.get('/', ctx => {
    const walls = all(`SELECT w.*, (SELECT COUNT(*) FROM posts p WHERE p.wall_id = w.id AND p.thread_id IS NULL AND p.status = 'approved') AS threads
      FROM walls w ORDER BY w.position, w.id`);
    const latest = all(`SELECT ${POST_COLS} ${POST_JOIN} WHERE p.status = 'approved' ORDER BY COALESCE(p.mod_at, p.created_at) DESC LIMIT 10`);
    const stats = get(`SELECT (SELECT COUNT(*) FROM users WHERE status = 'active') AS members,
      (SELECT COUNT(*) FROM posts WHERE status = 'approved') AS posts, (SELECT COUNT(*) FROM chat_groups) AS groups`);
    const wallList = walls.length
      ? `<ul class="walllist">${walls.map(w => `<li><a href="/${esc(w.slug)}/">/${esc(w.slug)}/ - ${esc(w.title)}</a> <span class="muted">${tn(w.threads, '{n} thread|{n} threads')}</span>${
        w.description ? `<br><span class="desc">${esc(w.description)}</span>` : ''}</li>`).join('')}</ul>`
      : `<p>${t('No walls yet.')}${ctx.user?.role === 'root' ? ` ${t('Create the first one in <a href="/admin/walls">admin → walls</a>.')}` : ''}</p>`;
    const latestList = latest.length
      ? `<ul class="latest">${latest.map(p => `<li>${timeTag(p.created_at)} <a href="/${esc(p.slug)}/thread/${p.thread_id || p.id}#p${p.id}">/${esc(p.slug)}/ No.${p.id}</a> ${
        userLink(p.author_name, p.author_role)}: ${esc((p.subject || p.body || `[${t('image')}]`).slice(0, 90))}</li>`).join('')}</ul>`
      : `<p>${t('Nothing posted yet.')}</p>`;
    page(ctx, t('Home'), `${banner(config.siteName, t('an invite-only imageboard with group chat'))}
      <div class="homegrid">
        ${box(t('Walls'), wallList)}
        ${box(t('How it works'), `<ul>
          <li>${t("Anyone can read the walls. Only members can post, and every post waits for an admin's approval.")}</li>
          <li>${t('You join with an invite code from a member, who then vouches for you. Ban them and their whole branch falls, unless someone else vouches too.')}</li>
          <li>${t('Members talk in <a href="/chat">group chats</a> with voice rooms.')}</li>
          <li><a href="/rules">${t('What is not allowed, and the rules of the trust system')}</a></li></ul>`)}
        ${box(t('Latest posts'), latestList)}
        ${box(t('Stats'), `<p>${tn(stats.members, '{n} member|{n} members')} &middot; ${tn(stats.posts, '{n} post|{n} posts')} &middot; ${tn(stats.groups, '{n} chat group|{n} chat groups')}</p>`)}
      </div>`);
  });

  r.get('/p/:id', ctx => {
    const vis = visibility(ctx);
    const p = get(`SELECT ${POST_COLS} ${POST_JOIN} WHERE p.id = ? AND ${vis.sql}`, Number(ctx.params.id) || 0, ...vis.args);
    if (!p) throw new UserError(t('That post does not exist or is not visible.'), 404);
    redirect(ctx.res, `/${p.slug}/thread/${p.thread_id || p.id}#p${p.id}`, 302);
  });

  // Files of posts. Video and sound need byte ranges so players can seek.
  r.get('/img/:file', ctx => {
    const name = ctx.params.file;
    if (!MEDIA_NAME_RE.test(name)) throw new UserError(t('Not found.'), 404);
    const p = get('SELECT status, author_id FROM posts WHERE image = ? OR audio = ? OR thumb = ?', name, name, name);
    const allowed = p && (p.status === 'approved' || (['pending', 'rejected'].includes(p.status) && (isStaff(ctx.user) || ctx.user?.id === p.author_id)));
    if (!allowed) throw new UserError(t('Not found.'), 404);
    sendFile(ctx, path.join(uploadsDir, name), MEDIA_TYPES[name.split('.').pop()],
      p.status === 'approved' ? 'public, max-age=86400' : 'private, no-store'); // a day: a deleted post's picture does not linger in caches
  });

  r.post('/post/:id/delete', ctx => {
    const u = ctx.user;
    if (!u) throw new UserError(t('You need to log in first.'), 401);
    const p = get(`SELECT ${POST_COLS} ${POST_JOIN} WHERE p.id = ? AND p.status IN ('approved', 'pending')`, Number(ctx.params.id) || 0);
    if (!p) throw new UserError(t('No such post.'), 404);
    if (p.author_id !== u.id && !isStaff(u)) throw new UserError(t('You can only delete your own posts.'), 403);
    if (p.author_id !== u.id && !mayRemovePostOf(u, getUser(p.author_id))) throw new UserError(t('You are not allowed to do that to this user.'), 403);
    // Deleting a thread takes its replies with it, so a member cannot wipe out other people's replies.
    if (!p.thread_id && !isStaff(u) && get("SELECT 1 FROM posts WHERE thread_id = ? AND author_id <> ? AND status IN ('approved', 'pending')", p.id, u.id)) {
      throw new UserError(t('Other members have replied to this thread, so only an admin can delete it now.'), 403);
    }
    deletePost(u, p);
    const back = safeBack(ctx.body.back, `/${p.slug}/`);
    redirect(ctx.res, !p.thread_id && back.includes(`/thread/${p.id}`) ? `/${p.slug}/` : back);
  });

  r.get('/:slug/catalog', ctx => {
    const wall = getWall(ctx.params.slug);
    const vis = visibility(ctx);
    const threads = all(`SELECT ${POST_COLS}, (SELECT COUNT(*) FROM posts r WHERE r.thread_id = p.id AND r.status = 'approved') AS replies
      ${POST_JOIN} WHERE p.wall_id = ? AND p.thread_id IS NULL AND ${vis.sql} ORDER BY p.bumped_at DESC LIMIT 150`, wall.id, ...vis.args);
    page(ctx, `/${wall.slug}/ ${t('Catalog')}`, `${wallHeader(ctx, wall)}
      <div class="navlinks2">[<a href="/${esc(wall.slug)}/">${t('Return')}</a>] ${t('Catalog')}</div><hr>
      <div class="catalog">${threads.map(th => `<div class="cthread${th.status === 'pending' ? ' pending' : ''}"><a href="/${esc(wall.slug)}/thread/${th.id}">${
        th.image && kindOf(th.image) === 'image' ? `<img src="/img/${esc(th.thumb || th.image)}" alt="" loading="lazy">`
          : th.image ? `<div class="noimg">${kindOf(th.image) === 'video' ? '🎬' : '🎵'} ${esc(th.image_name || '')}</div>` : `<div class="noimg">${t('no image')}</div>`}</a>
        <div class="cmeta">R: <b>${th.replies}</b>${th.status === 'pending' ? ` <span class="pendingtag">[${t('pending')}]</span>` : ''}</div>
        <div class="cteaser">${th.subject ? `<b>${esc(th.subject)}</b>: ` : ''}${esc(th.body.slice(0, 160))}</div></div>`).join('') || `<p>${t('No threads yet.')}</p>`}</div>`);
  });

  r.get('/:slug/thread/:id', ctx => {
    const wall = getWall(ctx.params.slug);
    const vis = visibility(ctx);
    const op = get(`SELECT ${POST_COLS} ${POST_JOIN} WHERE p.id = ? AND p.wall_id = ? AND p.thread_id IS NULL AND ${vis.sql}`,
      Number(ctx.params.id) || 0, wall.id, ...vis.args);
    if (!op) throw new UserError(t('This thread does not exist, was deleted, or is still waiting for approval.'), 404);
    const back = ctx.url.pathname;
    const replies = all(`SELECT ${POST_COLS} ${POST_JOIN} WHERE p.thread_id = ? AND ${vis.sql} ORDER BY p.id`, op.id, ...vis.args);
    const canReply = op.status === 'approved';
    page(ctx, op.subject || `/${wall.slug}/ No.${op.id}`, `${wallHeader(ctx, wall)}
      ${canReply ? postForm(ctx, `/${wall.slug}/thread/${op.id}`, { reply: true }) : `<div class="postFormNote">${t('Replies open once this thread is approved.')}</div>`}
      <hr><div class="navlinks2">[<a href="/${esc(wall.slug)}/">${t('Return')}</a>] [<a href="/${esc(wall.slug)}/catalog">${t('Catalog')}</a>] [<a href="#bottom">${t('Bottom')}</a>]</div><hr>
      <div class="thread" id="t${op.id}">${renderPost(ctx, op, { inThread: true, back })}${replies.map(p => renderPost(ctx, p, { inThread: true, back })).join('')}</div>
      <hr id="bottom"><div class="navlinks2">[<a href="/${esc(wall.slug)}/">${t('Return')}</a>] [<a href="#top">${t('Top')}</a>] ${tn(replies.length, '{n} reply|{n} replies')}</div>`);
  });

  r.post('/:slug/thread/:id', async ctx => {
    const wall = getWall(ctx.params.slug);
    const op = get("SELECT id FROM posts WHERE id = ? AND wall_id = ? AND thread_id IS NULL AND status = 'approved'", Number(ctx.params.id) || 0, wall.id);
    if (!op) throw new UserError(t('You can only reply to an approved thread.'), 404);
    await createPost(ctx, wall, op.id);
  });

  r.get('/:slug', ctx => {
    const wall = getWall(ctx.params.slug);
    if (!ctx.url.pathname.endsWith('/')) return redirect(ctx.res, `/${wall.slug}/`, 301);
    const vis = visibility(ctx);
    const total = get(`SELECT COUNT(*) AS n FROM posts p WHERE p.wall_id = ? AND p.thread_id IS NULL AND ${vis.sql}`, wall.id, ...vis.args).n;
    const pages = Math.max(1, Math.ceil(total / THREADS_PER_PAGE));
    const pageNo = Math.min(pages, Math.max(1, Number(ctx.query.page) || 1));
    const threads = all(`SELECT ${POST_COLS} ${POST_JOIN} WHERE p.wall_id = ? AND p.thread_id IS NULL AND ${vis.sql}
      ORDER BY p.bumped_at DESC LIMIT ? OFFSET ?`, wall.id, ...vis.args, THREADS_PER_PAGE, (pageNo - 1) * THREADS_PER_PAGE);
    const back = `/${wall.slug}/${pageNo > 1 ? `?page=${pageNo}` : ''}`;
    const pager = Array.from({ length: pages }, (_, i) => (i + 1 === pageNo ? `[<b>${i + 1}</b>]` : `[<a href="/${esc(wall.slug)}/?page=${i + 1}">${i + 1}</a>]`)).join(' ');
    page(ctx, `/${wall.slug}/ - ${wall.title}`, `${wallHeader(ctx, wall)}
      ${postForm(ctx, `/${wall.slug}/`)}
      <hr><div class="navlinks2">[<a href="/${esc(wall.slug)}/catalog">${t('Catalog')}</a>]</div><hr>
      ${threads.map(op => threadPreview(ctx, op, back)).join('') || `<p class="center">${t('No threads yet. Start one!')}</p><hr>`}
      <div class="pagelist">${pager}</div>`);
  });

  r.post('/:slug', async ctx => {
    const wall = getWall(ctx.params.slug);
    await createPost(ctx, wall, null);
  });
}
