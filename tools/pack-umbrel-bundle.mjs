#!/usr/bin/env node
// Packs the application source, static files, and pure-JS runtime dependencies into
// allied-allied-links/app-bundle.tar.gz so Umbrel can run official public node:24-alpine
// without requiring GHCR authentication or slow multi-arch image builds.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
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
  { cwd: root, stdio: 'inherit' }
);

const stat = fs.statSync(out);
console.log(`Packed ${out} (${Math.round(stat.size / 1024)} KB)`);
