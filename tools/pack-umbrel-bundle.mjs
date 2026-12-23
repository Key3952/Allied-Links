#!/usr/bin/env node
// Syncs version from package.json into Umbrel manifests and packs the application source,
// static files, and pure-JS runtime dependencies into allied-allied-links/app-bundle.tar.gz
// so Umbrel can run official public node:24-slim without requiring GHCR auth or multi-arch builds.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;

for (const rel of ['allied-allied-links/umbrel-app.yml', 'deploy/umbrel/umbrel-app.yml']) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) continue;
  const text = fs.readFileSync(full, 'utf8');
  const next = text.replace(/^version:\s*.*$/m, `version: "${version}"`);
  if (next !== text) {
    fs.writeFileSync(full, next, 'utf8');
    console.log(`Synced version ${version} -> ${rel}`);
  }
}

const out = path.join(root, 'allied-allied-links', 'app-bundle.tar.gz');
fs.mkdirSync(path.dirname(out), { recursive: true });

execFileSync(
  'tar',
  [
    '--exclude=public/assets',
    '-czf',
    out,
    'package.json',
    'package-lock.json',
    'config.txt',
    'docker-entrypoint.sh',
    'src',
    'public',
    'node_modules',
  ],
  { cwd: root, stdio: 'inherit' },
);

const stat = fs.statSync(out);
console.log(`Packed ${out} (${Math.round(stat.size / 1024)} KB)`);
