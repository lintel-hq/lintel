// Shared fixtures: a real PostgreSQL 16 clone, the real app, synthetic users.
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';
import { schemas } from '../../contracts/zod/index.ts';
import { createApp, type AppOptions } from '../core/app.ts';
import type { AppConfig } from '../core/config.ts';
import { createDatabase, type Database } from '../core/db.ts';
import { hashPassword } from '../core/password.ts';
import { RateLimiter } from '../core/rate-limit.ts';

export const ORIGIN = 'http://127.0.0.1:3000';
export const PASSWORD = 'correct horse battery staple';

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    databaseUrl: inject('cloneUrl'),
    sessionSecret: randomBytes(32),
    ipHashSalt: randomBytes(16).toString('hex'),
    appPort: 3000,
    appOrigin: ORIGIN,
    production: false,
    ...overrides,
  };
}

/** Superuser client for fixtures and probes only; the app itself runs as lintel_app. */
export function fixtureClient(): pg.Pool {
  return new pg.Pool({ connectionString: inject('cloneUrl'), max: 4 });
}

export interface Harness {
  app: ReturnType<typeof createApp>;
  database: Database;
  fixtures: pg.Pool;
  config: AppConfig;
  limiter: RateLimiter;
  /** Client address the app sees; tests rotate it so rate buckets stay per test. */
  ip: string;
  close(): Promise<void>;
}

let ipCounter = 0;
export function nextIp(): string {
  ipCounter += 1;
  return `198.51.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
}

export function harness(options: Partial<AppOptions> & { ip?: string } = {}): Harness {
  const config = options.config ?? testConfig();
  const database = options.database ?? createDatabase(config.databaseUrl);
  const limiter = options.limiter ?? new RateLimiter();
  const fixtures = fixtureClient();
  const h: Harness = {
    app: undefined as unknown as ReturnType<typeof createApp>, database, fixtures, config, limiter, ip: options.ip ?? nextIp(),
    close: async () => { await database.close(); await fixtures.end(); },
  };
  h.app = createApp({ config, database, limiter, clientIp: () => h.ip, mailer: options.mailer, extend: options.extend });
  return h;
}

let hashed: Promise<string> | null = null;
export function defaultHash(): Promise<string> {
  hashed ??= hashPassword(PASSWORD);
  return hashed;
}

export interface TestUser { id: string; email: string; role: 'admin' | 'landlord' | 'tenant' }

export async function createUser(fixtures: pg.Pool, role: TestUser['role'], opts: { tenantCode?: string; grants?: string[]; passwordHash?: string; status?: string } = {}): Promise<TestUser> {
  const id = randomUUID();
  const email = `${role}.${id.slice(0, 8)}@example.test`;
  const tenantId = role === 'tenant'
    ? (await fixtures.query('SELECT tenant_id FROM tenant WHERE tenant_code=$1', [opts.tenantCode ?? 'T-0001'])).rows[0].tenant_id
    : null;
  await fixtures.query('INSERT INTO app_user(id,email,password_hash,role,tenant_id,status) VALUES($1,$2,$3,$4,$5,$6)',
    [id, email, opts.passwordHash ?? await defaultHash(), role, tenantId, opts.status ?? 'active']);
  for (const code of opts.grants ?? []) {
    await fixtures.query('INSERT INTO user_property_access(user_id,property_id) SELECT $1,property_id FROM property WHERE property_code=$2', [id, code]);
  }
  return { id, email, role };
}

export async function ensureProperty(fixtures: pg.Pool, code: string): Promise<void> {
  await fixtures.query(`INSERT INTO property(property_code,property_name,address_line,city)
    VALUES($1,'Synthetic test property','1 Test Street','Manila') ON CONFLICT (property_code) DO NOTHING`, [code]);
}

export interface Session { cookie: string; token: string; csrf: string; body: Record<string, unknown>; setCookie: string }

export function cookieValue(setCookie: string | null): string {
  const m = /^(rt_session_dev|__Host-rt_session)=([^;]*)/.exec(setCookie ?? '');
  if (!m) throw new Error('no session cookie');
  return m[2];
}

export async function login(h: Harness, email: string, password = PASSWORD, extra: Record<string, string> = {}): Promise<Session> {
  const res = await post(h, '/v1/auth/login', { email, password }, extra);
  if (res.status !== 200) throw new Error(`login failed ${res.status} ${await res.text()}`);
  const setCookie = res.headers.get('Set-Cookie') ?? '';
  const token = cookieValue(setCookie);
  const body = await res.json() as Record<string, unknown>;
  return { cookie: `rt_session_dev=${token}`, token, csrf: body.csrfToken as string, body, setCookie };
}

export function post(h: Harness, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(h.app.request(path, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
}

export function get(h: Harness, path: string, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(h.app.request(path, { headers }));
}

export function authed(s: Session, extra: Record<string, string> = {}): Record<string, string> {
  return { Cookie: s.cookie, 'X-CSRF-Token': s.csrf, ...extra };
}

/** Assert a response is a contract Problem document and return it. */
export async function expectProblem(res: Response, status: number, code: string): Promise<Record<string, unknown>> {
  const text = await res.text();
  if (res.status !== status) throw new Error(`expected ${status} ${code}, got ${res.status} ${text}`);
  if (!(res.headers.get('Content-Type') ?? '').startsWith('application/problem+json')) throw new Error('not problem+json');
  const body = JSON.parse(text);
  const parsed = schemas.Problem.safeParse(body);
  if (!parsed.success) throw new Error(`problem does not match contract: ${text}`);
  if (body.code !== code) throw new Error(`expected code ${code}, got ${body.code}`);
  return body;
}

export async function count(fixtures: pg.Pool, sqlText: string, params: unknown[] = []): Promise<number> {
  const r = await fixtures.query(sqlText, params);
  return Number(r.rows[0].n);
}
