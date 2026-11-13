// A short copy of the console for reading elsewhere, for example in the Google Doc «Консоль сайтика»
// (tools/console-apps-script.gs copies the file into the doc by itself). One line per event: error
// stacks and email bodies are left out; login codes, login links and email addresses are hidden.
// On when CONSOLE_MIRROR names a file, for example one in the Google Drive folder (G:\Мой диск\...).
import fs from 'node:fs';

const MAX_BYTES = 1e6;

export function compact(text) {
  const lines = [];
  let mail = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (mail) {
      if (/^To: /.test(line)) mail.to = line.slice(4);
      else if (/^Subject: /.test(line)) mail.subject = line.slice(9);
      else if (/^=+$/.test(line)) { lines.push(`${mail.stamp} EMAIL to ${mail.to}: ${mail.subject}`); mail = null; }
      continue;
    }
    if (/^\[[\d\- :]+\]\s*$/.test(line)) { mail = { stamp: line.trim(), to: '?', subject: '' }; continue; } // "[time]" line before an email block
    if (/^=+ EMAIL/.test(line)) continue;
    if (/^\s+at /.test(line) || !line.trim()) continue;
    lines.push(line);
  }
  return lines.length ? `${lines.map(redact).join('\n')}\n` : '';
}

// Anyone who can read the copy must not be able to log in with it or learn members' addresses.
// Every line is checked, in case a copy starts in the middle of an email.
export function redact(l) {
  let out = l.replace(/([?&]k=)[\w-]+/g, '$1******')
    .replace(/(?<![\p{L}\p{N}._%+-])([\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]*@([\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*)/gu, '$1***@$2');
  if (/code|код|EMAIL to|\[root login\]/i.test(out)) out = out.replace(/\b\d{6}\b/g, '******');
  return out;
}

// Appends each console chunk (already stamped) to the mirror file. The file is opened and closed
// for every write: Google Drive for desktop uploads a file only after it is closed.
export function startMirror(file, reportError) {
  let queue = Promise.resolve();
  let broken = false;
  const header = () => `# Allied Links console, started ${new Date().toLocaleString('sv-SE').slice(0, 19)}\n`;
  return chunk => {
    const text = compact(chunk);
    if (!text || broken) return queue;
    queue = queue.then(async () => {
      let size = -1;
      try { size = (await fs.promises.stat(file)).size; } catch { /* no file yet */ }
      // A new file starts with its own header line, so the doc script sees it is a different file, then the last
      // lines of the old one: the script finds the last line it copied there and goes on, so nothing is lost.
      if (size < 0) await fs.promises.writeFile(file, header() + text);
      else if (size > MAX_BYTES) {
        const tail = (await fs.promises.readFile(file, 'utf8')).split('\n').slice(-51, -1).filter(l => !l.startsWith('# '));
        await fs.promises.writeFile(file, `${header()}${tail.length ? `${tail.join('\n')}\n` : ''}${text}`);
      }
      else await fs.promises.appendFile(file, text);
    }).catch(e => {
      broken = true;
      reportError(`Console mirror stopped: cannot write ${file}: ${e.message}`);
    });
    return queue;
  };
}
