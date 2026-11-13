import { run, get } from '../db.js';
import { config } from '../config.js';
import { redirect } from '../http.js';
import { esc, UserError } from '../util.js';
import { t } from '../i18n.js';
import { page, banner, box, csrfField, postButton } from '../views.js';
import { log } from '../trust.js';
import { hashPassword, checkPassword, PASSWORD_MIN } from '../password.js';
import { newSecret, checkTotp, otpauthUrl, qrDataUrl } from '../totp.js';
import { bus } from '../events.js';
import { deleteAccount } from '../deletion.js';
import { phoneMode, checkPhone } from '../phone.js';
import { endSession } from '../auth.js';
import { getSite } from '../settings.js';
import { retentionDays } from '../retention.js';
import { BACKGROUNDS, FIELDS, profileOf, saveProfile } from '../profile.js';

function requireUser(ctx) {
  if (!ctx.user) throw new UserError(t('You need to log in first.'), 401);
  return ctx.user;
}

const flash = ctx => `${ctx.query.ok ? `<div class="okmsg">${esc(ctx.query.ok)}</div>` : ''}${ctx.query.err ? `<div class="errmsg">${esc(ctx.query.err)}</div>` : ''}`;
const go = (ctx, key, msg) => redirect(ctx.res, `/settings?${key}=${encodeURIComponent(msg)}`);
function act(ctx, fn) {
  try {
    go(ctx, 'ok', fn());
  } catch (e) {
    if (e instanceof UserError) return go(ctx, 'err', e.message);
    throw e;
  }
}

