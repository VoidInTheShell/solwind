import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

/** Poll observable state, allowing a loaded parallel runner time to schedule the work. */
export async function waitFor(check: () => unknown | Promise<unknown>, name: string, timeoutMs = 30_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    assert.ok(performance.now() < deadline, 'Timed out: ' + name);
    await delay(10);
  }
}
