// Shared-core HTTP behavior: hardening headers (NFR-SEC-006), RFC 9457 problems
// (NFR-API-002), body cap, health (NFR-AVAIL-003), contract-bound routing
// (NFR-API-001), role guard and scope predicate (FR-008), audit (NFR-SEC-007).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { schemas } from '../../contracts/zod/index.ts';
import { REDACTED, redact, writeAudit } from '../core/audit.ts';
import { createDatabase } from '../core/db.ts';
import { CONTENT_SECURITY_POLICY } from '../core/headers.ts';
import { CONTRACT_ROUTES, CONTRACT_VERSION, MAX_JSON_BYTES, mount, mounted } from '../core/http.ts';
import { staffPropertyPredicate } from '../core/scope.ts';
import { loadConfig, ConfigError } from '../core/config.ts';
import {
  ORIGIN, PASSWORD, count, createUser, ensureProperty, expectProblem, get, harness, login, nextIp, post, testConfig, type Harness,
} from './helpers.ts';

let h: Harness;
beforeAll(() => {
  h = harness({
    extend: app => {
      // Test-only handlers behind the real contract metadata and guards.
      app.get('/v1/__test/explode', () => { throw new Error('SELECT secret_column FROM app_user WHERE password_hash = $1'); });
    },
  });
});
afterAll(async () => { await h.close(); });
beforeEach(() => { h.ip = nextIp(); });

const HARDENING = {
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin',
};

