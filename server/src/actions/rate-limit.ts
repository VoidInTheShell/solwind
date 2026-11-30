export interface Limit { key: string; perMinute: number; burst: number }
interface Bucket { tokens: number; at: number; perMinute: number; burst: number }

/** Take all three budgets atomically; an unavailable budget consumes none. */
export class SendRateLimiter {
  readonly buckets = new Map<string, Bucket>();
  take(limits: Limit[], now = Date.now()): number {
    const enabled = limits.filter(limit => limit.perMinute > 0);
    let wait = 0;
    for (const limit of enabled) {
      let bucket = this.buckets.get(limit.key);
      if (!bucket) {
        bucket = { tokens: limit.burst, at: now, perMinute: limit.perMinute, burst: limit.burst };
        this.buckets.set(limit.key, bucket);
      }
      bucket.tokens = Math.min(limit.burst, bucket.tokens + (now - bucket.at) * bucket.perMinute / 60_000);
      bucket.at = now;
      bucket.perMinute = limit.perMinute;
      bucket.burst = limit.burst;
      wait = Math.max(wait, Math.ceil((1 - bucket.tokens) * 60_000 / limit.perMinute));
    }
    if (wait > 0) return wait;
    for (const limit of enabled) this.buckets.get(limit.key)!.tokens--;
    return 0;
  }
}
