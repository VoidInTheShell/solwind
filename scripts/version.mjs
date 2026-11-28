#!/usr/bin/env node
// Computes the build version from git history and the VERSION file.
//
//   node scripts/version.mjs            -> dev version, e.g. 0.1.0-dev.12
//   node scripts/version.mjs --base     -> next stable base, e.g. 0.1.0
//   node scripts/version.mjs --latest   -> latest stable version, or empty
//
// Rules (see docs/release.md):
//   base = VERSION file, unless the latest stable tag is >= it; then latest + 1 patch.
//   dev  = <base>-dev.<N>, N = commits on HEAD since the latest stable tag
//          (all commits when there is no stable tag yet).
// Needs full history (actions/checkout with fetch-depth: 0).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const parse = (v) => {
  const m = SEMVER.exec(v);
  if (!m) throw new Error(`not a stable semver: ${v}`);
  return m.slice(1).map(Number);
};
const cmp = (a, b) => {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

export function latestStable() {
  const tags = git('tag', '--list', 'v*', '--merged', 'HEAD')
    .split('\n')
    .map((t) => t.trim().replace(/^v/, ''))
    .filter((t) => SEMVER.test(t));
  tags.sort(cmp);
  return tags.at(-1) ?? '';
}

export function baseVersion() {
  const file = readFileSync(join(root, 'VERSION'), 'utf8').trim();
  parse(file);
  const latest = latestStable();
  if (latest && cmp(latest, file) >= 0) {
    const [ma, mi, pa] = parse(latest);
    return `${ma}.${mi}.${pa + 1}`;
  }
  return file;
}

export function devVersion() {
  const latest = latestStable();
  const n = git('rev-list', '--count', latest ? `v${latest}..HEAD` : 'HEAD');
  return `${baseVersion()}-dev.${n}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];
  if (arg === '--base') console.log(baseVersion());
  else if (arg === '--latest') console.log(latestStable());
  else if (arg === '--compare') console.log(Math.sign(cmp(process.argv[3], process.argv[4])));
  else console.log(devVersion());
}
