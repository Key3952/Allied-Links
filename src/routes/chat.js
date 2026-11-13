import path from 'node:path';
import { json, sendFile, redirect } from '../http.js';
import { uploadsDir } from '../db.js';
import { MEDIA_TYPES, mediaLimits, ACCEPT } from '../images.js';
import { storeChatFile, libraryFor, mayOpenChatFile, pendingChatFiles, approveChatFile, rejectChatFile } from '../chatfiles.js';
import { esc, UserError, timeTag, fmtSize } from '../util.js';
import { t } from '../i18n.js';
import { page, banner, box, ASSET_V, csrfField, postButton, userLink, svgIcon } from '../views.js';
import { ownerNotice } from './admin.js';
import { isStaff, isTimeBanned, TIMEOUTS, can } from '../trust.js';
import { isChatMuted } from '../automod.js';
import { rulesForReader, ruleText } from '../settings.js';
import { all } from '../db.js';
import { openGroupsFor } from '../realtime.js';
import { canAccessGroup, messagesBefore, pinsOf, REACTIONS, postFileMessage, groupIdsFor, checkBeforeUpload } from '../realtime.js';

export default function chatRoutes(r) {
  r.get('/chat', ctx => {
    const u = ctx.user;
    if (!u) throw new UserError(t('The messenger is for members. Log in first.'), 401);
    const me = {
      id: u.id, name: u.name, role: u.role, staff: isStaff(u), timebanned: isTimeBanned(u),
      mutedUntil: isChatMuted(u) ? u.chat_muted_until : null, reactions: REACTIONS, rules: rulesForReader().map(ruleText), timeouts: isStaff(u) ? TIMEOUTS : undefined,
      csrf: ctx.session.csrf, manageGroups: can(u, 'groups'),
      upload: { accept: `${ACCEPT.image},${ACCEPT.video},${ACCEPT.audio}`, limits: mediaLimits() },
    };
    page(ctx, t('Chat'), `${banner(t('Chat'), t('groups only &middot; voice rooms grow as people join'))}
    <div id="chatApp" class="chat" data-me="${esc(JSON.stringify(me))}">
      <div class="chatSide">
        <div class="box"><div class="boxbar"><h2>${t('Groups')}</h2></div><ul id="groupList" class="grouplist"></ul>
          <div id="openGroups" class="boxcontent openGroups" hidden></div></div>
        <div class="box"><div class="boxbar"><h2>${t('Voice')}</h2></div><div class="boxcontent"><div id="voiceList"></div><div id="voiceBar"></div></div></div>
        <div class="box"><div class="boxbar"><h2>${t('Members')}</h2></div><div class="boxcontent" id="memberList"></div></div>
      </div>
      <div class="chatMain box">
        <div class="boxbar"><h2 id="groupTitle">…</h2> <button type="button" id="groupMenuBtn" class="linkbtn groupMenuBtn" title="${t('Group settings')}">${svgIcon('settings')} ${t('group settings')}</button><span id="connState"></span></div>
        <div id="pinBar" class="pinbar" hidden></div>
        <div id="screens" class="screens" hidden></div>
        <div id="messages" class="messages"></div>
        <form id="sendForm" class="sendForm"><textarea id="msgInput" rows="2" maxlength="2000"></textarea><button>${t('Send')}</button></form>
        <div class="attachBar"><button type="button" id="attachBtn" class="linkbtn">${svgIcon('paperclip')} ${t('attach a file')}</button> <button type="button" id="libraryBtn" class="linkbtn">${svgIcon('folder')} ${t('approved files')}</button>
          <input type="file" id="attachInput" hidden></div>
      </div>
      <div id="audioSink" hidden></div>
    </div>
    <script src="/static/chat.js?v=${ASSET_V}" defer></script>`);
  });

  r.get('/api/chat/groups/:id/messages', ctx => {
    const u = ctx.user;
    if (!u) return json(ctx.res, 401, { error: 'login' });
    const gid = Number(ctx.params.id) || 0;
    if (!canAccessGroup(u, gid)) return json(ctx.res, 403, { error: 'not a member' });
    const before = Number(ctx.query.before) || Number.MAX_SAFE_INTEGER;
    const data = messagesBefore(gid, before, 50, u);
    if (!ctx.query.before) data.pins = pinsOf(gid);
    json(ctx.res, 200, data);
  });

  // A file for a chat group. Members' files wait for an admin unless the same file was approved before.
  r.post('/api/chat/upload', ctx => {
    const u = ctx.user;
    if (!u) return json(ctx.res, 401, { error: t('You need to log in first.') });
    try {
      const gid = Number(ctx.body.group) || 0;
      if (!canAccessGroup(u, gid)) throw new UserError(t('You are not in this group.'));
      const upload = ctx.files.file;
      if (!upload) throw new UserError(t('Pick a file first.'));
      checkBeforeUpload(u, ctx.body.body);
      const f = storeChatFile(u, upload);
      const msg = postFileMessage(u, gid, f.id, ctx.body.body, { uploaded: true, ip: ctx.ip });
      json(ctx.res, 200, { ok: true, pending: msg.pending });
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      json(ctx.res, e.status || 400, { error: e.message });
    }
  });

  // ---------------------------------------------------------------- admins: files waiting for approval
  r.get('/admin/chatmedia', ctx => {
    if (!ctx.user) throw new UserError(t('You need to log in first.'), 401);
    if (!isStaff(ctx.user)) throw new UserError(t('Admins only.'), 403);
    const flash = `${ctx.query.ok ? `<div class="okmsg">${esc(ctx.query.ok)}</div>` : ''}${ctx.query.err ? `<div class="errmsg">${esc(ctx.query.err)}</div>` : ''}`;
    const items = pendingChatFiles().map(f => {
      const src = `/chatfile/${esc(f.file)}`;
      const media = f.kind === 'image' ? `<a href="${src}" target="_blank" rel="noopener"><img src="${src}" alt="" class="queueMedia"></a>`
        : f.kind === 'video' ? `<video src="${src}" controls preload="metadata" class="queueMedia"></video>` : `<audio src="${src}" controls preload="metadata"></audio>`;
      const where = all(`SELECT m.body, g.name FROM messages m JOIN chat_groups g ON g.id = m.group_id WHERE m.file_id = ? AND m.deleted = 0 ORDER BY m.id`, f.id);
      return `<div class="queueItem"><div class="queueHead">${userLink(f.uploader, f.uploader_role)} · ${timeTag(f.created_at)} · ${esc(f.name)} (${fmtSize(f.size)})</div>
        ${media}
        <ul class="reportList">${where.map(w => `<li>${t('in')} <b>${esc(w.name)}</b>${w.body ? `: ${esc(w.body)}` : ''}</li>`).join('')}</ul>
        <div class="queueActions">${postButton(ctx, `/admin/chatmedia/${f.id}/approve`, t('Approve'), { cls: 'approve' })}
          <form method="post" action="/admin/chatmedia/${f.id}/reject" class="inline">${csrfField(ctx)}<input type="text" name="reason" maxlength="200" placeholder="${esc(t('reason (optional)'))}"> <button class="danger">${t('Reject')}</button></form></div></div>`;
    }).join('');
    page(ctx, t('Chat files'), `${banner(t('Chat files'), t('pictures, videos and sounds members want to send in groups'))}${ownerNotice(ctx)}${flash}
      <p class="center muted">${t('An approved file can later be sent again without a new approval. A rejected file is hidden (and wiped from the server after the storage period), and the same file is refused next time.')}</p>
      ${items || `<p class="center">${t('Nothing is waiting.')}</p>`}`);
  });

  const decide = (ok) => ctx => {
    if (!ctx.user) throw new UserError(t('You need to log in first.'), 401);
    try {
      if (ok) approveChatFile(ctx.user, ctx.params.id);
      else rejectChatFile(ctx.user, ctx.params.id, String(ctx.body.reason || '').trim().slice(0, 200));
      redirect(ctx.res, `/admin/chatmedia?ok=${encodeURIComponent(ok ? t('File approved.') : t('File rejected.'))}`);
    } catch (e) {
      if (!(e instanceof UserError) || e.status === 401) throw e;
      redirect(ctx.res, `/admin/chatmedia?err=${encodeURIComponent(e.message)}`);
    }
  };
  r.post('/admin/chatmedia/:id/approve', decide(true));
  r.post('/admin/chatmedia/:id/reject', decide(false));

  r.get('/api/chat/browse', ctx => {
    if (!ctx.user) return json(ctx.res, 401, { error: 'login' });
    json(ctx.res, 200, { groups: openGroupsFor(ctx.user) });
  });

  r.get('/api/chat/library', ctx => {
    const u = ctx.user;
    if (!u) return json(ctx.res, 401, { error: 'login' });
    const files = libraryFor(groupIdsFor(u)).map(f => ({ id: f.id, url: `/chatfile/${f.file}`, kind: f.kind, name: f.name, size: f.size }));
    json(ctx.res, 200, { files });
  });

  r.get('/chatfile/:file', ctx => {
    const name = String(ctx.params.file);
    const f = /^[\w-]{8,40}\.\w{2,4}$/.test(name) && mayOpenChatFile(ctx.user, name, ctx.user ? groupIdsFor(ctx.user) : []);
    if (!f) throw new UserError(t('Not found.'), 404);
    sendFile(ctx, path.join(uploadsDir, f.file), MEDIA_TYPES[f.file.split('.').pop()], 'private, max-age=86400');
  });
}
