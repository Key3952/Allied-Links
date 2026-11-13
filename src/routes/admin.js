import { get, all, run, insert, tx, freshId } from '../db.js';
import { redirect, safeBack } from '../http.js';
import { esc, now, UserError, timeTag, line } from '../util.js';
import { t, tn, N, sys, shown, lang } from '../i18n.js';
import { page, banner, box, csrfField, postButton, userLink, renderPost, ruleSelect, rejectForm } from '../views.js';
import {
  PERM_NAMES, isStaff, isRoot, isTimeBanned, canPunish, strikeLimit, getUser, getUserByName, sponsorsOf, inviteesOf, log, can, permsOf, PERMS,
  giveStrike, removeStrike, timeBan, liftTimeBan, liftChatMute, chatTimeout, TIMEOUTS, previewBan, banUser, unbanUser, setRole,
} from '../trust.js';
import { ruleText, hasRfLink, RF_RULE } from '../settings.js';
import { getRules, setRules, getAutomod, setAutomod, AUTOMOD_DEFAULTS, getSite, setSite, getRejectReasons, setRejectReasons } from '../settings.js';
import { flushNotices } from '../notify.js';
import { serverSay, canAnswer } from '../serverchat.js';
import { pendingChatFileCount } from '../chatfiles.js';
import { recordsOf, findRecordsUsers, retentionDays, MIN_RETENTION_DAYS } from '../retention.js';
import { bannedWordIn, isChatMuted } from '../automod.js';
import { DEFAULT_WORDS } from '../wordlist.js';
import { reactionsFor, deleteMessage, setPinned } from '../realtime.js';
import { removePostFiles } from '../images.js';
import { bus } from '../events.js';
import { RESERVED_SLUGS } from './boards.js';

function requireStaff(ctx) {
  if (!ctx.user) throw new UserError(t('You need to log in first.'), 401);
  if (!isStaff(ctx.user)) throw new UserError(t('Admins only.'), 403);
  return ctx.user;
}
// Root, or a senior admin to whom root gave this power.
function requirePerm(ctx, perm) {
  if (!ctx.user) throw new UserError(t('You need to log in first.'), 401);
  if (!can(ctx.user, perm)) throw new UserError(t('Only root, or a senior admin with that power, can do this.'), 403);
  return ctx.user;
}

// Log actions whose plain names are also button labels ("delete") read better as events.
const LOG_NAMES = { delete: N('post deleted'), pin: N('message pinned'), unpin: N('message unpinned'), demote: N('removed from admins') };
// Role choice with the senior admin's powers as checkboxes (root only).
function roleForm(ctx, u, back) {
  const mine = permsOf(u);
  return `<form method="post" action="/admin/u/${u.id}/role" class="roleForm">${csrfField(ctx)}
    <input type="hidden" name="back" value="${esc(back)}">
    <select name="role">${['user', 'admin', 'senior'].map(r => `<option value="${r}"${u.role === r ? ' selected' : ''}>${{ user: t('Member'), admin: t('Admin'), senior: t('Senior admin') }[r]}</option>`).join('')}</select>
    <div class="perms">${PERMS.map(p => `<label><input type="checkbox" name="perm_${p}" value="1"${mine.includes(p) ? ' checked' : ''}> ${t(PERM_NAMES[p])}</label>`).join('')}</div>
    <p class="muted">${t('The checkboxes count only for a senior admin.')}</p>
    <input type="submit" value="${t('Save')}"></form>`;
}

const flash = ctx => `${ctx.query.ok ? `<div class="okmsg">${esc(ctx.query.ok)}</div>` : ''}${ctx.query.err ? `<div class="errmsg">${esc(ctx.query.err)}</div>` : ''}`;
const go = (ctx, path, key, msg) => redirect(ctx.res, `${path}${path.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(msg)}`);

// Runs an action; user-facing errors come back to `path` as a message instead of an error page.
function act(ctx, path, fn) {
  try {
    const msg = fn();
    go(ctx, path, 'ok', msg || t('Done.'));
  } catch (e) {
    if (e instanceof UserError) return go(ctx, path, 'err', e.message);
    throw e;
  }
}

// A reason from the form: a picked site rule (kept in both languages), free text, or both.
function reasonFrom(body) {
  const extra = line(body.reason, 300);
  const n = Number(body.rule) || 0;
  const en = getRules('en')[n - 1] && ruleText(getRules('en')[n - 1]), ru = getRules('ru')[n - 1] && ruleText(getRules('ru')[n - 1]);
  if (!n || (!en && !ru)) return extra;
  return sys('@rule', { n, en: en || ru, ru: ru || en, extra });
}
const reasonFields = placeholder => `${ruleSelect()} <input type="text" name="reason" placeholder="${esc(placeholder)}" maxlength="300">`;

const POST_COLS = 'p.*, u.name AS author_name, u.role AS author_role, u.strikes AS author_strikes, w.slug AS slug';
const POST_JOIN = 'FROM posts p JOIN users u ON u.id = p.author_id JOIN walls w ON w.id = p.wall_id';

// Pages for staff warn while the owner contact is empty (only those who can set it see the warning).
export const ownerNotice = ctx => (can(ctx.user, 'rules') && !getSite().ownerEmail
  ? `<div class="notice ownerNotice">⚠ ${t('The owner contact email is not set. The law requires a contact for complaints about illegal content and copyright.')} <a href="/admin/settings#owner">${t('Set it now')}</a></div>` : '');

function adminNav(ctx) {
  const files = pendingChatFileCount();
  const links = [['/mod', t('queue')], ['/admin/chatmedia', `${t('chat files')}${files ? ` (${files})` : ''}`], ['/admin/reports', t('reports')], ['/admin/appeals', t('appeals')], ['/admin/users', t('users')]];
  for (const [perm, href, label] of [['admins', '/admin/admins', t('admins')], ['walls', '/admin/walls', t('walls')], ['groups', '/admin/groups', t('chat groups')]]) if (can(ctx.user, perm)) links.push([href, label]);
  links.push(['/admin/chats', t('chat history')], ['/admin/automod', t('auto-moderation')]);
  if (canAnswer(ctx.user)) links.push(['/admin/server', t('server chat')]);
  if (can(ctx.user, 'rules')) links.push(['/admin/rules', t('rules')], ['/admin/settings', t('site settings')]);
  if (isRoot(ctx.user)) links.push(['/admin/records', t('records')]);
  links.push(['/admin/log', t('log')]);
  return `${ownerNotice(ctx)}<div class="navlinks2">${links.map(([href, label]) => `[<a href="${href}">${label}</a>]`).join(' ')}</div><hr>`;
}

// The reject form of the approval queue: a ready-made reason, a site rule, and/or free text.
function rejectReason(body) {
  const n = Number(body.tpl) || 0;
  const en = getRejectReasons('en')[n - 1], ru = getRejectReasons('ru')[n - 1];
  if (n && (en || ru)) return sys('@text', { en: en || ru, ru: ru || en, extra: reasonFrom(body) || '' });
  return reasonFrom(body) || null;
}

export const timeoutLabel = m => (m < 60 ? tn(m, '{n} minute|{n} minutes') : m < 1440 ? tn(m / 60, '{n} hour|{n} hours') : tn(m / 1440, '{n} day|{n} days'));

function outcomeHtml(out) {
  const list = arr => arr.map(x => userLink(x.name, x.role)).join(', ');
  const parts = [];
  const direct = out.banned.filter(b => b.kind === 'direct');
  const byStrikes = out.banned.filter(b => b.kind === 'strikes');
  if (direct.length) parts.push(`<li><b>${t('Banned:')}</b> ${list(direct)}</li>`);
  if (out.collapsed.length) parts.push(`<li><b>${t('Tree collapse — {n} more banned:', { n: out.collapsed.length })}</b> ${list(out.collapsed)}</li>`);
  if (out.struck.length) parts.push(`<li><b>${t('Strikes given:')}</b> ${out.struck.map(s => `${userLink(s.name, s.role)} → ${s.total}/${s.limit}`).join(', ')}</li>`);
  if (byStrikes.length) parts.push(`<li><b>${t('Banned for reaching the strike limit (their branches collapse too):')}</b> ${list(byStrikes)}</li>`);
  return `<ul>${parts.join('') || `<li>${t('Nothing happens.')}</li>`}</ul>`;
}

const outcomeText = out => {
  const n = out.banned.length + out.collapsed.length;
  return [out.struck.length ? tn(out.struck.length, '{n} strike given.|{n} strikes given.') : '',
    n ? tn(n, '{n} account banned in total.|{n} accounts banned in total.') : ''].filter(Boolean).join(' ') || t('Done.');
};