describe('NFR-SEC-006 browser hardening headers', () => {
  it('TC-NFR-SEC-006-APP-01 success, problem and unauthenticated /v1 responses carry the full header set', async () => {
    for (const res of [await get(h, '/v1/health'), await get(h, '/v1/nope'), await get(h, '/v1/auth/me')]) {
      for (const [name, value] of Object.entries(HARDENING)) expect(res.headers.get(name)).toBe(value);
      expect(res.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
      expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe-inline');
      expect(res.headers.get('strict-transport-security')).toBeNull();
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  it('TC-NFR-SEC-006-APP-02 HSTS is sent only when production TLS is configured', async () => {
    const prod = harness({ config: testConfig({ production: true, appOrigin: 'https://lintel.example' }) });
    try {
      expect((await get(prod, '/v1/health')).headers.get('strict-transport-security')).toBe('max-age=31536000');
    } finally {
      await prod.close();
    }
  });

  it('TC-NFR-SEC-006-APP-12 CSP allows blob: exclusively in img-src for authenticated evidence previews without weakening other directives (DEF-01)', async () => {
    const res = await get(h, '/v1/health');
    const csp = res.headers.get('content-security-policy') ?? '';
    const directives = csp.split(';').map(d => d.trim());
    expect(directives).toEqual([
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' blob:",
      "font-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]);
    expect(csp).not.toContain('data:');
    expect(csp).not.toContain('*');
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
  });
});

describe('NFR-API-002 problem documents and strict bodies', () => {
  it('TC-NFR-API-002-APP-01 unknown routes and undeclared methods are 404 NOT_FOUND problems', async () => {
    await expectProblem(await get(h, '/v1/does-not-exist'), 404, 'NOT_FOUND');
    await expectProblem(await Promise.resolve(h.app.request('/v1/health', { method: 'DELETE', headers: { Origin: ORIGIN } })), 404, 'NOT_FOUND');
  });

  it('TC-NFR-API-002-APP-02 unknown keys, bad JSON, wrong type and oversize bodies are 400 INVALID_INPUT', async () => {
    const extra = await expectProblem(await post(h, '/v1/auth/login', { email: 'a@example.test', password: 'x', role: 'admin' }), 400, 'INVALID_INPUT');
    expect(extra.details).toBeInstanceOf(Array);
    await expectProblem(await post(h, '/v1/auth/login', { email: 'not-an-email', password: 'x' }), 400, 'INVALID_INPUT');
    await expectProblem(await Promise.resolve(h.app.request('/v1/auth/login', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{"email":' })), 400, 'INVALID_INPUT');
    await expectProblem(await Promise.resolve(h.app.request('/v1/auth/login', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' }, body: '{}' })), 400, 'INVALID_INPUT');
    const big = JSON.stringify({ email: 'a@example.test', password: 'x'.repeat(MAX_JSON_BYTES) });
    const p = await expectProblem(await Promise.resolve(h.app.request('/v1/auth/login', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: big })), 400, 'INVALID_INPUT');
    expect(p.detail).toContain(String(MAX_JSON_BYTES));
    // A chunked body without Content-Length is capped while streaming.
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
    await expectProblem(await Promise.resolve(h.app.request('/v1/auth/login', { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: stream, duplex: 'half' } as RequestInit)), 400, 'INVALID_INPUT');
  });

  it('TC-NFR-API-002-APP-03 unhandled failures are 500 INTERNAL with no SQL text', async () => {
    const res = await get(h, '/v1/__test/explode');
    const p = await expectProblem(res, 500, 'INTERNAL');
    expect(JSON.stringify(p)).not.toMatch(/SELECT|password_hash|secret_column/);
  });
});

describe('NFR-AVAIL-003 health', () => {
  it('TC-NFR-AVAIL-003-APP-01 health is ok only when the database answers as lintel_app', async () => {
    const res = await get(h, '/v1/health');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(schemas.Health.safeParse(body).success).toBe(true);
    expect(body).toEqual({ status: 'ok', database: 'ready' });
    const down = harness({ database: createDatabase('postgresql://postgres:postgres@127.0.0.1:1/none') });
    try {
      await expectProblem(await get(down, '/v1/health'), 503, 'INTERNAL');
    } finally {
      await down.close();
    }
  });
});

describe('NFR-API-001 contract-bound routing', () => {
  it('TC-NFR-API-001-APP-01 only contract routes mount, with guards taken from routes.json', () => {
    expect(CONTRACT_VERSION).toBe('1.19.0');
    expect(CONTRACT_ROUTES.length).toBe(114);
    for (const key of mounted) {
      const [method, path] = key.split(' ');
      expect(CONTRACT_ROUTES.some(r => r.method === method && r.path === path)).toBe(true);
    }
    for (const key of ['GET /v1/health', 'POST /v1/auth/login', 'POST /v1/auth/logout', 'GET /v1/auth/me', 'GET /v1/auth/users', 'PATCH /v1/auth/users/{id}',
      'GET /v1/auth/users/{id}/property-grants', 'DELETE /v1/auth/users/{id}/property-grants/{propertyCode}']) expect(mounted.has(key)).toBe(true);
    expect(() => mount(h.app, undefined as never, 'POST', '/v1/not-in-contract', async () => new Response())).toThrow(/routes.json/);
  });
});

describe('FR-008 role guard and property scope predicate', () => {
  it('TC-FR-008-APP-13 an admin-only contract route answers 403 FORBIDDEN_ROLE to landlord and tenant', async () => {
    const admin = await login(h, (await createUser(h.fixtures, 'admin')).email);
    const landlord = await login(h, (await createUser(h.fixtures, 'landlord', { grants: ['PROP-001'] })).email);
    const tenant = await login(h, (await createUser(h.fixtures, 'tenant')).email);
    expect((await get(h, '/v1/audit-log', { Cookie: admin.cookie })).status).toBe(200);
    await expectProblem(await get(h, '/v1/audit-log', { Cookie: landlord.cookie }), 403, 'FORBIDDEN_ROLE');
    await expectProblem(await get(h, '/v1/audit-log', { Cookie: tenant.cookie }), 403, 'FORBIDDEN_ROLE');
    await expectProblem(await get(h, '/v1/audit-log'), 401, 'SESSION_INVALID');
  });

  it('TC-FR-008-APP-14 the staff predicate limits reads and writes to current grants in the same SQL', async () => {
    await ensureProperty(h.fixtures, 'PROP-APP-C');
    const landlord = await createUser(h.fixtures, 'landlord', { grants: ['PROP-APP-C'] });
    const admin = await createUser(h.fixtures, 'admin');
    const tenant = await createUser(h.fixtures, 'tenant');
    const visible = async (actor: { id: string; role: 'admin' | 'landlord' | 'tenant' }) => {
      const r = await h.database.db.execute<{ codes: string[] | null }>(sql`
        SELECT array_agg(property_code ORDER BY property_code) AS codes FROM property p
        WHERE ${staffPropertyPredicate({ userId: actor.id, role: actor.role }, sql`p.property_id`)}`);
      return r.rows[0].codes ?? [];
    };
    expect(await visible(landlord)).toEqual(['PROP-APP-C']);
    expect(await visible(admin)).toEqual(expect.arrayContaining(['PROP-001', 'PROP-APP-C']));
    expect(await visible(tenant)).toEqual([]);
    // Zero-change probe: an out-of-scope write through the predicate touches no row.
    const before = (await h.fixtures.query(`SELECT updated_at FROM property WHERE property_code='PROP-001'`)).rows[0].updated_at;
    const changed = await h.database.db.execute(sql`
      UPDATE property p SET updated_at = now() WHERE p.property_code = 'PROP-001'
        AND ${staffPropertyPredicate({ userId: landlord.id, role: 'landlord' }, sql`p.property_id`)} RETURNING p.property_id`);
    expect(changed.rows.length).toBe(0);
    expect((await h.fixtures.query(`SELECT updated_at FROM property WHERE property_code='PROP-001'`)).rows[0].updated_at).toEqual(before);
  });
});

describe('NFR-SEC-007 audit redaction and append-only privileges', () => {
  it('TC-NFR-SEC-007-APP-01 redaction masks credentials, tokens, cookies and personal contact fields at any depth', () => {
    const out = redact({
      password: 'p', password_hash: 'h', csrfToken: 'c', session_token: 't', Cookie: 'k', authorization: 'a', reset_token_hash: 'r',
      email: 'e@example.test', full_name: 'Name', contactPhone: '0917', nested: [{ token: 'x', status: 'active' }], propertyCode: 'PROP-001',
    }) as Record<string, unknown>;
    for (const k of ['password', 'password_hash', 'csrfToken', 'session_token', 'Cookie', 'authorization', 'reset_token_hash', 'email', 'full_name', 'contactPhone']) {
      expect(out[k]).toBe(REDACTED);
    }
    expect(out.nested).toEqual([{ token: REDACTED, status: 'active' }]);
    expect(out.propertyCode).toBe('PROP-001');
  });

  it('TC-NFR-SEC-007-APP-02 the app connection is lintel_app: audit rows insert redacted and never update or delete', async () => {
    const role = await h.database.db.execute<{ r: string }>(sql`SELECT current_user AS r`);
    expect(role.rows[0].r).toBe('lintel_app');
    const id = await writeAudit(h.database.db, { actorType: 'system', actorId: null, action: 'TEST_REDACTION',
      after: { password: PASSWORD, propertyCode: 'PROP-001' }, meta: { cookie: 'rt_session_dev=rt_s_abc' } });
    const row = (await h.fixtures.query('SELECT after_row, meta FROM audit_log WHERE id=$1', [id.toString()])).rows[0];
    expect(row.after_row).toEqual({ password: REDACTED, propertyCode: 'PROP-001' });
    expect(row.meta).toEqual({ cookie: REDACTED });
    await expect(h.database.db.execute(sql`UPDATE audit_log SET action = 'X' WHERE id = ${id}`)).rejects.toMatchObject({ cause: { code: '42501' } });
    await expect(h.database.db.execute(sql`DELETE FROM audit_log WHERE id = ${id}`)).rejects.toMatchObject({ cause: { code: '42501' } });
    expect(await count(h.fixtures, 'SELECT count(*) AS n FROM audit_log WHERE id=$1', [id.toString()])).toBe(1);
  });
});

describe('NFR-SEC-008 secret and log containment', () => {
  it('TC-NFR-SEC-008-APP-01 configuration requires env secrets and rejects a short SESSION_SECRET', () => {
    const base = { DATABASE_URL: 'postgresql://x', SESSION_SECRET: 'ab'.repeat(32), IP_HASH_SALT: 's', APP_ORIGIN: ORIGIN };
    expect(loadConfig(base).appOrigin).toBe(ORIGIN);
    expect(() => loadConfig({ ...base, SESSION_SECRET: 'replace-with-32-byte-random-hex' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, SESSION_SECRET: undefined })).toThrow(/SESSION_SECRET/);
    expect(() => loadConfig({ ...base, APP_ORIGIN: `${ORIGIN}/path` })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow(/https/);
    try {
      loadConfig({ ...base, SESSION_SECRET: 'zz' });
    } catch (e) {
      expect(String(e)).not.toContain('zz');
    }
  });
  it('TC-NFR-SEC-008-APP-02 the unhandled-error log line carries no driver message, SQL or parameters', async () => {
    const lines: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    try {
      await get(h, '/v1/__test/explode');
    } finally {
      console.error = original;
    }
    expect(lines.length).toBe(1);
    expect(lines[0]).toMatch(/^\[lintel\] unhandled Error on GET \/v1\/__test\/explode$/);
  });
});
