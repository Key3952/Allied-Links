import { all } from '../db.js';
import { config } from '../config.js';
import { redirect, safeBack } from '../http.js';
import { esc, UserError, timeTag, cookie } from '../util.js';
import { t, tn, shown, lang } from '../i18n.js';
import { page, banner, box, csrfField, postButton, userLink, ASSET_V } from '../views.js';
import {
  RULES, isStaff, isRoot, can, isTimeBanned, strikeLimit, inviteQuota, createInvite, vouch, sponsorsOf, inviteesOf,
  getUserByName, inviteTree, inviteExpiresAt, isInviteExpired, probationUntil,
} from '../trust.js';
import { rulesForReader, getSite, ruleText, hasRfLink, RF_LIST } from '../settings.js';
import { latestNotices, markAllRead } from '../notify.js';
import { profileOf, profileStats, achievements, adminStats, FIELDS } from '../profile.js';
import { PRIVACY_VERSION, recordConsent, needsConsent } from '../privacy.js';
import { phoneMode } from '../phone.js';
import { retentionDays } from '../retention.js';

function requireUser(ctx) {
  if (!ctx.user) throw new UserError(t('You need to log in first.'), 401);
  return ctx.user;
}

const flash = ctx => {
  const ok = ctx.query.ok, err = ctx.query.err;
  return `${ok ? `<div class="okmsg">${esc(ok)}</div>` : ''}${err ? `<div class="errmsg">${esc(err)}</div>` : ''}`;
};

// Deleted accounts are left out: they are nobody's sponsor or invitee any more.
const people = all => {
  const list = all.filter(p => p.status !== 'deleted');
  return list.length
  ? list.map(p => `${userLink(p.name, p.role)}${p.status !== 'active' ? ` <span class="banned">(${t('banned')})</span>` : ''}`).join(', ')
  : `<i>${t('nobody')}</i>`;
};

function bannedList() {
  const rules = rulesForReader();
  const items = rules.map(r => `<li>${esc(ruleText(r))}${hasRfLink(r) ? ` <a href="#rf" class="rfLink">${t('what exactly?')}</a>` : ''}</li>`).join('');
  const rf = (RF_LIST[lang()] || RF_LIST.en).map(x => `<li>${esc(x)}</li>`).join('');
  return `${rules.length ? `<ol class="ruleslist">${items}</ol>` : `<p>${t('No rules yet.')}</p>`}
    <details id="rf" class="rfList"><summary>${t('Information prohibited in Russia')}</summary><ul>${rf}</ul></details>`;
}

