// Prints the server console lines that were not yet copied to the Google Doc «Консоль сайтика».
// Only needed while the doc script (tools/console-apps-script.gs) is not set up: with it, the
// server's CONSOLE_MIRROR file reaches the doc by itself.
//   node tools/console-new-lines.mjs           -> prints new lines, codes hidden (and the offset to commit)
//   node tools/console-new-lines.mjs commit N  -> remembers that everything up to byte N was copied
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compact } from '../src/consolemirror.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const LOG = path.join(dir, '..', 'data', 'console.log');
const STATE = path.join(dir, '.console-sync-state.json');

const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : { offset: 0 };
if (process.argv[2] === 'commit') {
  fs.writeFileSync(STATE, JSON.stringify({ offset: Number(process.argv[3]) || 0 }));
  console.log('saved');
} else {
  const buf = fs.existsSync(LOG) ? fs.readFileSync(LOG) : Buffer.alloc(0);
  const from = state.offset > buf.length ? 0 : state.offset; // the log was trimmed: start over
  const text = buf.subarray(from).toString('utf8');
  const whole = text.slice(0, text.lastIndexOf('\n') + 1);
  const end = from + Buffer.byteLength(whole);
  // One line per event (error stacks and email bodies shortened, codes and emails hidden); --raw prints everything.
  const out = process.argv.includes('--raw') ? whole : compact(whole);
  process.stdout.write(out);
  console.log(`--- commit offset: ${end}`);
}
