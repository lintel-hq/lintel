// Contract-bound route registration and request guards (contracts/routes.json,
// wire-rules.md, BR-AUTH-13/14). A handler can only be mounted on a method and
// path that the contract inventory declares; its roles, Origin, CSRF and
// Idempotency-Key requirements are read from the same inventory, not retyped.
import { readFileSync } from 'node:fs';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { schemas } from '../../contracts/zod/index.ts';
import type { AppConfig } from './config.ts';
import type { Database } from './db.ts';
import type { Mailer } from './mailer.ts';
import { ipFingerprint, sha256, safeEqual } from './crypto.ts';
import { HttpProblem, problems, type FieldError } from './problem.ts';
import type { RateLimiter } from './rate-limit.ts';
import { currentScope, type Actor, type Role } from './scope.ts';
import { authenticateToken, cookieName, rotateSession, sessionCookie, type SessionUser } from './session.ts';

export interface RouteMeta {
  method: string;
  path: string;
  operationId: string;
  response: string | null;
  body: string | null;
  roles: Role[];
  scope: string;
  query: string | null;
  success: number;
  idempotent: boolean;
  csrf: boolean;
  origin: boolean;
  credential: boolean;
  requirements: string[];
}

const inventory = JSON.parse(readFileSync(new URL('../../contracts/routes.json', import.meta.url), 'utf8')) as { version: string; routes: RouteMeta[] };

export const CONTRACT_VERSION = inventory.version;
export const CONTRACT_ROUTES: readonly RouteMeta[] = inventory.routes;
export const MAX_JSON_BYTES = 262144;

export function routeMeta(method: string, path: string): RouteMeta {
  const meta = CONTRACT_ROUTES.find(r => r.method === method && r.path === path);
  if (!meta) throw new Error(`${method} ${path} is not in contracts/routes.json`);
  return meta;
}

export interface Deps {
  config: AppConfig;
  database: Database;
  limiter: RateLimiter;
  clientIp: (c: Context) => string | null;
  mailer: Mailer;
}

export type Env = {
  Variables: { actor: Actor; sessionUser: SessionUser; sessionToken: string; meta: RouteMeta; idempotencyKey: string };
};

/** Mounted contract routes ("METHOD /path"), for the conformance test. */
export const mounted = new Set<string>();

type Handler = (c: Context<Env>) => Promise<Response>;

export function mount(app: Hono<Env>, deps: Deps, method: string, path: string, handler: Handler): void {
  const meta = routeMeta(method, path);
  const honoPath = path.replace(/\{([A-Za-z0-9_]+)\}/g, ':$1');
  const guards: MiddlewareHandler<Env>[] = [async (c, next) => { c.set('meta', meta); await next(); }];
  if (meta.origin) guards.push(requireOrigin(deps));
  if (meta.roles.length) guards.push(requireSession(deps));
  if (meta.csrf) guards.push(requireCsrf());
  if (meta.roles.length) guards.push(requireRole(meta.roles));
  if (meta.idempotent) guards.push(requireIdempotencyKey());
  // Logout closes the session itself, so it never rotates first.
  if (meta.roles.length && path !== '/v1/auth/logout') guards.push(renewSession(deps));
  app.on([method], [honoPath], ...(guards as MiddlewareHandler[]), handler as unknown as MiddlewareHandler);
  mounted.add(`${method} ${path}`);
}

function requireOrigin(deps: Deps): MiddlewareHandler<Env> {
  return async (c, next) => {
    if (c.req.header('Origin') !== deps.config.appOrigin) throw problems.csrfOrigin();
    await next();
  };
}

export function sessionTokenFrom(c: Context, production: boolean): string | undefined {
  return getCookie(c, cookieName(production));
}

function requireSession(deps: Deps): MiddlewareHandler<Env> {
  return async (c, next) => {
    const token = sessionTokenFrom(c, deps.config.production);
    const user = await authenticateToken(deps.database.db, token);
    if (!user || !token) throw problems.sessionInvalid();
    c.set('sessionUser', user);
    c.set('sessionToken', token);
    c.set('actor', { userId: user.userId, role: user.role, tenantId: user.tenantId, sessionId: user.sessionId });
    await next();
  };
}

function requireCsrf(): MiddlewareHandler<Env> {
  return async (c, next) => {
    const presented = c.req.header('X-CSRF-Token');
    if (!presented || presented.length > 256 || !safeEqual(sha256(presented), c.get('sessionUser').csrfTokenHash)) {
      throw problems.csrfToken();
    }
    await next();
  };
}

function requireRole(roles: Role[]): MiddlewareHandler<Env> {
  return async (c, next) => {
    if (!roles.includes(c.get('actor').role)) throw problems.forbiddenRole();
    await next();
  };
}

/**
 * BR-AUTH-12 renewal rotation (CK ruling 2026-10-17, contract 1.1.0). Runs
 * after the session, CSRF, role and key guards pass, so a 401 or guard 403
 * never rotates. A live session at least 60 minutes old is rotated before the
 * handler; the handler then sees the new session (GET /v1/auth/me returns the
 * new CSRF token) and the response, success or problem, carries the fresh
 * cookie. A handler that sets its own session cookie (password change) wins.
 */
