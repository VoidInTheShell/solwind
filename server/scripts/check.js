import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

let failed = false;
for (const dir of ['src', 'test', 'scripts']) {
  for (const name of readdirSync(dir).filter(v => v.endsWith('.js'))) {
    const file = join(dir, name);
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (result.status !== 0) { process.stderr.write(result.stderr); failed = true; }
    if (readFileSync(file, 'utf8').split('\n').some(line => /[\t ]+$/.test(line))) {
      console.error(`Trailing whitespace: ${file}`); failed = true;
    }
  }
}
if (failed) process.exitCode = 1;
else console.log('Syntax and whitespace checks passed.');
