import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

let failed = false;
function scan(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) { scan(file); continue; }
    if (!/\.(?:ts|js)$/.test(entry.name)) continue;
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (result.status !== 0) { process.stderr.write(result.stderr); failed = true; }
    if (readFileSync(file, 'utf8').split('\n').some(line => /[\t ]+$/.test(line))) {
      console.error(`Trailing whitespace: ${file}`); failed = true;
    }
  }
}
for (const dir of ['src', 'test', 'scripts']) scan(dir);
const types = spawnSync('npm', ['run', 'typecheck'], { stdio: 'inherit' });
if (types.status !== 0) failed = true;
if (failed) process.exitCode = 1;
else console.log('Syntax and whitespace checks passed.');
