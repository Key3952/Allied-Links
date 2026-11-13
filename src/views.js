import { config } from './config.js';
import { all, get } from './db.js';
import { send } from './http.js';
import { esc, timeTag, fmtSize, fmtDate } from './util.js';
import { t, lang, shown } from './i18n.js';
import { isStaff, isTimeBanned } from './trust.js';
import { rulesForReader, getSite, ruleText, getRejectReasons } from './settings.js';
import { openReportCount } from './reports.js';
import { openAppealCount } from './appeals.js';
import { canAnswer, memberUnread, waitingThreads } from './serverchat.js';
import { pendingChatFileCount } from './chatfiles.js';
import { needsConsent } from './privacy.js';
import { phoneMode } from './phone.js';
import { unreadCount } from './notify.js';
import { kindOf, mediaLimits, ACCEPT } from './images.js';

export const ASSET_V = Date.now().toString(36);

const THEMES = { n: 'nord', y: 'yotsuba', b: 'yotsuba-b', d: 'yotsuba-dark', m: 'modern' };

const SVG_PATHS = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  tree: '<circle cx="12" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M12 7.5v4m0 0L6 16.5m6-5 6 5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  rules: '<path d="M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm3 5h6m-6 4h6m-6 4h4"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  mail: '<rect width="18" height="14" x="3" y="5" rx="1"/><path d="m3 6 9 6 9-6"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/>',
  scale: '<path d="M12 3v18m-7-3h14M5 8l-3 6h6L5 8zm14 0-3 6h6l-3-6zM5 8h14"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.3-9.3 2 2-3 3 2 2-3 3"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  paperclip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
};

export const svgIcon = name => `<svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SVG_PATHS[name] || ''}</svg>`;

export const csrfField = ctx => (ctx.session ? `<input type="hidden" name="_csrf" value="${esc(ctx.session.csrf)}">` : '');

// A one-button POST form, used for small actions.
export function postButton(ctx, action, label, { confirm, back, cls = 'linkbtn', fields = {} } = {}) {
  const extra = Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  return `<form method="post" action="${esc(action)}" class="inline"${confirm ? ` data-confirm="${esc(confirm)}"` : ''}>${csrfField(ctx)}${
    back ? `<input type="hidden" name="back" value="${esc(back)}">` : ''}${extra}<button class="${cls}">${label}</button></form>`;
}

export const userLink = (name, role) => `<a class="name" href="/u/${encodeURIComponent(name)}">${esc(name)}</a>${capcode(role)}`;
export const capcode = role => (role === 'root' ? ' <strong class="capcode root">## Root</strong>'
  : role === 'senior' ? ` <strong class="capcode senior">## ${esc(t('Senior admin'))}</strong>`
  : role === 'admin' ? ` <strong class="capcode admin">## ${esc(t('Admin'))}</strong>` : '');

export function banner(title, subtitle = '') {
  return `<div class="boardBanner"><div class="boardTitle">${esc(title)}</div>${subtitle ? `<div class="boardSubtitle">${subtitle}</div>` : ''}</div><hr class="abovePostForm">`;
}

export function box(title, inner, cls = '') {
  return `<div class="box ${cls}"><div class="boxbar"><h2>${esc(title)}</h2></div><div class="boxcontent">${inner}</div></div>`;
}

// <select> of the site rules, so staff can give "rule 3" as a reason.
export function ruleSelect() {
  const rules = rulesForReader();
  if (!rules.length) return '';
  return `<select name="rule"><option value="">${esc(t('— rule —'))}</option>${rules.map((r, i) =>
    `<option value="${i + 1}">${i + 1}. ${esc(ruleText(r).length > 60 ? `${ruleText(r).slice(0, 57)}…` : ruleText(r))}</option>`).join('')}</select>`;
}

