import { AsyncLocalStorage } from 'node:async_hooks';
import { RU } from './lang/ru.js';

export const LANGS = ['en', 'ru'];
const DICTS = { ru: RU };
const store = new AsyncLocalStorage();

// Everything that runs inside withLang() (a page request, a chat message) speaks that language.
export const withLang = (code, fn) => store.run(LANGS.includes(code) ? code : 'en', fn);
export const lang = () => store.getStore() || 'en';

const fill = (s, params) => (params ? s.replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined ? String(params[k]) : m)) : s);

// Translates an English phrase. {name} placeholders are filled from params as they are:
// escape values first when the result goes into HTML.
export function t(s, params) {
  return fill(DICTS[lang()]?.[s] ?? s, params);
}

// Marks a phrase that is translated later (for someone else), so the translation check finds it.
export const N = s => s;

// Plurals: the phrase holds the forms separated by "|" (English: one|many, Russian: one|few|many).
export function tn(n, s, params = {}) {
  const forms = (DICTS[lang()]?.[s] ?? s).split('|');
  let i;
  if (lang() === 'ru') {
    const a = n % 10, b = n % 100;
    i = a === 1 && b !== 11 ? 0 : a >= 2 && a <= 4 && (b < 12 || b > 14) ? 1 : 2;
  } else {
    i = n === 1 ? 0 : 1;
  }
  return fill(forms[Math.min(i, forms.length - 1)], { n, ...params });
}

// Text the system stores (ban reasons, log entries) is saved as a phrase + values, so every
// reader sees it in their own language. Text typed by people is stored as it is.
const MARK = '\u0001';
export const sys = (key, params = {}) => MARK + JSON.stringify([key, params]);
export const isSys = text => typeof text === 'string' && text.startsWith(MARK);

export function shown(text) {
  if (!isSys(text)) return text ?? '';
  try {
    const [key, params] = JSON.parse(text.slice(1));
    const values = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, shown(v)]));
    if (key === '@list') return Object.values(values).join(', ');
    // A text root wrote in both languages (a ready-made reason), plus optional free text.
    if (key === '@text') return `${values[lang()] || values.en || values.ru || ''}${values.extra ? ` — ${values.extra}` : ''}`;
    if (key === '@rule') {
      // A site rule picked as a reason: stored in both languages at the moment it was used.
      const ruleText = String(values[lang()] || values.en || values.ru || '').replace('[RF]', '').trim();
      return `${t('Rule {n}', { n: values.n })}: ${ruleText}${values.extra ? ` — ${values.extra}` : ''}`;
    }
    return t(key, values);
  } catch {
    return '';
  }
}

export function pickLang(cookies, acceptLanguage) {
  if (LANGS.includes(cookies.lang)) return cookies.lang;
  return /^\s*ru\b/i.test(String(acceptLanguage || '')) ? 'ru' : 'en';
}
