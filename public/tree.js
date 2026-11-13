// The invite tree as a picture: root at the top, branches growing down.
// Mouse wheel zooms in and out around the cursor, dragging moves the picture.
(() => {
  const host = document.getElementById('treeGraph');
  const dataEl = document.getElementById('treeData');
  if (!host || !dataEl) return;
  const { nodes, me, labels } = JSON.parse(dataEl.textContent);
  const NS = 'http://www.w3.org/2000/svg';
  const W = 150, H = 44, GAP_X = 18, GAP_Y = 70;

  // Layout: leaves take consecutive columns, a parent sits above the middle of its children.
  const byId = new Map(nodes.map(n => [n.id, { ...n, kids: [] }]));
  const roots = [];
  for (const n of byId.values()) (n.parent && byId.has(n.parent) ? byId.get(n.parent).kids : roots).push(n);
  let col = 0, maxDepth = 0;
  const place = (n, depth) => {
    n.depth = depth;
    maxDepth = Math.max(maxDepth, depth);
    if (!n.kids.length) { n.col = col++; return; }
    n.kids.forEach(k => place(k, depth + 1));
    n.col = (n.kids[0].col + n.kids[n.kids.length - 1].col) / 2;
  };
  roots.forEach(r => { place(r, 0); col += 0.5; });
  const x = n => n.col * (W + GAP_X);
  const y = n => n.depth * (H + GAP_Y);

  const el = (name, attrs = {}, parent) => {
    const e = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.append(e);
    return e;
  };
  const svg = el('svg', { class: 'treeSvg', role: 'img', 'aria-label': labels.title });
  const view = el('g', {}, svg);
  const edges = el('g', { class: 'edges' }, view);
  const boxes = el('g', {}, view);

  const curve = (a, b) => {
    const x1 = x(a) + W / 2, y1 = y(a) + H, x2 = x(b) + W / 2, y2 = y(b);
    const mid = (y1 + y2) / 2;
    return `M${x1},${y1} C${x1},${mid} ${x2},${mid} ${x2},${y2}`;
  };
  for (const n of byId.values()) {
    if (n.parent && byId.has(n.parent)) el('path', { d: curve(byId.get(n.parent), n), class: 'edge' }, edges);
    for (const s of n.extra) if (byId.has(s)) el('path', { d: curve(byId.get(s), n), class: 'edge extra' }, edges);
  }
  for (const n of byId.values()) {
    const cls = ['node', `role-${n.role}`, n.status !== 'active' ? 'banned' : '', n.id === me ? 'me' : '', n.timebanned ? 'timebanned' : ''].join(' ');
    const a = el('a', { href: `/u/${encodeURIComponent(n.name)}`, class: cls }, boxes);
    el('title', {}, a).textContent = `${n.name}${n.status !== 'active' ? ` (${labels.banned})` : ''}`;
    el('rect', { x: x(n), y: y(n), width: W, height: H, rx: 8 }, a);
    const name = el('text', { x: x(n) + W / 2, y: y(n) + 18, class: 'nname' }, a);
    name.textContent = n.name.length > 18 ? `${n.name.slice(0, 17)}…` : n.name;
    const sub = el('text', { x: x(n) + W / 2, y: y(n) + 35, class: 'nsub' }, a);
    sub.textContent = n.role === 'root' ? 'root' : `${labels.roles[n.role] || ''}${labels.roles[n.role] ? ' · ' : ''}${labels.strikes} ${n.strikes}/${n.max}`;
  }
  host.append(svg);

  // Zoom and pan.
  let scale = 1, tx = 0, ty = 0;
  const apply = () => view.setAttribute('transform', `translate(${tx},${ty}) scale(${scale})`);
  const fit = () => {
    const w = host.clientWidth, h = host.clientHeight;
    const treeW = Math.max(1, col) * (W + GAP_X), treeH = (maxDepth + 1) * (H + GAP_Y);
    scale = Math.min(1.2, Math.max(0.15, Math.min(w / treeW, h / treeH) * 0.92));
    tx = (w - treeW * scale) / 2;
    ty = 20;
    apply();
  };
  const zoomAt = (cx, cy, factor) => {
    const next = Math.min(4, Math.max(0.1, scale * factor));
    tx = cx - (cx - tx) * (next / scale);
    ty = cy - (cy - ty) * (next / scale);
    scale = next;
    apply();
  };
  host.addEventListener('wheel', e => {
    e.preventDefault();
    const r = host.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });

  let drag = null, moved = false;
  host.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, tx, ty };
    moved = false;
  });
  window.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) {
      moved = true;
      host.classList.add('dragging');
    }
    tx = drag.tx + dx;
    ty = drag.ty + dy;
    apply();
  });
  window.addEventListener('pointerup', () => { drag = null; host.classList.remove('dragging'); });
  host.addEventListener('dragstart', e => e.preventDefault()); // links would start a browser drag
  // A drag that ends on a name must not open the profile.
  host.addEventListener('click', e => { if (moved) { e.preventDefault(); moved = false; } }, true);

  // Two fingers on a phone: pinch to zoom.
  let pinch = null;
  host.addEventListener('touchmove', e => {
    if (e.touches.length !== 2) return;
    e.preventDefault();
    const [a, b] = e.touches;
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const r = host.getBoundingClientRect();
    const cx = (a.clientX + b.clientX) / 2 - r.left, cy = (a.clientY + b.clientY) / 2 - r.top;
    if (pinch) zoomAt(cx, cy, dist / pinch);
    pinch = dist;
  }, { passive: false });
  host.addEventListener('touchend', () => { pinch = null; });

  for (const btn of document.querySelectorAll('[data-tree]')) {
    btn.addEventListener('click', () => {
      const w = host.clientWidth / 2, h = host.clientHeight / 2;
      if (btn.dataset.tree === 'in') zoomAt(w, h, 1.25);
      else if (btn.dataset.tree === 'out') zoomAt(w, h, 0.8);
      else fit();
    });
  }
  fit();
})();
