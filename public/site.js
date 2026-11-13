// Small helpers for every page. The site works without JavaScript; this only makes it nicer.
(() => {
  const pad = n => String(n).padStart(2, '0');
  const ru = document.documentElement.lang === 'ru';
  const tr = (en, rus) => (ru ? rus : en);
  const DAYS = ru ? ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  // Show times in the reader's own time zone (10/23/26 in English, 23.10.26 in Russian).
  for (const t of document.querySelectorAll('time[datetime]')) {
    const d = new Date(t.getAttribute('datetime'));
    if (isNaN(d)) continue;
    t.title = d.toLocaleString(ru ? 'ru-RU' : undefined);
    const date = ru
      ? `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)}`
      : `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${String(d.getFullYear()).slice(2)}`;
    t.textContent = `${date}(${DAYS[d.getDay()]})${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  // Theme switcher (remembered in a cookie so the server renders the right one).
  const THEMES = { n: 'nord', y: 'yotsuba', b: 'yotsuba-b', d: 'yotsuba-dark', m: 'modern' };
  const sel = document.getElementById('themeSel');
  if (sel) {
    sel.addEventListener('change', () => {
      const sameSite = location.protocol === 'https:' && window.top !== window.self ? 'None; Secure; Partitioned' : 'Lax';
      document.cookie = `theme=${sel.value}; Path=/; Max-Age=31536000; SameSite=${sameSite}`;
      document.body.className = THEMES[sel.value] || THEMES.n;
    });
  }

  // "what exactly?" next to a rule opens the list of what is prohibited in Russia.
  const rfList = document.getElementById('rf');
  if (rfList && location.hash === '#rf') rfList.open = true;
  document.addEventListener('click', e => { if (e.target.closest('a[href="#rf"]') && rfList) rfList.open = true; });

  // Only one menu open at a time; a click elsewhere closes it.
  document.addEventListener('click', e => {
    for (const d of document.querySelectorAll('details.navmenu[open]')) if (!d.contains(e.target)) d.open = false;
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') for (const d of document.querySelectorAll('details.navmenu[open]')) d.open = false;
  });

  // Confirmation for dangerous buttons.
  document.addEventListener('submit', e => {
    const msg = e.target.getAttribute && e.target.getAttribute('data-confirm');
    if (msg && !confirm(msg)) e.preventDefault();
  }, true);

  document.addEventListener('click', e => {
    // Click a thumbnail to expand it in place.
    const thumb = e.target.closest('.fileThumb');
    if (thumb && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const img = thumb.querySelector('img');
      if (img) {
        e.preventDefault();
        const open = img.classList.toggle('expanded');
        if (open && img.dataset.full && img.getAttribute('src') !== img.dataset.full) {
          img.dataset.small = img.getAttribute('src');
          img.src = img.dataset.full;
        } else if (!open && img.dataset.small) {
          img.src = img.dataset.small;
        }
        // A picture with music: opening it plays the music, closing it stops.
        const music = thumb.parentElement.querySelector('.picMusic');
        if (music) {
          if (open) {
            for (const other of document.querySelectorAll('.picMusic')) if (other !== music) other.pause();
            music.play().catch(() => {});
          } else {
            music.pause();
          }
        }
      }
      return;
    }
    // Click a post number to quote it in the reply box.
    const q = e.target.closest('.quotePost');
    const box = document.querySelector('#postForm textarea');
    if (q && box && location.pathname.includes('/thread/')) {
      e.preventDefault();
      insertQuote(box, q.dataset.id);
      return;
    }
    const back = e.target.closest('.goback');
    if (back && history.length > 1) {
      e.preventDefault();
      history.back();
      return;
    }
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      e.preventDefault();
      const done = () => {
        const old = copy.textContent;
        copy.textContent = tr('copied!', 'скопировано!');
        setTimeout(() => { copy.textContent = old; }, 1500);
      };
      copyText(copy.dataset.copy).then(done, () => prompt(tr('Copy this:', 'Скопируйте:'), copy.dataset.copy));
    }
  });

  // The clipboard API works only over https (or on localhost); plain http (e.g. through Tailscale) needs the old way.
  async function copyText(text) {
    if (window.isSecureContext && navigator.clipboard) return navigator.clipboard.writeText(text);
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.className = 'offscreen';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) throw new Error('copy failed');
  }

  function insertQuote(box, id) {
    const text = `>>${id}\n`;
    const at = box.selectionStart ?? box.value.length;
    box.value = box.value.slice(0, at) + text + box.value.slice(at);
    box.focus();
    box.selectionStart = box.selectionEnd = at + text.length;
    box.scrollIntoView({ block: 'center' });
  }

  // Arriving from "No.123" on a board page: quote that post.
  const m = /^#q(\d+)$/.exec(location.hash);
  const replyBox = document.querySelector('#postForm textarea');
  if (m && replyBox) {
    insertQuote(replyBox, m[1]);
    document.getElementById(`p${m[1]}`)?.classList.add('hilite');
  }

  // Hover over >>123 highlights the quoted post when it is on the page.
  document.addEventListener('mouseover', e => {
    const a = e.target.closest('.quotelink');
    if (!a) return;
    const target = document.getElementById(`p${a.textContent.replace(/\D/g, '')}`);
    if (!target) return;
    target.classList.add('hilite');
    a.addEventListener('mouseout', () => target.classList.remove('hilite'), { once: true });
  });

  // Before uploading a photo: apply its rotation, shrink huge images and drop camera metadata.
  const form = document.getElementById('postForm');
  const fileInput = form && form.querySelector('input[type=file]');

  // Preview of the chosen file under the form field, with a button to take it back.
  for (const input of form ? form.querySelectorAll('input[type=file]') : []) {
    const box = document.createElement('div');
    box.className = 'filePreview';
    box.hidden = true;
    input.after(box);
    let url = null;
    const mb = n => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} ${tr('MB', 'МБ')}`;
    const show = () => {
      if (url) URL.revokeObjectURL(url);
      url = null;
      box.replaceChildren();
      const file = input.files[0];
      box.hidden = !file;
      if (!file) return;
      url = URL.createObjectURL(file);
      const kind = file.type.split('/')[0];
      let media;
      if (kind === 'image') { media = document.createElement('img'); media.alt = ''; }
      else if (kind === 'video' || kind === 'audio') { media = document.createElement(kind); media.controls = true; media.preload = 'metadata'; }
      if (media) { media.src = url; box.append(media); }
      const info = document.createElement('div');
      info.className = 'fileInfo';
      info.textContent = `${file.name} (${mb(file.size)})`;
      const max = Number(input.dataset[`max${kind.charAt(0).toUpperCase()}${kind.slice(1)}`]) || 0;
      if (max && file.size > max && kind !== 'image') { // big photos are shrunk before sending
        const warn = document.createElement('b');
        warn.className = 'warn';
        warn.textContent = ` ${tr('Too big: the limit is', 'Слишком большой: лимит')} ${mb(max)}`;
        info.append(warn);
      }
      const drop = document.createElement('button');
      drop.type = 'button';
      drop.className = 'linkbtn';
      drop.textContent = `[${tr('remove', 'убрать')}]`;
      drop.addEventListener('click', () => { input.value = ''; show(); });
      info.append(' ', drop);
      box.append(info);
    };
    input.addEventListener('change', show);
  }
  if (form && fileInput && window.createImageBitmap && window.DataTransfer) {
    let ready = false;
    form.addEventListener('submit', async e => {
      const file = fileInput.files[0];
      if (ready || !file || !/^image\/(jpeg|png|webp)$/.test(file.type)) return;
      const big = file.size > 3.5 * 1024 * 1024;
      e.preventDefault();
      try {
        // An animated WEBP (VP8X with the animation flag) keeps moving: it goes as it is, with no still preview.
        const head = new Uint8Array(await file.slice(0, 21).arrayBuffer());
        const animated = file.type === 'image/webp' && String.fromCharCode(...head.subarray(12, 16)) === 'VP8X' && (head[20] & 2);
        if (animated) { form.querySelector('input[name=thumb]')?.remove(); throw new Error('keep the animation'); }
        const bmp = await createImageBitmap(file);
        // A small preview for the wall (the full picture loads only when someone opens it).
        const ts = Math.min(1, 250 / Math.max(bmp.width, bmp.height));
        const tc = document.createElement('canvas');
        tc.width = Math.max(1, Math.round(bmp.width * ts));
        tc.height = Math.max(1, Math.round(bmp.height * ts));
        const tctx = tc.getContext('2d');
        tctx.fillStyle = '#fff';
        tctx.fillRect(0, 0, tc.width, tc.height);
        tctx.drawImage(bmp, 0, 0, tc.width, tc.height);
        const small = await new Promise(res => tc.toBlob(res, 'image/jpeg', 0.8));
        if (small) {
          form.querySelector('input[name=thumb]')?.remove();
          const holder = document.createElement('input');
          holder.type = 'file';
          holder.name = 'thumb';
          holder.hidden = true;
          const dtt = new DataTransfer();
          dtt.items.add(new File([small], 'thumb.jpg', { type: 'image/jpeg' }));
          holder.files = dtt.files;
          form.append(holder);
        }
        if (file.type !== 'image/jpeg' && !big) throw new Error('keep the original picture');
        const scale = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(bmp.width * scale);
        canvas.height = Math.round(bmp.height * scale);
        const cctx = canvas.getContext('2d');
        cctx.fillStyle = '#fff'; // JPEG has no transparency: see-through parts turn white, not black
        cctx.fillRect(0, 0, canvas.width, canvas.height);
        cctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.9));
        if (blob) {
          const dt = new DataTransfer();
          dt.items.add(new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }));
          fileInput.files = dt.files;
        }
      } catch { /* upload the original */ }
      ready = true;
      form.requestSubmit();
    });
  }
})();
