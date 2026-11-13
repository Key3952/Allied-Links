// Copies everything the server prints into DATA_DIR/console.log, so the console can be read
// later or mirrored elsewhere (for example into a Google Doc). Kept to the last ~1 MB.
// With CONSOLE_MIRROR set, a short, redacted copy also goes to that file (see consolemirror.js).
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { config } from './config.js';
import { startMirror } from './consolemirror.js';

export const consoleLogFile = path.join(config.dataDir, 'console.log');
fs.mkdirSync(config.dataDir, { recursive: true });
try {
  if (fs.statSync(consoleLogFile).size > 2e6) {
    const buf = fs.readFileSync(consoleLogFile);
    fs.writeFileSync(consoleLogFile, buf.subarray(buf.length - 1e6));
  }
} catch { /* no log yet */ }

const stream = fs.createWriteStream(consoleLogFile, { flags: 'a' });
const stamp = () => new Date().toLocaleString('sv-SE').slice(0, 19);
const originals = {};
const mirror = config.consoleMirror ? startMirror(config.consoleMirror, msg => originals.warn(msg)) : null;
for (const level of ['log', 'warn', 'error']) {
  const original = originals[level] = console[level].bind(console);
  console[level] = (...args) => {
    original(...args);
    const chunk = `[${stamp()}] ${level === 'log' ? '' : `${level.toUpperCase()}: `}${util.format(...args)}\n`;
    stream.write(chunk);
    mirror?.(chunk);
  };
}
