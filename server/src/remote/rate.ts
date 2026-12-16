/**
 * How fast one address may call peer sync: a token bucket per address. Peer sync's routes read and
 * write every file in a notebook, and every device on the private network can reach them, so a
 * runaway or hostile one is slowed down rather than allowed to keep the server busy. A real device
 * stays well inside it: it asks once every few seconds, and sends one request per changed file.
 */
export class RateLimit {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    /** Requests that may come at once. */
    private readonly burst = 600,
    /** Requests a second, over time. */
    private readonly perSecond = 50,
    private readonly now: () => number = Date.now,
  ) {}

  /** Take one request's token: 0 if it may go ahead, or how many milliseconds to wait. */
  take(key: string): number {
    const now = this.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      // Addresses are few on a private network; a flood of new ones only resets the oldest.
      if (this.buckets.size >= 1000) this.buckets.delete(this.buckets.keys().next().value!);
      bucket = { tokens: this.burst, at: now };
      this.buckets.set(key, bucket);
    }
    bucket.tokens = Math.min(this.burst, bucket.tokens + ((now - bucket.at) / 1000) * this.perSecond);
    bucket.at = now;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return 0;
    }
    return Math.ceil(((1 - bucket.tokens) / this.perSecond) * 1000);
  }
}
