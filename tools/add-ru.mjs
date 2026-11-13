// Appends Russian translations to src/lang/ru.js from a JSON file { "English phrase": "Русский текст" }.
//   node tools/add-ru.mjs <entries.json> "<section title>"
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , jsonPath, section] = process.argv;
const add = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lang', 'ru.js');
let s = fs.readFileSync(file, 'utf8');
const q = v => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const key = k => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? k : q(k));
const body = Object.entries(add).map(([k, v]) => `  ${key(k)}: ${q(v)},`).join('\n');
const end = s.lastIndexOf('};');
s = `${s.slice(0, end).replace(/\s*$/, '')}\n\n  // ---- ${section}\n${body}\n};\n`;
fs.writeFileSync(file, s);
console.log(`added ${Object.keys(add).length}`);