function renewSession(deps: Deps): MiddlewareHandler<Env> {
  return async (c, next) => {
    const user = c.get('sessionUser');
    let cookie: string | null = null;
    if (user.renewalDue) {
      const actor = c.get('actor');
      const { db } = deps.database;
      const scope = await currentScope(db, { id: actor.userId, role: actor.role, tenantId: actor.tenantId });
      const rotated = await db.transaction(tx => rotateSession(tx, deps.config.sessionSecret, {
        sessionId: user.sessionId, scope, userAgent: c.req.header('User-Agent')?.slice(0, 512) ?? null,
        ipHash: ipFingerprint(deps.clientIp(c), deps.config.ipHashSalt),
      }));
      if (rotated) {
        cookie = sessionCookie(deps.config.production, rotated.token, rotated.remainingSeconds);
        c.set('sessionToken', rotated.token);
        c.set('sessionUser', { ...user, sessionId: rotated.id, csrfTokenHash: sha256(rotated.csrfToken), renewalDue: false });
        c.set('actor', { ...actor, sessionId: rotated.id });
      }
    }
    await next();
    if (cookie && !c.res.headers.has('Set-Cookie')) c.res.headers.append('Set-Cookie', cookie);
  };
}

function requireIdempotencyKey(): MiddlewareHandler<Env> {
  return async (c, next) => {
    const key = c.req.header('Idempotency-Key');
    if (!key || key.length > 256) {
      throw problems.invalidInput('Idempotency-Key is required.', [{ path: 'Idempotency-Key', message: 'Required header, 1 to 256 characters' }]);
    }
    c.set('idempotencyKey', key);
    await next();
  };
}

/** Reject declared or streamed JSON bodies over the cap before any parse. */
export function bodyCap(): MiddlewareHandler {
  return async (c, next) => {
    const declared = c.req.header('Content-Length');
    if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > MAX_JSON_BYTES)) {
      throw problems.invalidInput(`Request body exceeds ${MAX_JSON_BYTES} bytes.`);
    }
    await next();
  };
}

async function readCapped(c: Context): Promise<string> {
  const body = c.req.raw.body;
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_JSON_BYTES) {
      await reader.cancel();
      throw problems.invalidInput(`Request body exceeds ${MAX_JSON_BYTES} bytes.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function issues(error: { issues: { path: PropertyKey[]; message: string }[] }): FieldError[] {
  return error.issues.map(i => ({ path: i.path.length ? i.path.map(String).join('.') : '(body)', message: i.message || 'Invalid value' }));
}

/** Strict JSON body read: content type, size cap, parse, then the contract Zod schema. */
export async function readBody<T>(c: Context<Env>): Promise<T> {
  const name = c.get('meta').body;
  if (!name) throw new Error('route declares no request body');
  const type = c.req.header('Content-Type') ?? '';
  if (!/^application\/json(\s*;\s*charset=utf-8)?$/i.test(type.trim())) {
    throw problems.invalidInput('Content-Type must be application/json.');
  }
  const text = await readCapped(c);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw problems.invalidInput('The request body is not valid JSON.');
  }
  const result = schemas[name].safeParse(parsed);
  if (!result.success) throw problems.invalidInput('The request body does not match the contract.', issues(result.error));
  return result.data as T;
}

/**
 * Strict query read against the route's contract query schema. Offset paging
 * integers arrive as digit strings and are converted before validation; a
 * repeated or unknown parameter fails like any other contract mismatch.
 */
export function readQuery<T>(c: Context<Env>): T {
  const name = c.get('meta').query;
  if (!name) throw new Error('route declares no query schema');
  const raw: Record<string, unknown> = {};
  for (const [key, value] of new URL(c.req.url).searchParams) {
    if (Object.hasOwn(raw, key)) throw problems.invalidInput('A query parameter is repeated.', [{ path: key, message: 'Repeated parameter' }]);
    raw[key] = (key === 'page' || key === 'limit') && /^\d{1,15}$/.test(value) ? Number(value) : value;
  }
  const result = schemas[name].safeParse(raw);
  if (!result.success) throw problems.invalidInput('The query does not match the contract.', issues(result.error));
  return result.data as T;
}

/**
 * Serialize a success body after checking it against the route's response
 * schema. On a committed-domain-key route (routes.json idempotent; every one
 * answers a MutationResult) the success carries X-Idempotent-Replay: "true"
 * on a same-key, same-body replay (code DUPLICATE_IGNORED, no new domain
 * writes) and "false" on the first commit (contract 1.0.0 onward, the
 * X-Idempotent-Replay header of every committed-domain-key 200/201 response).
 */
export function respond(c: Context<Env>, body: unknown, status: number = c.get('meta').success, headers: Record<string, string> = {}): Response {
  const meta = c.get('meta');
  const name = meta.response;
  if (name) {
    const result = schemas[name].safeParse(body);
    if (!result.success) throw new Error(`response does not match contract schema ${name}`);
  }
  const h = new Headers(headers);
  h.set('Content-Type', 'application/json');
  if (meta.idempotent && (status === 200 || status === 201)) {
    h.set('X-Idempotent-Replay', (body as { code?: unknown }).code === 'DUPLICATE_IGNORED' ? 'true' : 'false');
  }
  return new Response(JSON.stringify(body), { status, headers: h });
}

export { HttpProblem };
