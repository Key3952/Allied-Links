import { get } from '../db.js';
import { redirect } from '../http.js';
import { esc, UserError, normalizeInviteCode } from '../util.js';
import { t } from '../i18n.js';
import { page, banner, csrfField } from '../views.js';
import { sendLoginCode, verifyCode, verifyLink, endSession, loginWithPassword, pendingUser, verifySecondStep, limitRegister } from '../auth.js';
import { checkToken, validateName, getUserByName } from '../trust.js';
import { hashPassword, PASSWORD_MIN } from '../password.js';
import { phoneMode, checkPhone } from '../phone.js';

const afterFirstStep = (ctx, result) => redirect(ctx.res, { done: '/', appeal: '/appeals' }[result] || '/login/second');

const EMAIL_RE = /^[^\s@<>"',;]{1,64}@[^\s@<>"',;]{1,190}\.[^\s@<>"',;]{2,}$/;
const normEmail = e => String(e || '').trim().toLowerCase();

const errBox = msg => (msg ? `<div class="errmsg">${esc(msg)}</div>` : '');

function loginPage(ctx, error = '', email = '', login = '') {
  page(ctx, t('Log in'), `${banner(t('Log in'))}${errBox(error)}
  <div class="loginChoices">
  <form method="post" action="/login" class="postForm">${csrfField(ctx)}
  <div class="formTitle">${t('With a code sent to your email')}</div>
  <table><tbody>
  <tr><td class="postblock">${t('Email')}</td><td><input type="email" name="email" value="${esc(email)}" required autocomplete="email"> <input type="submit" value="${t('Send code')}"></td></tr>
  </tbody></table></form>
  <form method="post" action="/login/password" class="postForm">${csrfField(ctx)}
  <div class="formTitle">${t('With your name and password')}</div>
  <table><tbody>
  <tr><td class="postblock">${t('Name or email')}</td><td><input type="text" name="login" value="${esc(login)}" required autocomplete="username"></td></tr>
  <tr><td class="postblock">${t('Password')}</td><td><input type="password" name="password" required autocomplete="current-password"> <input type="submit" value="${t('Log in')}"></td></tr>
  </tbody></table></form>
  </div>
  <div class="rules center"><ul class="inlineList">
    <li>${t('A password is optional: set one in your settings after logging in with an email code.')}</li>
    <li>${t('No account yet? You need an invite code from a member: <a href="/register">register</a>.')}</li>
  </ul></div>`, error ? 400 : 200);
}

function secondStepPage(ctx, user, error = '') {
  const hints = [];
  if (user.role === 'root') hints.push(t('Root: the code was printed in the server console (the window where the site runs, and the console log).'));
  if (user.totp_enabled) hints.push(t('Or open Google Authenticator (or a similar app) and type the code it shows for this site.'));
  page(ctx, t('Second step'), `${banner(t('Second step'), t('one more code to finish logging in'))}${errBox(error)}
  <form method="post" action="/login/second" class="postForm">${csrfField(ctx)}
  <table><tbody>
  <tr><td class="postblock">${t('Code')}</td><td><input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required autofocus> <input type="submit" value="${t('Continue')}"></td></tr>
  <tr><td colspan="2" class="rules"><ul>${hints.map(h => `<li>${h}</li>`).join('')}<li>${t('The step works for 10 minutes.')}</li></ul></td></tr>
  </tbody></table></form>`, error ? 400 : 200);
}

function registerPage(ctx, error = '', v = {}) {
  page(ctx, t('Register'), `${banner(t('Register'), t('membership is by invitation only'))}${errBox(error)}
  <form method="post" action="/register" class="postForm">${csrfField(ctx)}
  <table><tbody>
  <tr><td class="postblock">${t('Invite code')}</td><td><input type="text" name="code" value="${esc(v.code)}" required placeholder="XXXX-XXXX-XXXX" autocomplete="off"></td></tr>
  <tr><td class="postblock">${t('Name')}</td><td><input type="text" name="name" value="${esc(v.name)}" required maxlength="20" pattern="[A-Za-z0-9_\\-]{3,20}" autocomplete="username"></td></tr>
  <tr><td class="postblock">${t('Email')}</td><td><input type="email" name="email" value="${esc(v.email)}" required autocomplete="email"></td></tr>
  ${phoneMode() === 'off' ? '' : `<tr><td class="postblock">${t('Phone')}</td><td><input type="tel" name="phone" value="${esc(v.phone || '')}"${phoneMode() === 'required' ? ' required' : ''} autocomplete="tel" placeholder="+7 912 345-67-89"></td></tr>`}
  <tr><td class="postblock">${t('Password')}</td><td><input type="password" name="password" minlength="${PASSWORD_MIN}" autocomplete="new-password" placeholder="${t('optional, at least {n} characters', { n: PASSWORD_MIN })}"></td></tr>
  <tr><td class="postblock">${t('Rules')}</td><td><label><input type="checkbox" name="rules" value="1" required${v.rules ? ' checked' : ''}> ${t('I have read the <a href="/rules" target="_blank">rules</a> and accept them')}</label><br>
    <label><input type="checkbox" name="privacy" value="1" required${v.privacy ? ' checked' : ''}> ${t('I agree to the processing of my personal data as described in the <a href="/privacy" target="_blank">privacy policy</a>')}</label>
    <input type="submit" value="${t('Register')}"></td></tr>
  <tr><td colspan="2" class="rules"><ul>
    <li>${t('The person whose code you use becomes your <b>sponsor</b>. If they ever get banned, you are banned with them, unless a second member vouches for you too (see <a href="/rules">rules</a>).')}</li>
    <li>${t('Name: 3–20 latin letters, digits, _ or -. It is shown on everything you post.')}</li>
    <li>${t('We email you a code to confirm the address. Your email is never shown to other members.')}</li>
  </ul></td></tr></tbody></table></form>`, error ? 400 : 200);
}