export function trustRulesText() {
  const { user, admin } = RULES.invites;
  const site = getSite();
  return `<ul class="ruleslist">
  <li>${t('<b>Reading is free.</b> Anyone can read the walls. Posting and chatting are for members only.')}</li>
  <li>${t('<b>Moderation.</b> Every post from a member waits until an admin approves it. Posts by admins and root appear at once.')}</li>
  <li>${t('<b>Joining.</b> You need an invite code from a member. The member whose code you used becomes your <b>sponsor</b>: they vouch for you.')}</li>
  <li>${t('<b>Invite limits.</b> Members can make {uc} codes per {ud} days, admins {ac} per {ad} days, root as many as needed. A code works once.', { uc: user.count, ud: user.days, ac: admin.count, ad: admin.days })}</li>
  ${site.inviteDays ? `<li>${tn(site.inviteDays, '<b>Expiry.</b> An unused code stops working after {n} day.|<b>Expiry.</b> An unused code stops working after {n} days.')}</li>` : ''}
  ${site.probationDays ? `<li>${tn(site.probationDays, '<b>Probation.</b> New members cannot make invite codes for the first {n} day after joining.|<b>Probation.</b> New members cannot make invite codes for the first {n} days after joining.')}</li>` : ''}
  <li>${t('<b>Collapse.</b> If a member is banned permanently, everyone they brought in falls with them, and everyone those people brought in, and so on down the tree.')}</li>
  <li>${t('<b>Second vouch.</b> You can have up to {n} sponsors: redeem a code from a second member on your <a href="/invites">invites page</a>. If one sponsor\'s branch collapses, the other one keeps you, and everyone below you, safe.', { n: RULES.maxSponsors })}</li>
  <li>${t('<b>Strikes.</b> When someone you vouched for is banned, you get a strike. Admins can also give strikes. {u} strikes ban a member, {a} strikes ban an admin. A strike ban counts as a ban: it collapses your branch and strikes your own sponsors. Root can never be banned.', { u: RULES.strikeLimit.user, a: RULES.strikeLimit.admin })}</li>
  <li>${t('<b>Time bans.</b> Admins can block a member from posting and chatting for a while. Time bans do not touch anyone else.')}</li>
  <li>${t('<b>Server chat.</b> Strikes, time bans, rejected posts and answers to appeals arrive in your <a href="/server">server chat</a>. Admins picked by root answer there.')}</li>
  <li>${t('<b>Appeals.</b> You can appeal a strike, a time ban or a ban on the <a href="/appeals">appeals page</a>. A banned member gets there by logging in as usual.')}</li>
  <li>${t('<b>Chat.</b> The messenger only has groups, no private messages. You can join any open group yourself; root also keeps hidden groups for the people he adds, and admins have their own chat. Each group has voice rooms: when someone enters the empty room, a new empty one appears below it.')}</li>
  <li>${t('<b>Chat auto-moderation.</b> Messages with banned words, links from brand-new members, flooding and repeated messages are blocked automatically. Several blocked messages in a row mute you in chat for a while, and repeated mutes give a strike for spam.')}</li>
  </ul>`;
}

function renderTree(nodes, viewer) {
  return `<ul class="tree">${nodes.map(n => {
    const extra = n.sponsors.filter(s => s.id !== n.parentId);
    const flags = [];
    if (n.status !== 'active') flags.push(`<span class="banned">${t('banned')} (${t(n.ban_kind)})</span>`);
    if (isTimeBanned(n)) flags.push(`<span class="muted">${t('time-banned')}</span>`);
    // Everyone sees everyone's strikes: it shows how close a branch is to a ban.
    if (n.role !== 'root') flags.push(`<span class="strikes${n.strikes ? '' : ' zero'}">${t('strikes {n}/{max}', { n: n.strikes, max: strikeLimit(n.role) })}</span>`);
    if (extra.length) {
      flags.push(`<span class="muted">${t('also vouched by {names}', {
        names: extra.map(s => `${esc(s.name)}${s.status !== 'active' ? ` (${t('banned')})` : ''}`).join(', ') })}</span>`);
    }
    return `<li${n.id === viewer.id ? ' class="me"' : ''}>${userLink(n.name, n.role)} ${flags.join(' ')}${n.children.length ? renderTree(n.children, viewer) : ''}</li>`;
  }).join('')}</ul>`;
}

