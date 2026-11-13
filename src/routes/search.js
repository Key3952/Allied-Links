import { get, all } from '../db.js';
import { esc, line, timeTag } from '../util.js';
import { t, tn } from '../i18n.js';
import { page, banner, box, userLink } from '../views.js';

// LIKE pattern for "contains q", with % and _ taken literally. ulower() lowercases Cyrillic too.
const pattern = q => `%${q.toLowerCase().replace(/[\\%_]/g, c => `\\${c}`)}%`;
const mark = (text, q) => {
  const s = String(text ?? '');
  const i = s.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return esc(s.length > 140 ? `${s.slice(0, 137)}…` : s);
  const from = Math.max(0, i - 50);
  const cut = s.slice(from, i + q.length + 80);
  const j = i - from;
  return `${from ? '…' : ''}${esc(cut.slice(0, j))}<mark>${esc(cut.slice(j, j + q.length))}</mark>${esc(cut.slice(j + q.length))}${i + q.length + 80 < s.length ? '…' : ''}`;
};

export const searchForm = (q = '', wall = '') => `<form method="get" action="/search" class="searchForm">${wall ? `<input type="hidden" name="wall" value="${esc(wall)}">` : ''}
  <input type="search" name="q" value="${esc(q)}" maxlength="80" placeholder="${esc(wall ? t('search /{wall}/', { wall }) : t('search members and posts'))}"> <input type="submit" value="${t('Search')}"></form>`;

export default function searchRoutes(r) {
  r.get('/search', ctx => {
    const q = line(ctx.query.q, 80);
    const wall = ctx.query.wall ? get('SELECT id, slug FROM walls WHERE slug = ?', String(ctx.query.wall)) : null;
    let results = '';
    if (q.length >= 2) {
      const like = pattern(q);
      // Member names: only for members (guests can read walls, not the member list).
      const users = ctx.user ? all(`SELECT name, role FROM users WHERE status = 'active' AND ulower(name) LIKE ? ESCAPE '\\'
        ORDER BY length(name), name LIMIT 30`, like) : [];
      const posts = all(`SELECT p.id, p.thread_id, p.subject, p.body, p.created_at, w.slug, u.name AS author_name, u.role AS author_role
        FROM posts p JOIN walls w ON w.id = p.wall_id JOIN users u ON u.id = p.author_id
        WHERE p.status = 'approved' ${wall ? 'AND p.wall_id = ?' : ''} AND (ulower(p.subject) LIKE ? ESCAPE '\\' OR ulower(p.body) LIKE ? ESCAPE '\\')
        ORDER BY (ulower(p.subject) LIKE ? ESCAPE '\\') DESC, p.id DESC LIMIT 50`, ...(wall ? [wall.id] : []), like, like, like);
      results = `${ctx.user ? box(t('Members'), users.length ? `<ul class="inlineList">${users.map(u => `<li>${userLink(u.name, u.role)}</li>`).join('')}</ul>`
        : `<p class="muted">${t('Nobody with that name.')}</p>`) : ''}
        ${box(tn(posts.length, '{n} post found|{n} posts found'), posts.length ? `<ul class="latest">${posts.map(p => `<li>${timeTag(p.created_at)}
          <a href="/${esc(p.slug)}/thread/${p.thread_id || p.id}#p${p.id}">/${esc(p.slug)}/ No.${p.id}</a> ${userLink(p.author_name, p.author_role)}
          ${p.subject ? `<b>${mark(p.subject, q)}</b> ` : ''}<span class="muted">${mark(p.body, q)}</span></li>`).join('')}</ul>`
          : `<p class="muted">${t('No posts match.')}</p>`)}`;
    } else if (q) {
      results = `<p class="center muted">${t('Type at least 2 letters.')}</p>`;
    }
    page(ctx, t('Site search'), `${banner(t('Site search'), wall ? `/${esc(wall.slug)}/` : '')}
      <div class="center">${searchForm(q, wall?.slug || '')}</div>${results}`);
  });
}