function codePage(ctx, rid, email, error = '') {
  page(ctx, t('Enter code'), `${banner(t('Check your email'))}${errBox(error)}
  <form method="post" action="/login/verify" class="postForm">${csrfField(ctx)}
  <input type="hidden" name="rid" value="${esc(rid)}">
  <table><tbody>
  <tr><td class="postblock">${t('Code')}</td><td><input type="text" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required autofocus> <input type="submit" value="${t('Continue')}"></td></tr>
  <tr><td colspan="2" class="rules"><ul>
    <li>${t('If <b>{email}</b> has an account (or you just registered), we sent it a 6-digit code. You can also click the link in that email.', { email: esc(email) })}</li>
    <li>${t('The code works for 15 minutes. No email? Check the spam folder.')}</li>
  </ul></td></tr></tbody></table></form>`, error ? 400 : 200);
}

export default function authRoutes(r) {
  r.get('/login', ctx => (ctx.user ? redirect(ctx.res, '/') : loginPage(ctx)));

  r.post('/login', async ctx => {
    const email = normEmail(ctx.body.email);
    if (!EMAIL_RE.test(email)) return loginPage(ctx, t('That does not look like an email address.'), email);
    const user = get('SELECT id FROM users WHERE email = ?', email);
    try {
      const rid = await sendLoginCode(ctx, email, user ? 'login' : 'none');
      codePage(ctx, rid, email);
    } catch (e) {
      if (e instanceof UserError) return loginPage(ctx, e.message, email);
      throw e;
    }
  });

  r.post('/login/verify', ctx => {
    const rid = String(ctx.body.rid || '');
    let result;
    try {
      result = verifyCode(ctx, rid, ctx.body.code || '');
    } catch (e) {
      if (e.retry) return codePage(ctx, rid, get('SELECT email FROM login_codes WHERE id = ?', rid)?.email || '', e.message);
      throw e;
    }
    afterFirstStep(ctx, result);
  });

  r.post('/login/password', ctx => {
    try {
      afterFirstStep(ctx, loginWithPassword(ctx, ctx.body.login, ctx.body.password || ''));
    } catch (e) {
      if (e instanceof UserError) return loginPage(ctx, e.message, '', String(ctx.body.login || ''));
      throw e;
    }
  });

  r.get('/login/second', ctx => {
    const found = pendingUser(ctx);
    if (!found) return redirect(ctx.res, '/login');
    secondStepPage(ctx, found.user);
  });
  r.post('/login/second', ctx => {
    try {
      afterFirstStep(ctx, verifySecondStep(ctx, ctx.body.code || ''));
    } catch (e) {
      const found = pendingUser(ctx);
      if (e.retry && found) return secondStepPage(ctx, found.user, e.message);
      throw e;
    }
  });

  // The emailed link shows a button instead of logging in on GET: mail scanners open links too.
  r.get('/auth/link', ctx => {
    page(ctx, t('Log in'), `${banner(t('Almost there'))}
    <form method="post" action="/auth/link" class="center">${csrfField(ctx)}<input type="hidden" name="k" value="${esc(ctx.query.k)}">
    <input type="submit" value="${t('Log me in')}" class="bigbtn"></form>`);
  });
  r.post('/auth/link', ctx => {
    afterFirstStep(ctx, verifyLink(ctx, ctx.body.k || ''));
  });

  r.get('/register', ctx => (ctx.user ? redirect(ctx.res, '/invites') : registerPage(ctx, '', { code: ctx.query.code || '' })));

  r.post('/register', async ctx => {
    const v = {
      code: normalizeInviteCode(ctx.body.code),
      name: String(ctx.body.name || '').trim(),
      email: normEmail(ctx.body.email),
      rules: ctx.body.rules === '1',
      privacy: ctx.body.privacy === '1',
      phone: String(ctx.body.phone || ''),
    };
    try {
      // Each try tells whether an email or phone has an account: limited per network and per invite code.
      limitRegister(ctx.ip, v.code);
      if (!v.rules) throw new UserError(t('Read the rules and tick the box to accept them.'));
      if (!v.privacy) throw new UserError(t('Tick the box to agree to the processing of your personal data.'));
      checkToken(v.code);
      validateName(v.name);
      if (getUserByName(v.name)) throw new UserError(t('That name is taken.'));
      if (!EMAIL_RE.test(v.email)) throw new UserError(t('That does not look like an email address.'));
      if (get('SELECT 1 FROM users WHERE email = ?', v.email)) throw new UserError(t('This email already has an account. Log in instead.'));
      const password = String(ctx.body.password || '');
      if (password && password.length < PASSWORD_MIN) throw new UserError(t('The password must be at least {n} characters.', { n: PASSWORD_MIN }));
      const phone = checkPhone(v.phone);
      const rid = await sendLoginCode(ctx, v.email, 'register', { name: v.name, code: v.code, passwordHash: password ? hashPassword(password) : null,
        consentAt: Date.now(), phone });
      codePage(ctx, rid, v.email);
    } catch (e) {
      if (e instanceof UserError) return registerPage(ctx, e.message, v);
      throw e;
    }
  });

  r.post('/logout', ctx => {
    endSession(ctx);
    redirect(ctx.res, '/');
  });
}
