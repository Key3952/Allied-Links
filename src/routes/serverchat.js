import { redirect } from '../http.js';
import { esc, UserError, timeTag } from '../util.js';
import { t, shown } from '../i18n.js';
import { page, banner, box, csrfField, userLink, capcode } from '../views.js';
import { ownerNotice } from './admin.js';
import { getUser } from '../trust.js';
import { canAnswer, memberWrites, staffAnswers, threadOf, markSeen, threadList } from '../serverchat.js';

const flash = ctx => `${ctx.query.ok ? `<div class="okmsg">${esc(ctx.query.ok)}</div>` : ''}${ctx.query.err ? `<div class="errmsg">${esc(ctx.query.err)}</div>` : ''}`;
const go = (ctx, path, key, msg) => redirect(ctx.res, `${path}?${key}=${encodeURIComponent(msg)}`);
const multiline = s => esc(s).replace(/\n/g, '<br>');

function requireUser(ctx) {
  if (!ctx.user) throw new UserError(t('You need to log in first.'), 401);
  return ctx.user;
}
function requireAnswerer(ctx) {
  const u = requireUser(ctx);
  if (!canAnswer(u)) throw new UserError(t('Root has not asked you to answer the server chat.'), 403);
  return u;
}

// One thread as chat bubbles. `ownerId` is the member whose thread it is.
function thread(rows, ownerId) {
  if (!rows.length) return `<p class="muted">${t('No messages yet.')}</p>`;
  return `<div class="serverThread">${rows.map(m => {
    const who = m.author_id === null ? `<b>${t('Server')}</b>` : m.author_id === ownerId ? userLink(m.author_name, null)
      : `${userLink(m.author_name, null)}${capcode(m.author_role)}`;
    const side = m.author_id === null ? 'sys' : m.author_id === ownerId ? 'member' : 'staff';
    return `<div class="smsg ${side}"><div class="smeta">${who} ${timeTag(m.created_at)}</div><div class="sbody">${
      m.author_id === null ? esc(shown(m.body)) : multiline(m.body)}</div></div>`;
  }).join('')}</div>`;
}

const writeForm = (ctx, action, placeholder) => `<form method="post" action="${action}" class="serverForm">${csrfField(ctx)}
  <textarea name="body" rows="3" maxlength="2000" required placeholder="${esc(placeholder)}"></textarea>
  <div><input type="submit" value="${t('Send')}"></div></form>`;

export default function serverChatRoutes(r) {
  // ---------------------------------------------------------------- members: their own thread
  r.get('/server', ctx => {
    const u = requireUser(ctx);
    const rows = threadOf(u.id);
    markSeen(u.id, 'member');
    page(ctx, t('Server chat'), `${banner(t('Server chat'), t('strikes, bans and other notices about you; admins answer here'))}${flash(ctx)}
      ${box(t('Your thread'), `${thread(rows, u.id)}${writeForm(ctx, '/server', t('Ask admins something or explain yourself'))}
        <p class="muted">${t('Only you and the admins root picked can see this thread. To dispute a strike or a ban, use <a href="/appeals">appeals</a>.')}</p>`)}`);
  });

  r.post('/server', ctx => {
    const u = requireUser(ctx);
    try {
      memberWrites(u, ctx.body.body);
    } catch (e) {
      if (e instanceof UserError && e.status !== 401) return go(ctx, '/server', 'err', e.message);
      throw e;
    }
    redirect(ctx.res, '/server');
  });

  // ---------------------------------------------------------------- answering admins
  r.get('/admin/server', ctx => {
    requireAnswerer(ctx);
    const list = threadList();
    page(ctx, t('Server chat'), `${banner(t('Server chat'), t('threads of members with the server'))}${ownerNotice(ctx)}${flash(ctx)}
      ${list.length ? `<table class="tbl"><tr><th>${t('Member')}</th><th>${t('Last message')}</th><th></th></tr>${list.map(s => `<tr${s.last_from === 'member' ? ' class="hot"' : ''}>
        <td>${userLink(s.name, s.role)}${s.status !== 'active' ? ` <span class="banned">(${t('banned')})</span>` : ''}</td><td>${timeTag(s.last_at)}</td>
        <td>${s.last_from === 'member' ? `<b>${t('waiting for an answer')}</b> · ` : ''}<a href="/admin/server/${s.user_id}">${t('open')}</a></td></tr>`).join('')}</table>`
        : `<p class="center">${t('No threads yet.')}</p>`}`);
  });

  r.get('/admin/server/:uid', ctx => {
    const me = requireAnswerer(ctx);
    const member = getUser(ctx.params.uid);
    if (!member) throw new UserError(t('No such user.'), 404);
    const rows = threadOf(member.id);
    markSeen(member.id, 'staff');
    page(ctx, t('Server chat'), `${banner(t('Server chat'), member.name)}${flash(ctx)}
      <p class="center">[<a href="/admin/server">${t('all threads')}</a>] [<a href="/admin/u/${member.id}">${t('moderate this user')}</a>]</p>
      ${box(member.name, `${thread(rows, member.id)}${member.id === me.id ? '' : writeForm(ctx, `/admin/server/${member.id}`, t('Answer as {name}', { name: me.name }))}`)}`);
  });

  r.post('/admin/server/:uid', ctx => {
    const me = requireAnswerer(ctx);
    const uid = Number(ctx.params.uid) || 0;
    try {
      staffAnswers(me, uid, ctx.body.body);
    } catch (e) {
      if (e instanceof UserError && e.status !== 401 && e.status !== 403) return go(ctx, `/admin/server/${uid}`, 'err', e.message);
      throw e;
    }
    redirect(ctx.res, `/admin/server/${uid}`);
  });
}
