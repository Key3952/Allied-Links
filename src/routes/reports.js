import { get, all, run } from '../db.js';
import { redirect, safeBack } from '../http.js';
import { esc, now, UserError, timeTag } from '../util.js';
import { t, tn, sys, shown } from '../i18n.js';
import { page, banner, box, csrfField, postButton, userLink, renderPost, ruleSelect } from '../views.js';
import { ownerNotice } from './admin.js';
import { isStaff, log, getUser } from '../trust.js';
import { deletePost, mayRemovePostOf } from '../posts.js';
import { createReport, openReports, closeReports } from '../reports.js';
import { deleteMessage } from '../realtime.js';
import { removePostFiles } from '../images.js';

const POST_COLS = 'p.*, u.name AS author_name, u.role AS author_role, w.slug AS slug';
const POST_JOIN = 'FROM posts p JOIN users u ON u.id = p.author_id JOIN walls w ON w.id = p.wall_id';

function requireStaff(ctx) {
  if (!ctx.user) throw new UserError(t('You need to log in first.'), 401);
  if (!isStaff(ctx.user)) throw new UserError(t('Admins only.'), 403);
  return ctx.user;
}

const flash = ctx => `${ctx.query.ok ? `<div class="okmsg">${esc(ctx.query.ok)}</div>` : ''}${ctx.query.err ? `<div class="errmsg">${esc(ctx.query.err)}</div>` : ''}`;
const go = (ctx, path, key, msg) => redirect(ctx.res, `${path}${path.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(msg)}`);

export default function reportRoutes(r) {
  // ---------------------------------------------------------------- members: report a post
  r.get('/report/post/:id', ctx => {
    if (!ctx.user) throw new UserError(t('You need to log in first.'), 401);
    const p = get(`SELECT ${POST_COLS} ${POST_JOIN} WHERE p.id = ? AND p.status = 'approved'`, Number(ctx.params.id) || 0);
    if (!p) throw new UserError(t('That is already gone.'), 404);
    const back = `/${p.slug}/thread/${p.thread_id || p.id}#p${p.id}`;
    page(ctx, t('Report'), `${banner(t('Report a post'))}${flash(ctx)}
      <div class="queueItem">${renderPost(ctx, { ...p, thread_id: p.thread_id || null }, { inThread: true, back })}</div>
      <form method="post" action="/report/post/${p.id}" class="postForm">${csrfField(ctx)}
      <table><tbody>
      <tr><td class="postblock">${t('Rule')}</td><td>${ruleSelect()}</td></tr>
      <tr><td class="postblock">${t('What is wrong')}</td><td><input type="text" name="reason" maxlength="300" size="40"> <input type="submit" value="${t('Send report')}"></td></tr>
      <tr><td colspan="2" class="rules"><ul><li>${t('Only admins see reports. The author does not learn who reported them.')}</li></ul></td></tr>
      </tbody></table></form>
      <p class="center">[<a href="${back}">${t('Return')}</a>]</p>`);
  });

  r.post('/report/post/:id', ctx => {
    const id = Number(ctx.params.id) || 0;
    try {
      createReport(ctx.user, 'post', id, ctx.body.rule, ctx.body.reason);
    } catch (e) {
      if (e instanceof UserError && e.status !== 401) return go(ctx, `/report/post/${id}`, 'err', e.message);
      throw e;
    }
    const p = get('SELECT p.id, p.thread_id, w.slug FROM posts p JOIN walls w ON w.id = p.wall_id WHERE p.id = ?', id);
    page(ctx, t('Report'), `${banner(t('Report a post'))}<div class="okmsg">${t('Thank you. Admins will look at it.')}</div>
      <p class="center">[<a href="/${esc(p.slug)}/thread/${p.thread_id || p.id}#p${p.id}">${t('Return')}</a>]</p>`);
  });

  // ---------------------------------------------------------------- admins: the report queue
  r.get('/admin/reports', ctx => {
    requireStaff(ctx);
    const items = openReports().map(item => {
      let content;
      if (item.kind === 'post') {
        const p = get(`SELECT ${POST_COLS} ${POST_JOIN} WHERE p.id = ?`, item.id);
        content = p ? renderPost(ctx, p, { inThread: true, back: '/admin/reports' }) : `<p class="muted">${t('That is already gone.')}</p>`;
      } else {
        const m = get(`SELECT m.*, u.name, u.role, g.name AS gname FROM messages m JOIN users u ON u.id = m.author_id
          JOIN chat_groups g ON g.id = m.group_id WHERE m.id = ?`, item.id);
        content = m ? `<div class="reportedMsg">${timeTag(m.created_at)} ${userLink(m.name, m.role)} ${t('in')} <a href="/admin/chats/${m.group_id}?before=${m.id + 1}">${esc(m.gname)}</a>:
          <div class="histBody">${esc(m.body).replace(/\n/g, '<br>')}</div></div>` : `<p class="muted">${t('That is already gone.')}</p>`;
      }
      const authorId = item.kind === 'post' ? get('SELECT author_id FROM posts WHERE id = ?', item.id)?.author_id
        : get('SELECT author_id FROM messages WHERE id = ?', item.id)?.author_id;
      return `<div class="queueItem">
        <div class="queueHead">${item.kind === 'post' ? t('Post No.{id}', { id: item.id }) : t('Chat message')} &middot; ${tn(item.reports.length, '{n} report|{n} reports')}</div>
        ${content}
        <ul class="reportList">${item.reports.map(rep => `<li>${timeTag(rep.created_at)} <b>${esc(rep.reporter)}</b>: ${esc(shown(rep.reason))}</li>`).join('')}</ul>
        <div class="queueActions">
          ${postButton(ctx, `/admin/reports/${item.kind}/${item.id}/remove`, t('Delete it'), { cls: 'danger', confirm: t('Delete it?') })}
          ${postButton(ctx, `/admin/reports/${item.kind}/${item.id}/dismiss`, t('Nothing wrong'), { cls: '' })}
          ${authorId ? `[<a href="/admin/u/${authorId}">${t('strike / ban author')}</a>]` : ''}
        </div></div>`;
    }).join('');
    page(ctx, t('Reports'), `${banner(t('Reports'), t('posts and messages members complained about'))}${ownerNotice(ctx)}${flash(ctx)}
      ${items || `<p class="center">${t('No open reports.')}</p>`}`);
  });

  r.post('/admin/reports/:kind/:id/:action', ctx => {
    const me = requireStaff(ctx);
    const { kind, action } = ctx.params;
    const id = Number(ctx.params.id) || 0;
    if (!['post', 'message'].includes(kind) || !['remove', 'dismiss'].includes(action)) throw new UserError(t('Page not found.'), 404);
    try {
      if (action === 'remove') {
        if (kind === 'message') {
          if (get('SELECT 1 FROM messages WHERE id = ? AND deleted = 0', id)) deleteMessage(me, id);
        } else {
          const p = get('SELECT p.*, w.slug FROM posts p JOIN walls w ON w.id = p.wall_id WHERE p.id = ?', id);
          if (p && p.status !== 'deleted') {
            if (!mayRemovePostOf(me, getUser(p.author_id))) throw new UserError(t('You are not allowed to do that to this user.'), 403);
            deletePost(me, p);
          }
        }
      }
      closeReports(me, kind, id, action === 'remove');
    } catch (e) {
      if (e instanceof UserError) return go(ctx, '/admin/reports', 'err', e.message);
      throw e;
    }
    go(ctx, safeBack(ctx.body.back, '/admin/reports'), 'ok', action === 'remove' ? t('Deleted.') : t('Report closed.'));
  });
}
