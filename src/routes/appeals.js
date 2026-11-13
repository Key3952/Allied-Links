import { redirect } from '../http.js';
import { esc, UserError, timeTag, timingSafeEq } from '../util.js';
import { t, shown } from '../i18n.js';
import { page, banner, box, csrfField, userLink } from '../views.js';
import { ownerNotice } from './admin.js';
import { isStaff } from '../trust.js';
import { appealPass, endAppealPass } from '../auth.js';
import { appealable, createAppeal, decideAppeal, appealsOf, openAppeals, decidedAppeals, stillStands, mayDecide, rejectedPost, POST_APPEAL_DAYS } from '../appeals.js';

function requireStaff(ctx) {
  if (!ctx.user) throw new UserError(t('You need to log in first.'), 401);
  if (!isStaff(ctx.user)) throw new UserError(t('Admins only.'), 403);
  return ctx.user;
}

const flash = ctx => `${ctx.query.ok ? `<div class="okmsg">${esc(ctx.query.ok)}</div>` : ''}${ctx.query.err ? `<div class="errmsg">${esc(ctx.query.err)}</div>` : ''}`;
const go = (ctx, path, key, msg) => redirect(ctx.res, `${path}?${key}=${encodeURIComponent(msg)}`);
const multiline = s => esc(s).replace(/\n/g, '<br>');

const KIND = { ban: () => t('Appeal against a ban'), timeban: () => t('Appeal against a time ban'), strike: () => t('Appeal against a strike'), post: () => t('Appeal against a rejected post') };
const STATUS = { open: () => t('waiting for an answer'), accepted: () => t('accepted'), rejected: () => t('turned down') };
const ACCEPT = { ban: () => t('Accept: unban'), timeban: () => t('Accept: lift the time ban'), strike: () => t('Accept: remove the strike'), post: () => t('Accept: publish the post') };

// A rejected post as its author wrote it: kept, so it can be copied or appealed instead of written again.
const postPreview = p => (p ? `<div class="histBody">${p.subject ? `<b>${esc(p.subject)}</b><br>` : ''}${multiline(p.body)}${
  p.image ? `<br><a href="/img/${esc(p.image)}" target="_blank">${t('attached file')}</a>` : ''}</div>` : '');

// Who is appealing: a logged-in member, or a banned one with an appeal pass from the login page.
function appellant(ctx) {
  if (ctx.user) return { user: ctx.user, csrf: csrfField(ctx) };
  const pass = appealPass(ctx);
  if (pass) return { user: pass.user, pass, csrf: `<input type="hidden" name="_csrf" value="${esc(pass.csrf)}">` };
  throw new UserError(t('You need to log in first.'), 401);
}

