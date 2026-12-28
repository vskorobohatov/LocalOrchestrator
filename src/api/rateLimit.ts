/**
 * Small in-memory fixed-window limiter for the auth endpoints. The GUI is exposed
 * through a public tunnel, so unlock/login/register must not be brute-forceable.
 * Deliberately per-process: the orchestrator is a single-instance service.
 */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** True while the key is within its allowance; counts the attempt either way. */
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

  /** Call after a successful authentication so legitimate use never accumulates toward the cap. */
  reset(key: string): void {
    this.hits.delete(key);
  }

  private purge(now: number): void {
    for (const [key, entry] of this.hits) {
      if (now >= entry.resetAt) this.hits.delete(key);
    }
  }
}