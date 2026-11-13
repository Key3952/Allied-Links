// The privacy policy's version and members' consent to it (152-FZ: consent must be provable).
import { run } from './db.js';
import { now } from './util.js';

// Change this date whenever the policy text on /privacy changes: members are then asked to agree again.
export const PRIVACY_VERSION = '2026-10-25.2';

export function recordConsent(uid, at = now()) {
  run('UPDATE users SET consent_at = ?, consent_version = ? WHERE id = ?', at, PRIVACY_VERSION, uid);
}

export const needsConsent = u => !!u && u.consent_version !== PRIVACY_VERSION;
