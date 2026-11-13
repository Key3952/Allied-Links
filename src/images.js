import fs from 'node:fs';
import path from 'node:path';
import { uploadsDir } from './db.js';
import { UserError, randomId } from './util.js';
import { t } from './i18n.js';
import { getSite } from './settings.js';

// Pictures, videos and sounds that can be attached to posts. The type is read from the file itself.
export const MEDIA_TYPES = {
  jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', webm: 'video/webm',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', m4a: 'audio/mp4', wav: 'audio/wav',
};
export const IMAGE_TYPES = MEDIA_TYPES; // older name
export const MEDIA_NAME_RE = /^[A-Za-z0-9_-]{8,40}\.(jpg|png|gif|webp|mp4|webm|mp3|ogg|m4a|wav)$/;
export const IMAGE_NAME_RE = MEDIA_NAME_RE;
export const kindOf = name => (MEDIA_TYPES[String(name).split('.').pop()] || '').split('/')[0] || null;
export const ACCEPT = {
  image: 'image/jpeg,image/png,image/gif,image/webp',
  video: 'video/mp4,video/webm',
  audio: 'audio/mpeg,audio/ogg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav',
};

// Size limits per kind, from the site settings (in bytes).
export function mediaLimits() {
  const s = getSite();
  return { image: s.maxImageMB * 1048576, video: s.maxVideoMB * 1048576, audio: s.maxAudioMB * 1048576 };
}
// The largest form a post can send: a video, or a picture with music.
export function uploadLimit() {
  const l = mediaLimits();
  return Math.max(l.video, l.image + l.audio);
}

// The track kinds in an MP4 ("hdlr" boxes): vide, soun, pict (a still picture), meta…
function handlers(b) {
  const out = new Set();
  for (let i = b.indexOf('hdlr', 0, 'latin1'); i !== -1; i = b.indexOf('hdlr', i + 4, 'latin1')) {
    out.add(b.subarray(i + 12, i + 16).toString('latin1'));
  }
  return out;
}

// HEIF/AVIF photo brands (they keep EXIF inside, and they are not videos). "avc1" is a normal video brand, "avci" is not.
const PHOTO_BRAND = /^(hei[cxms]|hev[cxms]|mif\d|msf1|avi[fso]|avc[is]|MiH[ABE]|MiPr|miaf|1pic|jpgs|j2ki)$/;

