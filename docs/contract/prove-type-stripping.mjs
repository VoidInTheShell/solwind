import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

assert.match(process.version, /^v24\.22\./);
console.log(`Node ${process.version}: native type stripping + .ts imports + node --test`);
const directory = mkdtempSync(join(tmpdir(), 'solwind-strip-'));
try {
  writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
  writeFileSync(join(directory, 'value.ts'), 'export interface Value { n: number }\nexport const value: Value = { n: 42 };\n');
  writeFileSync(join(directory, 'proof.test.ts'), [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { value } from './value.ts';",
    "import type { Value } from './value.ts';",
    "test('native type stripping', () => { const typed: Value = value; assert.equal(typed.n, 42); console.log('value=42'); });",
  ].join('\n'));
  const result = spawnSync(process.execPath, ['--test', join(directory, 'proof.test.ts')], { encoding: 'utf8' });
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'node --test must succeed');
  assert.match(result.stdout, /value=42/, 'proof test must actually execute');
  assert.match(result.stdout, /pass 1/, 'one assertion-bearing test must pass');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
