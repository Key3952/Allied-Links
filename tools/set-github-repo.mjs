#!/usr/bin/env node
// Sets your GitHub "owner/repo" across the Umbrel Community App Store files.
// Usage: node tools/set-github-repo.mjs username/allied-links

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = (process.argv[2] || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
  console.error('Usage: node tools/set-github-repo.mjs <github-user>/<repo-name>');
  process.exit(1);
}

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const lowerRepo = repo.toLowerCase();

const files = [
  'allied-allied-links/docker-compose.yml',
  'allied-allied-links/umbrel-app.yml',
  'deploy/umbrel/umbrel-app.yml',
];

for (const rel of files) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) continue;
  let text = fs.readFileSync(full, 'utf8');
  text = text
    .replace(/ghcr\.io\/[a-z0-9_.-]+\/[a-z0-9_.-]+:latest/gi, `ghcr.io/${lowerRepo}:latest`)
    .replace(/GITHUB_REPO:\s*"\$\{GITHUB_REPO:-[^}]+\}"/g, `GITHUB_REPO: "\${GITHUB_REPO:-${repo}}"`)
    .replace(/https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/g, `https://github.com/${repo}`)
    .replace(/https:\/\/raw\.githubusercontent\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\//g, `https://raw.githubusercontent.com/${repo}/`);
  fs.writeFileSync(full, text, 'utf8');
  console.log(`Updated ${rel} -> ${repo}`);
}