export default function appealRoutes(r) {
  // ---------------------------------------------------------------- members
  r.get('/appeals', ctx => {
    const { user, pass, csrf } = appellant(ctx);
    const item = it => {
      const head = it.kind === 'timeban' ? t('Time ban until {date}', { date: timeTag(it.until) }) : `${KIND[it.kind]()} ${timeTag(it.at)}`;
      return `<div class="queueItem"><div class="queueHead">${head}</div>
        <p>${t('Reason')}: ${esc(shown(it.reason)) || '—'}</p>
        ${it.kind === 'post' ? `${postPreview(it.post)}<p class="muted">${t('The post is kept: you can copy it from here, or appeal within {n} days of the rejection.', { n: POST_APPEAL_DAYS })}</p>` : ''}
        ${it.blocked ? `<p class="muted">${esc(it.blocked)}</p>` : `<form method="post" action="/appeals" class="appealForm">${csrf}
          <input type="hidden" name="kind" value="${it.kind}"><input type="hidden" name="ref" value="${it.ref}">
          <textarea name="text" rows="4" maxlength="2000" required placeholder="${esc(t('Why is the decision wrong?'))}"></textarea>
          <div><input type="submit" value="${t('Send appeal')}"></div></form>`}</div>`;
    };
    const items = appealable(user);
    const history = appealsOf(user.id).map(a => `<li>${timeTag(a.created_at)} &middot; <b>${KIND[a.kind]()}</b> &middot; <span class="appeal-${a.status}">${STATUS[a.status]()}</span>
      <div class="histBody">${multiline(a.text)}</div>${a.answer ? `<div class="appealAnswer">${t('Answer')}: ${multiline(a.answer)}</div>` : ''}</li>`).join('');
    page(ctx, t('Appeals'), `${banner(t('Appeals'), t('ask admins to look at a strike or a ban again'))}${flash(ctx)}
      ${pass ? `<div class="errmsg">${t('Your account is banned. You can read why and ask admins to look again.')}</div>` : ''}
      <div class="homegrid">
      ${box(t('What you can appeal'), items.length ? items.map(item).join('') : `<p>${t('Nothing: you have no strikes, bans or rejected posts.')}</p>`)}
      ${box(t('Your appeals'), history ? `<ul class="appealList">${history}</ul>` : `<p>${t('None yet.')}</p>`)}
      </div>
      ${pass ? `<div class="center"><form method="post" action="/appeals/leave" class="inline">${csrf}<button class="linkbtn">[${t('Leave')}]</button></form></div>` : ''}`);
  });

  r.post('/appeals', ctx => {
    const { user, pass } = appellant(ctx);
    if (pass && !timingSafeEq(ctx.body._csrf || '', pass.csrf)) {
      throw new UserError(t('This form is out of date. Go back, reload the page and try again.'), 403);
    }
    try {
      createAppeal(user, String(ctx.body.kind), ctx.body.ref, ctx.body.text);
    } catch (e) {
      if (e instanceof UserError && e.status !== 401) return go(ctx, '/appeals', 'err', e.message);
      throw e;
    }
    go(ctx, '/appeals', 'ok', t('Appeal sent. The answer will appear on this page.'));
  });

  r.post('/appeals/leave', ctx => {
    const pass = appealPass(ctx);
    if (pass && !timingSafeEq(ctx.body._csrf || '', pass.csrf)) throw new UserError(t('This form is out of date. Go back, reload the page and try again.'), 403);
    endAppealPass(ctx);
    redirect(ctx.res, '/');
  });

  // ---------------------------------------------------------------- admins
  r.get('/admin/appeals', ctx => {
    const me = requireStaff(ctx);
    const open = openAppeals().map(a => `<div class="queueItem">
      <div class="queueHead">${userLink(a.name, a.role)} &middot; ${KIND[a.kind]()} &middot; ${timeTag(a.created_at)} [<a href="/admin/u/${a.user_id}">${t('user')}</a>]</div>
      <p>${t('Reason given')}: ${esc(shown(a.about))}</p>
      ${a.kind === 'post' ? postPreview(rejectedPost(a.ref)) : ''}
      ${stillStands(a) ? '' : `<p class="muted">${t('This no longer stands: it was lifted or has run out.')}</p>`}
      <div class="histBody">${multiline(a.text)}</div>
      ${mayDecide(me, a) ? `<form method="post" action="/admin/appeals/${a.id}" class="queueActions">${csrfField(ctx)}
        <input type="text" name="answer" maxlength="1000" size="50" placeholder="${esc(t('Answer to the member'))}">
        <button name="decision" value="accept">${ACCEPT[a.kind]()}</button>
        <button name="decision" value="reject" class="danger">${t('Reject')}</button></form>`
        : `<p class="muted">${a.kind === 'timeban' ? t('You cannot lift this time ban.') : t('Only root, or a senior admin with the unban power, can decide this.')}</p>`}
      </div>`).join('');
    const done = decidedAppeals().map(a => `<li>${timeTag(a.decided_at)} ${userLink(a.name, a.role)} &middot; ${KIND[a.kind]()} &middot; <span class="appeal-${a.status}">${STATUS[a.status]()}</span>${
      a.decider_name ? ` (${userLink(a.decider_name, a.decider_role)})` : ''}${a.answer ? `: ${esc(a.answer)}` : ''}</li>`).join('');
    page(ctx, t('Appeals'), `${banner(t('Appeals'), t('members ask to lift a strike or a ban'))}${ownerNotice(ctx)}${flash(ctx)}
      ${open || `<p class="center">${t('No open appeals.')}</p>`}
      ${done ? box(t('Answered lately'), `<ul class="appealList">${done}</ul>`) : ''}`);
  });

  r.post('/admin/appeals/:id', ctx => {
    const me = requireStaff(ctx);
    const accept = ctx.body.decision === 'accept';
    try {
      decideAppeal(me, ctx.params.id, accept, ctx.body.answer);
    } catch (e) {
      if (e instanceof UserError && e.status !== 401) return go(ctx, '/admin/appeals', 'err', e.message);
      throw e;
    }
    go(ctx, '/admin/appeals', 'ok', accept ? t('Appeal accepted.') : t('Appeal rejected.'));
  });
}
