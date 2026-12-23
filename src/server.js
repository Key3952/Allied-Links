import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { ensureTlsCert } from './tls.js';
import './consolelog.js';
import { db } from './db.js';
import { Router, readBody, parseMultipart, send, redirect, safeBack } from './http.js';
import { UserError, parseCookies, timingSafeEq, cookie, noControl, isSecureReq, realClientIp } from './util.js';
import { t, withLang, pickLang, LANGS } from './i18n.js';
import { loadSession, cleanupAuth, userFromCookieHeader } from './auth.js';
import { ensureRoot } from './trust.js';
import { errorPage } from './views.js';
import { mailConfigured } from './mail.js';
import { attachRealtime } from './realtime.js';
import { uploadLimit } from './images.js';
import { startRotation } from './retention.js';
import authRoutes from './routes/auth.js';
import accountRoutes from './routes/account.js';
import adminRoutes from './routes/admin.js';
import chatRoutes from './routes/chat.js';
import settingsRoutes from './routes/settings.js';
import reportRoutes from './routes/reports.js';
import appealRoutes from './routes/appeals.js';
import serverChatRoutes from './routes/serverchat.js';
import searchRoutes from './routes/search.js';
import boardRoutes, { RESERVED_SLUGS } from './routes/boards.js';

const router = new Router();
authRoutes(router);
accountRoutes(router);
adminRoutes(router);
chatRoutes(router);
settingsRoutes(router);
reportRoutes(router);
appealRoutes(router);
serverChatRoutes(router);
searchRoutes(router);
boardRoutes(router); // last: it owns the catch-all /:wall/ addresses
// A wall cannot be named like a page of the site (/server, /search, ...).
for (const r of router.routes) {
  const first = r.pattern.split('/')[1];
  if (first && !first.startsWith(':')) RESERVED_SLUGS.add(first);
}

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const STATIC_TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