export function page(ctx, title, body, status = 200) {
  const u = ctx.user;
  const walls = all('SELECT slug FROM walls ORDER BY position, id');
  const pending = isStaff(u) ? get("SELECT COUNT(*) AS n FROM posts WHERE status = 'pending'").n + pendingChatFileCount() : 0;
  const reports = isStaff(u) ? openReportCount() : 0;
  const appeals = isStaff(u) ? openAppealCount() : 0;
  const notices = u ? unreadCount(u.id) : 0;
  const fromServer = u ? memberUnread(u.id) : 0;
  const waiting = canAnswer(u) ? waitingThreads() : 0;
  const theme = THEMES[ctx.cookies.theme] || THEMES.n;
  const owner = getSite().ownerEmail;
  const here = encodeURIComponent(ctx.url.pathname + ctx.url.search);
  const langSwitch = ['en', 'ru'].map(code => (code === lang() ? `<b>${code.toUpperCase()}</b>`
    : `<a href="/lang/${code}?back=${here}" hreflang="${code}">${code.toUpperCase()}</a>`)).join(' / ');
  const wallLinks = walls.map(w => `<a href="/${esc(w.slug)}/">${esc(w.slug)}</a>`).join(' / ');
  // Menus with words and icons, so it is clear where everything is. Counters show what waits for you.
  const badge = n => (n ? ` <span class="badgeN">${n}</span>` : '');
  const item = (href, icon, label, n = 0, title = '') => `<a href="${href}"${n ? ' class="hot"' : ''}${title ? ` title="${esc(title)}"` : ''}>${svgIcon(icon)} ${label}${badge(n)}</a>`;
  const menu = (icon, label, n, items, cls = '') => `<details class="navmenu ${cls}"><summary>${svgIcon(icon)} ${label}${badge(n)} ${svgIcon('chevron')}</summary><div class="navdrop">${items.join('')}</div></details>`;
  const staffWaiting = pending + reports + appeals + waiting;
  const right = u
    ? [
      item('/notifications', 'bell', t('notifications'), notices),
      item('/server', 'mail', t('server chat'), fromServer, t('strikes, bans and other notices about you; admins answer here')),
      isStaff(u) ? menu('shield', t('admin'), staffWaiting, [
        item('/mod', 'list', t('queue'), pending),
        item('/admin/reports', 'flag', t('reports'), reports),
        item('/admin/appeals', 'scale', t('appeals'), appeals),
        canAnswer(u) ? item('/admin/server', 'mail', t('server chat'), waiting) : '',
        item('/admin/users', 'users', t('users')),
        item('/admin', 'settings', t('all admin pages')),
      ], 'right') : '',
      menu('user', esc(u.name), 0, [
        item(`/u/${encodeURIComponent(u.name)}`, 'user', t('my profile')),
        item('/settings', 'settings', t('settings')),
        item('/invites', 'mail', t('invites')),
        item('/appeals', 'scale', t('appeals')),
        `<div class="navlogout">${postButton(ctx, '/logout', `${svgIcon('power')} ${t('logout')}`)}</div>`,
      ], 'right'),
    ].filter(Boolean).join(' ')
    : `${item('/login', 'key', t('login'))} ${item('/register', 'edit', t('register'))}`;
  const consent = needsConsent(u) && ctx.url.pathname !== '/privacy'
    ? `<div class="notice consentNotice">${t('The privacy policy has changed (or you have not agreed to it yet). Please read it.')} <a href="/privacy">${t('privacy policy')}</a> ${
      postButton(ctx, '/privacy/accept', t('I agree'), { cls: '', back: ctx.url.pathname + ctx.url.search })}</div>` : '';
  // Members who joined before the phone became required are asked here until they add one.
  const phoneNotice = u && phoneMode() === 'required' && !u.phone && ctx.url.pathname !== '/settings'
    ? `<div class="notice">${t('This site now asks every member for a phone number.')} <a href="/settings">${t('Add it in settings')}</a></div>` : '';
  const timeban = isTimeBanned(u)
    ? `<div class="notice">${t('You are time-banned until {date}. Reason: {reason}. You can read, but not post or chat.', {
      date: timeTag(u.timeban_until), reason: esc(shown(u.timeban_reason)) })} [<a href="/appeals">${t('appeal')}</a>]</div>` : '';
  const themeOpt = (v, label) => `<option value="${v}"${THEMES[v] === theme ? ' selected' : ''}>${label}</option>`;

  send(ctx.res, status, `<!doctype html>
<html lang="${lang()}"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} - ${esc(config.siteName)}</title>
<link rel="stylesheet" href="/static/style.css?v=${ASSET_V}">
<link rel="icon" href="/static/favicon.svg" type="image/svg+xml">
<script src="/static/site.js?v=${ASSET_V}" defer></script>
</head>
<body class="${theme}">
<div class="navlinks">
  <span class="navleft"><span class="walls" title="${esc(t('walls'))}">[ ${wallLinks || `<i>${t('no walls yet')}</i>`} ]</span>
    ${item('/', 'home', t('home'))} ${item('/chat', 'chat', t('chat'))} ${item('/tree', 'tree', t('tree'))} ${item('/search', 'search', t('search'))} ${item('/rules', 'rules', t('rules'))}</span>
  <span class="navright">${right}</span>
</div>
${consent}${phoneNotice}${timeban}
${body}
<div class="footer"><hr>
  ${u ? `<span class="lang">${t('Language')}: ${langSwitch}</span> &middot; ` : ''}${t('Style')}: <select id="themeSel">${themeOpt('n', 'Nord TUI')}${themeOpt('y', 'Yotsuba')}${themeOpt('b', 'Yotsuba B')}${themeOpt('d', 'Yotsuba Dark')}${themeOpt('m', t('Modern'))}</select>
  &middot; ${esc(config.siteName)} &middot; <span class="age" title="${esc(t('For adults'))}">18+</span> &middot; <a href="/privacy">${t('privacy policy')}</a>${
  owner ? ` &middot; ${t('contact')}: <a href="mailto:${esc(owner)}">${esc(owner)}</a>` : ''} &middot; ${t('all times are shown in your local time zone')}
</div>
</body></html>`);
}

