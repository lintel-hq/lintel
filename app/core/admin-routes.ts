// User and property-grant administration (FR-008; BR-AUTH-01/02/04/06/12/17;
// NFR-SEC-002/003/005; SR-16). Admin only by the routes.json role guard. The
// last active admin cannot be demoted or disabled (409 LAST_ADMIN). Role,
// status and grant changes revoke the target's live sessions in the same
// transaction (security-privacy.md: role/scope changes revoke or rotate).
//
// User and grant creation (contract 1.1.0, CK ruling 2026-10-17): a duplicate
// email or an existing grant is 409 DUPLICATE_RESOURCE naming the field. The
// unique key is the arbiter (INSERT ... ON CONFLICT DO NOTHING), so concurrent
// creates give one success and one 409. A new password passes the BR-AUTH-07
// policy (password-policy.ts) before it is hashed.
//
// Admin password reset (BR-AUTH-10; CK ruling 2026-10-17): issuing the
// 256-bit one-time token (15-minute TTL, only its SHA-256 stored) revokes every
// live session of the target in the same transaction. The raw token appears
// only in the response body, never in audit or logs.
import { sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { schemas } from '../../contracts/zod/index.ts';
import type { Tx } from './db.ts';
import { mount, readBody, readQuery, respond, type Deps, type Env } from './http.ts';
import { runIdempotent, type MutationOutcome } from './idempotency.ts';
import { HttpProblem, problems } from './problem.ts';
import { hashPassword } from './password.ts';
import { assertPasswordPolicy } from './password-policy.ts';
import { randomUUID } from 'node:crypto';
import { writeAudit } from './audit.ts';
import { RATE_LIMITS } from './rate-limit.ts';
import type { Role } from './scope.ts';
import { REVOKE, RESET_TOKEN_TTL_MINUTES, revokeUserSessions } from './session.ts';
import { newResetToken, sha256Hex } from './crypto.ts';

type PatchUser = { status?: 'active' | 'disabled'; role?: Role; tenantCode?: string };
type CreateUser = { email: string; password: string; role: Role; tenantCode?: string };
interface PageQuery { page: number; limit: number }

const userId = z.uuid();
const lastAdmin = () => new HttpProblem(409, 'LAST_ADMIN', 'The last active admin cannot be demoted or disabled.');

function pathUserId(c: Context<Env>): string {
  const parsed = userId.safeParse(c.req.param('id'));
  if (!parsed.success) throw problems.invalidInput('The user id is not a UUID.', [{ path: 'id', message: 'Invalid UUID' }]);
  return parsed.data;
}

function pathPropertyCode(c: Context<Env>): string {
  const parsed = schemas.PublicCode.safeParse(c.req.param('propertyCode'));
  if (!parsed.success) throw problems.invalidInput('The property code is not a public code.', [{ path: 'propertyCode', message: 'Invalid public code' }]);
  return parsed.data as string;
}

/** Offset pagination headers (wire-rules.md): Link with first/prev/next/last and X-Total-Count. */
export function pageHeaders(path: string, q: PageQuery, total: number, filters: Record<string, string | undefined> = {}): Record<string, string> {
  const last = Math.max(1, Math.ceil(total / q.limit));
  const kept = Object.entries(filters).filter(([, v]) => v !== undefined).map(([k, v]) => `&${encodeURIComponent(k)}=${encodeURIComponent(v as string)}`).join('');
  const link = (page: number, rel: string) => `<${path}?page=${page}&limit=${q.limit}${kept}>; rel="${rel}"`;
  const links = [link(1, 'first')];
  if (q.page > 1) links.push(link(Math.min(q.page - 1, last), 'prev'));
  if (q.page < last) links.push(link(q.page + 1, 'next'));
  links.push(link(last, 'last'));
  return { Link: links.join(', '), 'X-Total-Count': String(total) };
}

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

export function mountAdminRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps.database;

  // users/grants bucket, NFR-SEC-005 20/min, keyed by the authenticated admin.
  function limit(c: Context<Env>): void {
    const decision = deps.limiter.hit('usersGrants', c.get('actor').userId, RATE_LIMITS.usersGrants);
    if (!decision.ok) throw problems.rateLimited(decision.retryAfterSeconds);
  }

  mount(app, deps, 'POST', '/v1/auth/users', async c => {
    limit(c);
    const body = await readBody<CreateUser>(c);
    assertPasswordPolicy(body.password, body.email, 'password');
    const actor = c.get('actor');
    // Hash outside the transaction; the hash gate bounds concurrent work.
    const passwordHash = await hashPassword(body.password);
    const id = randomUUID();
    await db.transaction(async tx => {
      let tenantId: string | null = null;
      if (body.role === 'tenant') {
        // Secondary body codes resolve like path ids (BR-AUTH-05); admin scope is all properties.
        const tenant = await tx.execute<{ tenant_id: string }>(sql`SELECT tenant_id::text AS tenant_id FROM tenant WHERE tenant_code = ${body.tenantCode ?? ''}`);
        if (!tenant.rows[0]) throw problems.notFound();
        tenantId = tenant.rows[0].tenant_id;
      }
      const inserted = await tx.execute(sql`
        INSERT INTO app_user (id, email, password_hash, role, tenant_id, status)
        VALUES (${id}, ${body.email}, ${passwordHash}, ${body.role}, ${tenantId === null ? null : BigInt(tenantId)}, 'active')
        ON CONFLICT (email) DO NOTHING RETURNING id`);
      if (!inserted.rows.length) throw problems.duplicate('email', 'A user with this email already exists.');
      await writeAudit(tx, {
        actorType: 'user', actorId: actor.userId, actorRole: actor.role, sessionId: actor.sessionId,
        action: 'USER_CREATE', targetType: 'app_user', targetId: id,
        before: null, after: { role: body.role, status: 'active', tenantCode: body.role === 'tenant' ? body.tenantCode ?? null : null },
      });
    });
    return respond(c, { resultId: id, resource: 'user', code: 'CREATED' }, 201);
  });

  mount(app, deps, 'GET', '/v1/auth/users', async c => {
    limit(c);
    const q = readQuery<PageQuery>(c);
    const rows = await db.execute<{ id: string; email: string; role: Role; status: string; tenant_code: string | null; created_at: string; total: number }>(sql`
      SELECT u.id, u.email::text AS email, u.role, u.status, t.tenant_code,
             to_char(u.created_at AT TIME ZONE 'UTC', ${sql.raw(ISO)}) AS created_at, count(*) OVER ()::int AS total
      FROM app_user u LEFT JOIN tenant t ON t.tenant_id = u.tenant_id
      ORDER BY u.created_at, u.id
      LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`);
    const total = rows.rows[0]?.total ?? Number((await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM app_user`)).rows[0].n);
    const items = rows.rows.map(r => ({ id: r.id, email: r.email, role: r.role, status: r.status, tenantCode: r.tenant_code, createdAt: r.created_at }));
    return respond(c, { items, page: q.page, limit: q.limit, total }, 200, pageHeaders(c.req.path, q, total));
  });

  mount(app, deps, 'PATCH', '/v1/auth/users/{id}', async c => {
    limit(c);
    const id = pathUserId(c);
    const body = await readBody<PatchUser>(c);
    const actor = c.get('actor');
    const out = await runIdempotent(deps.database, {
      actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
      execute: tx => patchUser(tx, id, body),
    });
    return respond(c, out.body, out.status);
  });

  mount(app, deps, 'POST', '/v1/auth/users/{id}/password-reset', async c => {
    limit(c);
    const id = pathUserId(c);
    const actor = c.get('actor');
    const token = newResetToken();
    const issued = await db.transaction(async tx => {
      const updated = await tx.execute<{ expires_at: string }>(sql`
        UPDATE app_user SET reset_token_hash = ${sha256Hex(token)},
          reset_expires_at = now() + make_interval(mins => ${RESET_TOKEN_TTL_MINUTES}), updated_at = now()
        WHERE id = ${id}
        RETURNING to_char(reset_expires_at AT TIME ZONE 'UTC', ${sql.raw(ISO)}) AS expires_at`);
      if (!updated.rows[0]) throw problems.notFound();
      const revoked = await revokeUserSessions(tx, id, REVOKE.passwordReset);
      await writeAudit(tx, {
        actorType: 'user', actorId: actor.userId, actorRole: actor.role, sessionId: actor.sessionId,
        action: 'PASSWORD_RESET_ISSUE', targetType: 'app_user', targetId: id,
        meta: { revokedSessions: revoked, ttlMinutes: RESET_TOKEN_TTL_MINUTES },
      });
      return updated.rows[0].expires_at;
    });
    return respond(c, { userId: id, resetToken: token, expiresAt: issued });
  });

  mount(app, deps, 'GET', '/v1/auth/users/{id}/property-grants', async c => {
    limit(c);
    const id = pathUserId(c);
    const q = readQuery<PageQuery>(c);
    const exists = await db.execute(sql`SELECT 1 FROM app_user WHERE id = ${id}`);
    if (!exists.rows.length) throw problems.notFound();
    const rows = await db.execute<{ property_code: string; granted_at: string; total: number }>(sql`
      SELECT p.property_code, to_char(a.granted_at AT TIME ZONE 'UTC', ${sql.raw(ISO)}) AS granted_at, count(*) OVER ()::int AS total
      FROM user_property_access a JOIN property p ON p.property_id = a.property_id
      WHERE a.user_id = ${id}
      ORDER BY a.granted_at, a.property_id
      LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`);
    const total = rows.rows[0]?.total
      ?? Number((await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM user_property_access WHERE user_id = ${id}`)).rows[0].n);
    const items = rows.rows.map(r => ({ userId: id, propertyCode: r.property_code, grantedAt: r.granted_at }));
    return respond(c, { items, page: q.page, limit: q.limit, total }, 200, pageHeaders(c.req.path, q, total));
  });

  mount(app, deps, 'POST', '/v1/auth/users/{id}/property-grants', async c => {
    limit(c);
    const id = pathUserId(c);
    const body = await readBody<{ propertyCode: string }>(c);
    const actor = c.get('actor');
    const out = await runIdempotent(deps.database, {
      actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
      execute: async tx => {
        // Lock the grantee row so a concurrent role/status change serializes with the grant.
        const user = await tx.execute(sql`SELECT id FROM app_user WHERE id = ${id} FOR UPDATE`);
        if (!user.rows.length) throw problems.notFound();
        const property = await tx.execute<{ property_id: string }>(sql`SELECT property_id::text AS property_id FROM property WHERE property_code = ${body.propertyCode}`);
        if (!property.rows[0]) throw problems.notFound();
        const propertyId = BigInt(property.rows[0].property_id);
        const added = await tx.execute<{ granted_at: string }>(sql`
          INSERT INTO user_property_access (user_id, property_id, granted_by) VALUES (${id}, ${propertyId}, ${actor.userId})
          ON CONFLICT ON CONSTRAINT pk_user_property_access DO NOTHING
          RETURNING to_char(granted_at AT TIME ZONE 'UTC', ${sql.raw(ISO)}) AS granted_at`);
        if (!added.rows[0]) throw problems.duplicate('propertyCode', 'The user already holds a grant for this property.');
        const revoked = await revokeAll(tx, id);
        return {
          result: { resultId: `${id}/${body.propertyCode}`, resource: 'property_grant', code: 'CREATED' },
          status: 201,
          audit: {
            action: 'GRANT_CREATE', targetType: 'user_property_access', targetId: `${id}/${body.propertyCode}`, propertyId,
            before: null, after: { userId: id, propertyCode: body.propertyCode, grantedBy: actor.userId, grantedAt: added.rows[0].granted_at },
            meta: { revokedSessions: revoked },
          },
        } satisfies MutationOutcome;
      },
    });
    return respond(c, out.body, out.status);
  });

  mount(app, deps, 'DELETE', '/v1/auth/users/{id}/property-grants/{propertyCode}', async c => {
    limit(c);
    const id = pathUserId(c);
    const propertyCode = pathPropertyCode(c);
    const out = await runIdempotent(deps.database, {
      actor: c.get('actor'), method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body: null,
      execute: async tx => {
        // Lock the grantee row so a concurrent role/status change serializes with the revocation.
        const user = await tx.execute(sql`SELECT id FROM app_user WHERE id = ${id} FOR UPDATE`);
        if (!user.rows.length) throw problems.notFound();
        const removed = await tx.execute<{ property_id: string; granted_by: string | null; granted_at: string }>(sql`
          DELETE FROM user_property_access a USING property p
          WHERE a.property_id = p.property_id AND a.user_id = ${id} AND p.property_code = ${propertyCode}
          RETURNING a.property_id::text AS property_id, a.granted_by, to_char(a.granted_at AT TIME ZONE 'UTC', ${sql.raw(ISO)}) AS granted_at`);
        const row = removed.rows[0];
        if (!row) throw problems.notFound();
        const revoked = await revokeAll(tx, id);
        return {
          result: { resultId: `${id}/${propertyCode}`, resource: 'property_grant', code: 'UPDATED' },
          status: 200,
          audit: {
            action: 'GRANT_REVOKE', targetType: 'user_property_access', targetId: `${id}/${propertyCode}`, propertyId: BigInt(row.property_id),
            before: { userId: id, propertyCode, grantedBy: row.granted_by, grantedAt: row.granted_at }, after: null,
            meta: { revokedSessions: revoked },
          },
        } satisfies MutationOutcome;
      },
    });
    return respond(c, out.body, out.status);
  });
}

