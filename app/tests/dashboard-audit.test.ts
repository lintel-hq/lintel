// FR-016 property dashboard and FR-006/FR-008 admin audit-log read on real
// PostgreSQL 16 (contract GET /v1/dashboard/summary with DashboardQuery,
// GET /v1/audit-log with AuditQuery; wire-rules.md: the dashboard's
// propertyCode is required and checked against the caller's current grants).
// Reviewable choices tested here are recorded in app/README.md: restricted
// spaces count rooms and bed spaces whose own state is restricted; audit
// from/to are instants, half-open [from, to); trigger-written audit rows
// expose the stored private numeric target id (a recorded gap).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createUser, ensureProperty, expectProblem, get, harness, login, nextIp, type Harness, type Session } from './helpers.ts';
import { rows, space, tenancy } from './ledger-fixtures.ts';

let h: Harness;
let admin: Session;
let landlord: Session; // PROP-DB-A only
let tenant: Session;
let adminId: string;
const ACTOR = randomUUID();
let START: string; // database instant before this file's fixtures, to keep the trigger-row check to its own rows

const q = (text: string, params: unknown[] = []) => rows(h.fixtures, text, params);

beforeAll(async () => {
  h = harness();
  START = (await rows(h.fixtures, `SELECT to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS t`))[0].t;
  for (const code of ['PROP-DB-A', 'PROP-DB-B']) await ensureProperty(h.fixtures, code);
  // U-DB-A1: one room of capacity 4 with four clear beds.
  await space(h.fixtures, 'PROP-DB-A', 'U-DB-A1');
  // U-DB-A2: a restricted room (its two beds clear) and a clear room with one restricted bed.
  await q(`INSERT INTO rental_unit(property_id,unit_code) SELECT property_id,'U-DB-A2' FROM property WHERE property_code='PROP-DB-A'`);
  await q(`INSERT INTO room(unit_id,room_code,room_label,room_kind,capacity,restriction_state,restricted_at,restriction_reason)
    SELECT unit_id,'U-DB-A2-RX','Room X','bedroom',2,'restricted',now(),'Synthetic ceiling leak' FROM rental_unit WHERE unit_code='U-DB-A2'`);
  await q(`INSERT INTO room(unit_id,room_code,room_label,room_kind,capacity) SELECT unit_id,'U-DB-A2-RY','Room Y','bedroom',2 FROM rental_unit WHERE unit_code='U-DB-A2'`);
  await q(`INSERT INTO bed_space(room_id,space_code,space_label) SELECT room_id,'U-DB-A2-RX-B'||n,'B'||n FROM room, generate_series(1,2) n WHERE room_code='U-DB-A2-RX'`);
  await q(`INSERT INTO bed_space(room_id,space_code,space_label,restriction_state,restricted_at,restriction_reason)
    SELECT room_id,'U-DB-A2-RY-B1','B1','restricted',now(),'Synthetic broken frame' FROM room WHERE room_code='U-DB-A2-RY'`);
  await q(`INSERT INTO bed_space(room_id,space_code,space_label) SELECT room_id,'U-DB-A2-RY-B2','B2' FROM room WHERE room_code='U-DB-A2-RY'`);
  await space(h.fixtures, 'PROP-DB-B', 'U-DB-B1');
  // Stays: one current, one ended, one starting later; one current stay on PROP-DB-B.
  await tenancy(h.fixtures, 'TEN-DB-NOW', 'U-DB-A1-R1-B1');
  await tenancy(h.fixtures, 'TEN-DB-PAST', 'U-DB-A1-R1-B2', `current_date - 90`, 'T-TEN-DB-PAST', `current_date - 30`);
  await tenancy(h.fixtures, 'TEN-DB-LATER', 'U-DB-A1-R1-B3', `current_date + 10`);
  await tenancy(h.fixtures, 'TEN-DB-B', 'U-DB-B1-R1-B1');
  adminId = (await createUser(h.fixtures, 'admin')).id;
  admin = await login(h, (await createUser(h.fixtures, 'admin')).email);
  h.ip = nextIp();
  landlord = await login(h, (await createUser(h.fixtures, 'landlord', { grants: ['PROP-DB-A'] })).email);
  h.ip = nextIp();
  tenant = await login(h, (await createUser(h.fixtures, 'tenant')).email);
  // Each stay above opened a pending move-in inspection; the past stay's is performed.
  await q(`UPDATE inspection SET status='performed',performed_at=now(),performed_by=$1 WHERE inspection_code='INSP-IN-TEN-DB-PAST'`, [adminId]);
  // Maintenance: two pending tasks on PROP-DB-A (one overdue), one done, one pending on PROP-DB-B.
  await q(`INSERT INTO property_asset(asset_code,unit_id,room_id,asset_type,description) SELECT 'ASSET-DB-A',unit_id,room_id,'aircon','Synthetic aircon' FROM room WHERE room_code='U-DB-A1-R1'`);
  await q(`INSERT INTO property_asset(asset_code,unit_id,asset_type,description) SELECT 'ASSET-DB-B',unit_id,'sink','Synthetic sink' FROM rental_unit WHERE unit_code='U-DB-B1'`);
  for (const [code, asset, due, status] of [['TASK-DB-OVERDUE', 'ASSET-DB-A', 'current_date - 5', 'pending'], ['TASK-DB-LATER', 'ASSET-DB-A', 'current_date + 5', 'pending'],
    ['TASK-DB-DONE', 'ASSET-DB-A', 'current_date - 9', 'done'], ['TASK-DB-B', 'ASSET-DB-B', 'current_date', 'pending']] as const) {
    await q(`INSERT INTO upkeep_task(task_type,task_code,asset_id,due_date,status,completed_at,action_description)
      SELECT 'routine_maintenance',$1,asset_id,${due},$2,CASE WHEN $2='done' THEN now() END,'Synthetic maintenance' FROM property_asset WHERE asset_code=$3`, [code, status, asset]);
  }
  // Audit rows with fixed instants for one synthetic actor (UTC).
  for (const [action, at] of [['DB_AUDIT_1', '2026-03-01T00:00:00Z'], ['DB_AUDIT_2', '2026-03-01T12:00:00Z'], ['DB_AUDIT_3', '2026-03-02T00:00:00Z']]) {
    await q(`INSERT INTO audit_log(created_at,actor_type,actor_id,actor_role,session_id,action,target_type,target_id,property_id,before_row,after_row,ip_hash,meta)
      SELECT $1::timestamptz,'user',$2,'admin',gen_random_uuid(),$3,'tenancy','TEN-DB-NOW',property_id,'{"a":1}','{"a":2}','synthetic-ip-hash','{"k":"v"}'
      FROM property WHERE property_code='PROP-DB-A'`, [at, ACTOR, action]);
  }
});
afterAll(async () => { await h.close(); });
beforeEach(() => { h.ip = nextIp(); });