export default function settingsRoutes(r) {
  r.get('/settings', ctx => {
    const u = requireUser(ctx);
    const passwordBox = box(t('Password'), `<form method="post" action="/settings/password">${csrfField(ctx)}
      <table class="kv">
      ${u.password_hash ? `<tr><th>${t('Current password')}</th><td><input type="password" name="current" required autocomplete="current-password"></td></tr>` : ''}
      <tr><th>${t('New password')}</th><td><input type="password" name="password" required minlength="${PASSWORD_MIN}" autocomplete="new-password"></td></tr>
      </table>
      <input type="submit" value="${u.password_hash ? t('Change password') : t('Set password')}"></form>
      <p class="muted">${u.password_hash ? t('You can log in with your name or email and this password, or with an email code.')
        : t('You have no password yet: you log in with email codes. Set one to also log in with your name and password.')} ${t('At least {n} characters.', { n: PASSWORD_MIN })}</p>`);

    let totpInner;
    if (u.totp_enabled) {
      totpInner = `<p><b>${t('Google Authenticator is on.')}</b> ${t('Every login asks for the code from the app.')}</p>
        <form method="post" action="/settings/totp/off">${csrfField(ctx)}<input type="text" name="code" inputmode="numeric" maxlength="7" placeholder="${t('code from the app')}" required> <input type="submit" value="${t('Turn off')}"></form>`;
    } else if (u.totp_secret) {
      const url = otpauthUrl(u.totp_secret, u.name, config.siteName);
      totpInner = `<p>${t('1. In Google Authenticator tap "+" and scan this code (or type the key below).')}</p>
        <p class="center"><img src="${qrDataUrl(url)}" alt="QR" class="qr"></p>
        <p class="center"><code class="secret">${esc(u.totp_secret.replace(/(.{4})/g, '$1 ').trim())}</code></p>
        <p>${t('2. Type the 6-digit code the app shows to finish:')}</p>
        <form method="post" action="/settings/totp/confirm">${csrfField(ctx)}<input type="text" name="code" inputmode="numeric" maxlength="7" required autofocus> <input type="submit" value="${t('Turn on')}"></form>
        <p>${postButton(ctx, '/settings/totp/cancel', t('cancel'))}</p>`;
    } else {
      totpInner = `<p>${u.role === 'root'
        ? t('Root always confirms logins with a code from the server console. With Google Authenticator you can use the code from your phone instead.')
        : t('A second step at every login: after the email code or password, the site asks for a code from the app on your phone.')}</p>
        ${postButton(ctx, '/settings/totp/start', t('Set up Google Authenticator'), { cls: '' })}`;
    }

    const pr = profileOf(u);
    const profileBox = box(t('Profile'), `<form method="post" action="/settings/profile">${csrfField(ctx)}
      <p><label><input type="checkbox" name="open" value="1"${pr.open ? ' checked' : ''}> <b>${t('Open profile')}</b></label><br>
        <span class="muted">${t('Open: every member sees your posts, background, questionnaire and achievements. Closed: only you and the admins.')}</span></p>
      <p><b>${t('Background')}</b></p>
      <div class="bgChoices">${Object.entries(BACKGROUNDS).map(([k, label]) => `<label class="bgChoice profileBg bg-${k}"><input type="radio" name="bg" value="${k}"${pr.bg === k ? ' checked' : ''}> ${t(label)}</label>`).join('')}</div>
      <table class="kv wrap">${Object.entries(FIELDS).map(([k, [label, max]]) => `<tr><th>${t(label)}</th><td>${k === 'about'
        ? `<textarea name="${k}" rows="4" maxlength="${max}">${esc(pr.answers[k] || '')}</textarea>`
        : `<input type="text" name="${k}" maxlength="${max}" value="${esc(pr.answers[k] || '')}">`}</td></tr>`).join('')}</table>
      <input type="submit" value="${t('Save')}"></form>`);
    const phoneBox = phoneMode() === 'off' ? '' : box(t('Phone'), `<form method="post" action="/settings/phone">${csrfField(ctx)}
      <input type="tel" name="phone" value="${esc(u.phone || '')}"${phoneMode() === 'required' ? ' required' : ''} autocomplete="tel" placeholder="+7 912 345-67-89"> <input type="submit" value="${t('Save')}"></form>
      <p class="muted">${phoneMode() === 'required' ? t('This site asks every member for a phone number (Russian law may require it).') : t('Optional. Only admins can see it.')}</p>`);
    page(ctx, t('Settings'), `${banner(t('Settings'))}${flash(ctx)}
      <div class="homegrid">${profileBox}${phoneBox}${passwordBox}${box(t('Second login step'), totpInner)}
      ${u.role === 'root' ? '' : box(t('Delete my account'), `<p>${t('Your email, name, password, profile and sessions are erased at once, and you are logged out. Your posts, messages and files disappear from the site but stay stored, hidden, for {n} days, then they are wiped too.', { n: retentionDays() })}${
        getSite().oriMode ? ` ${t('This site keeps records as an information distribution organiser, so your former name, email and phone are also kept hidden for that time, for lawful requests only.')}` : ''}</p>
        <p>${t('People you invited stay: your sponsor (or root) vouches for them instead.')}</p>
        <form method="post" action="/settings/delete" data-confirm="${esc(t('Delete your account for good? This cannot be undone.'))}">${csrfField(ctx)}
          <input type="text" name="confirm" required autocomplete="off" placeholder="${esc(t('type your name: {name}', { name: u.name }))}"> <button class="danger">${t('Delete my account')}</button></form>`, 'dangerBox')}</div>`);
  });

  r.post('/settings/profile', ctx => {
    const u = requireUser(ctx);
    act(ctx, () => {
      saveProfile(u.id, ctx.body);
      return t('Profile saved.');
    });
  });

  // At most 10 tries an hour: the answer tells whether a number belongs to another account.
  const phoneTries = new Map();
  r.post('/settings/phone', ctx => {
    const u = requireUser(ctx);
    act(ctx, () => {
      if (phoneMode() === 'off') throw new UserError(t('This site does not ask for phone numbers.'));
      const recent = (phoneTries.get(u.id) || []).filter(x => Date.now() - x < 3600e3);
      if (recent.length >= 10) throw new UserError(t('Slow down a little.'));
      phoneTries.set(u.id, [...recent, Date.now()]);
      run('UPDATE users SET phone = ? WHERE id = ?', checkPhone(ctx.body.phone, u.id) || null, u.id);
      return t('Saved.');
    });
  });

  r.post('/settings/delete', ctx => {
    const u = requireUser(ctx);
    try {
      deleteAccount(u, ctx.body.confirm, ctx.ip);
    } catch (e) {
      if (e instanceof UserError && e.status !== 401) return go(ctx, 'err', e.message);
      throw e;
    }
    endSession(ctx);
    ctx.user = null; // the goodbye page shows the menu of someone logged out
    page(ctx, t('Account deleted'), `${banner(t('Account deleted'))}<div class="okmsg">${t('Your account is deleted. Goodbye.')}</div>`);
  });

  r.post('/settings/password', ctx => {
    const u = requireUser(ctx);
    act(ctx, () => {
      const password = String(ctx.body.password || '');
      if (u.password_hash && !checkPassword(String(ctx.body.current || ''), u.password_hash)) throw new UserError(t('The current password is wrong.'));
      if (password.length < PASSWORD_MIN) throw new UserError(t('The password must be at least {n} characters.', { n: PASSWORD_MIN }));
      run('UPDATE users SET password_hash = ? WHERE id = ?', hashPassword(password), u.id);
      // Other devices stay logged in only with this session.
      run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', u.id, ctx.session.id);
      bus.emit('sessions-ended', u.id);
      log(u.id, 'password', u.id, null);
      return t('Password saved. Other devices were logged out.');
    });
  });

  r.post('/settings/totp/start', ctx => {
    const u = requireUser(ctx);
    act(ctx, () => {
      if (u.totp_enabled) throw new UserError(t('Google Authenticator is already on.'));
      run('UPDATE users SET totp_secret = ? WHERE id = ?', newSecret(), u.id);
      return t('Scan the code with the app, then type the code it shows.');
    });
  });

  r.post('/settings/totp/cancel', ctx => {
    const u = requireUser(ctx);
    act(ctx, () => {
      if (!u.totp_enabled) run('UPDATE users SET totp_secret = NULL WHERE id = ?', u.id);
      return t('Done.');
    });
  });

  r.post('/settings/totp/confirm', ctx => {
    const u = requireUser(ctx);
    act(ctx, () => {
      const fresh = get('SELECT * FROM users WHERE id = ?', u.id);
      const step = checkTotp(fresh.totp_secret, ctx.body.code || '', fresh.totp_last);
      if (!step) throw new UserError(t('Wrong code. Check that the time on your phone is correct and try again.'));
      run('UPDATE users SET totp_enabled = 1, totp_last = ? WHERE id = ?', step, u.id);
      log(u.id, 'totp', u.id, null);
      return t('Google Authenticator is on. Next time you log in, keep your phone at hand.');
    });
  });

  r.post('/settings/totp/off', ctx => {
    const u = requireUser(ctx);
    act(ctx, () => {
      const fresh = get('SELECT * FROM users WHERE id = ?', u.id);
      if (!checkTotp(fresh.totp_secret, ctx.body.code || '', fresh.totp_last)) throw new UserError(t('Wrong code.'));
      run('UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last = 0 WHERE id = ?', u.id);
      log(u.id, 'totp-off', u.id, null);
      return t('Google Authenticator is off.');
    });
  });
}
