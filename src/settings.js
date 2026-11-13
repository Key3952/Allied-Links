import { get, run } from './db.js';
import { lang } from './i18n.js';
import { DEFAULT_WORDS } from './wordlist.js';

const cache = new Map();

export function getSetting(key, fallback) {
  if (cache.has(key)) return cache.get(key);
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  const value = row ? JSON.parse(row.value) : fallback;
  cache.set(key, value);
  return value;
}

export function setSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  cache.set(key, value);
}

// ---------------------------------------------------------------------------
// What is not allowed on the site. Root edits these on /admin/rules (one rule per line).
// ---------------------------------------------------------------------------
// A rule that ends with [RF] gets a link to the list of information prohibited in Russia (149-FZ art. 15.1 and others).
export const RF_TOKEN = '[RF]';
export const ruleText = r => String(r).replace(RF_TOKEN, '').trim();
export const hasRfLink = r => String(r).includes(RF_TOKEN);
export const RF_RULE = {
  en: 'Do not publish information that is prohibited in Russia. [RF]',
  ru: 'Запрещено публиковать информацию, запрещённую в РФ. [RF]',
};
export const RF_LIST = {
  en: [
    'Promotion of drugs and other prohibited substances, how to make, buy or use them.',
    'Promotion of suicide and ways to commit it.',
    'Extremist and terrorist materials, symbols of extremist and banned organisations.',
    'Knowingly false information ("fakes") about the Russian Armed Forces and discrediting them.',
    'Advertising of VPN services and other ways to get around blocking.',
    'Advertising of illegal gambling and unlicensed betting.',
    '"LGBT propaganda" (as defined by the 2022 law).',
    'Child sexual abuse material, and anything else the law prohibits.',
  ],
  ru: [
    'Пропаганда наркотиков и других запрещённых веществ, способов их изготовления, приобретения и употребления.',
    'Пропаганда суицида и способов самоубийства.',
    'Экстремистские и террористические материалы, символика экстремистских и запрещённых организаций.',
    'Заведомо ложная информация («фейки») о Вооружённых силах РФ и их дискредитация.',
    'Реклама VPN-сервисов и других способов обхода блокировок.',
    'Реклама незаконных азартных игр и букмекеров без лицензии.',
    'ЛГБТ-«пропаганда» (по закону 2022 г.).',
    'Материалы сексуального насилия над детьми и всё остальное, что запрещено законом.',
  ],
};

const DEFAULT_RULES = {
  en: [
    RF_RULE.en,
    'Nothing illegal. Any sexual content involving minors means an immediate ban of the whole branch.',
    'No doxxing: never post anyone\'s personal data (address, phone, documents, private photos) without their consent.',
    'No threats, calls for violence, or harassment of members or anyone else.',
    'No hate speech: no attacks on people for their nationality, ethnicity, religion, gender, orientation or disability.',
    'No spam, advertising or flooding, and no posting the same thing over and over.',
    'No pornography or gore.',
    'No selling or advertising drugs, weapons or other illegal goods and services.',
    'No malware, phishing or scam links.',
    'Do not pretend to be another member, an admin or root.',
    'Do not sell or trade invite codes, and do not make second accounts to get around a ban.',
  ],
  ru: [
    RF_RULE.ru,
    'Ничего незаконного. Любой сексуальный контент с участием несовершеннолетних — немедленный бан всей ветки.',
    'Никакого деанона: не публикуйте чужие личные данные (адрес, телефон, документы, личные фото) без согласия человека.',
    'Никаких угроз, призывов к насилию и травли участников или кого-либо ещё.',
    'Никакой ненависти: нельзя нападать на людей из-за национальности, религии, пола, ориентации или инвалидности.',
    'Никакого спама, рекламы, флуда и повторения одного и того же.',
    'Никакой порнографии и жестокого контента.',
    'Нельзя продавать и рекламировать наркотики, оружие и другие незаконные товары и услуги.',
    'Никаких вирусов, фишинга и мошеннических ссылок.',
    'Нельзя выдавать себя за другого участника, админа или root.',
    'Нельзя продавать и обменивать инвайты и заводить второй аккаунт, чтобы обойти бан.',
  ],
};

