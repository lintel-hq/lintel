// Admin audit-log read (GET /v1/audit-log; FR-006, FR-008; BR-AUTH-15,
// NFR-SEC-007; security-privacy.md: audit reads are admin-only; contract
// AuditQuery). Rows page in reverse chronological order (created_at DESC,
// id DESC) with Link and X-Total-Count. The stored before/after snapshots and
// written: the writer already redacted them (core/audit.ts), and the session
// id, actor role and IP fingerprint are not part of AuditEntry.
//
// AuditQuery from/to are date-times with an offset, so they are compared as
// instants against created_at: from is inclusive and to exclusive (half-open
// [from, to)), a reviewable choice recorded in app/README.md. from later than
// to is 400 INVALID_INPUT on to (the ADR0020 D2 answer for history ranges);
// equal bounds give an empty page. actorId matches actor_id, which holds the
// acting user's UUID as text; system rows have a null actor and never match.
import { sql, type SQL } from 'drizzle-orm';
import type { Hono } from 'hono';
import { pageHeaders } from './admin-routes.ts';
import { mount, readQuery, respond, type Deps, type Env } from './http.ts';
import { problems } from './problem.ts';

type AuditQuery = { page: number; limit: number; from?: string; to?: string; actorId?: string };
type Row = {
  action: string; actor_type: 'user' | 'system'; actor_id: string | null; property_code: string | null; target_type: string | null;
  target_id: string | null; before_row: Record<string, unknown> | null; after_row: Record<string, unknown> | null; meta: Record<string, unknown>; created_at: string;
};

const ISO = (expr: SQL) => sql`to_char((${expr}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export function mountAuditLogRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps.database;

  mount(app, deps, 'GET', '/v1/audit-log', async c => {
    const q = readQuery<AuditQuery>(c);
    if (q.from !== undefined && q.to !== undefined && Date.parse(q.from) > Date.parse(q.to)) {
      throw problems.invalidInput('from is later than to.', [{ path: 'to', message: 'Must not be earlier than from' }]);
    }
    const conditions: SQL[] = [sql`TRUE`];
    if (q.from !== undefined) conditions.push(sql`a.created_at >= ${q.from}::timestamptz`);
    if (q.to !== undefined) conditions.push(sql`a.created_at < ${q.to}::timestamptz`);
    if (q.actorId !== undefined) conditions.push(sql`a.actor_id = ${q.actorId.toLowerCase()}`);
    const where = sql.join(conditions, sql` AND `);
    const from = sql`FROM audit_log a LEFT JOIN property p ON p.property_id = a.property_id`;
    const rows = await db.execute<Row>(sql`
      SELECT a.action, a.actor_type, a.actor_id, p.property_code, a.target_type, a.target_id, a.before_row, a.after_row, a.meta,
             ${ISO(sql`a.created_at`)} AS created_at
      ${from} WHERE ${where} ORDER BY a.created_at DESC, a.id DESC LIMIT ${q.limit} OFFSET ${(q.page - 1) * q.limit}`);
    const total = Number((await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n ${from} WHERE ${where}`)).rows[0].n);
    const items = rows.rows.map(r => ({
      action: r.action, actorType: r.actor_type, actorId: r.actor_id, propertyCode: r.property_code, targetType: r.target_type, targetCode: r.target_id,
      before: r.before_row, after: r.after_row, meta: r.meta, createdAt: r.created_at,
    }));
    return respond(c, { items, page: q.page, limit: q.limit, total }, 200, pageHeaders(c.req.path, q, total, { from: q.from, to: q.to, actorId: q.actorId }));
  });
}