export function errorPage(ctx, message, status = 400) {
  const login = status === 401 ? ` <a href="/login">${t('Log in')}</a>.` : '';
  page(ctx, t('Error'), `${banner(t('Error'))}<div class="errmsg">${esc(message)}${login}</div>
    <p class="center">[<a href="/" class="goback">${t('Return')}</a>]</p>`, status);
}

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------
export function formatBody(text) {
  return String(text || '').split('\n').map(raw => {
    let h = esc(raw).replace(/&gt;&gt;(\d{1,10})/g, '<a class="quotelink" href="/p/$1">&gt;&gt;$1</a>');
    if (raw.startsWith('>') && !/^>>\d/.test(raw)) h = `<span class="quote">${h}</span>`;
    return h;
  }).join('<br>');
}

// Rejecting a waiting post: a ready-made reason, a site rule and/or free text, and maybe a strike.
export function rejectForm(ctx, p, back) {
  const list = [getRejectReasons(lang()), getRejectReasons('en'), getRejectReasons('ru')].find(l => l.length) || [];
  const tpl = list.length ? `<select name="tpl"><option value="">${esc(t('— ready-made reason —'))}</option>${
    list.map((r, i) => `<option value="${i + 1}">${esc(r)}</option>`).join('')}</select>` : '';
  return `<form method="post" action="/mod/reject/${p.id}" class="inline rejectForm">${csrfField(ctx)}<input type="hidden" name="back" value="${esc(back)}">
    ${tpl} ${ruleSelect()} <input type="text" name="reason" placeholder="${t('reason (optional)')}" maxlength="200"> <label class="nowrap"><input type="checkbox" name="strike" value="1"> ${t('and strike the author')}</label> <button>${t('Reject')}</button></form>`;
}

function postTools(ctx, p, back) {
  const u = ctx.user;
  if (!u) return '';
  const tools = [];
  if (isStaff(u) && p.status === 'pending') {
    tools.push(postButton(ctx, `/mod/approve/${p.id}`, t('approve'), { back }));
    // A rejected opening post takes its thread away: go back to the wall then.
    tools.push(`<details class="rejectWall"><summary>${t('reject')}</summary>${rejectForm(ctx, p, p.thread_id ? back : `/${p.slug}/`)}</details>`);
  }
  if (isStaff(u) || p.author_id === u.id) {
    tools.push(postButton(ctx, `/post/${p.id}/delete`, t('delete'), { back, confirm: p.thread_id ? t('Delete this post?') : t('Delete the whole thread?') }));
  }
  if (isStaff(u) && p.author_id !== u.id) tools.push(`<a href="/admin/u/${p.author_id}">${t('user')}</a>`);
  if (p.status === 'approved') tools.push(`<a href="/chat?ref=${p.id}" title="${esc(t('Mark this post in a chat group'))}">${t('to chat')}</a>`);
  if (p.author_id !== u.id && p.status === 'approved') tools.push(`<a href="/report/post/${p.id}" class="reportLink">${t('report')}</a>`);
  return tools.length ? ` <span class="posttools">[${tools.join(' / ')}]</span>` : '';
}

// p must have author_name, author_role, and slug.
export function renderPost(ctx, p, { inThread = false, back = '/' } = {}) {
  const isOp = !p.thread_id;
  const threadId = p.thread_id || p.id;
  const threadUrl = `/${esc(p.slug)}/thread/${threadId}`;
  const file = p.image ? postFile(p) : '';
  const state = p.status === 'pending' ? ` <span class="pendingtag">[${t('awaiting approval')}]</span>` : '';
  const info = `<div class="postInfo">${p.subject ? `<span class="subject">${esc(p.subject)}</span> ` : ''}<span class="nameBlock">${userLink(p.author_name, p.author_role)}</span>
    ${timeTag(p.created_at)} <span class="postNum"><a href="${threadUrl}#p${p.id}" title="${t('Link to this post')}">No.</a><a href="${threadUrl}#q${p.id}" class="quotePost" data-id="${p.id}" title="${t('Reply to this post')}">${p.id}</a></span>${
    isOp && !inThread ? ` &nbsp; [<a href="${threadUrl}">${t('Reply')}</a>]` : ''}${state}${postTools(ctx, p, back)}</div>`;
  const body = `<blockquote class="postMessage">${formatBody(p.body)}</blockquote>`;
  const cls = p.status === 'pending' ? ' pending' : '';
  if (isOp) return `<div class="post op${cls}" id="p${p.id}">${file}${info}${body}</div>`;
  return `<div class="postContainer replyContainer"><div class="sideArrows">&gt;&gt;</div><div class="post reply${cls}" id="p${p.id}">${info}${file}${body}</div></div>`;
}