// Ready-made reasons for rejecting a post, picked in the approval queue (same order in both languages).
const DEFAULT_REJECTS = {
  en: [
    'Breaks the site rules.',
    'Off-topic for this wall.',
    'There is already a thread about this.',
    'Too short or empty: add some content.',
    'The picture is not allowed here.',
    'Spam or advertising.',
    'Contains personal data of other people.',
  ],
  ru: [
    'Нарушает правила сайта.',
    'Не по теме этой стены.',
    'Тред об этом уже есть.',
    'Слишком коротко или пусто: добавьте содержание.',
    'Такая картинка здесь не разрешена.',
    'Спам или реклама.',
    'Содержит чужие личные данные.',
  ],
};
export const getRejectReasons = code => getSetting(`reject_${code}`, DEFAULT_REJECTS[code] || []);
export const setRejectReasons = (code, list) => setSetting(`reject_${code}`, list);

export const getRules = code => getSetting(`rules_${code}`, DEFAULT_RULES[code] || []);
export const setRules = (code, list) => setSetting(`rules_${code}`, list);
// The rules in the reader's language (English if that list is empty).
export function rulesForReader() {
  const own = getRules(lang());
  return own.length ? own : getRules('en');
}

// ---------------------------------------------------------------------------
// Chat auto-moderation. Admins change these on /admin/automod.
// ---------------------------------------------------------------------------
export const AUTOMOD_DEFAULTS = {
  enabled: true,
  words: DEFAULT_WORDS,   // see src/wordlist.js: "word", "word*" (starts with), "*part*" (inside a word)
  linkDays: 3,            // members younger than this many days cannot post links in chat (0 = allowed)
  repeatLimit: 3,         // the same message this many times within 2 minutes is blocked
  floodLimit: 8,          // more messages than this within 10 seconds is blocked
  violationsToMute: 3,    // this many blocked messages within 10 minutes...
  muteMinutes: 15,        // ...mute the sender in chat for this long
  mutesToStrike: 2,       // every this many automatic mutes within 24 hours give a spam strike (0 = never)
  flagPosts: true,        // mark wall posts with banned words in the approval queue
};

export const getAutomod = () => ({ ...AUTOMOD_DEFAULTS, ...getSetting('automod', {}) });
export const setAutomod = value => setSetting('automod', value);

// ---------------------------------------------------------------------------
// Site settings. Root (or a senior admin with the "rules" power) changes these on /admin/settings.
// ---------------------------------------------------------------------------
export const SITE_DEFAULTS = {
  inviteDays: 7,     // an unused invite code stops working after this many days (0 = never)
  probationDays: 7,  // new members cannot make invite codes for this many days after joining (0 = off)
  maxImageMB: Math.max(1, Math.round(Number(process.env.MAX_UPLOAD_MB || 4))), // biggest picture, MB
  maxVideoMB: 20,    // biggest video, MB
  maxAudioMB: 10,    // biggest sound file (also music attached to a picture), MB
  voiceRoomSize: 12, // people per voice room (voice is peer-to-peer: everyone sends to everyone)
  ownerEmail: '',    // contact for complaints about content and copyright, shown in the privacy policy and the footer
  oriMode: false,    // keep records of messages (who, when, IP) as an "information distribution organiser" must
  retentionDays: 365, // how long records and deleted content are kept before rotation (at least 365, see retention.js)
  voiceEnabled: true, // voice is peer-to-peer and never stored, so a site in the ORI register may need to turn it off
  phoneMode: 'off',  // off | optional | required: ask members for a phone number (406-FZ, if the law requires it)
};

export const getSite = () => ({ ...SITE_DEFAULTS, ...getSetting('site', {}) });
export const setSite = value => setSetting('site', { ...getSite(), ...value });
