// An optional phone number (406-FZ / messengers in the ORI register may have to identify members by phone).
// Off by default; root switches it to "optional" or "required" in the site settings. No SMS check yet:
// that needs a Russian SMS provider.
import { get } from './db.js';
import { UserError } from './util.js';
import { t } from './i18n.js';
import { getSite } from './settings.js';

export const phoneMode = () => (['optional', 'required'].includes(getSite().phoneMode) ? getSite().phoneMode : 'off');

// "+7 (912) 345-67-89", "8 912 345 67 89" -> "+79123456789"; other countries in the +<code> form.
export function normalizePhone(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  let d = s.replace(/[^\d+]/g, '');
  if (/^8\d{10}$/.test(d)) d = `+7${d.slice(1)}`;
  else if (/^7\d{10}$/.test(d)) d = `+${d}`;
  if (!/^\+\d{10,15}$/.test(d)) throw new UserError(t('That does not look like a phone number. Example: +7 912 345-67-89.'));
  return d;
}

// Checks the number for this site's setting; returns it normalised ('' when empty and allowed).
export function checkPhone(raw, userId = 0) {
  const mode = phoneMode();
  if (mode === 'off') return '';
  const phone = normalizePhone(raw);
  if (!phone && mode === 'required') throw new UserError(t('A phone number is required on this site.'));
  if (phone && get('SELECT 1 FROM users WHERE phone = ? AND id <> ?', phone, userId)) throw new UserError(t('This phone number already belongs to another account.'));
  return phone;
}