function sniffMedia(b) {
  const ascii = (from, to) => b.subarray(from, to).toString('latin1');
  if (ascii(4, 8) === 'ftyp') {
    // The major brand, then the compatible ones listed in the same box.
    const end = Math.min(b.readUInt32BE(0), 256, b.length);
    const brands = [ascii(8, 12)];
    for (let i = 16; i + 4 <= end; i += 4) brands.push(ascii(i, i + 4));
    const h = handlers(b);
    if (brands.some(x => PHOTO_BRAND.test(x)) || h.has('pict')) return null;
    if (h.has('vide')) return 'mp4';
    return h.has('soun') ? 'm4a' : null; // an MP4 with only sound is music; one with neither is refused
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  if (ascii(0, 4) === 'OggS') return 'ogg';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'wav';
  if (ascii(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'mp3';
  return null;
}

function sniff(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

// Drops EXIF/XMP (APP1) and comment segments from a JPEG: they can contain GPS location.
function stripJpeg(buf) {
  const out = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return buf;
    const marker = buf[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xda || marker === 0xd9) {
      // The picture data ends at the first end marker (FF D9); anything after it (a second picture with its own EXIF) goes.
      const end = buf.indexOf(Buffer.from([0xff, 0xd9]), i + 2);
      out.push(buf.subarray(i, end === -1 ? buf.length : end + 2));
      return Buffer.concat(out);
    }
    const len = buf.readUInt16BE(i + 2);
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) out.push(buf.subarray(i, i + 2 + len)); // EXIF/XMP, IPTC, comments go
    i += 2 + len;
  }
  return buf;
}

// Drops EXIF, text and time chunks from a PNG (they can hold GPS, camera and software data).
const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
function stripPng(buf) {
  const out = [buf.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.subarray(i + 4, i + 8).toString('latin1');
    const end = i + 12 + len;
    if (end > buf.length) return buf;
    if (!PNG_DROP.has(type)) out.push(buf.subarray(i, end));
    i = end;
    if (type === 'IEND') return Buffer.concat(out);
  }
  return buf;
}

// Drops the EXIF and XMP chunks from a WEBP and clears their flags in the VP8X header.
function stripWebp(buf) {
  const out = [];
  let i = 12;
  while (i + 8 <= buf.length) {
    const type = buf.subarray(i, i + 4).toString('latin1');
    const len = buf.readUInt32LE(i + 4);
    const end = i + 8 + len + (len & 1);
    if (end > buf.length) return buf;
    if (type !== 'EXIF' && type !== 'XMP ') {
      const chunk = Buffer.from(buf.subarray(i, end));
      if (type === 'VP8X') chunk[8] &= ~0x0c; // bit 3 = EXIF, bit 2 = XMP
      out.push(chunk);
    }
    i = end;
  }
  const body = Buffer.concat(out);
  const head = Buffer.from(buf.subarray(0, 12));
  head.writeUInt32LE(body.length + 4, 4);
  return Buffer.concat([head, body]);
}

// MP4/M4A: phones keep the place of recording in "udta"/"meta" boxes. They are turned into "free"
// boxes of the same size (players skip those), so no offsets inside the file move.
const MP4_CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts']);
function stripMp4(buf) {
  const out = Buffer.from(buf);
  const walk = (from, to, depth) => {
    let i = from;
    while (i + 8 <= to) {
      let size = out.readUInt32BE(i);
      const type = out.subarray(i + 4, i + 8).toString('latin1');
      let head = 8;
      if (size === 1 && i + 16 <= to) { size = Number(out.readBigUInt64BE(i + 8)); head = 16; }
      else if (size === 0) size = to - i;
      if (size < head || i + size > to) return;
      if (type === 'udta' || type === 'meta' || type === 'uuid') {
        out.write('free', i + 4, 'latin1');
        out.fill(0, i + head, i + size);
      } else if (MP4_CONTAINERS.has(type) && depth < 6) {
        walk(i + head, i + size, depth + 1);
      }
      i += size;
    }
  };
  walk(0, out.length, 0);
  return out;
}

// GIF: drops comment blocks and application blocks other than the animation loop (XMP can hide there).
function stripGif(buf) {
  if (buf.length < 13) return buf;
  const out = [];
  let i = 13;
  const flags = buf[10];
  if (flags & 0x80) i += 3 * 2 ** ((flags & 7) + 1);
  out.push(buf.subarray(0, i));
  const subBlocks = from => { let j = from; while (j < buf.length && buf[j] !== 0) j += buf[j] + 1; return j + 1; };
  while (i < buf.length) {
    const b = buf[i];
    if (b === 0x3b) { out.push(buf.subarray(i, i + 1)); return Buffer.concat(out); }
    if (b === 0x21) {
      const label = buf[i + 1];
      const end = subBlocks(i + 2);
      if (end > buf.length) return buf;
      const app = label === 0xff ? buf.subarray(i + 3, i + 14).toString('latin1') : '';
      const keep = label !== 0xfe && (label !== 0xff || app === 'NETSCAPE2.0' || app === 'ANIMEXTS1.0');
      if (keep) out.push(buf.subarray(i, end));
      i = end;
    } else if (b === 0x2c) {
      let j = i + 10;
      if (buf[i + 9] & 0x80) j += 3 * 2 ** ((buf[i + 9] & 7) + 1);
      const end = subBlocks(j + 1);
      if (end > buf.length) return buf;
      out.push(buf.subarray(i, end));
      i = end;
    } else {
      return buf; // not what we expect: keep the file as it is
    }
  }
  return buf;
}

const STRIP = { jpg: stripJpeg, png: stripPng, webp: stripWebp, gif: stripGif, mp4: stripMp4, m4a: stripMp4 };

// Checks an uploaded file of one of the `kinds` and cleans it: { ext, kind, data, name } (not saved yet).
export function prepareMedia(upload, kinds = ['image', 'video', 'audio']) {
  const ext = sniff(upload.data) || sniffMedia(upload.data);
  const kind = ext && kindOf(`x.${ext}`);
  if (!kind || !kinds.includes(kind)) {
    throw new UserError(kinds.join() === 'audio' ? t('Music must be MP3, OGG, M4A or WAV.')
      : kinds.join() === 'image' ? t('Only JPG, PNG, GIF and WEBP images are allowed.')
        : t('Allowed files: pictures (JPG, PNG, GIF, WEBP), video (MP4, WEBM) and sound (MP3, OGG, M4A, WAV).'));
  }
  const max = mediaLimits()[kind];
  if (upload.data.length > max) {
    const n = Math.round(max / 1048576);
    throw new UserError(kind === 'image' ? t('Image is too big (max {n} MB).', { n })
      : kind === 'video' ? t('Video is too big (max {n} MB).', { n }) : t('Sound file is too big (max {n} MB).', { n }));
  }
  const data = STRIP[ext] ? STRIP[ext](upload.data) : upload.data;
  const name = String(upload.filename || '').replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f]/g, '').slice(-100) || `${kind}.${ext}`;
  return { ext, kind, data, name };
}

// Writes prepared media under a new random name; returns that name.
export function writeMedia(prep) {
  const file = `${randomId(12)}.${prep.ext}`;
  fs.writeFileSync(path.join(uploadsDir, file), prep.data);
  return file;
}

// Saves an uploaded file of one of the `kinds` and returns { file, name, size, kind }.
export function saveMedia(upload, kinds = ['image', 'video', 'audio']) {
  const prep = prepareMedia(upload, kinds);
  return { file: writeMedia(prep), name: prep.name, size: prep.data.length, kind: prep.kind };
}

export function saveImage(upload) {
  const m = saveMedia(upload, ['image']);
  return { image: m.file, image_name: m.name, image_size: m.size };
}

// Animated pictures (GIF, animated WEBP) keep moving on the wall: no still thumbnail for them.
export function isAnimated(name) {
  if (/\.gif$/.test(name)) return true;
  if (!/\.webp$/.test(name)) return false;
  try {
    const fd = fs.openSync(path.join(uploadsDir, name), 'r');
    const b = Buffer.alloc(21);
    fs.readSync(fd, b, 0, 21, 0);
    fs.closeSync(fd);
    return b.toString('latin1', 12, 16) === 'VP8X' && (b[20] & 2) !== 0;
  } catch {
    return false;
  }
}

export function removeImage(name) {
  if (name && MEDIA_NAME_RE.test(name)) fs.rm(path.join(uploadsDir, name), { force: true }, () => {});
}
// Rows of posts with `image`, `thumb` and `audio` columns.
export const removePostFiles = rows => rows.forEach(r => { removeImage(r.image); removeImage(r.thumb); removeImage(r.audio); });

// A thumbnail the browser made: must be a small JPEG, else it is ignored (the full picture is shown instead).
export function saveThumb(upload) {
  if (!upload || upload.data.length > 200 * 1024 || sniff(upload.data) !== 'jpg') return null;
  return writeMedia({ ext: 'jpg', data: stripJpeg(upload.data) });
}