// The attached file: a picture (maybe with music), a video or a sound.
function postFile(p) {
  const src = `/img/${esc(p.image)}`;
  const kind = kindOf(p.image);
  const head = `<div class="fileText">${t('File')}: <a href="${src}" target="_blank" rel="noopener">${esc(shortName(p.image_name))}</a> (${fmtSize(p.image_size)})${
    p.audio ? ` + ♫ <a href="/img/${esc(p.audio)}" target="_blank" rel="noopener">${esc(shortName(p.audio_name))}</a> (${fmtSize(p.audio_size)})` : ''}</div>`;
  if (kind === 'video') return `<div class="file">${head}<video class="postVideo" src="${src}" controls preload="metadata"></video></div>`;
  if (kind === 'audio') return `<div class="file">${head}<audio class="postAudio" src="${src}" controls preload="metadata"></audio></div>`;
  // A picture with music: the music plays when the picture is opened, and has its own player.
  const music = p.audio ? `<audio class="picMusic" src="/img/${esc(p.audio)}" controls preload="none" loop></audio>` : '';
  return `<div class="file${p.audio ? ' withMusic' : ''}">${head}<a class="fileThumb" href="${src}" target="_blank" rel="noopener"><img src="${p.thumb ? `/img/${esc(p.thumb)}` : src}" data-full="${src}" alt="" loading="lazy" decoding="async">${
    p.audio ? `<span class="musicTag" title="${esc(t('This picture has music'))}">♫</span>` : ''}</a>${music}</div>`;
}

function shortName(name) {
  const n = String(name || 'image');
  return n.length > 40 ? `${n.slice(0, 30)}(...)${n.slice(n.lastIndexOf('.'))}` : n;
}

export function postForm(ctx, action, { reply = false } = {}) {
  const u = ctx.user;
  if (!u) {
    return `<div class="postFormNote">[${t('<a href="/login">Log in</a> to post. New here? You need an invite code from a member: <a href="/register">register</a>.')}]</div>`;
  }
  if (isTimeBanned(u)) return `<div class="postFormNote">${t('You are time-banned until {date} and cannot post.', { date: esc(fmtDate(u.timeban_until)) })}</div>`;
  const auto = isStaff(u);
  const lim = mediaLimits();
  return `<form method="post" action="${esc(action)}" enctype="multipart/form-data" class="postForm" id="postForm">${csrfField(ctx)}
  ${reply ? `<div class="postingMode">${t('Posting mode: Reply')}</div>` : ''}
  <table><tbody>
  <tr><td class="postblock">${t('Name')}</td><td>${userLink(u.name, u.role)}</td></tr>
  <tr><td class="postblock">${t('Subject')}</td><td><input type="text" name="subject" maxlength="100"> <input type="submit" value="${reply ? t('Post') : t('New thread')}"></td></tr>
  <tr><td class="postblock">${t('Comment')}</td><td><textarea name="body" rows="5" cols="48" maxlength="4000"></textarea></td></tr>
  <tr><td class="postblock">${t('File')}</td><td><input type="file" name="file" accept="${ACCEPT.image},${ACCEPT.video},${ACCEPT.audio}" data-max-image="${lim.image}" data-max-video="${lim.video}" data-max-audio="${lim.audio}"></td></tr>
  <tr><td class="postblock">${t('Music')}</td><td><input type="file" name="music" accept="${ACCEPT.audio}" data-max-audio="${lim.audio}"> <span class="muted">${t('optional: plays when someone opens your picture')}</span></td></tr>
  <tr><td colspan="2" class="rules"><ul>
    <li>${t('Read the <a href="/rules">rules</a> before posting.')}</li>
    <li>${auto ? t('Your posts appear immediately (staff).') : t('Your post appears after an admin approves it. Until then only you see it.')}</li>
    <li>${t('Pictures (JPG, PNG, GIF, WEBP) up to {i} MB, video (MP4, WEBM) up to {v} MB, sound (MP3, OGG, M4A, WAV) up to {a} MB. Location data is removed from photos and MP4 videos.', {
    i: Math.round(lim.image / 1048576), v: Math.round(lim.video / 1048576), a: Math.round(lim.audio / 1048576) })}</li>
    <li>${t('<span class="quote">&gt;text</span> makes greentext, &gt;&gt;123 links to post No.123.')}</li>
  </ul></td></tr>
  </tbody></table></form>`;
}
