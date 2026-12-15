import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

type Bucket = { count: number; resetAt: number };

const MINUTE = 60_000;
/** Same e-mail from the same client: a person mistyping, or one attacker guessing. */
const PAIR = { limit: 10, window: 15 * MINUTE };
/** Same e-mail from anywhere: distributed guessing against one account. */
const ACCOUNT = { limit: 100, window: 60 * MINUTE };
export const MAX_KEYS = 50_000;

export const LOGIN_LOCKED =
  'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.';

/**
 * Per-account login brake, on top of the per-IP throttler. Counts failed attempts (unknown e-mails too, so
 * the answer never tells which accounts exist) and answers 429 with the same message for every case.
 * ponytail: in memory, per instance; move to Redis with the throttler storage if the API runs on many instances.
 */
@Injectable()
export class LoginLimiter {
  private readonly buckets = new Map<string, Bucket>();

  /** Clock, replaceable in tests. */
  now: () => number = Date.now;

  /** Throws 429 while the e-mail is locked for this client or overall. */
  check(email: string, client: string) {
    const t = this.now();
    if (
      this.blocked(`p:${email}|${client}`, PAIR.limit, t) ||
      this.blocked(`a:${email}`, ACCOUNT.limit, t)
    )
      throw new HttpException(LOGIN_LOCKED, HttpStatus.TOO_MANY_REQUESTS);
  }

  fail(email: string, client: string) {
    const t = this.now();
    this.prune(t);
    this.bump(`p:${email}|${client}`, PAIR.window, t);
    this.bump(`a:${email}`, ACCOUNT.window, t);
  }

  /** A right password clears this client's count (the account-wide one only expires). */
  succeed(email: string, client: string) {
    this.buckets.delete(`p:${email}|${client}`);
  }

  private blocked(key: string, limit: number, t: number) {
    const b = this.buckets.get(key);
    return Boolean(b && b.resetAt > t && b.count >= limit);
  }

  private bump(key: string, window: number, t: number) {
    const b = this.buckets.get(key);
    if (!b || b.resetAt <= t)
      this.buckets.set(key, { count: 1, resetAt: t + window });
    else b.count++;
  }

  /**
   * Keeps the map bounded under a flood of random e-mails: expired entries go first; if that isn't enough, the oldest
   * per-client counts (`p:`), then account counts that aren't locks, and only as a last resort locked accounts,
   * so the locks that matter survive a flood.
   */
  private prune(t: number) {
    if (this.buckets.size < MAX_KEYS) return;
    for (const [k, b] of this.buckets)
      if (b.resetAt <= t) this.buckets.delete(k);
    const target = Math.floor(MAX_KEYS * 0.8);
    const passes: ((k: string, b: Bucket) => boolean)[] = [
      (k) => k.startsWith('p:'),
      (k, b) => k.startsWith('a:') && b.count < ACCOUNT.limit,
      () => true,
    ];
    // Map iteration follows insertion order: the oldest entries go first
    for (const evict of passes)
      for (const [k, b] of this.buckets) {
        if (this.buckets.size <= target) return;
        if (evict(k, b)) this.buckets.delete(k);
      }
  }

  /** Number of tracked entries (tests). */
  get size() {
    return this.buckets.size;
  }
}
