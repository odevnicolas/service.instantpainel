const WINDOW = 30_000;
const MAX_KEYS = 100_000;

/**
 * Repeated hits of one client on one plate/page within 30 s count once (refreshes, double scans, scripted
 * inflation). Only used when the client is known (trusted BFF IP): without it every scan shares the BFF's IP and
 * real people would be merged. ponytail: in memory, per instance.
 */
export class HitDedupe {
  private readonly seen = new Map<string, number>();
  now: () => number = Date.now;

  /** True the first time `key` shows up in the window (count it), false for a repeat. */
  first(key: string) {
    const t = this.now();
    const until = this.seen.get(key);
    if (until && until > t) return false;
    if (this.seen.size >= MAX_KEYS)
      for (const [k, u] of this.seen) if (u <= t) this.seen.delete(k);
    if (this.seen.size >= MAX_KEYS) this.seen.clear();
    this.seen.set(key, t + WINDOW);
    return true;
  }
}