type Dashboard = { propertyCode: string; occupancy: { unitCode: string; capacity: number; occupants: number }[]; pendingInspections: number; pendingMaintenanceTasks: number; restrictedSpaces: number; billing: unknown };
/** Contract 1.10.0 (ADR0030 D7): a property with no bill reads zeros and no latest cycle. */
const NO_BILLS = { currency: 'PHP', outstandingBills: 0, outstandingCentavos: 0, overdueBills: 0, overdueCentavos: 0, latestCycle: null };
type AuditPage = { items: Record<string, unknown>[]; page: number; limit: number; total: number };

describe('FR-016 property dashboard (GET /v1/dashboard/summary)', () => {
  it('TC-FR-016-APP-01 a landlord reads the granted property: units in creation order with room capacity and current occupants, pending inspections and maintenance tasks, and restricted rooms and beds counted by their own state', async () => {
    const res = await get(h, '/v1/dashboard/summary?propertyCode=PROP-DB-A', { Cookie: landlord.cookie });
    expect(res.status).toBe(200);
    expect((await res.json()) as Dashboard).toEqual({
      propertyCode: 'PROP-DB-A',
      // Ended and not-yet-started stays are not occupants.
      occupancy: [{ unitCode: 'U-DB-A1', capacity: 4, occupants: 1 }, { unitCode: 'U-DB-A2', capacity: 4, occupants: 0 }],
      pendingInspections: 2, // move-in of TEN-DB-NOW and TEN-DB-LATER; the past stay's is performed; PROP-DB-B excluded
      pendingMaintenanceTasks: 2, // overdue and future pending; done and PROP-DB-B excluded
      restrictedSpaces: 2, // room U-DB-A2-RX and bed U-DB-A2-RY-B1; the clear beds under RX are not counted again
      billing: NO_BILLS,
    });
  });

  it('TC-FR-016-APP-02 an ungranted or unknown propertyCode is the same 404; a missing propertyCode is 400; a tenant is 403; an admin reads any property', async () => {
    const outside = await expectProblem(await get(h, '/v1/dashboard/summary?propertyCode=PROP-DB-B', { Cookie: landlord.cookie }), 404, 'NOT_FOUND');
    const unknown = await expectProblem(await get(h, '/v1/dashboard/summary?propertyCode=PROP-DB-NONE', { Cookie: landlord.cookie }), 404, 'NOT_FOUND');
    expect(outside.detail).toBe(unknown.detail);
    await expectProblem(await get(h, '/v1/dashboard/summary', { Cookie: landlord.cookie }), 400, 'INVALID_INPUT');
    await expectProblem(await get(h, '/v1/dashboard/summary?propertyCode=PROP-DB-A', { Cookie: tenant.cookie }), 403, 'FORBIDDEN_ROLE');
    await expectProblem(await get(h, '/v1/dashboard/summary?propertyCode=PROP-DB-A'), 401, 'SESSION_INVALID');
    const b = (await (await get(h, '/v1/dashboard/summary?propertyCode=PROP-DB-B', { Cookie: admin.cookie })).json()) as Dashboard;
    expect(b).toEqual({ propertyCode: 'PROP-DB-B', occupancy: [{ unitCode: 'U-DB-B1', capacity: 4, occupants: 1 }], pendingInspections: 1, pendingMaintenanceTasks: 1, restrictedSpaces: 0, billing: NO_BILLS });
  });
});

