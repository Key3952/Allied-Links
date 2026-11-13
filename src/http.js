import fs from 'node:fs';
import zlib from 'node:zlib';
import { UserError } from './util.js';
import { t } from './i18n.js';

export class Router {
  routes = [];

  on(method, pattern, handler, opts = {}) {
    const keys = [];
    const source = pattern.replace(/\/:(\w+)/g, (_, k) => {
      keys.push(k);
      return '/([^/]+)';
    });
    this.routes.push({ method, pattern, re: new RegExp(`^${source}/?$`), keys, handler, opts });
  }
  get(pattern, handler, opts) { this.on('GET', pattern, handler, opts); }
  post(pattern, handler, opts) { this.on('POST', pattern, handler, opts); }

  match(method, pathname) {
    const m = method === 'HEAD' ? 'GET' : method;
    for (const r of this.routes) {
      if (r.method !== m) continue;
      const found = r.re.exec(pathname);
      if (!found) continue;
      const params = {};
      try {
        r.keys.forEach((k, i) => { params[k] = decodeURIComponent(found[i + 1]); });
      } catch {
        return null;
      }
      return { ...r, params };
    }
    return null;
  }
}

export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0, tooBig = false;
    req.on('data', c => {
      size += c.length;
      if (size > limit) {
        tooBig = true;
        if (size > limit + 32 * 1024 * 1024) req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => (tooBig
      ? reject(new UserError(limit >= 1048576 ? t('Upload too large (max {n} MB).', { n: Math.round(limit / 1048576) }) : t('The form is too large.'), 413))
      : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

// Minimal multipart/form-data parser (whole body is already in memory and size-limited).
export function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!m) throw new UserError(t('Broken form upload.'));
  const boundary = Buffer.from(`--${m[1] || m[2]}`);
  const fields = {}, files = {};
  let pos = buf.indexOf(boundary);
  while (pos !== -1) {
    let start = pos + boundary.length;
    if (buf[start] === 45 && buf[start + 1] === 45) break; // closing "--"
    start += 2; // CRLF after the boundary
    const next = buf.indexOf(boundary, start);
    if (next === -1) break;
    const part = buf.subarray(start, next - 2); // drop CRLF before the next boundary
    const headEnd = part.indexOf('\r\n\r\n');
    if (headEnd !== -1) {
      const head = part.subarray(0, headEnd).toString('utf8');
      const data = part.subarray(headEnd + 4);
      const name = /[;\s]name="([^"]*)"/i.exec(head)?.[1];
      const filename = /filename="([^"]*)"/i.exec(head)?.[1];
      if (name != null) {
        if (filename != null) {
          if (data.length) files[name] = { filename, data };
        } else {
          fields[name] = data.toString('utf8');
        }
      }
    }
    pos = next;
  }
  return { fields, files };
}

// Text bigger than 1 KB goes out gzipped when the browser accepts it (pages shrink to a fifth or less).
const COMPRESSIBLE = /^(text\/|application\/json|image\/svg)/;
export function send(res, status, body, type = 'text/html; charset=utf-8', headers = {}, gzipped = null) {
  const accepts = /\bgzip\b/.test(String(res.req?.headers['accept-encoding'] || ''));
  if (accepts && COMPRESSIBLE.test(type) && Buffer.byteLength(body) > 1024) {
    const zipped = gzipped || zlib.gzipSync(body, { level: 6 });
    res.writeHead(status, { 'Content-Type': type, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': zipped.length, ...headers });
    return res.end(res.req?.method === 'HEAD' ? undefined : zipped);
  }
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), ...(COMPRESSIBLE.test(type) ? { Vary: 'Accept-Encoding' } : {}), ...headers });
  res.end(res.req?.method === 'HEAD' ? undefined : body);
}

export const json = (res, status, obj) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });

export function redirect(res, location, status = 303) {
  // Header values must be plain ASCII: escape anything else instead of crashing.
  res.writeHead(status, { Location: String(location).replace(/[^!-~]/g, ch => encodeURIComponent(ch)) });
  res.end();
}

// Sends a file from disk; supports "Range" requests (206) so video and sound can seek.
export function sendFile(ctx, file, type, cacheControl) {
  let size;
  try { size = fs.statSync(file).size; } catch { throw new UserError(t('Not found.'), 404); }
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': cacheControl };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(ctx.req.headers.range || ''));
  let start = 0, end = size - 1, status = 200;
  if (range && (range[1] || range[2])) {
    start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) {
      ctx.res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      return ctx.res.end();
    }
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Content-Length'] = end - start + 1;
  ctx.res.writeHead(status, headers);
  if (ctx.req.method === 'HEAD') return ctx.res.end();
  fs.createReadStream(file, { start, end }).on('error', () => ctx.res.destroy()).pipe(ctx.res); // e.g. deleted meanwhile
}

// Only allow redirects back into this site.
// "/x" yes; "//evil.test" and "/\evil.test" (browsers read both as another site) no.
export const safeBack = (v, fallback = '/') => (typeof v === 'string' && /^\/(?![/\\])[!-~]*$/.test(v) ? v : fallback);
