// In-process fixed-window rate buckets (NFR-SEC-005, BR-AUTH-17). One config
// module holds the granular source limits; service buckets are retired. A
// rejected request does not consume capacity, so 429 changes no state.

export interface Limit { max: number; windowMs: number }

const MINUTE = 60_000;

/** NFR-SEC-005 values. Buckets without a published value are not invented. */
export const RATE_LIMITS = {
  loginIp: { max: 20, windowMs: 15 * MINUTE },
  registerIp: { max: 10, windowMs: 15 * MINUTE },
  forgotPasswordIp: { max: 10, windowMs: 15 * MINUTE },
  forgotPasswordEmail: { max: 3, windowMs: 15 * MINUTE },
  // ADR0020 D10: token password reset per client IP; self password/email change per user.
  passwordResetIp: { max: 20, windowMs: 15 * MINUTE },
  selfChange: { max: 20, windowMs: 15 * MINUTE },
  statements: { max: 60, windowMs: MINUTE },
  billingRuns: { max: 5, windowMs: MINUTE },
  writes: { max: 30, windowMs: MINUTE }, // payments, tenancy and rules
  usersGrants: { max: 20, windowMs: MINUTE },
  audit: { max: 30, windowMs: MINUTE },
  allRoutesIp: { max: 600, windowMs: MINUTE },
} as const satisfies Record<string, Limit>;

/** Account lockout (BR-AUTH-08): 5 failures in 15 minutes, backoff min(30 min, 2^(n-5) min). */
export const LOCKOUT = { failures: 5, windowMs: 15 * MINUTE, capMs: 30 * MINUTE } as const;

export function lockoutDurationMs(failedCount: number): number {
  return Math.min(LOCKOUT.capMs, 2 ** Math.max(0, failedCount - LOCKOUT.failures) * MINUTE);
}

export type RateDecision = { ok: true } | { ok: false; retryAfterSeconds: number };

export class RateLimiter {
  private windows = new Map<string, { start: number; count: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  hit(bucket: string, key: string, limit: Limit): RateDecision {
    const at = this.now();
    const id = `${bucket}\u0000${key}`;
    let w = this.windows.get(id);
    if (!w || at - w.start >= limit.windowMs) {
      if (this.windows.size > 10_000) this.prune(at);
      w = { start: at, count: 0 };
      this.windows.set(id, w);
    }
    if (w.count >= limit.max) {
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((w.start + limit.windowMs - at) / 1000)) };
    }
    w.count += 1;
    return { ok: true };
  }

  private prune(at: number): void {
    // The longest published window is 15 minutes.
    for (const [id, w] of this.windows) if (at - w.start >= LOCKOUT.windowMs) this.windows.delete(id);
  }
}