export default function accountRoutes(r) {
  r.get('/rules', ctx => page(ctx, t('Rules'), `${banner(t('Rules'))}
    <div class="homegrid">
      ${box(t('What is not allowed'), `${bannedList()}<p class="muted">${t('Breaking these rules gets your posts rejected, strikes, time bans or a permanent ban. Remember that a permanent ban also hits the people you invited.')}</p>`)}
      ${box(t('How trust works'), trustRulesText())}
    </div>`));

  // The privacy policy: what is stored, why, for how long, where, and who to write to.
  r.post('/privacy/accept', ctx => {
    const u = requireUser(ctx);
    recordConsent(u.id);
    redirect(ctx.res, safeBack(ctx.body.back, '/'));
  });

  r.get('/privacy', ctx => {
    const site = getSite();
    const days = retentionDays();
    const owner = site.ownerEmail;
    const contact = owner ? `<a href="mailto:${esc(owner)}">${esc(owner)}</a>` : t('the site owner (through the server chat once you are a member)');
    const li = s => `<li>${s}</li>`;
    const agreed = ctx.user?.consent_at && !needsConsent(ctx.user)
      ? `<p class="center muted">${t('You agreed to this version on {date}.', { date: timeTag(ctx.user.consent_at) })}</p>`
      : ctx.user ? `<div class="center">${postButton(ctx, '/privacy/accept', t('I agree to this policy'), { cls: '' })}</div>` : '';
    page(ctx, t('Privacy policy'), `${banner(t('Privacy policy'), `${esc(config.siteName)} · ${t('version of {date}', { date: PRIVACY_VERSION })}`)}${agreed}
      ${box(t('What we store'), `<ul>${[
        t('<b>Your email</b>: to send login codes and to tell accounts apart. Other members never see it.'),
        t('<b>Your name, password (only a scrambled form of it) and your Google Authenticator key</b> if you set them.'),
        phoneMode() !== 'off' && t('<b>Your phone number</b>, because this site asks for it. Only admins can see it.'),
        t('<b>What you post</b>: posts, files, chat messages, reactions, reports and appeals, and their edit history.'),
        t('<b>Your place in the invite tree</b>: who invited you and whom you invited; strikes and bans.'),
        site.oriMode ? t('<b>Technical data</b>: the times you were online. The site uses only the cookies it needs to work (login, language, theme).')
          : t('<b>Technical data</b>: the times you were online and, for a short time, your IP address (to stop attacks). The site uses only the cookies it needs to work (login, language, theme).'),
        site.oriMode && t('<b>Records of activity</b>: when you logged in, posted, or sent or edited a message or file, and from which IP address. This site is an information distribution organiser and must keep them (149-FZ, art. 10.1).'),
      ].filter(Boolean).map(li).join('')}</ul>`)}
      ${box(t('Why, where and for how long'), `<ul>${[
        t('Only to run the site: logging in, showing your posts and messages, moderation, and the trust rules. Nothing is sold or used for advertising.'),
        t('Everything is kept on the site owner\'s server. Voice in chat goes straight between the people in the room and is not recorded.'),
        t('Data is kept while your account exists. Deleted posts, messages and files are hidden from members at once and wiped from the server after {n} days.', { n: days }),
        site.oriMode ? t('If you delete your account, your email, name, password, phone and profile are erased at once; your former name, email and phone stay hidden on the server for {n} days, for lawful requests only, together with the records of activity.', { n: days })
          : t('If you delete your account, your email, name, password, phone and profile are erased at once.'),
      ].map(li).join('')}</ul>`)}
      ${box(t('Your rights'), `<p>${t('You can ask what is stored about you, ask to correct it, or ask to delete your account and data (and so withdraw your consent). Write to {contact}.', { contact })}</p>
        <p>${t('Complaints about content that breaks the law or someone\'s copyright go to the same address.')}</p>`)}`);
  });

  r.get('/notifications', ctx => {
    const u = requireUser(ctx);
    const list = latestNotices(u.id);
    markAllRead(u.id);
    page(ctx, t('Notifications'), `${banner(t('Notifications'))}
      ${box(t('Notifications'), list.length ? `<ul class="notices">${list.map(n => `<li class="${n.read_at ? '' : 'unread'}">${timeTag(n.created_at)} ${
        n.link ? `<a href="${esc(n.link)}">${esc(shown(n.text))}</a>` : esc(shown(n.text))}</li>`).join('')}</ul>`
        : `<p>${t('Nothing yet. You will see here when someone you vouched for, or who vouched for you, gets a strike or a ban.')}</p>`)}`);
  });

  r.get('/invites', ctx => {
    const u = requireUser(ctx);
    const q = inviteQuota(u);
    const tokens = all(`SELECT t.*, x.name AS used_name, x.role AS used_role FROM tokens t LEFT JOIN users x ON x.id = t.used_by
      WHERE t.creator_id = ? ORDER BY t.id DESC LIMIT 100`, u.id);
    const sponsors = sponsorsOf(u.id);
    const quotaText = q.unlimited ? t('You can make unlimited invite codes.')
      : `${t('You can make {n} codes per {d} days. Left right now: <b>{left}</b>.', { n: q.limit, d: q.days, left: q.left })}${
        q.nextFreeAt ? ` ${t('The next one frees up {date}.', { date: timeTag(q.nextFreeAt) })}` : ''}`;
    const probation = probationUntil(u);
    const { inviteDays } = getSite();
    const canMake = !isTimeBanned(u) && !probation && (q.unlimited || q.left > 0);
    const rows = tokens.map(tok => {
      const link = `${config.baseUrl}/register?code=${tok.code}`;
      const expires = inviteExpiresAt(tok);
      const state = tok.used_by
        ? `${t('used by {name}', { name: userLink(tok.used_name, tok.used_role) })} ${tok.used_as === 'vouch' ? t('(as a second vouch)') : t('(registered)')}`
        : isInviteExpired(tok) ? `<span class="muted">${t('expired, nobody used it')}</span>`
          : `<b>${t('unused')}</b>${expires ? ` (${t('works until {date}', { date: timeTag(expires) })})` : ''} &middot; <button class="linkbtn" data-copy="${esc(link)}">${t('copy register link')}</button>`;
      const copyCode = tok.used_by || isInviteExpired(tok) ? '' : ` <button class="linkbtn" data-copy="${esc(tok.code)}">[${t('copy code')}]</button>`;
      return `<tr><td><code class="invcode">${esc(tok.code)}</code>${copyCode}</td><td>${timeTag(tok.created_at)}</td><td>${state}</td></tr>`;
    }).join('');
    const vouchBox = u.role === 'root' ? `<p>${t('Root does not need sponsors.')}</p>`
      : sponsors.length >= RULES.maxSponsors ? `<p>${t('You already have {n} sponsors. You are as safe as it gets.', { n: RULES.maxSponsors })}</p>`
        : `<p>${t('Right now only {names} vouches for you. If they are banned, you and everyone you invited are banned too. Ask another member (not someone you invited) for a code and redeem it here: they become your second sponsor.', { names: people(sponsors) })}</p>
           <form method="post" action="/vouch" class="inline">${csrfField(ctx)}<input type="text" name="code" placeholder="XXXX-XXXX-XXXX" required autocomplete="off"> <input type="submit" value="${t('Redeem as second vouch')}"></form>`;
    page(ctx, t('Invites'), `${banner(t('Invites'))}${flash(ctx)}
      <div class="homegrid">
      ${box(t('Make an invite'), `<p>${quotaText}${inviteDays ? ` ${tn(inviteDays, 'An unused code stops working after {n} day.|An unused code stops working after {n} days.')}` : ''}</p>
        ${probation ? `<p class="warn">${t('You are a new member: you can make invite codes from {date}.', { date: timeTag(probation) })}</p>` : ''}
        <p class="warn">${t('Whoever registers with your code is your responsibility: if they get banned, you get a strike.')}</p>
        ${canMake ? postButton(ctx, '/invites/new', t('Create invite code'), { cls: '' }) : `<p><i>${t('You cannot make a code right now.')}</i></p>`}`)}
      ${box(t('Your sponsors'), `<p>${people(sponsors)}</p>${vouchBox}`)}
      </div>
      ${box(t('Your codes'), tokens.length ? `<table class="tbl"><tr><th>${t('Code')}</th><th>${t('Created')}</th><th>${t('Status')}</th></tr>${rows}</table>` : `<p>${t('No codes yet.')}</p>`)}`);
  });

  r.post('/invites/new', ctx => {
    const u = requireUser(ctx);
    try {
      const code = createInvite(u);
      redirect(ctx.res, `/invites?ok=${encodeURIComponent(t('New code: {code}', { code }))}`);
    } catch (e) {
      if (e instanceof UserError) return redirect(ctx.res, `/invites?err=${encodeURIComponent(e.message)}`);
      throw e;
    }
  });

  r.post('/vouch', ctx => {
    const u = requireUser(ctx);
    try {
      const name = vouch(u, ctx.body.code);
      redirect(ctx.res, `/invites?ok=${encodeURIComponent(t('{name} now vouches for you too.', { name }))}`);
    } catch (e) {
      if (e instanceof UserError) return redirect(ctx.res, `/invites?err=${encodeURIComponent(e.message)}`);
      throw e;
    }
  });

  r.get('/tree', ctx => {
    const u = requireUser(ctx);
    const includeBanned = ctx.query.all === '1';
    const roots = inviteTree({ includeBanned });
    // List or picture: the visitor's choice, remembered in a cookie.
    if (ctx.query.view === 'graph' || ctx.query.view === 'list') {
      const had = ctx.res.getHeader('Set-Cookie') || [];
      ctx.res.setHeader('Set-Cookie', [...[].concat(had), cookie('treeview', ctx.query.view, 31536000, { httpOnly: false, secure: ctx.secure ?? config.secureCookies })]);
    }
    const graph = (ctx.query.view || ctx.cookies.treeview) === 'graph';
    const keep = includeBanned ? '&all=1' : '';
    const viewLinks = graph ? `[<a href="/tree?view=list${keep}">${t('as a list')}</a>]` : `[<a href="/tree?view=graph${keep}">${t('as a picture')}</a>]`;
    const bannedLink = includeBanned ? `[<a href="/tree">${t('hide banned')}</a>]` : `[<a href="/tree?all=1">${t('show banned')}</a>]`;
    let body;
    if (graph) {
      const nodes = [];
      const walk = n => {
        nodes.push({ id: n.id, name: n.name, role: n.role, status: n.status, strikes: n.strikes, max: n.role === 'root' ? 0 : strikeLimit(n.role),
          timebanned: isTimeBanned(n), parent: n.parentId, extra: n.sponsors.filter(s => s.id !== n.parentId).map(s => s.id) });
        n.children.forEach(walk);
      };
      roots.forEach(walk);
      const data = { nodes, me: u.id, labels: { title: t('Invite tree'), banned: t('banned'), strikes: t('strikes'),
        roles: { admin: t('Admin'), senior: t('Senior admin'), user: '' } } };
      body = `<div class="treeTools"><button type="button" data-tree="in">+</button> <button type="button" data-tree="out">−</button> <button type="button" data-tree="fit">${t('fit')}</button>
        <span class="muted">${t('Mouse wheel: zoom where the cursor is. Drag: move. Click a name: open the profile.')}</span></div>
        <div id="treeGraph" class="treeGraph"></div>
        <script type="application/json" id="treeData">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
        <script src="/static/tree.js?v=${ASSET_V}" defer></script>`;
    } else {
      body = `<div class="treebox">${renderTree(roots, u)}</div>`;
    }
    page(ctx, t('Invite tree'), `${banner(t('Invite tree'), t('who vouched for whom'))}
      <div class="navlinks2">${viewLinks} ${bannedLink}</div>${body}`);
  });

  r.get('/u/:name', ctx => {
    const viewer = requireUser(ctx);
    const u = getUserByName(ctx.params.name);
    if (!u) throw new UserError(t('No such user.'), 404);
    const self = viewer.id === u.id;
    const staff = isStaff(viewer);
    const posts = all(`SELECT p.id, p.thread_id, p.subject, p.body, p.status, p.mod_reason, p.created_at, w.slug FROM posts p
      JOIN walls w ON w.id = p.wall_id WHERE p.author_id = ? ${self || staff ? "AND p.status <> 'deleted'" : "AND p.status = 'approved'"}
      ORDER BY p.id DESC LIMIT 30`, u.id);
    if (u.status === 'deleted' && !staff) throw new UserError(t('This account was deleted.'), 404);
    const status = u.status === 'deleted' ? `<i>${t('account deleted')}</i>` : u.status === 'banned'
      ? `<span class="banned">${t('banned')}</span> ${timeTag(u.banned_at)}: ${esc(shown(u.ban_reason))}`
      : isTimeBanned(u) ? `${t('time-banned until {date}', { date: timeTag(u.timeban_until) })}${self || staff ? `: ${esc(shown(u.timeban_reason))}` : ''}` : t('active');
    const postRows = posts.map(p => `<li>${timeTag(p.created_at)} <a href="/${esc(p.slug)}/thread/${p.thread_id || p.id}#p${p.id}">/${esc(p.slug)}/ No.${p.id}</a>
      ${p.status !== 'approved' ? `<span class="pendingtag">[${t(p.status)}${p.mod_reason ? `: ${esc(shown(p.mod_reason))}` : ''}]</span>` : ''}
      ${esc((p.subject || p.body || `[${t('image')}]`).slice(0, 100))}</li>`).join('');
    const rootTools = u.status === 'active' && u.id !== viewer.id && (isRoot(viewer) ? u.role !== 'root' : can(viewer, 'admins') && ['user', 'admin'].includes(u.role))
      // A senior admin is never offered "make admin" here: that would take their powers away. Root changes them on the admin page.
      ? `<div class="para">${['admin', 'senior'].includes(u.role)
        ? `${postButton(ctx, `/admin/u/${u.id}/role`, t('Demote to member'), { cls: '', fields: { role: 'user' }, back: `/u/${encodeURIComponent(u.name)}`, confirm: t('Demote {name}?', { name: u.name }) })}${
          u.role === 'senior' ? ` [<a href="/admin/u/${u.id}">${t('change powers')}</a>]` : ''}`
        : postButton(ctx, `/admin/u/${u.id}/role`, t('Make admin'), { cls: '', fields: { role: 'admin' }, back: `/u/${encodeURIComponent(u.name)}`, confirm: t('Make {name} an admin?', { name: u.name }) })}</div>` : '';
    // A closed profile hides posts and decoration from other members (not from admins).
    const pr = profileOf(u);
    const showAll = pr.open || self || staff;
    const stats = profileStats(u.id);
    const badges = achievements(stats, u.id);
    const answers = Object.entries(FIELDS).filter(([k]) => pr.answers[k]).map(([k, [label]]) =>
      `<tr><th>${t(label)}</th><td>${esc(pr.answers[k]).replace(/\n/g, '<br>')}</td></tr>`).join('');
    // Root, and senior admins with the unban power, take strikes back right here.
    const mayUnstrike = can(viewer, 'unban') && u.id !== viewer.id && (u.role !== 'senior' || isRoot(viewer));
    const activeStrikes = staff && u.strikes ? all(`SELECT s.*, g.name AS giver FROM strikes s LEFT JOIN users g ON g.id = s.given_by
      WHERE s.user_id = ? AND s.removed = 0 ORDER BY s.id DESC`, u.id) : [];
    const back = `/u/${encodeURIComponent(u.name)}`;
    const strikesBox = activeStrikes.length ? box(t('Strikes'), `<ul class="latest">${activeStrikes.map(s => `<li>${timeTag(s.created_at)} ${
      s.giver ? t('by {name}', { name: esc(s.giver) }) : `<i>${t('automatic')}</i>`}: ${esc(shown(s.reason))}${
      mayUnstrike ? ` ${postButton(ctx, `/admin/strike/${s.id}/remove`, `[${t('remove')}]`, { back })}` : ''}</li>`).join('')}</ul>${
      mayUnstrike && activeStrikes.length > 1 ? postButton(ctx, `/admin/u/${u.id}/strikes/clear`, t('Remove all strikes'), { cls: '', back,
        confirm: t('Remove all strikes of {name}?', { name: u.name }) }) : ''}`) : '';
    const statsBox = staff ? (() => {
      const s = adminStats(u.id);
      const inviter = sponsorsOf(u.id)[0]; // the first sponsor: whose invite code they joined with
      const row = (label, v) => `<tr><th>${label}</th><td>${v}</td></tr>`;
      return box(t('Statistics (admins only)'), `<table class="kv">
        ${row(t('Posts approved / waiting / rejected / deleted'), `${s.approved} / ${s.pending} / ${s.rejected} / ${s.deleted}`)}
        ${row(t('Chat messages'), s.messages)}
        ${row(t('Reports made / against them'), `${s.reports_made} / ${s.reports_against}`)}
        ${row(t('Strikes ever'), s.strikes_ever)}
        ${row(t('Invited by'), !inviter ? '—' : inviter.status === 'deleted' ? `<i>${t('account deleted')}</i>` : userLink(inviter.name, inviter.role))}
        ${row(t('Invites made / used'), `${s.invites_made} / ${s.invites_used}`)}
        ${row(t('Appeals'), s.appeals)}
        ${row(t('Time online'), tn(Math.floor((s.online_ms || 0) / 3600e3), '{n} hour|{n} hours'))}
        ${row(t('Last seen'), s.last_seen ? timeTag(s.last_seen) : '—')}
        </table>`);
    })() : '';
    page(ctx, u.name, `${banner(u.name)}${flash(ctx)}
      <div class="profileBg bg-${showAll ? pr.bg : 'none'}">
      ${!pr.open ? `<p class="center muted">${self ? t('Your profile is closed: other members see only the basics.') : staff ? t('This profile is closed; you see it because you are an admin.') : t('This profile is closed.')}</p>` : ''}
      <div class="homegrid">
      ${box(t('Member'), `<table class="kv">
        <tr><th>${t('Name')}</th><td>${userLink(u.name, u.role)}</td></tr>
        <tr><th>${t('Joined')}</th><td>${timeTag(u.created_at)}</td></tr>
        <tr><th>${t('Status')}</th><td>${status}</td></tr>
        <tr><th>${t('Strikes')}</th><td>${u.strikes} / ${u.role === 'root' ? '∞' : strikeLimit(u.role)}${self && u.strikes ? ` [<a href="/appeals">${t('appeal')}</a>]` : ''}</td></tr>
        <tr><th>${t('Sponsors')}</th><td>${u.role === 'root' ? '<i>root</i>' : people(sponsorsOf(u.id))}</td></tr>
        <tr><th>${t('Invited')}</th><td>${people(inviteesOf(u.id))}</td></tr>
        </table>${rootTools}${staff && !self ? `<p>[<a href="/admin/u/${u.id}">${t('moderate this user')}</a>]</p>` : ''}`)}
      ${showAll && answers ? box(t('Questionnaire'), `<table class="kv wrap">${answers}</table>`) : ''}
      ${box(t('Achievements'), `<p class="statline">${tn(stats.threads, '{n} thread|{n} threads')} · ${tn(stats.replies, '{n} comment|{n} comments')} · ${tn(stats.hours, '{n} hour online|{n} hours online')}</p>
        ${badges.basic.length ? `<div class="badges">${badges.basic.map(b => `<span class="badge lvl${b.level}" title="${esc(tn(b.n, b.label))}">${b.icon} ${esc(tn(b.n, b.label))}</span>`).join('')}</div>`
          : `<p class="muted">${t('No achievements yet.')}</p>`}
        ${staff && badges.secret.length ? `<div class="badges secretBadges"><span class="muted">${t('Secret, seen only by admins:')}</span> ${badges.secret.map(b =>
          `<span class="badge secret" title="${esc(t(b.how))}">${b.icon} ${esc(t(b.label))}</span>`).join('')}</div>` : ''}`)}
      ${statsBox}
      ${strikesBox}
      ${showAll ? box(self ? t('Your posts') : t('Posts'), postRows ? `<ul class="latest">${postRows}</ul>` : `<p>${t('No posts.')}</p>`) : ''}
      </div></div>
      ${self ? `<p class="center">[<a href="/settings">${t('edit profile')}</a>]</p>` : ''}`);
  });
}
