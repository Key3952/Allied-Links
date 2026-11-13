/**
 * Copies new lines of the site console into this Google Doc by itself, once a minute.
 * The site writes a short, redacted console (CONSOLE_MIRROR in local.env) to a text file in
 * Google Drive for desktop: G:\Мой диск\allied-links-console.txt. This script reads that file
 * and appends the lines it has not copied yet.
 *
 * Setup, once: in the doc «Консоль сайтика» open Extensions → Apps Script, replace the code with
 * this file, pick "setup" next to Run, press Run and allow access. After that it runs on its own.
 * Optional: Project settings → show "appsscript.json", and paste console-apps-script.json there
 * first, so the script asks only for this doc and for reading Drive files.
 *
 * @OnlyCurrentDoc
 */
const FILE_NAME = 'allied-links-console.txt';
const HEADER = '# Allied Links console';
const MAX_LINES = 500; // per run; the rest waits for the next minute

// Running setup again only renews the timer: copying goes on where it stopped (no lines twice).
function setup() {
  for (const t of ScriptApp.getProjectTriggers()) ScriptApp.deleteTrigger(t);
  ScriptApp.newTrigger('copyConsole').timeBased().everyMinutes(1).create();
  copyConsole();
}

// Google Docs holds about a million characters: past LIMIT the oldest lines go (the first paragraph, the title, stays).
const LIMIT = 800000;
function trim(body) {
  let extra = body.getText().length - LIMIT;
  if (extra <= 0) return;
  extra += 50000; // room for a while, so this runs rarely
  while (extra > 0 && body.getNumChildren() > 2) {
    const p = body.getChild(1);
    extra -= p.getType() === DocumentApp.ElementType.PARAGRAPH ? p.asParagraph().getText().length + 1 : 1;
    body.removeChild(p);
  }
}

function copyConsole() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const files = DriveApp.getRootFolder().getFilesByName(FILE_NAME);
    if (!files.hasNext()) return;
    const file = files.next();
    const props = PropertiesService.getScriptProperties();
    const updated = String(file.getLastUpdated().getTime());
    if (props.getProperty('updated') === updated && !props.getProperty('more')) return;

    const text = file.getBlob().getDataAsString('UTF-8');
    const head = text.slice(0, text.indexOf('\n') + 1); // the file's first line: a new file has a new one
    let done = Number(props.getProperty('done') || 0);
    if (props.getProperty('head') !== head || done > text.length) {
      // First run, or the site started a new file: that file begins with the end of the old one, so go on after
      // the last line already copied if it is there.
      const last = props.getProperty('last');
      const at = last ? text.lastIndexOf(`\n${last}\n`) : -1;
      done = at >= 0 ? at + last.length + 2 : 0;
    }

    const fresh = text.slice(done, text.lastIndexOf('\n') + 1);
    const lines = fresh ? fresh.split('\n').slice(0, -1) : [];
    const now = lines.slice(0, MAX_LINES);
    const body = DocumentApp.getActiveDocument().getBody();
    for (const line of now) if (!line.startsWith(HEADER)) body.appendParagraph(line);
    if (now.length) {
      props.setProperty('last', now[now.length - 1]);
      trim(body);
    }

    props.setProperties({ head, done: String(done + now.reduce((n, l) => n + l.length + 1, 0)), updated });
    if (lines.length > MAX_LINES) props.setProperty('more', '1');
    else props.deleteProperty('more');
  } finally {
    lock.releaseLock();
  }
}
