import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Settings come from config.txt in the project folder ("NAME = value" lines, # starts a note). A name also set
// in the environment (Docker's .env, a test) wins. Tests never read config.txt, so they run on the defaults.
function readConfigFile(file) {
  const out = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return out; }
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m || raw.trim().startsWith('#')) continue;
    // "x" or 'x' keeps everything inside; otherwise " # note" after the value is dropped.
    const v = m[2].replace(/^("[^"]*"|'[^']*')\s+#.*$/, '$1');
    const quoted = /^"(.*)"$|^'(.*)'$/.exec(v);
    out[m[1].toUpperCase()] = quoted ? (quoted[1] ?? quoted[2]) : v.replace(/\s+#.*$/, '');
  }
  return out;
}
const configFile = process.env.CONFIG_FILE ?? (process.env.NODE_TEST_CONTEXT ? '' : path.join(projectDir, 'config.txt'));
const env = { ...(configFile ? readConfigFile(configFile) : {}), ...process.env };
if (env.TZ && process.env.TZ !== env.TZ) process.env.TZ = env.TZ; // the site's time zone (night-time achievements, console times)
// A whole number from the settings, or the default when it is missing or wrong.
const num = (v, fallback, min = 0) => {
  const n = Number(v);
  return v !== undefined && String(v).trim() !== '' && Number.isInteger(n) && n >= min ? n : fallback;
};
const list = v => (v || '').split(',').map(s => s.trim()).filter(Boolean);
const port = Number(env.PORT || 3000);
const baseUrl = (env.BASE_URL || env.APP_URL || `http://localhost:${port}`).replace(/\/+$/, '');

// Russian mail services for login codes (152-FZ art. 12: personal data should not go abroad).
// SMTP_PRESET picks host and port; SMTP_HOST, if set, wins.
export const SMTP_PRESETS = {
  yandex: { host: 'smtp.yandex.ru', port: 465 },
  mailru: { host: 'smtp.mail.ru', port: 465 },
  rambler: { host: 'smtp.rambler.ru', port: 465 },
  beget: { host: 'smtp.beget.com', port: 465 },
};
const presetName = (env.SMTP_PRESET || '').trim().toLowerCase();
const preset = SMTP_PRESETS[presetName] || null;
export const unknownPreset = presetName && !preset ? presetName : ''; // a typo like "mail.ru" must not silently turn email off
const smtpHost = env.SMTP_HOST || preset?.host || '';
const smtpPort = Number(env.SMTP_PORT || preset?.port || 465);
// Mail stays in Russia only through a Russian service: a preset, a host on a .ru / .su / .рф domain, or your
// own server on this machine or in a private network. Anything else may be abroad, and the site warns at start.
export const russianSmtp = host => Object.values(SMTP_PRESETS).some(p => p.host === host)
  || /\.(ru|su|xn--p1ai|рф)$/i.test(host)
  || /^(localhost|127(\.\d{1,3}){3}|10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2})$/.test(host);

export const config = {
  port,
  domain: (env.DOMAIN || '').trim(),
  httpsPort: num(env.HTTPS_PORT, 0),
  tlsCert: (env.TLS_CERT || '').trim(),
  tlsKey: (env.TLS_KEY || '').trim(),
  baseUrl,
  secureCookies: baseUrl.startsWith('https://'),
  siteName: env.SITE_NAME || 'Allied Links',
  dataDir: path.resolve(projectDir, env.DATA_DIR || 'data'),
  consoleMirror: (env.CONSOLE_MIRROR || '').trim(),
  rootEmail: (env.ROOT_EMAIL || '').trim().toLowerCase(),
  rootName: env.ROOT_NAME || 'root',
  trustProxy: env.TRUST_PROXY === '1',
  maxUploadBytes: Math.round(Number(env.MAX_UPLOAD_MB || 4) * 1024 * 1024),
  smtp: {
    host: smtpHost,
    port: smtpPort,
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === '1' : smtpPort === 465,
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || env.SMTP_USER || 'noreply@localhost',
  },
  stunUrls: list(env.STUN_URLS),
  turnUrls: list(env.TURN_URLS),
  turnSecret: env.TURN_SECRET || '',
  configFile: configFile && fs.existsSync(configFile) ? configFile : '',
  // The trust tree: strikes until a ban, invite codes per period, sponsors per member. Root has no limits.
  rules: (() => {
    const admin = { count: num(env.INVITES_ADMIN, 15), days: num(env.INVITES_ADMIN_DAYS, 7, 1) };
    const adminStrikes = num(env.STRIKES_TO_BAN_ADMIN, 10, 1);
    return {
      strikeLimit: { user: num(env.STRIKES_TO_BAN_MEMBER, 3, 1), admin: adminStrikes, senior: adminStrikes },
      invites: { user: { count: num(env.INVITES_MEMBER, 3), days: num(env.INVITES_MEMBER_DAYS, 14, 1) }, admin, senior: admin },
      maxSponsors: num(env.MAX_SPONSORS, 2, 1),
    };
  })(),
  appeals: { againDays: num(env.APPEAL_AGAIN_DAYS, 7), perDay: num(env.APPEALS_PER_DAY, 5, 1), postDays: num(env.POST_APPEAL_DAYS, 14, 1) },
  sessionDays: num(env.SESSION_DAYS, 30, 1),
};
