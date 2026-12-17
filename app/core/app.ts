// Single Hono application (ADR0010/0013): shared core middleware, then module
// routes. Ledger (app/rent) and Upkeep (app/care) routes mount here when built.
import { Hono, type Context } from 'hono';
import { sql } from 'drizzle-orm';
import type { AppConfig } from './config.ts';
import { APP_DB_ROLE, type Database } from './db.ts';
import { ipFingerprint } from './crypto.ts';
import { securityHeaders } from './headers.ts';
import { bodyCap, mount, respond, type Deps, type Env } from './http.ts';
import { createMailer, type Mailer } from './mailer.ts';
import { HttpProblem, problems, toProblemResponse } from './problem.ts';
import { RATE_LIMITS, RateLimiter } from './rate-limit.ts';
import { mountAuthRoutes } from './auth-routes.ts';
import { mountAdminRoutes } from './admin-routes.ts';
import { mountAuditLogRoutes } from './audit-log-routes.ts';
import { mountPropertyRoutes } from '../rent/property-routes.ts';
import { mountSpaceRoutes } from '../rent/space-routes.ts';
import { mountTenancyRoutes } from '../rent/tenancy-routes.ts';
import { mountTenantRoutes } from '../rent/tenant-routes.ts';
import { mountBillingRoutes } from '../rent/billing-routes.ts';
import { mountRateRuleRoutes } from '../rent/rate-rule-routes.ts';
import { mountTenancyWriteRoutes } from '../rent/tenancy-write-routes.ts';
import { mountDepositAdjustmentRoutes } from '../rent/deposit-adjustment-routes.ts';
import { mountPaymentWriteRoutes } from '../rent/payment-write-routes.ts';
import { mountCreditRefundRoutes } from '../rent/credit-refund-routes.ts';
import { mountTenantChargeWriteRoutes } from '../rent/tenant-charge-write-routes.ts';
import { mountCareRoutes } from '../care/care-routes.ts';
import { mountInspectionMaintenanceRoutes } from '../care/inspection-maintenance-routes.ts';
import { mountVerifiedChargeRoutes } from '../care/verified-charge-routes.ts';
import { mountInspectionPerformRoutes } from '../care/inspection-perform-routes.ts';
import { mountMaintenanceWriteRoutes } from '../care/maintenance-write-routes.ts';
import { mountRestrictionRoutes } from '../care/restriction-routes.ts';
import { mountDashboardRoutes } from '../care/dashboard-routes.ts';
import { mountWebApp } from './static.ts';

export interface AppOptions {
  config: AppConfig;
  database: Database;
  limiter?: RateLimiter;
  clientIp?: (c: Context) => string | null;
  mailer?: Mailer;
  /** Test-only hook to mount extra handlers behind the same core middleware. */
  extend?: (app: Hono<Env>, deps: Deps) => void;
}

/** Socket peer address from @hono/node-server; forwarded headers are not trusted. */
export function socketIp(c: Context): string | null {
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return incoming?.socket?.remoteAddress ?? null;
}

function sqlState(error: unknown): string | null {
  for (let e: unknown = error; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return null;
}

export function createApp(options: AppOptions): Hono<Env> {
  const deps: Deps = {
    config: options.config,
    database: options.database,
    limiter: options.limiter ?? new RateLimiter(),
    clientIp: options.clientIp ?? socketIp,
    mailer: options.mailer ?? createMailer(options.config.mail),
  };
  const app = new Hono<Env>();

  app.use('*', securityHeaders(options.config.production));
  app.use('*', async (c, next) => {
    const key = ipFingerprint(deps.clientIp(c), deps.config.ipHashSalt) ?? 'unknown';
    const decision = deps.limiter.hit('allRoutesIp', key, RATE_LIMITS.allRoutesIp);
    if (!decision.ok) throw problems.rateLimited(decision.retryAfterSeconds);
    await next();
  });
  app.use('/v1/*', bodyCap());

  mount(app, deps, 'GET', '/v1/health', async c => {
    try {
      const rows = await deps.database.db.execute<{ role: string }>(sql`SELECT current_user AS role`);
      if (rows.rows[0]?.role !== APP_DB_ROLE) throw problems.unavailable();
    } catch (error) {
      if (error instanceof HttpProblem) throw error;
      throw problems.unavailable();
    }
    return respond(c, { status: 'ok', database: 'ready' });
  });
  mountAuthRoutes(app, deps);
  mountAdminRoutes(app, deps);
  mountAuditLogRoutes(app, deps);
  mountPropertyRoutes(app, deps);
  mountSpaceRoutes(app, deps);
  mountTenancyRoutes(app, deps);
  mountTenantRoutes(app, deps);
  mountBillingRoutes(app, deps);
  mountRateRuleRoutes(app, deps);
  mountTenancyWriteRoutes(app, deps);
  mountDepositAdjustmentRoutes(app, deps);
  mountPaymentWriteRoutes(app, deps);
  mountCreditRefundRoutes(app, deps);
  mountTenantChargeWriteRoutes(app, deps);
  mountCareRoutes(app, deps);
  mountInspectionMaintenanceRoutes(app, deps);
  mountVerifiedChargeRoutes(app, deps);
  mountInspectionPerformRoutes(app, deps);
  mountMaintenanceWriteRoutes(app, deps);
  mountRestrictionRoutes(app, deps);
  mountDashboardRoutes(app, deps);
  options.extend?.(app, deps);
  // ADR0026 D1: the built SPA is served last, so every /v1 route above wins.
  if (options.config.webRoot) mountWebApp(app, options.config.webRoot);

  app.notFound(c => toProblemResponse(c, problems.notFound()));
  app.onError((error, c) => {
    if (error instanceof HttpProblem) return toProblemResponse(c, error);
    // Log the error class and SQLSTATE only. Driver messages can carry SQL text
    // and bound parameters, so neither the message nor the request is logged.
    console.error(`[lintel] unhandled ${error.name}${sqlState(error) ? ` (SQLSTATE ${sqlState(error)})` : ''} on ${c.req.method} ${c.req.routePath}`);
    return toProblemResponse(c, problems.internal());
  });
  return app;
}
