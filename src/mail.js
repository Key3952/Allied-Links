import nodemailer from 'nodemailer';
import { config, russianSmtp, unknownPreset, SMTP_PRESETS } from './config.js';

const { smtp } = config;
const transport = smtp.host
  ? nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
    })
  : null;

export const mailConfigured = !!transport;
// A mail service that may be abroad means members' emails may leave Russia: say so loudly at start.
export const mailAbroad = !!smtp.host && !russianSmtp(smtp.host);
if (mailAbroad) {
  console.warn(`WARNING: SMTP host ${smtp.host} is not a known Russian mail service, so login emails (members' personal data) may leave Russia. Use SMTP_PRESET=yandex or mailru.`);
}
if (unknownPreset && !smtp.host) {
  console.warn(`WARNING: SMTP_PRESET=${unknownPreset} is unknown (use ${Object.keys(SMTP_PRESETS).join(', ')}), so no email is sent.`);
}

export async function sendMail(to, subject, text) {
  if (!transport) {
    // No SMTP configured: print the email so the admin can read codes from the logs.
    console.log(`\n===== EMAIL (SMTP not configured) =====\nTo: ${to}\nSubject: ${subject}\n\n${text}\n=======================================\n`);
    return;
  }
  await transport.sendMail({ from: smtp.from, to, subject, text });
}