export default function adminRoutes(r) {
  // ---------------------------------------------------------------- queue
  r.get('/mod', ctx => {
    requireStaff(ctx);
    const posts = all(`SELECT ${POST_COLS} ${POST_JOIN} WHERE p.status = 'pending' ORDER BY p.id LIMIT 100`);
    const total = get("SELECT COUNT(*) AS n FROM posts WHERE status = 'pending'").n;
    const flagPosts = getAutomod().flagPosts;
    const items = posts.map(p => {
      const where = p.thread_id
        ? t('reply in {link}', { link: `<a href="/${esc(p.slug)}/thread/${p.thread_id}">/${esc(p.slug)}/ No.${p.thread_id}</a>` })
        : t('new thread on {link}', { link: `<a href="/${esc(p.slug)}/">/${esc(p.slug)}/</a>` });
      const word = flagPosts ? bannedWordIn(`${p.subject}\n${p.body}`) : null;
      return `<div class="queueItem">
        <div class="queueHead">${where} &middot; ${t('author strikes {n}/{max}', { n: p.author_strikes, max: strikeLimit(p.author_role) })}</div>
        ${word ? `<div class="automodflag">⚠ ${t('Auto-moderation: contains a banned word ("{word}")', { word: esc(word) })}</div>` : ''}
        ${renderPost(ctx, p, { inThread: true, back: '/mod' })}
        <div class="queueActions">
          ${postButton(ctx, `/mod/approve/${p.id}`, t('Approve'), { back: '/mod', cls: 'approve' })}
          ${rejectForm(ctx, p, '/mod')}
          [<a href="/admin/u/${p.author_id}">${t('strike / ban author')}</a>]
        </div></div>`;
    }).join('');
    page(ctx, t('Moderation queue'), `${banner(t('Moderation queue'), tn(total, '{n} post waiting|{n} posts waiting'))}${adminNav(ctx)}${flash(ctx)}
      ${total > 1 ? `<div class="para">${postButton(ctx, '/mod/approve-all', t('Approve all {n} shown', { n: Math.min(total, 100) }), { cls: '', confirm: t('Approve every post on this page?') })}</div>` : ''}
      ${items || `<p class="center">${t('The queue is empty.')}</p>`}`);
  });

  const approve = (u, p) => {
    const at = now();
    run("UPDATE posts SET status = 'approved', mod_by = ?, mod_at = ? WHERE id = ?", u.id, at, p.id);
    run('UPDATE posts SET bumped_at = ? WHERE id = ?', at, p.thread_id || p.id);
  };
  const pendingPost = id => {
    const p = get("SELECT * FROM posts WHERE id = ? AND status = 'pending'", Number(id) || 0);
    if (!p) throw new UserError(t('That post is no longer waiting (someone else may have handled it).'));
    return p;
  };

  r.post('/mod/approve/:id', ctx => {
    const u = requireStaff(ctx);
    act(ctx, safeBack(ctx.body.back, '/mod'), () => {
      const p = pendingPost(ctx.params.id);
      if (p.thread_id && !get("SELECT 1 FROM posts WHERE id = ? AND status = 'approved'", p.thread_id)) {
        throw new UserError(t('Approve the thread itself first.'));
      }
      approve(u, p);
      return t('Post No.{id} approved.', { id: p.id });
    });
  });

  r.post('/mod/approve-all', ctx => {
    const u = requireStaff(ctx);
    act(ctx, '/mod', () => tx(() => {
      // Threads first, so their replies can be approved in the same pass.
      const posts = all("SELECT * FROM posts WHERE status = 'pending' ORDER BY (thread_id IS NOT NULL), id LIMIT 100");
      let n = 0;
      for (const p of posts) {
        if (p.thread_id && !get("SELECT 1 FROM posts WHERE id = ? AND status = 'approved'", p.thread_id)) continue;
        approve(u, p);
        n++;
      }
      return tn(n, '{n} post approved.|{n} posts approved.');
    }));
  });

  r.post('/mod/reject/:id', ctx => {
    const u = requireStaff(ctx);
    act(ctx, safeBack(ctx.body.back, '/mod'), () => {
      const p = pendingPost(ctx.params.id);
      const reason = rejectReason(ctx.body);
      if (ctx.body.strike === '1' && !canPunish(u, getUser(p.author_id))) throw new UserError(t('You are not allowed to do that to this user.'), 403);
      run(`UPDATE posts SET status = 'rejected', mod_by = ?, mod_at = ?, mod_reason = ? WHERE (id = ? OR thread_id = ?) AND status IN ('pending', 'approved')`,
        u.id, now(), reason, p.id, p.id); // files stay hidden until the storage period ends (retention.js)
      // Spam and the like: the same reason also becomes a strike.
      if (ctx.body.strike === '1') giveStrike(u, p.author_id, reason || sys('rejected post No.{id}', { id: p.id }), { post: p.id });
      const author = getUser(p.author_id);
      if (author && author.id !== u.id) {
        serverSay(author.id, reason ? sys('Your post No.{id} was rejected: {reason}', { id: p.id, reason }) : sys('Your post No.{id} was rejected.', { id: p.id }));
        flushNotices();
      }
      return t('Post No.{id} rejected.', { id: p.id });
    });
  });

  // ---------------------------------------------------------------- overview and users
  r.get('/admin', ctx => {
    requireStaff(ctx);
    const s = get(`SELECT (SELECT COUNT(*) FROM users WHERE status = 'active') AS active,
      (SELECT COUNT(*) FROM users WHERE status = 'banned') AS banned,
      (SELECT COUNT(*) FROM users WHERE role IN ('admin', 'senior') AND status = 'active') AS admins,
      (SELECT COUNT(*) FROM posts WHERE status = 'pending') AS pending,
      (SELECT COUNT(*) FROM users WHERE chat_muted_until > ?) AS muted,
      (SELECT COUNT(*) FROM walls) AS walls, (SELECT COUNT(*) FROM chat_groups) AS groups`, now());
    page(ctx, t('Admin'), `${banner(t('Admin'))}${adminNav(ctx)}
      ${box(t('Overview'), `<ul>
        <li><a href="/mod">${tn(s.pending, '{n} post waiting for approval|{n} posts waiting for approval')}</a></li>
        <li><a href="/admin/users">${tn(s.active, '{n} active member|{n} active members')}</a> (${tn(s.admins, '{n} admin|{n} admins')}), ${tn(s.banned, '{n} banned|{n} banned')}</li>
        <li><a href="/admin/automod">${tn(s.muted, '{n} member muted in chat by auto-moderation|{n} members muted in chat by auto-moderation')}</a></li>
        ${[can(ctx.user, 'walls') && `<a href="/admin/walls">${tn(s.walls, '{n} wall|{n} walls')}</a>`,
    can(ctx.user, 'groups') && `<a href="/admin/groups">${tn(s.groups, '{n} chat group|{n} chat groups')}</a>`,
    can(ctx.user, 'admins') && `<a href="/admin/admins">${t('manage admins')}</a>`,
    can(ctx.user, 'rules') && `<a href="/admin/rules">${t('edit rules')}</a>`].filter(Boolean).map(x => `<li>${x}</li>`).join('')}
        <li><a href="/admin/chats">${t('chat history')}</a> &middot; <a href="/admin/log">${t('moderation log')}</a></li></ul>`)}`);
  });

  r.get('/admin/users', ctx => {
    const me = requireStaff(ctx);
    const q = line(ctx.query.q, 100);
    const filter = ['banned', 'admins', 'timebanned', 'muted'].includes(ctx.query.f) ? ctx.query.f : 'active';
    const where = {
      active: "u.status = 'active'", banned: "u.status = 'banned'", admins: "u.role IN ('admin', 'senior', 'root')",
      timebanned: `u.timeban_until > ${now()} AND u.status <> 'deleted'`, muted: `u.chat_muted_until > ${now()} AND u.status <> 'deleted'`,
    }[filter];
    const search = q ? (can(me, 'emails') ? 'AND (u.name LIKE ? OR u.email LIKE ?)' : 'AND u.name LIKE ?') : '';
    const args = q ? (can(me, 'emails') ? [`%${q}%`, `%${q}%`] : [`%${q}%`]) : [];
    const users = all(`SELECT u.*, (SELECT COUNT(*) FROM sponsors s WHERE s.user_id = u.id) AS nsponsors,
      (SELECT COUNT(*) FROM sponsors s WHERE s.sponsor_id = u.id) AS ninvited FROM users u WHERE ${where} ${search} ORDER BY u.id DESC LIMIT 200`, ...args);
    const tab = (f, label) => (f === filter ? `[<b>${label}</b>]` : `[<a href="/admin/users?f=${f}">${label}</a>]`);
    const statusOf = u => (u.status === 'banned' ? `<span class="banned">${t('banned')} (${t(u.ban_kind)})</span>`
      : isTimeBanned(u) ? t('time-banned') : isChatMuted(u) ? t('muted in chat') : t('active'));
    const rows = users.map(u => `<tr><td>${userLink(u.name, u.role)}</td>${can(me, 'emails') ? `<td>${esc(u.email)}</td>` : ''}
      <td>${statusOf(u)}</td>
      <td>${u.role === 'root' ? '-' : `${u.strikes}/${strikeLimit(u.role)}`}</td><td>${u.nsponsors}</td><td>${u.ninvited}</td><td>${timeTag(u.created_at)}</td>
      <td><a href="/admin/u/${u.id}">${t('manage')}</a></td></tr>`).join('');
    page(ctx, t('Users'), `${banner(t('Users'))}${adminNav(ctx)}
      <div class="navlinks2">${tab('active', t('active'))} ${tab('admins', t('admins'))} ${tab('timebanned', t('time-banned'))} ${tab('muted', t('muted in chat'))} ${tab('banned', t('banned'))}
      <form method="get" action="/admin/users" class="inline"><input type="hidden" name="f" value="${filter}"><input type="text" name="q" value="${esc(q)}" placeholder="${can(me, 'emails') ? t('name or email') : t('name')}"> <input type="submit" value="${t('Search')}"></form></div>
      <table class="tbl"><tr><th>${t('Name')}</th>${can(me, 'emails') ? `<th>${t('Email')}</th>` : ''}<th>${t('Status')}</th><th>${t('Strikes')}</th><th>${t('Sponsors')}</th><th>${t('Invited')}</th><th>${t('Joined')}</th><th></th></tr>${rows}</table>
      ${users.length ? '' : `<p>${t('Nobody here.')}</p>`}`);
  });

  r.get('/admin/u/:id', ctx => {
    const me = requireStaff(ctx);
    const u = getUser(ctx.params.id);
    if (!u) throw new UserError(t('No such user.'), 404);
    const path = `/admin/u/${u.id}`;
    const strikes = all(`SELECT s.*, g.name AS giver FROM strikes s LEFT JOIN users g ON g.id = s.given_by
      WHERE s.user_id = ? AND s.removed = 0 ORDER BY s.id DESC`, u.id);
    const sponsors = sponsorsOf(u.id), invitees = inviteesOf(u.id);
    const people = list => (list.length ? list.map(p => `<a href="/admin/u/${p.id}">${esc(p.name)}</a>${p.status === 'deleted' ? ` <i>(${t('account deleted')})</i>`
      : p.status !== 'active' ? ` <span class="banned">(${t('banned')})</span>` : ''}`).join(', ') : `<i>${t('nobody')}</i>`);
    const mayPunish = canPunish(me, u) && u.status === 'active';
    const limit = strikeLimit(u.role);
    const banInfo = u.status === 'banned' ? `<tr><th>${t('Ban')}</th><td><span class="banned">${t(u.ban_kind)}</span> ${timeTag(u.banned_at)}: ${esc(shown(u.ban_reason))}${
      u.ban_cause ? ` (${t('cause')}: <a href="/admin/u/${u.ban_cause}">${esc(getUser(u.ban_cause)?.name)}</a>)` : ''}</td></tr>` : '';
    const strikeRows = strikes.map(s => `<li>${timeTag(s.created_at)} ${s.giver ? t('by {name}', { name: esc(s.giver) }) : `<i>${t('automatic')}</i>`}: ${esc(shown(s.reason))}${
      can(me, 'unban') && u.id !== me.id ? ` ${postButton(ctx, `/admin/strike/${s.id}/remove`, `[${t('remove')}]`, { back: path })}` : ''}</li>`).join('');

    const actions = [];
    if (mayPunish) {
      actions.push(box(t('Give a strike'), `<form method="post" action="${path}/strike">${csrfField(ctx)}
        ${reasonFields(t('reason'))} <input type="submit" value="${t('Strike')}"></form>
        ${u.strikes + 1 >= limit ? `<p class="warn">${t('This would be strike {n}/{max}: it bans {name} and collapses their branch.', { n: u.strikes + 1, max: limit, name: esc(u.name) })} <a href="${path}/ban">${t('See what would happen')}</a>.</p>` : ''}`));
      actions.push(box(t('Time ban'), isTimeBanned(u)
        ? `<p>${t('Time-banned until {date}: {reason}', { date: timeTag(u.timeban_until), reason: esc(shown(u.timeban_reason)) })}</p>${postButton(ctx, `${path}/untimeban`, t('Lift time ban'), { cls: '' })}`
        : `<form method="post" action="${path}/timeban">${csrfField(ctx)}
          <select name="hours"><option value="1">${t('1 hour')}</option><option value="6">${t('6 hours')}</option><option value="24" selected>${t('1 day')}</option>
          <option value="72">${t('3 days')}</option><option value="168">${t('1 week')}</option><option value="720">${t('30 days')}</option><option value="8760">${t('1 year')}</option></select>
          ${reasonFields(t('reason'))} <input type="submit" value="${t('Time ban')}"></form>
          <p class="muted">${t('Blocks posting, chat and invites. Does not affect anyone else.')}</p>`));
      actions.push(box(t('Permanent ban'), `<p>${t('Bans {name}, collapses everyone who depends only on them, and gives their sponsors a strike.', { name: esc(u.name) })}</p>
        <p><a href="${path}/ban">${t('Preview and ban…')}</a></p>`));
    }
    if (isChatMuted(u)) {
      actions.push(box(t('Chat mute'), `<p>${t('Cannot write in chat until {date}.', { date: timeTag(u.chat_muted_until) })}</p>
        ${postButton(ctx, `${path}/unmute`, t('Lift chat mute'), { cls: '' })}`));
    } else if (u.status === 'active' && canPunish(me, u)) {
      actions.push(box(t('Chat timeout'), `<form method="post" action="${path}/chattimeout">${csrfField(ctx)}
        <select name="minutes">${TIMEOUTS.map(m => `<option value="${m}">${timeoutLabel(m)}</option>`).join('')}</select>
        ${reasonFields(t('reason'))} <input type="submit" value="${t('Mute in chat')}"></form>
        <p class="muted">${t('They can still read chat, post on walls and use voice.')}</p>`));
    }
    if (isRoot(me) && u.role !== 'root' && u.status === 'active') {
      actions.push(box(t('Role'), roleForm(ctx, u, path)));
    } else if (can(me, 'admins') && ['user', 'admin'].includes(u.role) && u.status === 'active' && u.id !== me.id) {
      actions.push(box(t('Role'), u.role === 'admin'
        ? postButton(ctx, `${path}/role`, t('Demote to member'), { cls: '', fields: { role: 'user' }, confirm: t('Demote {name}?', { name: u.name }) })
        : postButton(ctx, `${path}/role`, t('Make admin'), { cls: '', fields: { role: 'admin' }, confirm: t('Make {name} an admin?', { name: u.name }) })));
    }
    if (can(me, 'unban') && u.status === 'banned') {
      actions.push(box(t('Unban'), `<form method="post" action="${path}/unban">${csrfField(ctx)}
        <label><input type="checkbox" name="tree" value="1" checked> ${t('also restore users who collapsed and have an active sponsor again')}</label><br>
        <input type="submit" value="${t('Unban')}"></form><p class="muted">${t('Strikes are cleared. If nobody active vouches for them, root becomes their sponsor.')}</p>`));
    }

    page(ctx, t('Manage {name}', { name: u.name }), `${banner(u.name)}${adminNav(ctx)}${flash(ctx)}
      <div class="homegrid">
      ${box(t('Member'), `<table class="kv">
        <tr><th>${t('Name')}</th><td>${userLink(u.name, u.role)}</td></tr>
        ${can(me, 'emails') ? `<tr><th>${t('Email')}</th><td>${esc(u.email)}</td></tr>` : ''}
        ${can(me, 'emails') && u.phone ? `<tr><th>${t('Phone')}</th><td>${esc(u.phone)}</td></tr>` : ''}
        <tr><th>${t('Joined')}</th><td>${timeTag(u.created_at)}</td></tr>
        <tr><th>${t('Status')}</th><td>${t(u.status)}${isTimeBanned(u) ? ` (${t('time-banned')})` : ''}${isChatMuted(u) ? ` (${t('muted in chat')})` : ''}</td></tr>${banInfo}
        <tr><th>${t('Strikes')}</th><td>${u.role === 'root' ? '-' : `${u.strikes} / ${limit}`}</td></tr>
        <tr><th>${t('Sponsors')}</th><td>${people(sponsors)}</td></tr>
        <tr><th>${t('Invited')}</th><td>${people(invitees)}</td></tr></table>
        ${strikeRows ? `<h3>${t('Strikes')}</h3><ul>${strikeRows}</ul>` : ''}`)}
      ${actions.join('')}
      </div>`);
  });

  const userPath = ctx => `/admin/u/${Number(ctx.params.id) || 0}`;
  r.post('/admin/u/:id/strike', ctx => {
    const me = requireStaff(ctx);
    act(ctx, userPath(ctx), () => outcomeText(giveStrike(me, ctx.params.id, reasonFrom(ctx.body))));
  });
  r.post('/admin/u/:id/timeban', ctx => {
    const me = requireStaff(ctx);
    act(ctx, userPath(ctx), () => { timeBan(me, ctx.params.id, ctx.body.hours, reasonFrom(ctx.body)); return t('Time ban set.'); });
  });
  r.post('/admin/u/:id/untimeban', ctx => {
    const me = requireStaff(ctx);
    act(ctx, userPath(ctx), () => { liftTimeBan(me, ctx.params.id); return t('Time ban lifted.'); });
  });
  r.post('/admin/u/:id/chattimeout', ctx => {
    const me = requireStaff(ctx);
    act(ctx, userPath(ctx), () => { chatTimeout(me, ctx.params.id, ctx.body.minutes, reasonFrom(ctx.body)); return t('Muted in chat.'); });
  });

  r.post('/admin/u/:id/unmute', ctx => {
    const me = requireStaff(ctx);
    act(ctx, safeBack(ctx.body.back, userPath(ctx)), () => { liftChatMute(me, ctx.params.id); return t('Chat mute lifted.'); });
  });
  r.post('/admin/u/:id/role', ctx => {
    const me = requireStaff(ctx);
    act(ctx, safeBack(ctx.body.back, userPath(ctx)), () => {
      setRole(me, ctx.params.id, ctx.body.role, PERMS.filter(p => ctx.body[`perm_${p}`] === '1'));
      const u = getUser(ctx.params.id);
      return u.role === 'senior' ? t('{name} is now a senior admin.', { name: u.name })
        : u.role === 'admin' ? t('{name} is now an admin.', { name: u.name }) : t('{name} is now a regular member.', { name: u.name });
    });
  });
  r.post('/admin/u/:id/unban', ctx => {
    const me = requireStaff(ctx);
    act(ctx, userPath(ctx), () => t('Restored: {names}.', { names: unbanUser(me, ctx.params.id, ctx.body.tree === '1').join(', ') }));
  });
  r.post('/admin/u/:id/strikes/clear', ctx => {
    const me = requireStaff(ctx);
    act(ctx, safeBack(ctx.body.back, userPath(ctx)), () => {
      const list = all('SELECT id FROM strikes WHERE user_id = ? AND removed = 0 ORDER BY id DESC', Number(ctx.params.id) || 0);
      if (!list.length) throw new UserError(t('No strikes to remove.'));
      for (const s of list) removeStrike(me, s.id);
      return tn(list.length, '{n} strike removed.|{n} strikes removed.');
    });
  });

  r.post('/admin/strike/:sid/remove', ctx => {
    const me = requireStaff(ctx);
    act(ctx, safeBack(ctx.body.back, '/admin/users'), () => { removeStrike(me, ctx.params.sid); return t('Strike removed.'); });
  });

  r.get('/admin/u/:id/ban', ctx => {
    const me = requireStaff(ctx);
    const out = previewBan(me, ctx.params.id);
    const u = getUser(ctx.params.id);
    const total = out.banned.length + out.collapsed.length;
    page(ctx, t('Ban {name}', { name: u.name }), `${banner(t('Ban {name}?', { name: u.name }))}${adminNav(ctx)}
      ${box(t('This is what will happen'), `${outcomeHtml(out)}<p><b>${tn(total, '{n} account banned in total.|{n} accounts banned in total.')}</b> ${t('This cannot be undone except by root.')}</p>`)}
      <form method="post" action="/admin/u/${u.id}/ban" class="center" data-confirm="${esc(tn(total, 'Ban {n} account?|Ban {n} accounts?'))}">${csrfField(ctx)}
        ${reasonFields(t('reason (shown to them)'))}
        <input type="submit" value="${t('Ban permanently')}" class="danger"> [<a href="/admin/u/${u.id}">${t('cancel')}</a>]</form>`);
  });
  r.post('/admin/u/:id/ban', ctx => {
    const me = requireStaff(ctx);
    act(ctx, userPath(ctx), () => outcomeText(banUser(me, ctx.params.id, reasonFrom(ctx.body))));
  });

  // ---------------------------------------------------------------- admins (root)
  r.get('/admin/admins', ctx => {
    const me = requirePerm(ctx, 'admins');
    const admins = all("SELECT * FROM users WHERE role = 'admin' AND status = 'active' ORDER BY name");
    const seniors = all("SELECT * FROM users WHERE role = 'senior' AND status = 'active' ORDER BY name");
    const candidates = all("SELECT name FROM users WHERE role = 'user' AND status = 'active' ORDER BY name LIMIT 2000");
    // Root picks who answers the server chat (root always can).
    const answers = a => (isRoot(me)
      ? postButton(ctx, `/admin/u/${a.id}/server`, a.answers_server ? `☑ ${t('answers the server chat')}` : `☐ ${t('answers the server chat')}`,
        { fields: { on: a.answers_server ? '0' : '1' }, back: '/admin/admins' })
      : (a.answers_server ? t('answers the server chat') : ''));
    const rows = admins.map(a => `<tr><td>${userLink(a.name, a.role)}</td><td>${a.strikes}/${strikeLimit('admin')}</td><td>${timeTag(a.created_at)}</td><td>${answers(a)}</td>
      <td>${postButton(ctx, `/admin/u/${a.id}/role`, t('demote'), { fields: { role: 'user' }, back: '/admin/admins', confirm: t('Demote {name}?', { name: a.name }) })}
      &middot; <a href="/admin/u/${a.id}">${t('manage')}</a></td></tr>`).join('');
    const seniorBoxes = isRoot(me) ? seniors.map(s => box(`${s.name} — ${t('Senior admin')}`, `${roleForm(ctx, s, '/admin/admins')}<p>${answers(s)}</p>`)).join('')
      : seniors.length ? box(t('Senior admins'), `<ul>${seniors.map(s => `<li>${userLink(s.name, s.role)}: ${permsOf(s).map(p => t(PERM_NAMES[p])).join(', ') || '—'}</li>`).join('')}</ul>`) : '';
    page(ctx, t('Admins'), `${banner(t('Admins'))}${adminNav(ctx)}${flash(ctx)}
      ${isRoot(me) ? `<p class="center muted">${t('Senior admins stand above admins: you choose which of your powers each of them gets. To make someone a senior admin, open their page in admin → users and pick the role.')}</p>` : ''}
      <div class="homegrid">${seniorBoxes}</div>
      ${box(t('Make someone an admin'), `<form method="post" action="/admin/admins" class="inline">${csrfField(ctx)}
        <input type="text" name="name" list="memberNames" placeholder="${t('member name')}" required autocomplete="off">
        <datalist id="memberNames">${candidates.map(c => `<option value="${esc(c.name)}">`).join('')}</datalist>
        <input type="submit" value="${t('Make admin')}"></form>
        <p class="muted">${t('Start typing a name and pick it from the list. Admins approve posts, give strikes and bans to members, and see all chat history. You can also make someone an admin from their profile page.')}</p>`)}
      ${box(t('Current admins'), admins.length
        ? `<table class="tbl"><tr><th>${t('Name')}</th><th>${t('Strikes')}</th><th>${t('Joined')}</th><th>${t('Server chat')}</th><th></th></tr>${rows}</table>`
        : `<p>${t('No admins yet.')}</p>`)}`);
  });

  r.post('/admin/u/:id/server', ctx => {
    const me = requirePerm(ctx, 'admins');
    act(ctx, safeBack(ctx.body.back, '/admin/admins'), () => {
      if (!isRoot(me)) throw new UserError(t('Only root picks who answers the server chat.'), 403);
      const u = getUser(ctx.params.id);
      if (!u || (u.role !== 'admin' && u.role !== 'senior')) throw new UserError(t('Only admins can answer the server chat.'));
      run('UPDATE users SET answers_server = ? WHERE id = ?', ctx.body.on === '1' ? 1 : 0, u.id);
      log(me.id, 'server chat', u.id, ctx.body.on === '1' ? sys('can answer') : sys('cannot answer'));
      return ctx.body.on === '1' ? t('{name} now answers the server chat.', { name: u.name }) : t('{name} no longer answers the server chat.', { name: u.name });
    });
  });

  r.post('/admin/admins', ctx => {
    const me = requirePerm(ctx, 'admins');
    act(ctx, '/admin/admins', () => {
      const u = getUserByName(String(ctx.body.name || '').trim());
      if (!u) throw new UserError(t('No such user.'));
      if (u.role !== 'user') throw new UserError(t('{name} is already an admin.', { name: u.name }));
      setRole(me, u.id, 'admin');
      return t('{name} is now an admin.', { name: u.name });
    });
  });

  // ---------------------------------------------------------------- rules (root)
  r.get('/admin/rules', ctx => {
    requirePerm(ctx, 'rules');
    const rfMissing = !getRules('en').some(hasRfLink) || !getRules('ru').some(hasRfLink);
    page(ctx, t('Rules'), `${banner(t('Rules'), t('what is not allowed on the site'))}${adminNav(ctx)}${flash(ctx)}
      ${rfMissing ? `<div class="center para">${postButton(ctx, '/admin/rules/rf', t('Add the rule about information prohibited in Russia'), { cls: '' })}</div>` : ''}
      <form method="post" action="/admin/rules" class="rulesForm">${csrfField(ctx)}
      <div class="homegrid">
        ${box('English', `<textarea name="en" rows="14">${esc(getRules('en').join('\n'))}</textarea>`)}
        ${box('Русский', `<textarea name="ru" rows="14">${esc(getRules('ru').join('\n'))}</textarea>`)}
      </div>
      <p class="center"><input type="submit" value="${t('Save rules')}"></p>
      <p class="muted center">${t('One rule per line, in the same order in both languages: staff pick rules by number as a reason for strikes and bans. Members see the list in their language on the rules page.')}</p>
      <p class="muted center">${t('[RF] at the end of a rule adds a link that opens the list of information prohibited in Russia.')}</p>
      </form>`);
  });

  // Puts the rule about information prohibited in Russia at the top, if it is not there yet.
  r.post('/admin/rules/rf', ctx => {
    const me = requirePerm(ctx, 'rules');
    act(ctx, '/admin/rules', () => {
      for (const code of ['en', 'ru']) {
        const list = getRules(code);
        if (!list.some(hasRfLink)) setRules(code, [RF_RULE[code], ...list]);
      }
      log(me.id, 'rules', null, null);
      return t('Rules saved.');
    });
  });

  r.post('/admin/rules', ctx => {
    const me = requirePerm(ctx, 'rules');
    act(ctx, '/admin/rules', () => {
      const parse = s => String(s || '').split(/\r?\n/).map(x => line(x, 400)).filter(Boolean).slice(0, 50);
      setRules('en', parse(ctx.body.en));
      setRules('ru', parse(ctx.body.ru));
      log(me.id, 'rules', null, null);
      return t('Rules saved.');
    });
  });

  // ---------------------------------------------------------------- site settings
  r.get('/admin/settings', ctx => {
    requirePerm(ctx, 'rules');
    const cfg = getSite();
    const num = (name, label, min, max) => `<tr><th>${label}</th><td><input type="number" name="${name}" value="${cfg[name]}" min="${min}" max="${max}" class="narrow" required></td></tr>`;
    page(ctx, t('Site settings'), `${banner(t('Site settings'))}${adminNav(ctx)}${flash(ctx)}
      ${box(t('Invites'), `<form method="post" action="/admin/settings">${csrfField(ctx)}
        <table class="kv wrap">
          ${num('inviteDays', t('An unused invite code stops working after (days, 0 = never)'), 0, 365)}
          ${num('probationDays', t('New members cannot make invite codes for (days, 0 = off)'), 0, 365)}
        </table>
        <p class="muted">${t('The expiry counts from the moment a code was made, also for codes made before the change. Admins and root are never on probation.')}</p>
        <input type="submit" value="${t('Save')}"></form>`)}
      ${box(t('Uploads'), `<form method="post" action="/admin/settings/uploads">${csrfField(ctx)}
        <table class="kv wrap">
          ${num('maxImageMB', t('Biggest picture (MB)'), 1, 50)}
          ${num('maxVideoMB', t('Biggest video (MB)'), 1, 200)}
          ${num('maxAudioMB', t('Biggest sound file or music (MB)'), 1, 100)}
          ${num('voiceRoomSize', t('People per voice room (2–25)'), 2, 25)}
        </table>
        <p class="muted">${t('Big files take memory while they upload: keep the limits modest on a small server.')} ${t('Voice is peer-to-peer: every person in a room sends sound to every other, so very big rooms need good connections.')}</p>
        <input type="submit" value="${t('Save')}"></form>`)}
      ${box(t('Law and data'), `<form method="post" action="/admin/settings/law">${csrfField(ctx)}
        <p><label><input type="checkbox" name="oriMode" value="1"${cfg.oriMode ? ' checked' : ''}> <b>${t('Keep records as an information distribution organiser (ORI mode)')}</b></label><br>
          <span class="muted">${t('Records who sent what and when, from which IP address. Turn on if the site is put in the ORI register (149-FZ, art. 10.1).')}</span></p>
        <table class="kv wrap">
          ${num('retentionDays', t('Keep records and deleted posts, messages and files for (days, at least 365)'), MIN_RETENTION_DAYS, 3650)}
          <tr><th>${t('Phone number at registration')}</th><td><select name="phoneMode">${[['off', t('do not ask')], ['optional', t('ask, may be left empty')], ['required', t('required')]]
    .map(([v, l]) => `<option value="${v}"${cfg.phoneMode === v ? ' selected' : ''}>${l}</option>`).join('')}</select></td></tr>
        </table>
        <p><label><input type="checkbox" name="voiceEnabled" value="1"${cfg.voiceEnabled !== false ? ' checked' : ''}> ${t('Voice rooms in chat are on')}</label><br>
          <span class="muted">${t('Voice goes straight between members and is never stored, which a site in the ORI register cannot offer: turn voice off then.')}</span></p>
        <input type="submit" value="${t('Save')}"></form>`)}
      <div id="owner"></div>
      ${box(t('Owner contact'), `<form method="post" action="/admin/settings/legal">${csrfField(ctx)}
        <input type="email" name="ownerEmail" value="${esc(cfg.ownerEmail || '')}" maxlength="120" placeholder="owner@example.com">
        <input type="submit" value="${t('Save')}"></form>
        <p class="muted">${t('Shown in the footer and in the privacy policy: people write here about illegal content, copyright, and to have their data deleted.')}</p>`)}
      <form method="post" action="/admin/settings/rejects" class="rulesForm">${csrfField(ctx)}
      ${box(t('Ready-made reasons for rejecting a post'), `<div class="homegrid">
        <div><b>English</b><textarea name="en" rows="9">${esc(getRejectReasons('en').join('\n'))}</textarea></div>
        <div><b>Русский</b><textarea name="ru" rows="9">${esc(getRejectReasons('ru').join('\n'))}</textarea></div></div>
        <p class="muted">${t('One reason per line, in the same order in both languages. Admins pick them in the approval queue; the author sees the reason in their language.')}</p>
        <input type="submit" value="${t('Save')}">`)}</form>`);
  });

  r.post('/admin/settings/law', ctx => {
    const me = requirePerm(ctx, 'rules');
    act(ctx, '/admin/settings', () => {
      const old = getSite();
      const raw = String(ctx.body.retentionDays ?? '').trim();
      const d = Math.round(Number(raw));
      setSite({
        oriMode: ctx.body.oriMode === '1',
        retentionDays: raw && Number.isFinite(d) ? Math.max(MIN_RETENTION_DAYS, Math.min(3650, d)) : old.retentionDays,
        voiceEnabled: ctx.body.voiceEnabled === '1',
        phoneMode: ['off', 'optional', 'required'].includes(ctx.body.phoneMode) ? ctx.body.phoneMode : old.phoneMode,
      });
      const site = getSite();
      const onOff = v => sys(v ? N('on') : N('off'));
      log(me.id, 'site settings', null, sys('ORI mode: {ori}; storage: {days} days; voice: {voice}; phone: {phone}', {
        ori: onOff(site.oriMode), days: site.retentionDays, voice: onOff(site.voiceEnabled !== false),
        phone: sys({ off: N('do not ask'), optional: N('ask, may be left empty'), required: N('required') }[site.phoneMode] || N('do not ask')) }));
      if ((old.voiceEnabled !== false) !== (site.voiceEnabled !== false)) bus.emit('voice-switched', site.voiceEnabled !== false);
      bus.emit('groups-changed', null);
      return t('Settings saved.');
    });
  });

  // Everything kept about one member, for a lawful request. Root only.
  r.get('/admin/records', ctx => {
    if (!isRoot(ctx.user)) throw new UserError(t('Only root can do this.'), 403);
    const q = line(ctx.query.name, 254);
    const found = (q ? findRecordsUsers(q) : []).map(id => recordsOf(id)).filter(r => r.user);
    page(ctx, t('Records'), `${banner(t('Records'), t('what is kept about a member, for lawful requests'))}${adminNav(ctx)}
      <form method="get" action="/admin/records" class="center"><input type="text" name="name" value="${esc(q)}" placeholder="${esc(t('name or email'))}"> <input type="submit" value="${t('Search')}"></form>
      ${q && !found.length ? `<p class="center">${t('No such user.')}</p>` : ''}
      ${found.map(r => box(r.user.name, `<p>${t('Records: {a}. Posts: {p}. Messages: {m}.', { a: r.access.length, p: r.posts.length, m: r.messages.length })}</p>
        <p><a href="/admin/records/${r.user.id}.json" download>${t('Download everything (JSON)')}</a></p>
        ${r.formerIdentity ? `<p>${t('Deleted account. Its former name ({name}) and email are kept hidden until {date}.', { name: esc(r.formerIdentity.name), date: timeTag(r.formerIdentity.deleted_at + retentionDays() * 864e5) })}</p>` : ''}
        <p class="muted">${getSite().oriMode ? t('ORI mode is on: logins, posts and messages are recorded with IP addresses.') : t('ORI mode is off: no IP addresses are recorded.')}</p>`)).join('')}`);
  });

  r.get('/admin/records/:id', ctx => {
    if (!isRoot(ctx.user)) throw new UserError(t('Only root can do this.'), 403);
    const id = Number(String(ctx.params.id).replace(/\.json$/, '')) || 0;
    const r = recordsOf(id);
    if (!r.user) throw new UserError(t('No such user.'), 404);
    log(ctx.user.id, 'records exported', id, null);
    ctx.res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="records-${id}.json"`, 'Cache-Control': 'no-store' });
    ctx.res.end(JSON.stringify(r, null, 2));
  });

  r.post('/admin/settings/legal', ctx => {
    const me = requirePerm(ctx, 'rules');
    act(ctx, '/admin/settings', () => {
      const email = line(ctx.body.ownerEmail, 120);
      if (email && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) throw new UserError(t('That does not look like an email address.'));
      setSite({ ownerEmail: email });
      log(me.id, 'site settings', null, null);
      return t('Settings saved.');
    });
  });

  r.post('/admin/settings/uploads', ctx => {
    const me = requirePerm(ctx, 'rules');
    act(ctx, '/admin/settings', () => {
      const old = getSite();
      const num = (name, min, max) => {
        const raw = String(ctx.body[name] ?? '').trim();
        const v = Math.round(Number(raw));
        return raw && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : old[name];
      };
      setSite({ maxImageMB: num('maxImageMB', 1, 50), maxVideoMB: num('maxVideoMB', 1, 200), maxAudioMB: num('maxAudioMB', 1, 100),
        voiceRoomSize: num('voiceRoomSize', 2, 25) });
      log(me.id, 'site settings', null, null);
      return t('Settings saved.');
    });
  });

  r.post('/admin/settings/rejects', ctx => {
    const me = requirePerm(ctx, 'rules');
    act(ctx, '/admin/settings', () => {
      const parse = s => String(s || '').split(/\r?\n/).map(x => line(x, 200)).filter(Boolean).slice(0, 30);
      setRejectReasons('en', parse(ctx.body.en));
      setRejectReasons('ru', parse(ctx.body.ru));
      log(me.id, 'site settings', null, null);
      return t('Settings saved.');
    });
  });

  r.post('/admin/settings', ctx => {
    const me = requirePerm(ctx, 'rules');
    act(ctx, '/admin/settings', () => {
      const old = getSite();
      const int = name => {
        const raw = String(ctx.body[name] ?? '').trim();
        const v = Math.round(Number(raw));
        return raw && Number.isFinite(v) ? Math.max(0, Math.min(365, v)) : old[name];
      };
      setSite({ inviteDays: int('inviteDays'), probationDays: int('probationDays') });
      log(me.id, 'site settings', null, null);
      return t('Settings saved.');
    });
  });

  // ---------------------------------------------------------------- auto-moderation (staff)
  r.get('/admin/automod', ctx => {
    requireStaff(ctx);
    const cfg = getAutomod();
    const muted = all('SELECT id, name, role, chat_muted_until FROM users WHERE chat_muted_until > ? ORDER BY chat_muted_until', now());
    const test = String(ctx.query.test || '');
    const hit = test ? bannedWordIn(test) : null;
    const num = (name, label, min, max) => `<tr><th>${label}</th><td><input type="number" name="${name}" value="${cfg[name]}" min="${min}" max="${max}" class="narrow" required></td></tr>`;
    page(ctx, t('Auto-moderation'), `${banner(t('Auto-moderation'), t('automatic protection for chat groups'))}${adminNav(ctx)}${flash(ctx)}
      <div class="homegrid">
      ${box(t('Settings'), `<form method="post" action="/admin/automod">${csrfField(ctx)}
        <p><label><input type="checkbox" name="enabled" value="1"${cfg.enabled ? ' checked' : ''}> <b>${t('Auto-moderation is on')}</b></label></p>
        <p>${t('Banned words and phrases, one per line. <code>word</code> matches the whole word, <code>word*</code> also matches longer words that start with it (useful for Russian endings). Letters that look alike in Latin and Cyrillic count as the same.')}</p>
        <p class="muted">${t('<code>*part*</code> matches the part anywhere inside a word (for roots like the Russian swear words).')}</p>
        <textarea name="words" rows="10">${esc(cfg.words.join('\n'))}</textarea>
        <p class="muted">${tn(cfg.words.length, '{n} entry in the list.|{n} entries in the list.')}</p>
        <table class="kv wrap">
          ${num('linkDays', t('New members cannot post links in chat for (days, 0 = off)'), 0, 365)}
          ${num('repeatLimit', t('Block the same message sent this many times in 2 minutes (0 = off)'), 0, 20)}
          ${num('floodLimit', t('Block more than this many messages in 10 seconds (0 = off)'), 0, 50)}
          ${num('violationsToMute', t('Mute after this many blocked messages in 10 minutes (0 = never)'), 0, 50)}
          ${num('muteMinutes', t('Mute length (minutes)'), 1, 10080)}
          ${num('mutesToStrike', t('Give a spam strike after this many automatic mutes in 24 hours (0 = never)'), 0, 20)}
        </table>
        <p><label><input type="checkbox" name="flagPosts" value="1"${cfg.flagPosts ? ' checked' : ''}> ${t('Also flag wall posts with banned words in the approval queue')}</label></p>
        <p class="muted">${t('Admins and root are never blocked. Blocked messages are not sent; the sender sees why.')}</p>
        <input type="submit" value="${t('Save')}"></form>`)}
      ${box(t('Built-in list'), `<p>${tn(DEFAULT_WORDS.length, 'The site has a ready list of {n} entry: swearing in Russian and English, slurs, spam, porn and drug words.|The site has a ready list of {n} entries: swearing in Russian and English, slurs, spam, porn and drug words.')}</p>
        ${postButton(ctx, '/admin/automod/defaults', t('Add it to the list above'), { cls: '' })}`)}
      ${box(t('Try a message'), `<form method="get" action="/admin/automod"><input type="text" name="test" value="${esc(test)}" size="40"> <input type="submit" value="${t('Check')}"></form>
        ${test ? (hit ? `<p class="warn">${t('Blocked: contains "{word}".', { word: esc(hit) })}</p>` : `<p class="okmsg">${t('Passes the word filter.')}</p>`) : ''}`)}
      ${box(t('Muted right now'), muted.length
        ? `<ul>${muted.map(m => `<li>${userLink(m.name, m.role)} ${t('until {date}', { date: timeTag(m.chat_muted_until) })} ${
          postButton(ctx, `/admin/u/${m.id}/unmute`, `[${t('lift')}]`, { back: '/admin/automod' })}</li>`).join('')}</ul>`
        : `<p>${t('Nobody.')}</p>`)}
      </div>`);
  });

  // Adds the built-in list (src/wordlist.js) to the live one, keeping what admins added.
  r.post('/admin/automod/defaults', ctx => {
    const me = requireStaff(ctx);
    act(ctx, '/admin/automod', () => {
      const cfg = getAutomod();
      const words = [...new Set([...cfg.words, ...DEFAULT_WORDS])].slice(0, 1000);
      setAutomod({ ...cfg, words });
      log(me.id, 'automod', null, null);
      return tn(words.length - cfg.words.length, '{n} word added.|{n} words added.');
    });
  });

  r.post('/admin/automod', ctx => {
    const me = requireStaff(ctx);
    act(ctx, '/admin/automod', () => {
      const old = getAutomod();
      const int = (name, min, max) => {
        const raw = String(ctx.body[name] ?? '').trim();
        const v = Math.round(Number(raw));
        return raw && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : old[name];
      };
      setAutomod({
        enabled: ctx.body.enabled === '1',
        words: [...new Set(String(ctx.body.words || '').split(/\r?\n/).map(w => line(w, 80)).filter(Boolean))].slice(0, 1000),
        linkDays: int('linkDays', 0, 365),
        repeatLimit: int('repeatLimit', 0, 20),
        floodLimit: int('floodLimit', 0, 50),
        violationsToMute: int('violationsToMute', 0, 50),
        muteMinutes: int('muteMinutes', 1, 10080),
        mutesToStrike: int('mutesToStrike', 0, 20),
        flagPosts: ctx.body.flagPosts === '1',
      });
      log(me.id, 'automod', null, null);
      return t('Auto-moderation settings saved.');
    });
  });

  // ---------------------------------------------------------------- chat history (staff)
  r.get('/admin/chats', ctx => {
    requireStaff(ctx);
    const groups = all(`SELECT g.*, (SELECT COUNT(*) FROM messages m WHERE m.group_id = g.id) AS total,
      (SELECT COUNT(*) FROM messages m WHERE m.group_id = g.id AND m.deleted = 1) AS deleted,
      (SELECT MAX(created_at) FROM messages m WHERE m.group_id = g.id) AS last FROM chat_groups g ORDER BY g.name`);
    page(ctx, t('Chat history'), `${banner(t('Chat history'), t('every message, including deleted and edited ones'))}${adminNav(ctx)}
      <table class="tbl"><tr><th>${t('Group')}</th><th>${t('Messages')}</th><th>${t('Deleted')}</th><th>${t('Last message')}</th></tr>
      ${groups.map(g => `<tr><td><a href="/admin/chats/${g.id}">${esc(g.name)}</a></td><td>${g.total}</td><td>${g.deleted}</td><td>${g.last ? timeTag(g.last) : '-'}</td></tr>`).join('')}</table>
      ${groups.length ? '' : `<p class="center">${t('No groups yet.')}</p>`}`);
  });

  r.get('/admin/chats/:gid', ctx => {
    requireStaff(ctx);
    const g = get('SELECT * FROM chat_groups WHERE id = ?', Number(ctx.params.gid) || 0);
    if (!g) throw new UserError(t('No such group.'), 404);
    const q = line(ctx.query.q, 100), who = line(ctx.query.user, 40), onlyDeleted = ctx.query.deleted === '1';
    const before = Number(ctx.query.before) || Number.MAX_SAFE_INTEGER;
    const where = ['m.group_id = ?', 'm.id < ?'];
    const args = [g.id, before];
    if (q) { where.push('m.body LIKE ?'); args.push(`%${q}%`); }
    if (who) { where.push('u.name = ?'); args.push(who); }
    if (onlyDeleted) where.push('m.deleted = 1');
    const rows = all(`SELECT m.*, u.name, u.role, d.name AS deleter, p.name AS pinner, f.file AS f_file, f.name AS f_name, f.status AS f_status
      FROM messages m JOIN users u ON u.id = m.author_id
      LEFT JOIN users d ON d.id = m.deleted_by LEFT JOIN users p ON p.id = m.pinned_by LEFT JOIN chat_files f ON f.id = m.file_id
      WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT 100`, ...args);
    const ids = rows.map(m => m.id);
    const edits = new Map();
    if (ids.length) {
      for (const e of all(`SELECT * FROM message_edits WHERE message_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`, ...ids)) {
        if (!edits.has(e.message_id)) edits.set(e.message_id, []);
        edits.get(e.message_id).push(e);
      }
    }
    const reactions = reactionsFor(ids);
    const here = ctx.url.pathname + ctx.url.search;
    const body = s => esc(s).replace(/\n/g, '<br>');
    const tableRows = rows.map(m => {
      const old = edits.get(m.id) || [];
      const state = [];
      if (m.deleted) state.push(`<span class="banned">${m.deleter ? t('deleted by {name}', { name: esc(m.deleter) }) : t('deleted')}</span> ${m.deleted_at ? timeTag(m.deleted_at) : ''}`);
      if (m.pinned_at) state.push(`📌 ${t('pinned by {name}', { name: esc(m.pinner || '?') })}`);
      if (old.length) state.push(tn(old.length, 'edited {n} time|edited {n} times'));
      const reacts = (reactions.get(m.id) || []).map(r => `${r.e}${r.users.length}`).join(' ');
      const tools = m.deleted ? '' : [
        postButton(ctx, `/admin/chats/msg/${m.id}/${m.pinned_at ? 'unpin' : 'pin'}`, m.pinned_at ? t('unpin') : t('pin'), { back: here }),
        postButton(ctx, `/admin/chats/msg/${m.id}/delete`, t('delete'), { back: here, confirm: t('Delete this message?') }),
      ].join(' / ');
      return `<tr class="${m.deleted ? 'deletedRow' : ''}"><td>${timeTag(m.created_at)}</td><td>${userLink(m.name, m.role)}</td>
        <td class="histBody">${body(m.body)}${m.f_file ? ` <a href="/chatfile/${esc(m.f_file)}" target="_blank" rel="noopener">📎 ${esc(m.f_name)}</a>${m.pending ? ` <span class="pendingtag">[${t('awaiting approval')}]</span>` : ''}` : ''}${old.length ? `<details><summary>${t('earlier versions')}</summary><ol>${
          old.map(e => `<li>${timeTag(e.edited_at)}: ${body(e.body)}</li>`).join('')}</ol></details>` : ''}${reacts ? `<div class="muted">${reacts}</div>` : ''}</td>
        <td>${state.join('<br>')}</td><td>${tools ? `[${tools}]` : ''}</td></tr>`;
    }).join('');
    const older = rows.length === 100 ? `?${new URLSearchParams({ ...(q && { q }), ...(who && { user: who }), ...(onlyDeleted && { deleted: '1' }), before: rows[rows.length - 1].id })}` : '';
    page(ctx, t('Chat history: {name}', { name: g.name }), `${banner(t('Chat history: {name}', { name: g.name }))}${adminNav(ctx)}${flash(ctx)}
      <div class="navlinks2">[<a href="/admin/chats">${t('all groups')}</a>]
        <form method="get" action="/admin/chats/${g.id}" class="inline">
          <input type="text" name="q" value="${esc(q)}" placeholder="${t('text')}"> <input type="text" name="user" value="${esc(who)}" placeholder="${t('author')}" size="12">
          <label><input type="checkbox" name="deleted" value="1"${onlyDeleted ? ' checked' : ''}> ${t('deleted only')}</label> <input type="submit" value="${t('Search')}"></form></div>
      <table class="tbl histTable"><tr><th>${t('When')}</th><th>${t('Who')}</th><th>${t('Message')}</th><th>${t('State')}</th><th></th></tr>${tableRows}</table>
      ${rows.length ? '' : `<p class="center">${t('No messages.')}</p>`}
      ${older ? `<p class="center"><a href="/admin/chats/${g.id}${older}">${t('older messages →')}</a></p>` : ''}`);
  });

  const msgAction = fn => ctx => {
    const me = requireStaff(ctx);
    act(ctx, safeBack(ctx.body.back, '/admin/chats'), () => fn(me, Number(ctx.params.id) || 0));
  };
  r.post('/admin/chats/msg/:id/delete', msgAction((me, id) => { deleteMessage(me, id); return t('Message deleted.'); }));
  r.post('/admin/chats/msg/:id/pin', msgAction((me, id) => { setPinned(me, id, true); return t('Message pinned.'); }));
  r.post('/admin/chats/msg/:id/unpin', msgAction((me, id) => { setPinned(me, id, false); return t('Message unpinned.'); }));

  // ---------------------------------------------------------------- walls (root)
  r.get('/admin/walls', ctx => {
    requirePerm(ctx, 'walls');
    const walls = all(`SELECT w.*, (SELECT COUNT(*) FROM posts p WHERE p.wall_id = w.id AND p.status = 'approved') AS posts FROM walls w ORDER BY w.position, w.id`);
    const rows = walls.map(w => `<tr><td><a href="/${esc(w.slug)}/">/${esc(w.slug)}/</a></td>
      <td><form method="post" action="/admin/walls/${w.id}" class="inline">${csrfField(ctx)}
        <input type="text" name="title" value="${esc(w.title)}" maxlength="60" required>
        <input type="text" name="description" value="${esc(w.description)}" maxlength="200" size="40">
        <input type="number" name="position" value="${w.position}" min="0" max="999" class="narrow" title="${t('order')}">
        <input type="submit" value="${t('Save')}"></form></td>
      <td>${w.posts}</td>
      <td>${postButton(ctx, `/admin/walls/${w.id}/delete`, t('delete'), { confirm: t('Delete /{wall}/ and ALL its {n} posts forever?', { wall: w.slug, n: w.posts }) })}</td></tr>`).join('');
    page(ctx, t('Walls'), `${banner(t('Walls'))}${adminNav(ctx)}${flash(ctx)}
      ${box(t('New wall'), `<form method="post" action="/admin/walls">${csrfField(ctx)}
        /<input type="text" name="slug" placeholder="b" maxlength="10" required pattern="[a-z0-9]{1,10}" class="narrow">/
        <input type="text" name="title" placeholder="${t('Random')}" maxlength="60" required>
        <input type="text" name="description" placeholder="${t('short description')}" maxlength="200" size="40">
        <input type="submit" value="${t('Create')}"></form>
        <p class="muted">${t('Short name: 1–10 lowercase latin letters or digits. It becomes the address, e.g. /b/.')}</p>`)}
      <table class="tbl"><tr><th>${t('Wall')}</th><th>${t('Title, description, order')}</th><th>${t('Posts')}</th><th></th></tr>${rows}</table>`);
  });

  r.post('/admin/walls', ctx => {
    const me = requirePerm(ctx, 'walls');
    act(ctx, '/admin/walls', () => {
      const slug = String(ctx.body.slug || '').trim().toLowerCase();
      if (!/^[a-z0-9]{1,10}$/.test(slug)) throw new UserError(t('Short name must be 1–10 lowercase latin letters or digits.'));
      if (RESERVED_SLUGS.has(slug)) throw new UserError(t('"{slug}" is reserved by the site. Pick another.', { slug }));
      if (get('SELECT 1 FROM walls WHERE slug = ?', slug)) throw new UserError(t('/{slug}/ already exists.', { slug }));
      const title = line(ctx.body.title, 60);
      if (!title) throw new UserError(t('Give the wall a title.'));
      const pos = (get('SELECT MAX(position) AS m FROM walls').m ?? -1) + 1;
      insert('INSERT INTO walls (id, slug, title, description, position, created_at) VALUES (?, ?, ?, ?, ?, ?)', freshId('walls', 'posts', 'wall_id'), slug, title, line(ctx.body.description, 200), pos, now());
      log(me.id, 'wall', null, sys('created /{slug}/', { slug }));
      return t('/{slug}/ created.', { slug });
    });
  });

  r.post('/admin/walls/:id', ctx => {
    requirePerm(ctx, 'walls');
    act(ctx, '/admin/walls', () => {
      const title = line(ctx.body.title, 60);
      if (!title) throw new UserError(t('Give the wall a title.'));
      run('UPDATE walls SET title = ?, description = ?, position = ? WHERE id = ?', title, line(ctx.body.description, 200),
        Math.max(0, Math.min(999, Number(ctx.body.position) || 0)), Number(ctx.params.id) || 0);
      return t('Saved.');
    });
  });

  r.post('/admin/walls/:id/delete', ctx => {
    const me = requirePerm(ctx, 'walls');
    act(ctx, '/admin/walls', () => {
      const w = get('SELECT * FROM walls WHERE id = ?', Number(ctx.params.id) || 0);
      if (!w) throw new UserError(t('There is no such wall.'));
      // Its posts are hidden, not destroyed: they stay stored for the storage period (retention.js).
      tx(() => {
        run("UPDATE posts SET status = 'deleted', mod_by = ?, mod_at = ? WHERE wall_id = ? AND status <> 'deleted'", me.id, now(), w.id);
        run('DELETE FROM walls WHERE id = ?', w.id);
      });
      log(me.id, 'wall', null, sys('deleted /{slug}/', { slug: w.slug }));
      return t('/{slug}/ deleted.', { slug: w.slug });
    });
  });

  // ---------------------------------------------------------------- chat groups (root)
  const VIS = { open: () => t('Open: anyone can find it and join'), hidden: () => t('Hidden: only people you add see it'), staff: () => t('Admins only: every admin, nobody else') };
  const visSelect = (cur = 'open') => `<select name="visibility">${Object.keys(VIS).map(v => `<option value="${v}"${v === cur ? ' selected' : ''}>${VIS[v]()}</option>`).join('')}</select>`;

  r.get('/admin/groups', ctx => {
    requirePerm(ctx, 'groups');
    const groups = all("SELECT * FROM chat_groups ORDER BY (visibility = 'staff') DESC, name");
    const html = groups.map(g => {
      const members = all(`SELECT u.id, u.name, u.role, u.status FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = ? ORDER BY u.name`, g.id);
      const visForm = `<form method="post" action="/admin/groups/${g.id}/visibility" class="inline">${csrfField(ctx)}${visSelect(g.visibility)} <input type="submit" value="${t('Save')}"></form>`;
      if (g.visibility === 'staff') {
        return box(g.name, `<div class="para" id="g${g.id}">${visForm}</div>
          <form method="post" action="/admin/groups/${g.id}/rename" class="inline">${csrfField(ctx)}<input type="text" name="name" value="${esc(g.name)}" maxlength="40" required> <input type="submit" value="${t('Rename')}"></form>
          <p class="muted">${t('Every admin is in this group automatically; members never see it.')} <a href="/admin/chats/${g.id}">${t('chat history')}</a></p>`);
      }
      return box(g.name, `<div class="para" id="g${g.id}">${visForm}</div>
        <form method="post" action="/admin/groups/${g.id}/rename" class="inline">${csrfField(ctx)}<input type="text" name="name" value="${esc(g.name)}" maxlength="40" required> <input type="submit" value="${t('Rename')}"></form>
        ${postButton(ctx, `/admin/groups/${g.id}/delete`, t('delete group'), { confirm: t('Delete group "{name}" and all its messages?', { name: g.name }) })}
        <div class="para">${g.auto_join ? t('<b>Everyone:</b> new members are added when they register.') : t('New members are not added automatically.')} ${
          postButton(ctx, `/admin/groups/${g.id}/autojoin`, g.auto_join ? `[${t('turn off')}]` : `[${t('turn on')}]`, { fields: { on: g.auto_join ? '0' : '1' } })}</div>
        <div class="para"><b>${t('Members ({n}):', { n: members.length })}</b> ${members.map(m => `${userLink(m.name, m.role)}${m.status !== 'active' ? ` <span class="banned">(${t('banned')})</span>` : ''} ${
          postButton(ctx, `/admin/groups/${g.id}/remove`, '[x]', { fields: { user: m.id } })}`).join(', ') || `<i>${t('nobody yet')}</i>`}</div>
        <form method="post" action="/admin/groups/${g.id}/add" class="inline">${csrfField(ctx)}<input type="text" name="names" placeholder="${t('names, separated by commas')}" size="40" required> <input type="submit" value="${t('Add members')}"></form>
        <p class="muted">${t('Root sees every group without being a member.')} <a href="/admin/chats/${g.id}">${t('chat history')}</a></p>`);
    }).join('');
    page(ctx, t('Chat groups'), `${banner(t('Chat groups'))}${adminNav(ctx)}${flash(ctx)}
      ${box(t('New group'), `<form method="post" action="/admin/groups">${csrfField(ctx)}<input type="text" name="name" placeholder="${t('group name')}" maxlength="40" required>
        ${visSelect('open')}
        <label><input type="checkbox" name="all" value="1"> ${t('everyone: all members now, and everyone who joins later')}</label> <input type="submit" value="${t('Create')}"></form>
        <p class="muted">${t('Members join open groups themselves from the chat. Hidden groups are only for the people you add by name.')}</p>`)}
      <div class="homegrid">${html || `<p>${t('No groups yet.')}</p>`}</div>`);
  });

  r.post('/admin/groups', ctx => {
    const me = requirePerm(ctx, 'groups');
    act(ctx, '/admin/groups', () => {
      const name = line(ctx.body.name, 40);
      if (!name) throw new UserError(t('Give the group a name.'));
      const visibility = ['open', 'hidden', 'staff'].includes(ctx.body.visibility) ? ctx.body.visibility : 'open';
      const addAll = ctx.body.all === '1' && visibility !== 'staff';
      const count = tx(() => {
        const gid = insert('INSERT INTO chat_groups (id, name, auto_join, visibility, created_at) VALUES (?, ?, ?, ?, ?)', freshId('chat_groups', 'messages', 'group_id'), name, addAll ? 1 : 0, visibility, now());
        if (!addAll) return 0;
        // Root sees every group anyway, so only members and admins are added.
        return Number(run(`INSERT INTO chat_members (group_id, user_id)
          SELECT ?, id FROM users WHERE status = 'active' AND role <> 'root'`, gid).changes);
      });
      log(me.id, 'group', null, addAll ? sys('created {name} with all {n} members', { name, n: count }) : sys('created {name}', { name }));
      bus.emit('groups-changed', null);
      return addAll ? t('Group "{name}" created with all {n} members.', { name, n: count }) : t('Group "{name}" created. Now add members.', { name });
    });
  });

  const getGroup = id => {
    const g = get('SELECT * FROM chat_groups WHERE id = ?', Number(id) || 0);
    if (!g) throw new UserError(t('No such group.'));
    return g;
  };

  r.post('/admin/groups/:id/visibility', ctx => {
    const me = requirePerm(ctx, 'groups');
    act(ctx, '/admin/groups', () => {
      const g = getGroup(ctx.params.id);
      const visibility = ['open', 'hidden', 'staff'].includes(ctx.body.visibility) ? ctx.body.visibility : g.visibility;
      if (g.visibility === 'staff' && visibility !== 'staff' && get("SELECT COUNT(*) AS n FROM chat_groups WHERE visibility = 'staff'").n <= 1) {
        throw new UserError(t("The admins' chat stays admins-only."));
      }
      run('UPDATE chat_groups SET visibility = ?, auto_join = CASE WHEN ? = \'staff\' THEN 0 ELSE auto_join END WHERE id = ?', visibility, visibility, g.id);
      log(me.id, 'group', null, sys('{name}: {what}', { name: g.name, what: sys({ open: N('open group'), hidden: N('hidden group'), staff: N('admins only') }[visibility]) }));
      bus.emit('groups-changed', null);
      return t('Saved.');
    });
  });

  // Only affects people who register from now on; current non-members can be added by name.
  r.post('/admin/groups/:id/autojoin', ctx => {
    const me = requirePerm(ctx, 'groups');
    act(ctx, '/admin/groups', () => {
      const g = getGroup(ctx.params.id);
      const on = ctx.body.on === '1';
      if (on && g.visibility === 'staff') throw new UserError(t("The admins' chat stays admins-only."));
      run('UPDATE chat_groups SET auto_join = ? WHERE id = ?', on ? 1 : 0, g.id);
      log(me.id, 'group', null, on ? sys('{name}: auto-join on', { name: g.name }) : sys('{name}: auto-join off', { name: g.name }));
      return on ? t('New members will join "{name}" automatically.', { name: g.name }) : t('New members will no longer join "{name}" automatically.', { name: g.name });
    });
  });

  r.post('/admin/groups/:id/rename', ctx => {
    requirePerm(ctx, 'groups');
    act(ctx, '/admin/groups', () => {
      const g = getGroup(ctx.params.id);
      const name = line(ctx.body.name, 40);
      if (!name) throw new UserError(t('Give the group a name.'));
      run('UPDATE chat_groups SET name = ? WHERE id = ?', name, g.id);
      bus.emit('groups-changed', null);
      return t('Renamed.');
    });
  });

  r.post('/admin/groups/:id/delete', ctx => {
    const me = requirePerm(ctx, 'groups');
    act(ctx, '/admin/groups', () => {
      const g = getGroup(ctx.params.id);
      if (g.visibility === 'staff' && get("SELECT COUNT(*) AS n FROM chat_groups WHERE visibility = 'staff'").n <= 1) {
        throw new UserError(t("The admins' chat cannot be deleted."));
      }
      // Its messages (and their earlier versions) are hidden, not destroyed: they stay stored for the storage period.
      tx(() => {
        run('DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE group_id = ?)', g.id);
        run('UPDATE messages SET deleted = 1, deleted_by = ?, deleted_at = ? WHERE group_id = ? AND deleted = 0', me.id, now(), g.id);
        run('DELETE FROM chat_members WHERE group_id = ?', g.id);
        run('DELETE FROM chat_reads WHERE group_id = ?', g.id);
        run('DELETE FROM chat_groups WHERE id = ?', g.id);
      });
      log(me.id, 'group', null, sys('deleted {name}', { name: g.name }));
      bus.emit('group-deleted', g.id);
      bus.emit('groups-changed', null);
      return t('Group "{name}" deleted.', { name: g.name });
    });
  });

  r.post('/admin/groups/:id/add', ctx => {
    requirePerm(ctx, 'groups');
    act(ctx, '/admin/groups', () => {
      const g = getGroup(ctx.params.id);
      const names = String(ctx.body.names || '').split(/[\s,]+/).filter(Boolean);
      const added = [], unknown = [];
      for (const n of names) {
        const u = getUserByName(n);
        if (!u || u.status !== 'active') { unknown.push(n); continue; }
        run('INSERT OR IGNORE INTO chat_members (group_id, user_id) VALUES (?, ?)', g.id, u.id);
        added.push(u);
      }
      if (added.length) bus.emit('groups-changed', added.map(u => u.id));
      if (!added.length) throw new UserError(t('No such active members: {names}', { names: unknown.join(', ') }));
      return `${t('Added {names} to {group}.', { names: added.map(u => u.name).join(', '), group: g.name })}${unknown.length ? ` ${t('Not found: {names}.', { names: unknown.join(', ') })}` : ''}`;
    });
  });

  r.post('/admin/groups/:id/remove', ctx => {
    requirePerm(ctx, 'groups');
    act(ctx, '/admin/groups', () => {
      const g = getGroup(ctx.params.id);
      const uid = Number(ctx.body.user) || 0;
      run('DELETE FROM chat_members WHERE group_id = ? AND user_id = ?', g.id, uid);
      bus.emit('groups-changed', [uid]);
      return t('Removed.');
    });
  });

  // ---------------------------------------------------------------- log
  r.get('/admin/log', ctx => {
    requireStaff(ctx);
    const hidden = isRoot(ctx.user) ? '' : "WHERE l.action <> 'records exported'"; // lawful requests stay between root and whoever asked
    const rows = all(`SELECT l.*, a.name AS actor, a.role AS actor_role, x.name AS target, x.id AS tid FROM modlog l
      LEFT JOIN users a ON a.id = l.actor_id LEFT JOIN users x ON x.id = l.target_id ${hidden} ORDER BY l.id DESC LIMIT 300`);
    page(ctx, t('Moderation log'), `${banner(t('Moderation log'))}${adminNav(ctx)}
      <table class="tbl"><tr><th>${t('When')}</th><th>${t('Who')}</th><th>${t('Action')}</th><th>${t('Target')}</th><th>${t('Details')}</th></tr>
      ${rows.map(l => `<tr><td>${timeTag(l.at)}</td><td>${l.actor ? esc(l.actor) : `<i>${t('system')}</i>`}</td><td>${esc(t(LOG_NAMES[l.action] || l.action))}</td>
        <td>${l.target ? `<a href="/admin/u/${l.tid}">${esc(l.target)}</a>` : ''}</td><td>${esc(shown(l.detail))}</td></tr>`).join('')}</table>`);
  });
}