describe('FR-006 admin audit-log read (GET /v1/audit-log)', () => {
  it('TC-FR-006-APP-08 an admin pages audit rows newest-first (created_at DESC, id DESC) with Link and X-Total-Count; entries carry the contract fields only (no session, role or IP fingerprint)', async () => {
    const res = await get(h, `/v1/audit-log?actorId=${ACTOR}&limit=2`, { Cookie: admin.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-total-count')).toBe('3');
    expect(res.headers.get('link')).toContain(`rel="next"`);
    expect(res.headers.get('link')).toContain(`actorId=${ACTOR}`);
    const page = (await res.json()) as AuditPage;
    expect([page.page, page.limit, page.total]).toEqual([1, 2, 3]);
    expect(page.items[0]).toEqual({
      action: 'DB_AUDIT_3', actorType: 'user', actorId: ACTOR, propertyCode: 'PROP-DB-A', targetType: 'tenancy', targetCode: 'TEN-DB-NOW',
      before: { a: 1 }, after: { a: 2 }, meta: { k: 'v' }, createdAt: '2026-03-02T00:00:00.000Z',
    });
    expect(page.items.map(i => i.action)).toEqual(['DB_AUDIT_3', 'DB_AUDIT_2']);
    const two = (await (await get(h, `/v1/audit-log?actorId=${ACTOR}&limit=2&page=2`, { Cookie: admin.cookie })).json()) as AuditPage;
    expect(two.items.map(i => i.action)).toEqual(['DB_AUDIT_1']);
    await expectProblem(await get(h, '/v1/audit-log', { Cookie: landlord.cookie }), 403, 'FORBIDDEN_ROLE');
    await expectProblem(await get(h, '/v1/audit-log', { Cookie: tenant.cookie }), 403, 'FORBIDDEN_ROLE');
  });

  it('TC-FR-006-APP-09 from and to are instants with an offset, half-open [from, to): from is inclusive, to exclusive, offsets compare as instants; from later than to is 400 on to; equal bounds are empty; a bound without an offset is 400', async () => {
    const actions = async (query: string) => ((await (await get(h, `/v1/audit-log?actorId=${ACTOR}&${query}`, { Cookie: admin.cookie })).json()) as AuditPage).items.map(i => i.action);
    expect(await actions('from=2026-03-01T12:00:00Z&to=2026-03-02T00:00:00Z')).toEqual(['DB_AUDIT_2']);
    // 2026-03-01T20:00:00+08:00 is 12:00Z: the same instant, so inclusive.
    expect(await actions(`from=${encodeURIComponent('2026-03-01T20:00:00+08:00')}`)).toEqual(['DB_AUDIT_3', 'DB_AUDIT_2']);
    expect(await actions(`to=${encodeURIComponent('2026-03-01T20:00:00.001+08:00')}`)).toEqual(['DB_AUDIT_2', 'DB_AUDIT_1']);
    expect(await actions('from=2026-03-01T12:00:00Z&to=2026-03-01T12:00:00Z')).toEqual([]);
    const late = await expectProblem(await get(h, '/v1/audit-log?from=2026-03-02T00:00:00Z&to=2026-03-01T00:00:00Z', { Cookie: admin.cookie }), 400, 'INVALID_INPUT');
    expect(late.details).toEqual([{ path: 'to', message: 'Must not be earlier than from' }]);
    await expectProblem(await get(h, '/v1/audit-log?from=2026-03-01T00:00:00', { Cookie: admin.cookie }), 400, 'INVALID_INPUT');
    await expectProblem(await get(h, '/v1/audit-log?actorId=not-a-uuid', { Cookie: admin.cookie }), 400, 'INVALID_INPUT');
  });

  it('TC-FR-006-APP-10 rows written by database triggers are returned as stored: a system or user actor, the property, and the stored numeric target id (recorded gap)', async () => {
    const [t] = await rows(h.fixtures, `SELECT tenancy_id::text AS id FROM tenancy WHERE tenancy_code='TEN-DB-NOW'`);
    const all = (await (await get(h, `/v1/audit-log?limit=100&from=${START}`, { Cookie: admin.cookie })).json()) as AuditPage;
    const total = Number((await rows(h.fixtures, `SELECT count(*)::int AS n FROM audit_log WHERE created_at >= $1::timestamptz`, [START]))[0].n);
    expect(total).toBeLessThanOrEqual(100);
    expect(all.total).toBe(total);
    const assign = all.items.find(i => i.action === 'ASSIGN' && i.targetCode === t.id);
    expect(assign).toMatchObject({ actorType: 'system', actorId: null, propertyCode: 'PROP-DB-A', targetType: 'tenancy', before: null, after: null, meta: {} });
  });

  it('TC-FR-006-APP-11 (DEF-07) newest-first ordering breaks equal-timestamp ties by id DESC with stable pagination across pages', async () => {
    const tieActor = randomUUID();
    // Insert 5 rows: 1 older, 3 sharing the exact same created_at instant, and 1 newer.
    const fixtures: [string, string][] = [
      ['TIE_OLD', '2026-04-01T00:00:00Z'],
      ['TIE_A', '2026-04-02T12:00:00Z'],
      ['TIE_B', '2026-04-02T12:00:00Z'],
      ['TIE_C', '2026-04-02T12:00:00Z'],
      ['TIE_NEW', '2026-04-03T00:00:00Z'],
    ];
    for (const [action, at] of fixtures) {
      await q(`INSERT INTO audit_log(created_at,actor_type,actor_id,actor_role,session_id,action,target_type,target_id,property_id,ip_hash,meta)
        SELECT $1::timestamptz,'user',$2,'admin',gen_random_uuid(),$3,'tenancy','TEN-DB-NOW',property_id,'synthetic-ip-hash','{}'
        FROM property WHERE property_code='PROP-DB-A'`, [at, tieActor, action]);
    }
    const p1 = (await (await get(h, `/v1/audit-log?actorId=${tieActor}&limit=2&page=1`, { Cookie: admin.cookie })).json()) as AuditPage;
    const p2 = (await (await get(h, `/v1/audit-log?actorId=${tieActor}&limit=2&page=2`, { Cookie: admin.cookie })).json()) as AuditPage;
    const p3 = (await (await get(h, `/v1/audit-log?actorId=${tieActor}&limit=2&page=3`, { Cookie: admin.cookie })).json()) as AuditPage;
    expect([p1.total, p2.total, p3.total]).toEqual([5, 5, 5]);
    expect(p1.items.map(i => i.action)).toEqual(['TIE_NEW', 'TIE_C']);
    expect(p2.items.map(i => i.action)).toEqual(['TIE_B', 'TIE_A']);
    expect(p3.items.map(i => i.action)).toEqual(['TIE_OLD']);
  });
});