function serveStatic(ctx) {
  const name = ctx.url.pathname.slice('/static/'.length);
  const type = STATIC_TYPES[path.extname(name)];
  if (!/^[a-z0-9_-]+\.[a-z]+$/i.test(name) || !type) throw new UserError(t('Not found.'), 404);
  const file = path.join(PUBLIC_DIR, name);
  let stat;
  try { stat = fs.statSync(file); } catch { throw new UserError(t('Not found.'), 404); }
  // Files and their gzipped copies are kept in memory until they change on disk.
  let hit = staticCache.get(name);
  if (!hit || hit.mtime !== stat.mtimeMs) {
    const data = fs.readFileSync(file);
    hit = { mtime: stat.mtimeMs, data, gz: zlib.gzipSync(data, { level: 9 }) };
    staticCache.set(name, hit);
  }
  send(ctx.res, 200, hit.data, type, { 'Cache-Control': ctx.url.search ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' }, hit.gz);
}
const staticCache = new Map();

const baseHost = (() => { try { return new URL(config.baseUrl).host; } catch { return ''; } })();

function securityHeaders(req, res, secure) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost';
  const localHost = req.headers.host || 'localhost';
  const wsHosts = [...new Set([host, localHost, baseHost].filter(Boolean))].flatMap(h => [`ws://${h}`, `wss://${h}`]).join(' ');
  const frameAncestors = process.env.CSP_HEADER_VALUE
    ? process.env.CSP_HEADER_VALUE.replace(/;\s*$/, '')
    : "frame-ancestors 'self' https://*.google.com";
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "img-src 'self' data: blob:", "media-src 'self' blob:", "style-src 'self'", "script-src 'self'",
    `connect-src 'self' ${wsHosts}`, frameAncestors, "base-uri 'none'", "form-action 'self'", "object-src 'none'",
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

// Forms must come from this site (the browser sends Origin on POST).
function checkOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  if (origin === 'null') throw new UserError(t('This form was sent from another website.'), 403); // sandboxed frames, file:// pages
  let host;
  try { host = new URL(origin).host; } catch { host = ''; }
  const fwdHost = req.headers['x-forwarded-host'] ? String(req.headers['x-forwarded-host']).split(',')[0].trim() : '';
  if (host !== req.headers.host && (!fwdHost || host !== fwdHost) && (!baseHost || host !== baseHost)) {
    throw new UserError(t('This form was sent from another website.'), 403);
  }
}

async function onRequest(req, res) {
  let url;
  try { url = new URL(req.url, 'http://local'); } catch { res.writeHead(400); return res.end(); }
  const secure = isSecureReq(req);
  const ctx = { req, res, url, query: Object.fromEntries(url.searchParams), cookies: parseCookies(req.headers.cookie), ip: realClientIp(req), secure, body: {}, files: {} };
  securityHeaders(req, res, secure);
  // Everything inside runs in the visitor's language. Russian is for members: anyone not logged in gets English.
  const member = !url.pathname.startsWith('/static/') && !!userFromCookieHeader(req.headers.cookie);
  await withLang(member ? pickLang(ctx.cookies, req.headers['accept-language']) : 'en', () => handle(ctx));
}

const server = http.createServer(onRequest);

async function handle(ctx) {
  const { req, res, url } = ctx;
  try {
    if (url.pathname === '/healthz') return send(res, 200, 'ok', 'text/plain');
    if (url.pathname === '/robots.txt') return send(res, 200, 'User-agent: *\nDisallow: /u/\nDisallow: /admin\nDisallow: /tree\n', 'text/plain');
    if (url.pathname.startsWith('/static/')) return serveStatic(ctx);
    const switchTo = /^\/lang\/([a-z]{2})$/.exec(url.pathname)?.[1];
    if (switchTo && LANGS.includes(switchTo)) {
      res.setHeader('Set-Cookie', cookie('lang', switchTo, 365 * 86400, { httpOnly: false, secure: ctx.secure }));
      return redirect(res, safeBack(ctx.query.back, '/'), 302);
    }
    loadSession(ctx);
    const route = router.match(req.method, url.pathname);
    if (!route) throw new UserError(t('Page not found.'), 404);
    ctx.params = route.params;
    if (req.method === 'POST') {
      checkOrigin(req);
      const type = String(req.headers['content-type'] || '');
      if (type.startsWith('multipart/form-data')) {
        ({ fields: ctx.body, files: ctx.files } = parseMultipart(await readBody(req, uploadLimit() + 256 * 1024), type));
      } else {
        ctx.body = Object.fromEntries(new URLSearchParams((await readBody(req, 256 * 1024)).toString('utf8')));
      }
      for (const k of Object.keys(ctx.body)) ctx.body[k] = noControl(ctx.body[k]);
      if (ctx.session && !timingSafeEq(ctx.body._csrf || '', ctx.session.csrf)) {
        throw new UserError(t('This form is out of date. Go back, reload the page and try again.'), 403);
      }
    }
    await route.handler(ctx);
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof UserError) return errorPage(ctx, e.message, e.status);
    console.error(e);
    errorPage(ctx, t('Something went wrong on the server. Try again.'), 500);
  }
}

attachRealtime(server);
ensureRoot();
startRotation();
cleanupAuth();
setInterval(cleanupAuth, 3600e3).unref();

server.listen(config.port, () => {
  console.log(`${config.siteName} running at ${config.baseUrl} (port ${config.port})${config.configFile ? `, settings from ${path.basename(config.configFile)}` : ''}`);
  if (!mailConfigured) console.log('SMTP is not configured: login codes are printed here instead of being emailed.');
});

let httpsServer = null;
if (config.httpsPort > 0) {
  const certFile = config.tlsCert || path.join(config.dataDir, 'tls', 'cert.pem');
  const keyFile = config.tlsKey || path.join(config.dataDir, 'tls', 'key.pem');
  const hosts = [config.domain, baseHost.split(':')[0], 'umbrel.local', 'localhost', '127.0.0.1'].filter(Boolean);
  const tlsMat = ensureTlsCert({ certFile, keyFile, hosts });
  httpsServer = https.createServer({ key: tlsMat.key, cert: tlsMat.cert }, onRequest);
  attachRealtime(httpsServer);
  httpsServer.listen(config.httpsPort, () => {
    console.log(`HTTPS origin listener ready on port ${config.httpsPort} (${tlsMat.generated ? 'self-signed TLS cert generated' : 'loaded TLS cert'})`);
  });
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close();
    httpsServer?.close();
    db.close();
    process.exit(0);
  });
}