/** Revoke every live session of a user whose role, status or scope changed. */
async function revokeAll(tx: Tx, id: string): Promise<number> {
  const rows = await tx.execute(sql`
    UPDATE sessions SET revoked_at = now(), revoke_reason = ${REVOKE.accessChanged}
    WHERE user_id = ${id} AND revoked_at IS NULL RETURNING id`);
  return rows.rows.length;
}

async function patchUser(tx: Tx, id: string, body: PatchUser): Promise<MutationOutcome> {
  // Lock every active admin row in ascending id order before reading the
  // target, so two concurrent demotions cannot both see another active admin.
  await tx.execute(sql`SELECT id FROM app_user WHERE role = 'admin' AND status = 'active' ORDER BY id FOR UPDATE`);
  const found = await tx.execute<{ role: Role; status: 'active' | 'disabled'; tenant_id: string | null; tenant_code: string | null }>(sql`
    SELECT u.role, u.status, u.tenant_id::text AS tenant_id, t.tenant_code
    FROM app_user u LEFT JOIN tenant t ON t.tenant_id = u.tenant_id WHERE u.id = ${id} FOR UPDATE OF u`);
  const current = found.rows[0];
  if (!current) throw problems.notFound();

  const role = body.role ?? current.role;
  const status = body.status ?? current.status;
  let tenantId: string | null = role === 'tenant' ? current.tenant_id : null;
  let tenantCode: string | null = role === 'tenant' ? current.tenant_code : null;
  if (body.tenantCode !== undefined) {
    // Secondary body codes resolve like path ids (BR-AUTH-05); admin scope is all properties.
    const tenant = await tx.execute<{ tenant_id: string }>(sql`SELECT tenant_id::text AS tenant_id FROM tenant WHERE tenant_code = ${body.tenantCode}`);
    if (!tenant.rows[0]) throw problems.notFound();
    tenantId = tenant.rows[0].tenant_id;
    tenantCode = body.tenantCode;
  }
  if (role === 'tenant' && status === 'active' && tenantId === null) {
    throw problems.invalidInput('An active tenant account requires a linked tenantCode.', [
      { path: 'tenantCode', message: 'Required when activating a tenant account' },
    ]);
  }
  if (role === current.role && status === current.status && tenantId === current.tenant_id) {
    // wire-rules.md: a patch with no meaningful change fails validation.
    throw problems.invalidInput('The patch does not change the user.');
  }
  if (current.role === 'admin' && current.status === 'active' && (role !== 'admin' || status !== 'active')) {
    const others = await tx.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM app_user WHERE role = 'admin' AND status = 'active' AND id <> ${id}`);
    if (others.rows[0].n === 0) throw lastAdmin();
  }
  await tx.execute(sql`
    UPDATE app_user SET role = ${role}, status = ${status}, tenant_id = ${tenantId === null ? null : BigInt(tenantId)}, updated_at = now()
    WHERE id = ${id}`);
  const revoked = await revokeAll(tx, id);
  return {
    result: { resultId: id, resource: 'user', code: 'UPDATED' },
    status: 200,
    audit: {
      action: 'USER_UPDATE', targetType: 'app_user', targetId: id,
      before: { role: current.role, status: current.status, tenantCode: current.tenant_code },
      after: { role, status, tenantCode },
      meta: { revokedSessions: revoked },
    },
  };
}
