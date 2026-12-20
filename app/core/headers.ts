// Browser-hardening response headers (NFR-SEC-006, BR-AUTH-19, wire-rules.md).
// The exact source CSP text (C03 section 4.5, 13-Sec:67) is not vendored in this
// repository; this policy restricts every resource class to the application
// origin with no unsafe-inline, which is the documented constraint.
import type { MiddlewareHandler } from 'hono';

// DEF-01: blob: is permitted in img-src only so authenticated evidence images
// fetched via /v1/evidence and rendered through URL.createObjectURL can preview
// without exposing private storage or allowing data: or wildcard image sources.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' blob:", "font-src 'self'",
  "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

export const HSTS = 'max-age=31536000';

export function securityHeaders(production: boolean): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const h = c.res.headers;
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('Referrer-Policy', 'no-referrer');
    h.set('X-Frame-Options', 'DENY');
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    if (c.req.path === '/v1' || c.req.path.startsWith('/v1/')) h.set('Cache-Control', 'no-store');
    // HSTS only where production TLS terminates; local HTTP never sends it.
    if (production) h.set('Strict-Transport-Security', HSTS);
  };
}
