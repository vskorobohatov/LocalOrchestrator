/** In-memory fixed-window rate limiter for auth endpoints. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Check if key is within allowance. */
  allow(key: string): boolean {
    const now = Date.now();
    if (this.hits.size > 4096) this.purge(now);
    const entry = this.hits.get(key);
    if (entry === undefined || now >= entry.resetAt) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.max;
  }

  /** Reset counter after successful authentication. */
  reset(key: string): void {
    this.hits.delete(key);
  }

  private purge(now: number): void {
    for (const [key, entry] of this.hits) {
      if (now >= entry.resetAt) this.hits.delete(key);
    }
  }
}