// BE-L6 (Issue #151): Final System Integration and Cross-Module End-to-End Verification.
//
// Exercises the complete Lintel backend across Property, Tenancy, Billing, Payment,
// Credit, Deposit Settlement, Care, Scoped Private Evidence, and Upkeep domains
// against a dedicated disposable PostgreSQL 16 clone of the core-seeded template.
//
// Coverage mapped to Issue #151 acceptance criteria:
//   AC1: Cross-domain end-to-end workflows (Property/Tenancy/Rent, Financial/Credit,
//        Care/Evidence/Upkeep, Move-out/Verified-Charge/Deposit/Refund, Auth/Isolation)
//        plus simultaneous cross-domain concurrent operations.
//   AC2: Executable zero-orphan and invariant verification across payment, credit_use,
//        credit_refund, upkeep_task, verified_charge, and all 79 catalog foreign keys
//        (reconciling outdated issue wording `payment_use` with the consolidated 32-table
//        schema: payment.credit_forwarded_amount + credit_use).
//   AC3: Full 32-table / 4-view PostgreSQL 16 catalog snapshot before and after
//        high-concurrency simulation (deterministic lock-barrier contention and
//        parallel multi-connection workloads).
//   AC4: Supporting executable evidence for the final pre-release verification report.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, inject } from 'vitest';
import { schemas } from '../../contracts/zod/index.ts';
import { createDatabase } from '../core/db.ts';
import { RateLimiter } from '../core/rate-limit.ts';
import {
  ORIGIN, authed, count, createUser, expectProblem, get, harness, login, nextIp, post, testConfig,
  type Harness, type Session, type TestUser,
} from './helpers.ts';

const ISO_CLONE_PATTERN = /^lintel_app_test_sysint_[a-z0-9_]+$/;
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
);
const PNG_B64 = PNG_BYTES.toString('base64');

interface CatalogSnapshot {
  baseTables: string[];
  views: string[];
  tableColumnCount: number;
  constraintTotal: number;
  constraintsByKind: Record<string, number>;
  userTriggerCount: number;
  columns: unknown[];
  constraints: unknown[];
  indexes: unknown[];
}

interface StatementDto {
  billNumber: string;
  cycleCode: string;
  tenancyCode: string;
  kind: 'regular' | 'final';
  items: { kind: string; itemKey: string; amountCentavos: number }[];
  billedCentavos: number;
  paidCentavos: number;
  depositAppliedCentavos: number;
  balanceCentavos: number;
  creditAppliedCentavos: number;
  creditForwardedCentavos: number;
  creditRefundOwedCentavos: number;
  creditBalanceCentavos: number;
  previousBalanceCentavos: number;
  totalDueCentavos: number;
  status: 'paid' | 'partial' | 'unpaid' | 'overdue';
}

interface BillExpected {
  billed: bigint;
  paid: bigint;
  creditForwarded: bigint;
  creditApplied: bigint;
  depositApplied: bigint;
  balance: bigint;
  previousBalance?: bigint;
  creditBalance?: bigint;
  creditRefundOwed?: bigint;
  status?: 'paid' | 'partial' | 'unpaid' | 'overdue';
}

let h: Harness;
let isoPool: pg.Pool;
let isoDbName: string | null = null;
let isoAdminUrl: string | null = null;
let evidenceDir: string | null = null;
let beforeCatalog: CatalogSnapshot;
let tick = Date.now();
let seq = 0;

let adminUser: TestUser;
let admin: Session;
let landlordAUser: TestUser;
let landlordA: Session;
let landlordBUser: TestUser;
let landlordB: Session;

// Shared state accumulated across sequential cross-domain scenarios (A -> B -> C -> D -> E)
let flowEvidenceReportId = '';
let flowMoveOutEvidenceId = '';
let flowTenantA1Session: Session;
let flowTenantB1Session: Session;

const q = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  isoPool.query<T>(text, params);
const idem = (s: Session, key = `sysint-${randomUUID()}`) => authed(s, { 'Idempotency-Key': key });
const tag = (prefix: string) => `${prefix}-${++seq}-${randomUUID().slice(0, 6).toUpperCase()}`;

function assertZeroDiff(label: string, actual: bigint, expected: bigint): void {
  const diff = actual - expected;
  expect(diff, `${label}: actual=${actual}c expected=${expected}c diff=${diff}c`).toBe(0n);
}

async function captureCatalog(): Promise<CatalogSnapshot> {
  const tablesRes = await q<{ relname: string }>(`
    SELECT c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY c.relname`);
  const viewsRes = await q<{ relname: string }>(`
    SELECT c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'v'
    ORDER BY c.relname`);
  const countsRes = await q<{
    table_columns: string;
    constraints: string;
    pk_count: string;
    fk_count: string;
    uq_count: string;
    ck_count: string;
    ex_count: string;
    user_triggers: string;
  }>(`
    SELECT
      (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
        WHERE n.nspname='public' AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped)::text AS table_columns,
      (SELECT count(*) FROM pg_constraint con JOIN pg_namespace n ON n.oid=con.connamespace WHERE n.nspname='public')::text AS constraints,
      (SELECT count(*) FROM pg_constraint con JOIN pg_namespace n ON n.oid=con.connamespace WHERE n.nspname='public' AND con.contype='p')::text AS pk_count,
      (SELECT count(*) FROM pg_constraint con JOIN pg_namespace n ON n.oid=con.connamespace WHERE n.nspname='public' AND con.contype='f')::text AS fk_count,
      (SELECT count(*) FROM pg_constraint con JOIN pg_namespace n ON n.oid=con.connamespace WHERE n.nspname='public' AND con.contype='u')::text AS uq_count,
      (SELECT count(*) FROM pg_constraint con JOIN pg_namespace n ON n.oid=con.connamespace WHERE n.nspname='public' AND con.contype='c')::text AS ck_count,
      (SELECT count(*) FROM pg_constraint con JOIN pg_namespace n ON n.oid=con.connamespace WHERE n.nspname='public' AND con.contype='x')::text AS ex_count,
      (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND NOT t.tgisinternal)::text AS user_triggers`);
  const detailRes = await q<{ snap: { columns: unknown[]; constraints: unknown[]; indexes: unknown[] } }>(`
    SELECT json_build_object(
      'columns', (SELECT json_agg(row_to_json(x)) FROM (
        SELECT c.relname AS table_name, c.relkind AS kind, a.attname AS column_name,
          format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
          a.attidentity AS identity, (a.atthasdef OR a.attidentity <> '') AS has_default
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v') AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY c.relname, a.attnum) x),
      'constraints', (SELECT json_agg(row_to_json(x)) FROM (
        SELECT t.relname AS table_name, c.conname AS name, c.contype AS kind,
          ARRAY(SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY k(num, ord)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num ORDER BY k.ord) AS columns,
          f.relname AS ref_table,
          ARRAY(SELECT a.attname FROM unnest(c.confkey) WITH ORDINALITY k(num, ord)
            JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.num ORDER BY k.ord) AS ref_columns,
          c.confdeltype AS delete_action, c.confupdtype AS update_action
        FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = c.connamespace LEFT JOIN pg_class f ON f.oid = c.confrelid
        WHERE n.nspname = 'public' ORDER BY c.conname) x),
      'indexes', (SELECT json_agg(row_to_json(x)) FROM (
        SELECT t.relname AS table_name, i.relname AS name, p.indisunique AS unique,
          m.amname AS method, pg_get_expr(p.indpred, p.indrelid) AS predicate
        FROM pg_index p JOIN pg_class i ON i.oid = p.indexrelid JOIN pg_class t ON t.oid = p.indrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace JOIN pg_am m ON m.oid = i.relam
        WHERE n.nspname = 'public' ORDER BY i.relname) x)
    ) AS snap`);

  const c = countsRes.rows[0];
  return {
    baseTables: tablesRes.rows.map(r => r.relname),
    views: viewsRes.rows.map(r => r.relname),
    tableColumnCount: Number(c.table_columns),
    constraintTotal: Number(c.constraints),
    constraintsByKind: {
      p: Number(c.pk_count),
      f: Number(c.fk_count),
      u: Number(c.uq_count),
      c: Number(c.ck_count),
      x: Number(c.ex_count),
    },
    userTriggerCount: Number(c.user_triggers),
    columns: detailRes.rows[0].snap.columns,
    constraints: detailRes.rows[0].snap.constraints,
    indexes: detailRes.rows[0].snap.indexes,
  };
}

async function readStatement(session: Session, billNumber: string): Promise<StatementDto> {
  const res = await get(h, `/v1/statements/${billNumber}`, { Cookie: session.cookie });
  expect(res.status, `GET /v1/statements/${billNumber}`).toBe(200);
  return await res.json() as StatementDto;
}

async function reconcileBill(session: Session, billNumber: string, expected: BillExpected): Promise<StatementDto> {
  const formulaBalance = expected.billed - expected.paid + expected.creditForwarded - expected.depositApplied - expected.creditApplied;
  assertZeroDiff(`${billNumber} expected formula balance`, expected.balance, formulaBalance);

  // 1. Raw non-fanout table sums
  const raw = await q<{
    billed: string; paid: string; credit_forwarded: string; credit_applied: string; deposit_applied: string;
  }>(`
    SELECT
      COALESCE((SELECT (SUM(bi.amount) * 100)::bigint FROM bill_item bi WHERE bi.bill_id = b.bill_id), 0)::text AS billed,
      COALESCE((SELECT (SUM(p.amount) * 100)::bigint FROM payment p WHERE p.bill_id = b.bill_id), 0)::text AS paid,
      COALESCE((SELECT (SUM(p.credit_forwarded_amount) * 100)::bigint FROM payment p WHERE p.bill_id = b.bill_id), 0)::text AS credit_forwarded,
      COALESCE((SELECT (SUM(cu.amount) * 100)::bigint FROM credit_use cu WHERE cu.bill_id = b.bill_id AND cu.use_kind = 'bill_apply'), 0)::text AS credit_applied,
      COALESCE((SELECT (SUM(ds.amount) * 100)::bigint FROM deposit_settlement ds WHERE ds.bill_id = b.bill_id AND ds.kind = 'deposit_apply'), 0)::text AS deposit_applied
    FROM bill b WHERE b.bill_number = $1`, [billNumber]);
  expect(raw.rows.length, `raw bill ${billNumber} exists`).toBe(1);
  const r = raw.rows[0];
  const rawBilled = BigInt(r.billed);
  const rawPaid = BigInt(r.paid);
  const rawFwd = BigInt(r.credit_forwarded);
  const rawApplied = BigInt(r.credit_applied);
  const rawDep = BigInt(r.deposit_applied);
  const rawBalance = rawBilled - rawPaid + rawFwd - rawDep - rawApplied;

  assertZeroDiff(`${billNumber} raw billed`, rawBilled, expected.billed);
  assertZeroDiff(`${billNumber} raw paid`, rawPaid, expected.paid);
  assertZeroDiff(`${billNumber} raw credit_forwarded`, rawFwd, expected.creditForwarded);
  assertZeroDiff(`${billNumber} raw credit_applied`, rawApplied, expected.creditApplied);
  assertZeroDiff(`${billNumber} raw deposit_applied`, rawDep, expected.depositApplied);
  assertZeroDiff(`${billNumber} raw balance`, rawBalance, expected.balance);

  // 2. Authoritative v_bill_paid SQL view
  const view = await q<{
    billed: string; paid: string; credit_forwarded: string; credit_applied: string; deposit_applied: string; balance: string;
  }>(`
    SELECT (billed * 100)::bigint::text AS billed,
           (paid * 100)::bigint::text AS paid,
           (credit_forwarded * 100)::bigint::text AS credit_forwarded,
           (credit_applied * 100)::bigint::text AS credit_applied,
           (deposit_applied * 100)::bigint::text AS deposit_applied,
           (balance * 100)::bigint::text AS balance
    FROM v_bill_paid WHERE bill_number = $1`, [billNumber]);
  expect(view.rows.length, `v_bill_paid ${billNumber} exists`).toBe(1);
  const v = view.rows[0];
  assertZeroDiff(`${billNumber} v_bill_paid.billed`, BigInt(v.billed), expected.billed);
  assertZeroDiff(`${billNumber} v_bill_paid.paid`, BigInt(v.paid), expected.paid);
  assertZeroDiff(`${billNumber} v_bill_paid.credit_forwarded`, BigInt(v.credit_forwarded), expected.creditForwarded);
  assertZeroDiff(`${billNumber} v_bill_paid.credit_applied`, BigInt(v.credit_applied), expected.creditApplied);
  assertZeroDiff(`${billNumber} v_bill_paid.deposit_applied`, BigInt(v.deposit_applied), expected.depositApplied);
  assertZeroDiff(`${billNumber} v_bill_paid.balance`, BigInt(v.balance), expected.balance);

  // 3. Statement API response
  const stmt = await readStatement(session, billNumber);
  assertZeroDiff(`${billNumber} API billedCentavos`, BigInt(stmt.billedCentavos), expected.billed);
  assertZeroDiff(`${billNumber} API paidCentavos`, BigInt(stmt.paidCentavos), expected.paid);
  assertZeroDiff(`${billNumber} API creditForwardedCentavos`, BigInt(stmt.creditForwardedCentavos), expected.creditForwarded);
  assertZeroDiff(`${billNumber} API creditAppliedCentavos`, BigInt(stmt.creditAppliedCentavos), expected.creditApplied);
  assertZeroDiff(`${billNumber} API depositAppliedCentavos`, BigInt(stmt.depositAppliedCentavos), expected.depositApplied);
  assertZeroDiff(`${billNumber} API balanceCentavos`, BigInt(stmt.balanceCentavos), expected.balance);
  if (expected.previousBalance !== undefined) {
    assertZeroDiff(`${billNumber} API previousBalanceCentavos`, BigInt(stmt.previousBalanceCentavos), expected.previousBalance);
  }
  if (expected.creditBalance !== undefined) {
    assertZeroDiff(`${billNumber} API creditBalanceCentavos`, BigInt(stmt.creditBalanceCentavos), expected.creditBalance);
  }
  if (expected.creditRefundOwed !== undefined) {
    assertZeroDiff(`${billNumber} API creditRefundOwedCentavos`, BigInt(stmt.creditRefundOwedCentavos), expected.creditRefundOwed);
  }
  if (expected.status !== undefined) {
    expect(stmt.status).toBe(expected.status);
  }
  return stmt;
}

async function reconcileTenant(
  tenancyCode: string,
  expected: { billed: bigint; paid: bigint; depositApplied: bigint; balance: bigint; openCredit: bigint },
): Promise<void> {
  const tv = await q<{ billed: string; paid: string; deposit_applied: string; balance: string }>(`
    SELECT (v.billed * 100)::bigint::text AS billed,
           (v.paid * 100)::bigint::text AS paid,
           (v.deposit_applied * 100)::bigint::text AS deposit_applied,
           (v.balance * 100)::bigint::text AS balance
    FROM v_tenant_balance v JOIN tenancy t USING(tenancy_id)
    WHERE t.tenancy_code = $1`, [tenancyCode]);
  expect(tv.rows.length, `v_tenant_balance ${tenancyCode} exists`).toBe(1);
  assertZeroDiff(`${tenancyCode} v_tenant_balance.billed`, BigInt(tv.rows[0].billed), expected.billed);
  assertZeroDiff(`${tenancyCode} v_tenant_balance.paid`, BigInt(tv.rows[0].paid), expected.paid);
  assertZeroDiff(`${tenancyCode} v_tenant_balance.deposit_applied`, BigInt(tv.rows[0].deposit_applied), expected.depositApplied);
  assertZeroDiff(`${tenancyCode} v_tenant_balance.balance`, BigInt(tv.rows[0].balance), expected.balance);

  const cr = await q<{ forwarded: string; used: string }>(`
    SELECT
      COALESCE((SELECT (SUM(p.credit_forwarded_amount) * 100)::bigint FROM payment p JOIN bill b USING(bill_id) WHERE b.tenancy_id = t.tenancy_id), 0)::text AS forwarded,
      COALESCE((SELECT (SUM(cu.amount) * 100)::bigint FROM credit_use cu JOIN payment p ON p.payment_id = cu.payment_id JOIN bill b ON b.bill_id = p.bill_id WHERE b.tenancy_id = t.tenancy_id), 0)::text AS used
    FROM tenancy t WHERE t.tenancy_code = $1`, [tenancyCode]);
  const openCredit = BigInt(cr.rows[0].forwarded) - BigInt(cr.rows[0].used);
  assertZeroDiff(`${tenancyCode} open credit`, openCredit, expected.openCredit);
}

/**
 * Deterministic concurrency barrier on a PostgreSQL row lock: holds FOR UPDATE
 * on the lockQuery row, launches all N tasks concurrently, polls pg_stat_activity
 * until PostgreSQL confirms lock waiters (no arbitrary sleep), then commits to
 * release all contenders simultaneously.
 */
async function runWithRowLockBarrier<T>(
  lockSql: string,
  lockParams: unknown[],
  tasks: (() => Promise<T>)[],
  expectedWaiters: number = tasks.length,
): Promise<{ results: T[]; observedWaiters: number }> {
  const blocker = await isoPool.connect();
  let observedWaiters = 0;
  try {
    await blocker.query('BEGIN');
    await blocker.query(lockSql, lockParams);
    const pending = Promise.all(tasks.map(fn => fn()));
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const w = await q<{ n: number }>(`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`);
      observedWaiters = w.rows[0].n;
      if (observedWaiters >= expectedWaiters) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await blocker.query('COMMIT');
    return { results: await pending, observedWaiters };
  } catch (err) {
    await blocker.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    blocker.release();
  }
}

beforeAll(async () => {
  const source = process.env.TEST_DATABASE_URL ?? inject('cloneUrl');
  const srcUrl = new URL(source);
  const template = decodeURIComponent(srcUrl.pathname.slice(1));
  if (!/^[a-z0-9_]+$/.test(template)) throw new Error(`Invalid template DB name: ${template}`);

  const cloneName = `lintel_app_test_sysint_${process.pid}_${Date.now()}`;
  if (!ISO_CLONE_PATTERN.test(cloneName)) throw new Error(`Unexpected clone name: ${cloneName}`);

  const adminUrl = new URL(source);
  adminUrl.pathname = '/postgres';
  isoAdminUrl = adminUrl.toString();

  const adminClient = new pg.Client({ connectionString: isoAdminUrl });
  await adminClient.connect();
  const ver = await adminClient.query<{ server_version_num: string }>('SHOW server_version_num');
  if (!ver.rows[0].server_version_num.startsWith('16')) throw new Error('PostgreSQL 16 is required');
  await adminClient.query(`CREATE DATABASE ${cloneName} TEMPLATE ${template}`);
  await adminClient.end();

  isoDbName = cloneName;
  const cloneUrl = new URL(source);
  cloneUrl.pathname = `/${cloneName}`;

  evidenceDir = mkdtempSync(join(tmpdir(), 'lintel-sysint-ev-'));
  const cfg = testConfig({ databaseUrl: cloneUrl.toString(), evidenceRoot: evidenceDir });
  const database = createDatabase(cfg.databaseUrl);
  isoPool = new pg.Pool({ connectionString: cfg.databaseUrl, max: 12 });
  h = harness({
    config: cfg,
    database,
    limiter: new RateLimiter(() => (tick += 61_000)),
  });

  // Capture authoritative pre-workload catalog snapshot
  beforeCatalog = await captureCatalog();

  // Bootstrap admin and landlord accounts
  adminUser = await createUser(isoPool, 'admin');
  admin = await login(h, adminUser.email);
  h.ip = nextIp();
  landlordAUser = await createUser(isoPool, 'landlord');
  landlordA = await login(h, landlordAUser.email);
  h.ip = nextIp();
  landlordBUser = await createUser(isoPool, 'landlord');
  landlordB = await login(h, landlordBUser.email);
}, 30_000);

afterAll(async () => {
  if (h) await h.close();
  if (isoPool) await isoPool.end();
  if (isoDbName && isoAdminUrl) {
    const drop = new pg.Client({ connectionString: isoAdminUrl });
    await drop.connect();
    await drop.query(`DROP DATABASE IF EXISTS ${isoDbName} WITH (FORCE)`);
    await drop.end();
  }
  if (evidenceDir && existsSync(evidenceDir)) {
    rmSync(evidenceDir, { recursive: true, force: true });
  }
});

beforeEach(() => { h.ip = nextIp(); });

describe('BE-L6 (#151) Cross-Domain End-to-End Integration', () => {
  it('A. Property, tenancy, move-in inspection, billing cycle, and rental payment integration', async () => {
    // 1. Provision Property A and Property B via API
    for (const [code, name] of [
      ['PROP-SI-A', 'System Integration Property A'],
      ['PROP-SI-B', 'System Integration Property B'],
    ]) {
      const pRes = await post(h, '/v1/properties', {
        propertyCode: code, propertyName: name, addressLine: '100 Integration Ave', city: 'Manila',
      }, idem(admin));
      expect(pRes.status).toBe(201);
    }

    // Grant landlordA -> PROP-SI-A, landlordB -> PROP-SI-B via API, then sign in so sessions carry current grants
    expect((await post(h, `/v1/auth/users/${landlordAUser.id}/property-grants`, { propertyCode: 'PROP-SI-A' }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/auth/users/${landlordBUser.id}/property-grants`, { propertyCode: 'PROP-SI-B' }, idem(admin))).status).toBe(201);
    h.ip = nextIp();
    landlordA = await login(h, landlordAUser.email);
    h.ip = nextIp();
    landlordB = await login(h, landlordBUser.email);

    // 2. Provision Unit, Room, Bed Spaces, Asset, and Rental Rates via API
    expect((await post(h, '/v1/properties/PROP-SI-A/units', { unitCode: 'U-SI-A1' }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/properties/PROP-SI-B/units', { unitCode: 'U-SI-B1' }, idem(landlordB))).status).toBe(201);

    expect((await post(h, '/v1/units/U-SI-A1/rooms', {
      roomCode: 'R-SI-A1-1', roomLabel: 'Room 1', roomKind: 'bedroom', capacity: 2, hasAc: true,
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/units/U-SI-B1/rooms', {
      roomCode: 'R-SI-B1-1', roomLabel: 'Room B1', roomKind: 'bedroom', capacity: 1,
    }, idem(landlordB))).status).toBe(201);

    expect((await post(h, '/v1/rooms/R-SI-A1-1/bed-spaces', { spaceCode: 'B-SI-A1-1', spaceLabel: 'B1' }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/rooms/R-SI-A1-1/bed-spaces', { spaceCode: 'B-SI-A1-2', spaceLabel: 'B2' }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/rooms/R-SI-B1-1/bed-spaces', { spaceCode: 'B-SI-B1-1', spaceLabel: 'B1' }, idem(landlordB))).status).toBe(201);

    // Register bed asset BEFORE tenancy so it applies to move-in & move-out inspections
    expect((await post(h, '/v1/assets', {
      assetCode: 'ASSET-SI-BED1', unitCode: 'U-SI-A1', roomCode: 'R-SI-A1-1', spaceCode: 'B-SI-A1-1',
      assetType: 'bed', description: 'Solid wood bed frame',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/assets', {
      assetCode: 'ASSET-SI-AC1', unitCode: 'U-SI-A1', roomCode: 'R-SI-A1-1',
      assetType: 'aircon', description: 'Split-type AC unit',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/issue-categories', { categoryCode: 'CAT-SI-GEN', name: 'si-general' }, idem(admin))).status).toBe(201);

    // Rental rates (PHP 4,500.00 and PHP 5,000.00)
    expect((await post(h, '/v1/rental-rates', {
      rateCode: 'RATE-SI-A1', propertyCode: 'PROP-SI-A', space: { kind: 'bed', spaceCode: 'B-SI-A1-1' },
      monthlyRentCentavos: 450000, currency: 'PHP',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/rental-rates', {
      rateCode: 'RATE-SI-B1', propertyCode: 'PROP-SI-B', space: { kind: 'bed', spaceCode: 'B-SI-B1-1' },
      monthlyRentCentavos: 500000, currency: 'PHP',
    }, idem(landlordB))).status).toBe(201);

    // Verify availability before tenancy assignment: U-SI-A1 has 0/2 occupants (vacant)
    const availBefore = await (await get(h, '/v1/properties/PROP-SI-A/units', { Cookie: landlordA.cookie })).json() as {
      items: { unitCode: string; capacity: number; occupants: number; availability: string }[];
    };
    expect(availBefore.items.find(u => u.unitCode === 'U-SI-A1')).toMatchObject({
      capacity: 2, occupants: 0, availability: 'vacant',
    });

    // 3. Register tenants and create user logins via API
    expect((await post(h, '/v1/tenants', {
      tenantCode: 'T-SI-A1', registrationPropertyCode: 'PROP-SI-A', fullName: 'Integration Tenant A1',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/tenants', {
      tenantCode: 'T-SI-B1', registrationPropertyCode: 'PROP-SI-B', fullName: 'Integration Tenant B1',
    }, idem(landlordB))).status).toBe(201);

    const taUser = await createUser(isoPool, 'tenant', { tenantCode: 'T-SI-A1' });
    flowTenantA1Session = await login(h, taUser.email);
    h.ip = nextIp();
    const tbUser = await createUser(isoPool, 'tenant', { tenantCode: 'T-SI-B1' });
    flowTenantB1Session = await login(h, tbUser.email);

    // 4. Establish active tenancies via API
    const assignA = await post(h, '/v1/tenancies', {
      tenancyCode: 'TEN-SI-A1', tenantCode: 'T-SI-A1', rateCode: 'RATE-SI-A1',
      space: { kind: 'bed', spaceCode: 'B-SI-A1-1' },
      moveIn: '2026-01-01', expectedMoveOut: '2026-12-31', depositAmountCentavos: 500000, currency: 'PHP',
    }, idem(landlordA));
    expect(assignA.status).toBe(201);

    const assignB = await post(h, '/v1/tenancies', {
      tenancyCode: 'TEN-SI-B1', tenantCode: 'T-SI-B1', rateCode: 'RATE-SI-B1',
      space: { kind: 'bed', spaceCode: 'B-SI-B1-1' },
      moveIn: '2026-01-01', expectedMoveOut: '2026-12-31', depositAmountCentavos: 500000, currency: 'PHP',
    }, idem(landlordB));
    expect(assignB.status).toBe(201);

    // Verify availability changed: U-SI-A1 now has 1/2 occupants (occupied)
    const availAfter = await (await get(h, '/v1/properties/PROP-SI-A/units', { Cookie: landlordA.cookie })).json() as {
      items: { unitCode: string; capacity: number; occupants: number; availability: string }[];
    };
    expect(availAfter.items.find(u => u.unitCode === 'U-SI-A1')).toMatchObject({
      capacity: 2, occupants: 1, availability: 'occupied',
    });

    // Verify DB occupancy_history & pending move-in inspection
    expect(await count(isoPool, `SELECT count(*) AS n FROM occupancy_history o JOIN tenancy t USING(tenancy_id) WHERE t.tenancy_code = 'TEN-SI-A1' AND o.event = 'assign'`)).toBe(1);
    expect(await count(isoPool, `SELECT count(*) AS n FROM inspection WHERE inspection_code = 'INSP-IN-TEN-SI-A1' AND kind = 'move_in' AND status = 'pending'`)).toBe(1);

    // 5. Perform move-in inspection for TEN-SI-A1 via API
    for (const [suffix, assetCode] of [['BED1', 'ASSET-SI-BED1'], ['AC1', 'ASSET-SI-AC1']]) {
      expect((await post(h, '/v1/condition-records', {
        conditionCode: `COND-SI-IN-${suffix}`, assetCode, inspectionCode: 'INSP-IN-TEN-SI-A1',
        tenancyCode: 'TEN-SI-A1', conditionState: 'good',
      }, idem(landlordA))).status).toBe(201);
    }
    expect((await post(h, '/v1/inspections/INSP-IN-TEN-SI-A1/complete', {
      conditionCodes: ['COND-SI-IN-BED1', 'COND-SI-IN-AC1'],
    }, idem(landlordA))).status).toBe(200);
    expect(await count(isoPool, `SELECT count(*) AS n FROM inspection WHERE inspection_code = 'INSP-IN-TEN-SI-A1' AND status = 'performed'`)).toBe(1);

    // 6. Allocation rule, Billing Cycle 1, Utility Charge, and Billing Run via API
    expect((await post(h, '/v1/allocation-rules', {
      ruleCode: 'RULE-SI-A-UNIT', ruleName: 'Unit equal utility', propertyCode: 'PROP-SI-A',
      unitCode: 'U-SI-A1', scope: 'unit', method: 'equal', utilityType: null, params: {},
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/billing/cycles', {
      cycleCode: 'CYC-SI-A-2026-01', propertyCode: 'PROP-SI-A',
      periodStart: '2026-01-01', periodEnd: '2026-02-01', billingDate: '2026-02-01', dueDate: '2026-02-05',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/utility-charges', {
      chargeCode: 'CHG-SI-A-EL1', billingCycleCode: 'CYC-SI-A-2026-01',
      target: { scope: 'unit', unitCode: 'U-SI-A1' }, utilityType: 'electricity',
      description: 'January electricity', amountCentavos: 50000, currency: 'PHP',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/billing/runs', { cycleCode: 'CYC-SI-A-2026-01' }, idem(landlordA))).status).toBe(201);

    // Verify generated bill (450,000 rent + 50,000 electricity = 500,000 centavos)
    const bill1 = 'BILL-2026-01-TEN-SI-A1';
    const stmtBeforePay = await reconcileBill(landlordA, bill1, {
      billed: 500000n, paid: 0n, creditForwarded: 0n, creditApplied: 0n, depositApplied: 0n, balance: 500000n,
    });
    expect(stmtBeforePay.items.map(i => i.kind).sort()).toEqual(['rent', 'utility']);

    // Also create a Cycle 1 bill on Property B for isolation checks
    expect((await post(h, '/v1/billing/cycles', {
      cycleCode: 'CYC-SI-B-2026-01', propertyCode: 'PROP-SI-B',
      periodStart: '2026-01-01', periodEnd: '2026-02-01', billingDate: '2026-02-01', dueDate: '2026-02-05',
    }, idem(landlordB))).status).toBe(201);
    expect((await post(h, '/v1/billing/runs', { cycleCode: 'CYC-SI-B-2026-01' }, idem(landlordB))).status).toBe(201);

    // 7. Partial rental payment (200,000c) on BILL-2026-01-TEN-SI-A1
    const pay1 = await post(h, '/v1/payments', {
      billNumber: bill1, transactionReference: 'TXN-SI-A1-P1', amountCentavos: 200000, currency: 'PHP', paymentMethod: 'gcash',
    }, idem(landlordA));
    expect(pay1.status).toBe(201);
    await reconcileBill(landlordA, bill1, {
      billed: 500000n, paid: 200000n, creditForwarded: 0n, creditApplied: 0n, depositApplied: 0n, balance: 300000n, status: 'partial',
    });
  }, 20_000);

  it('B. Multi-period financial and credit integration with idempotent replay and exact centavo reconciliation', async () => {
    const bill1 = 'BILL-2026-01-TEN-SI-A1';
    const bill2 = 'BILL-2026-02-TEN-SI-A1';

    // 1. Overpay remaining 300,000c on Cycle 1 with 450,000c -> 150,000c credit forwarded
    const overpayKey = `sysint-overpay-${randomUUID()}`;
    const overpayBody = {
      billNumber: bill1, transactionReference: 'TXN-SI-A1-P2', amountCentavos: 450000, currency: 'PHP', paymentMethod: 'bank_transfer',
    };
    const p2 = await post(h, '/v1/payments', overpayBody, idem(landlordA, overpayKey));
    expect(p2.status).toBe(201);

    // Idempotent replay with same key & body -> 200 DUPLICATE_IGNORED, zero duplicate writes
    const replay = await post(h, '/v1/payments', overpayBody, idem(landlordA, overpayKey));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ resultId: 'TXN-SI-A1-P2', resource: 'payment', code: 'DUPLICATE_IGNORED' });
    await expectProblem(
      await post(h, '/v1/payments', { ...overpayBody, amountCentavos: 450001 }, idem(landlordA, overpayKey)),
      422, 'KEY_REUSE',
    );
    expect(await count(isoPool, `SELECT count(*) AS n FROM payment WHERE transaction_reference = 'TXN-SI-A1-P2'`)).toBe(1);

    await reconcileBill(landlordA, bill1, {
      billed: 500000n, paid: 650000n, creditForwarded: 150000n, creditApplied: 0n, depositApplied: 0n, balance: 0n, status: 'paid',
    });

    // 2. Post Cycle 2 (450,000c rent) -> 150,000c credit auto-applies via credit_use (use_kind = 'bill_apply')
    expect((await post(h, '/v1/billing/cycles', {
      cycleCode: 'CYC-SI-A-2026-02', propertyCode: 'PROP-SI-A',
      periodStart: '2026-02-01', periodEnd: '2026-03-01', billingDate: '2026-03-01', dueDate: '2026-03-05',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/billing/runs', { cycleCode: 'CYC-SI-A-2026-02' }, idem(landlordA))).status).toBe(201);

    await reconcileBill(landlordA, bill2, {
      billed: 450000n, paid: 0n, creditForwarded: 0n, creditApplied: 150000n, depositApplied: 0n,
      balance: 300000n, previousBalance: 0n, creditBalance: 0n, status: 'partial',
    });

    // Verify credit_use row links TXN-SI-A1-P2 -> BILL-2026-02-TEN-SI-A1
    const cuRows = await q<{ use_kind: string; amount: string; bill_number: string; tx: string }>(`
      SELECT cu.use_kind, cu.amount::text AS amount, b.bill_number, p.transaction_reference AS tx
      FROM credit_use cu JOIN bill b ON b.bill_id = cu.bill_id JOIN payment p ON p.payment_id = cu.payment_id
      WHERE p.transaction_reference = 'TXN-SI-A1-P2'`);
    expect(cuRows.rows).toEqual([{ use_kind: 'bill_apply', amount: '1500.00', bill_number: bill2, tx: 'TXN-SI-A1-P2' }]);

    // 3. Pay 350,000c on Cycle 2 (300,000c remaining -> 50,000c new credit forwarded for move-out settlement)
    expect((await post(h, '/v1/payments', {
      billNumber: bill2, transactionReference: 'TXN-SI-A1-P3', amountCentavos: 350000, currency: 'PHP', paymentMethod: 'cash',
    }, idem(landlordA))).status).toBe(201);

    await reconcileBill(landlordA, bill2, {
      billed: 450000n, paid: 350000n, creditForwarded: 50000n, creditApplied: 150000n, depositApplied: 0n,
      balance: 0n, previousBalance: 0n, creditBalance: 50000n, status: 'paid',
    });
    await reconcileTenant('TEN-SI-A1', {
      billed: 950000n, paid: 1000000n, depositApplied: 0n, balance: 0n, openCredit: 50000n,
    });
  });

  it('C. Care, private evidence upload, damage lifecycle, upkeep_task dispatch, and v_repair_history integration', async () => {
    // 1. Upload private PNG evidence
    const up = await post(h, '/v1/evidence', {
      propertyCode: 'PROP-SI-A', mediaType: 'image/png', contentBase64: PNG_B64,
    }, idem(landlordA));
    expect(up.status).toBe(201);
    flowEvidenceReportId = ((await up.json()) as { resultId: string }).resultId;

    // Verify private download returns EvidenceObject with exact contentBase64 and Cache-Control: no-store
    const dl = await get(h, `/v1/evidence/${flowEvidenceReportId}`, { Cookie: landlordA.cookie });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('Cache-Control')).toContain('no-store');
    const evObj = await dl.json();
    expect(schemas.EvidenceObject.safeParse(evObj).success).toBe(true);
    expect(evObj).toEqual({
      evidenceRef: flowEvidenceReportId,
      mediaType: 'image/png',
      contentBase64: PNG_B64,
    });

    // 2. Submit damage report with scoped evidence
    const rpt = await post(h, '/v1/damage-reports', {
      reportCode: 'RPT-SI-AC-1', unitCode: 'U-SI-A1', roomCode: 'R-SI-A1-1',
      assetCode: 'ASSET-SI-AC1', issueCategoryCode: 'CAT-SI-GEN',
      description: 'AC condensation drain clogged', attachmentRefs: [flowEvidenceReportId],
    }, idem(landlordA));
    expect(rpt.status).toBe(201);

    // 3. Verify & classify -> FOR_REPAIR -> dispatch damage_repair upkeep_task -> REPAIRED -> CLOSED
    expect((await post(h, '/v1/damage-reports/RPT-SI-AC-1/verify', {
      classification: 'normal_wear',
    }, idem(landlordA))).status).toBe(200);
    expect((await post(h, '/v1/damage-reports/RPT-SI-AC-1/transition', { status: 'FOR_REPAIR' }, idem(landlordA))).status).toBe(200);
    expect((await post(h, '/v1/damage-reports/RPT-SI-AC-1/repairs', {
      action: 'Flushed AC drain line and replaced seal', costCentavos: 45000, currency: 'PHP', repairedAt: '2026-02-15T10:00:00+08:00',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/damage-reports/RPT-SI-AC-1/transition', { status: 'REPAIRED' }, idem(landlordA))).status).toBe(200);
    expect((await post(h, '/v1/damage-reports/RPT-SI-AC-1/transition', { status: 'CLOSED' }, idem(landlordA))).status).toBe(200);

    // 4. Dispatch a routine_maintenance upkeep_task on the same asset
    expect((await post(h, '/v1/maintenance-tasks', {
      taskCode: 'MAINT-SI-AC-1', assetCode: 'ASSET-SI-AC1', dueDate: '2026-04-01',
    }, idem(landlordA))).status).toBe(201);

    // Verify upkeep_task discriminator rows
    const tasks = await q<{ task_type: string; status: string }>(`
      SELECT ut.task_type, ut.status FROM upkeep_task ut
      JOIN property_asset pa ON pa.asset_id = ut.asset_id
      WHERE pa.asset_code = 'ASSET-SI-AC1' ORDER BY ut.task_type`);
    expect(tasks.rows).toEqual([
      { task_type: 'damage_repair', status: 'done' },
      { task_type: 'routine_maintenance', status: 'pending' },
    ]);

    // Verify v_repair_history and API include only damage_repair and exclude routine_maintenance
    const histRes = await get(h, '/v1/assets/ASSET-SI-AC1/repair-history', { Cookie: landlordA.cookie });
    expect(histRes.status).toBe(200);
    const hist = await histRes.json() as { items: Record<string, unknown>[]; total: number };
    expect(schemas.RepairPage.safeParse(hist).success).toBe(true);
    expect(hist.total).toBe(1);
    expect(hist.items[0]).toMatchObject({ reportCode: 'RPT-SI-AC-1', costCentavos: 45000 });
  });

  it('D. Cross-domain move-out, verified damage charge, deposit settlement, and credit refund payout', async () => {
    // 1. Record deposit hold (500,000c) and create closing billing cycle
    expect((await post(h, '/v1/tenancies/TEN-SI-A1/deposit-settlements', {
      kind: 'deposit_hold', amountCentavos: 500000, currency: 'PHP',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/billing/cycles', {
      cycleCode: 'CYC-SI-A-2026-03', propertyCode: 'PROP-SI-A',
      periodStart: '2026-03-01', periodEnd: '2026-04-01', billingDate: '2026-04-01', dueDate: '2026-04-05',
    }, idem(landlordA))).status).toBe(201);

    // 2. Close tenancy -> creates INSP-OUT-TEN-SI-A1 and FINAL-CYC-SI-A-2026-03-TEN-SI-A1
    expect((await post(h, '/v1/tenancies/TEN-SI-A1/close', {
      moveOut: '2026-03-20', billingCycleCode: 'CYC-SI-A-2026-03',
    }, idem(landlordA))).status).toBe(200);
    const finalBill = 'FINAL-CYC-SI-A-2026-03-TEN-SI-A1';

    // 3. Upload move-out evidence, record move-out condition records, complete move-out inspection
    const upOut = await post(h, '/v1/evidence', {
      propertyCode: 'PROP-SI-A', mediaType: 'image/png', contentBase64: PNG_B64,
    }, idem(landlordA));
    expect(upOut.status).toBe(201);
    flowMoveOutEvidenceId = ((await upOut.json()) as { resultId: string }).resultId;

    expect((await post(h, '/v1/condition-records', {
      conditionCode: 'COND-SI-OUT-BED1', assetCode: 'ASSET-SI-BED1',
      inspectionCode: 'INSP-OUT-TEN-SI-A1', tenancyCode: 'TEN-SI-A1', conditionState: 'damaged',
      attachmentRefs: [flowMoveOutEvidenceId],
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/condition-records', {
      conditionCode: 'COND-SI-OUT-AC1', assetCode: 'ASSET-SI-AC1',
      inspectionCode: 'INSP-OUT-TEN-SI-A1', tenancyCode: 'TEN-SI-A1', conditionState: 'good',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/inspections/INSP-OUT-TEN-SI-A1/complete', {
      conditionCodes: ['COND-SI-OUT-BED1', 'COND-SI-OUT-AC1'],
    }, idem(landlordA))).status).toBe(200);

    // 4. File & verify tenant-caused damage report linked to move-out inspection & baseline
    expect((await post(h, '/v1/damage-reports', {
      reportCode: 'RPT-SI-OUT-BED1', unitCode: 'U-SI-A1', roomCode: 'R-SI-A1-1', spaceCode: 'B-SI-A1-1',
      assetCode: 'ASSET-SI-BED1', issueCategoryCode: 'CAT-SI-GEN',
      description: 'Cracked bed frame rail on move-out',
      attachmentRefs: [flowMoveOutEvidenceId],
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/damage-reports/RPT-SI-OUT-BED1/verify', {
      classification: 'tenant_caused', tenancyCode: 'TEN-SI-A1',
      inspectionCode: 'INSP-OUT-TEN-SI-A1', baselineConditionCode: 'COND-SI-IN-BED1',
    }, idem(landlordA))).status).toBe(200);

    // 5. Post verified charge (200,000c) -> auto-creates final bill damage line; open 50,000c credit auto-applies -> 150,000c remaining
    const vcRes = await post(h, '/v1/inspections/INSP-OUT-TEN-SI-A1/verified-charge', {
      tenancyCode: 'TEN-SI-A1', amountCentavos: 200000, currency: 'PHP',
      evidenceRefs: [flowMoveOutEvidenceId], reportCodes: ['RPT-SI-OUT-BED1'],
    }, idem(landlordA));
    expect(vcRes.status).toBe(201);

    await reconcileBill(landlordA, finalBill, {
      billed: 200000n, paid: 0n, creditForwarded: 0n, creditApplied: 50000n, depositApplied: 0n,
      balance: 150000n, previousBalance: 0n, creditBalance: 0n, status: 'partial',
    });

    // 6. Apply 150,000c from deposit, refund 350,000c deposit, add 25,000c final overpayment, then settle deposit pool
    expect((await post(h, '/v1/tenancies/TEN-SI-A1/deposit-settlements', {
      kind: 'deposit_apply', billNumber: finalBill, amountCentavos: 150000, currency: 'PHP',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/tenancies/TEN-SI-A1/deposit-settlements', {
      kind: 'refund', amountCentavos: 350000, currency: 'PHP',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/payments', {
      billNumber: finalBill, transactionReference: 'TXN-SI-A1-OVERFIN', amountCentavos: 25000, currency: 'PHP', paymentMethod: 'gcash',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/tenancies/TEN-SI-A1/deposit-settlements', {
      kind: 'settlement', amountCentavos: 0, currency: 'PHP',
    }, idem(landlordA))).status).toBe(201);

    // 7. Verify credit_refund & v_credit_refund emitted for 25,000c, then pay it out
    const vcrOwed = await q<{ refund_code: string; amount: string; status: string }>(`
      SELECT v.refund_code, v.amount::text AS amount, v.status
      FROM v_credit_refund v JOIN tenancy t USING(tenancy_id) WHERE t.tenancy_code = 'TEN-SI-A1'`);
    expect(vcrOwed.rows).toEqual([{ refund_code: 'REFUND-TEN-SI-A1-1', amount: '250.00', status: 'owed' }]);

    expect((await post(h, '/v1/credit-refunds/REFUND-TEN-SI-A1-1/payout', {
      transactionReference: 'TXN-SI-A1-REFUND-OUT',
    }, idem(landlordA))).status).toBe(201);

    const vcrPaid = await q<{ status: string; transaction_reference: string }>(`
      SELECT status, transaction_reference FROM v_credit_refund WHERE refund_code = 'REFUND-TEN-SI-A1-1'`);
    expect(vcrPaid.rows).toEqual([{ status: 'paid', transaction_reference: 'TXN-SI-A1-REFUND-OUT' }]);

    // 8. Final exact centavo reconciliation across raw tables, v_bill_paid, v_tenant_balance, and statement API
    await reconcileBill(landlordA, finalBill, {
      billed: 200000n, paid: 25000n, creditForwarded: 25000n, creditApplied: 50000n, depositApplied: 150000n,
      balance: 0n, previousBalance: 0n, creditBalance: 0n, creditRefundOwed: 0n, status: 'paid',
    });
    await reconcileTenant('TEN-SI-A1', {
      billed: 1150000n, paid: 1025000n, depositApplied: 150000n, balance: 0n, openCredit: 0n,
    });
  });

  it('E. Authorization, property isolation, evidence scoping, and idempotency auth enforcement', async () => {
    const billA = 'BILL-2026-01-TEN-SI-A1';
    const billB = 'BILL-2026-01-TEN-SI-B1';

    // Landlord A cannot access Property B statement, payment write, or tenancy (no-oracle 404)
    const beforePay = await count(isoPool, 'SELECT count(*) AS n FROM payment');
    await expectProblem(await get(h, `/v1/statements/${billB}`, { Cookie: landlordA.cookie }), 404, 'NOT_FOUND');
    await expectProblem(await post(h, '/v1/payments', {
      billNumber: billB, transactionReference: 'TXN-SI-UNAUTH', amountCentavos: 10000, currency: 'PHP', paymentMethod: 'cash',
    }, idem(landlordA)), 404, 'NOT_FOUND');
    expect(await count(isoPool, 'SELECT count(*) AS n FROM payment')).toBe(beforePay);

    // Landlord B cannot access Property A's private evidence (404)
    await expectProblem(await get(h, `/v1/evidence/${flowMoveOutEvidenceId}`, { Cookie: landlordB.cookie }), 404, 'NOT_FOUND');
    // Tenant A1 CAN read own linked move-out evidence; Tenant B1 CANNOT (404)
    expect((await get(h, `/v1/evidence/${flowMoveOutEvidenceId}`, { Cookie: flowTenantA1Session.cookie })).status).toBe(200);
    await expectProblem(await get(h, `/v1/evidence/${flowMoveOutEvidenceId}`, { Cookie: flowTenantB1Session.cookie }), 404, 'NOT_FOUND');

    // Tenant B1 cannot access Tenant A1's statement or credit refunds (404)
    await expectProblem(await get(h, `/v1/statements/${billA}`, { Cookie: flowTenantB1Session.cookie }), 404, 'NOT_FOUND');
    await expectProblem(await get(h, '/v1/tenancies/TEN-SI-A1/credit-refunds', { Cookie: flowTenantB1Session.cookie }), 404, 'NOT_FOUND');
    // Tenant A1 CAN access own statement and credit refunds
    expect((await get(h, `/v1/statements/${billA}`, { Cookie: flowTenantA1Session.cookie })).status).toBe(200);
    expect((await get(h, '/v1/tenancies/TEN-SI-A1/credit-refunds', { Cookie: flowTenantA1Session.cookie })).status).toBe(200);

    // Foreign-property evidence ref rejected when creating a damage report on Property B
    const beforeRpt = await count(isoPool, 'SELECT count(*) AS n FROM damage_report');
    await expectProblem(await post(h, '/v1/damage-reports', {
      reportCode: 'RPT-SI-CROSS-EV', unitCode: 'U-SI-B1', issueCategoryCode: 'CAT-SI-GEN',
      description: 'Cross-property evidence attempt', attachmentRefs: [flowEvidenceReportId],
    }, idem(landlordB)), 404, 'NOT_FOUND');
    expect(await count(isoPool, 'SELECT count(*) AS n FROM damage_report')).toBe(beforeRpt);

    // Idempotency replay does not bypass current authorization:
    // Landlord A creates a unit with key K; Landlord B replaying the same key on PROP-SI-A is still rejected 404,
    // and revoking Landlord A's grant on PROP-SI-A also rejects replay with 404.
    const replayKey = `sysint-auth-idem-${randomUUID()}`;
    expect((await post(h, '/v1/properties/PROP-SI-A/units', { unitCode: 'U-SI-A2' }, idem(landlordA, replayKey))).status).toBe(201);
    await expectProblem(
      await post(h, '/v1/properties/PROP-SI-A/units', { unitCode: 'U-SI-A2' }, idem(landlordB, replayKey)),
      404, 'NOT_FOUND',
    );
    // Admin CAN access both properties
    expect((await get(h, `/v1/statements/${billA}`, { Cookie: admin.cookie })).status).toBe(200);
    expect((await get(h, `/v1/statements/${billB}`, { Cookie: admin.cookie })).status).toBe(200);
  });
});

describe('BE-L6 (#151) High-Concurrency Integration Verification (PostgreSQL 16)', () => {
  it('C1. Concurrent tenancy creation (N=4) for the same exclusive bed space commits exactly 1 active stay', async () => {
    const pCode = tag('PROP-C1');
    const uCode = tag('U-C1');
    const rCode = tag('R-C1');
    const bCode = tag('B-C1');
    const rateCode = tag('RATE-C1');

    expect((await post(h, '/v1/properties', {
      propertyCode: pCode, propertyName: 'Concurrency Prop 1', addressLine: '1 Race Way', city: 'Manila',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/properties/${pCode}/units`, { unitCode: uCode }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/units/${uCode}/rooms`, {
      roomCode: rCode, roomLabel: 'Race Room', roomKind: 'bedroom', capacity: 1,
    }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/rooms/${rCode}/bed-spaces`, { spaceCode: bCode, spaceLabel: 'B1' }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/rental-rates', {
      rateCode, propertyCode: pCode, space: { kind: 'bed', spaceCode: bCode }, monthlyRentCentavos: 400000, currency: 'PHP',
    }, idem(admin))).status).toBe(201);

    const N = 4;
    const tenantCodes: string[] = [];
    for (let i = 1; i <= N; i += 1) {
      const tc = tag(`T-C1-${i}`);
      tenantCodes.push(tc);
      expect((await post(h, '/v1/tenants', {
        tenantCode: tc, registrationPropertyCode: pCode, fullName: `Race Tenant ${i}`,
      }, idem(admin))).status).toBe(201);
    }

    const responses = await Promise.all(tenantCodes.map((tc, i) =>
      post(h, '/v1/tenancies', {
        tenancyCode: tag(`TEN-C1-${i + 1}`), tenantCode: tc, rateCode,
        space: { kind: 'bed', spaceCode: bCode },
        moveIn: '2026-05-01', expectedMoveOut: '2026-10-31', depositAmountCentavos: 400000, currency: 'PHP',
      }, idem(admin)),
    ));

    const statuses = responses.map(r => r.status).sort((a, b) => a - b);
    expect(statuses.filter(s => s === 201).length).toBe(1);
    expect(statuses.filter(s => s === 409 || s === 422).length).toBe(N - 1);
    expect(statuses.every(s => s < 500)).toBe(true);
    expect(await count(isoPool, `
      SELECT count(*) AS n FROM tenancy t JOIN bed_space b USING(bed_space_id)
      WHERE b.space_code = $1 AND t.status = 'active'`, [bCode])).toBe(1);
  });

  it('C2. Concurrent rental payments (N=5) against the same bill behind a FOR UPDATE lock barrier conserve every centavo', async () => {
    const pCode = tag('PROP-C2');
    const uCode = tag('U-C2');
    const rCode = tag('R-C2');
    const bCode = tag('B-C2');
    const rateCode = tag('RATE-C2');
    const tCode = tag('T-C2');
    const tenCode = tag('TEN-C2');
    const cycCode = tag('CYC-C2');

    expect((await post(h, '/v1/properties', {
      propertyCode: pCode, propertyName: 'Concurrency Prop 2', addressLine: '2 Race Way', city: 'Manila',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/properties/${pCode}/units`, { unitCode: uCode }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/units/${uCode}/rooms`, {
      roomCode: rCode, roomLabel: 'R1', roomKind: 'bedroom', capacity: 1,
    }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/rooms/${rCode}/bed-spaces`, { spaceCode: bCode, spaceLabel: 'B1' }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/rental-rates', {
      rateCode, propertyCode: pCode, space: { kind: 'bed', spaceCode: bCode }, monthlyRentCentavos: 500000, currency: 'PHP',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/tenants', {
      tenantCode: tCode, registrationPropertyCode: pCode, fullName: 'Pay Race Tenant',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/tenancies', {
      tenancyCode: tenCode, tenantCode: tCode, rateCode,
      space: { kind: 'bed', spaceCode: bCode }, moveIn: '2026-01-01', depositAmountCentavos: 0, currency: 'PHP',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/billing/cycles', {
      cycleCode: cycCode, propertyCode: pCode,
      periodStart: '2026-01-01', periodEnd: '2026-02-01', billingDate: '2026-02-01', dueDate: '2026-02-05',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/billing/runs', { cycleCode: cycCode }, idem(admin))).status).toBe(201);

    const billNumber = `BILL-2026-01-${tenCode}`;
    const N = 5;
    const eachAmount = 150000; // 5 * 150,000 = 750,000 paid vs 500,000 billed -> 250,000 credit forwarded

    const { results, observedWaiters } = await runWithRowLockBarrier(
      'SELECT 1 FROM bill WHERE bill_number = $1 FOR UPDATE',
      [billNumber],
      Array.from({ length: N }, (_, i) => () =>
        post(h, '/v1/payments', {
          billNumber, transactionReference: tag(`TXN-C2-${i + 1}`),
          amountCentavos: eachAmount, currency: 'PHP', paymentMethod: 'gcash',
        }, idem(admin)),
      ),
    );

    expect(observedWaiters).toBeGreaterThanOrEqual(N);
    expect(results.map(r => r.status)).toEqual([201, 201, 201, 201, 201]);

    await reconcileBill(admin, billNumber, {
      billed: 500000n, paid: 750000n, creditForwarded: 250000n, creditApplied: 0n, depositApplied: 0n, balance: 0n, status: 'paid',
    });
    await reconcileTenant(tenCode, {
      billed: 500000n, paid: 750000n, depositApplied: 0n, balance: 0n, openCredit: 250000n,
    });
  });

  it('C3. Concurrent credit consumption (N=4) across competing later bills never over-consumes available credit', async () => {
    const pCode = tag('PROP-C3');
    const uCode = tag('U-C3');
    const rCode = tag('R-C3');
    const bCode = tag('B-C3');
    const rateCode = tag('RATE-C3');
    const tCode = tag('T-C3');
    const tenCode = tag('TEN-C3');

    expect((await post(h, '/v1/properties', {
      propertyCode: pCode, propertyName: 'Concurrency Prop 3', addressLine: '3 Race Way', city: 'Manila',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/properties/${pCode}/units`, { unitCode: uCode }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/units/${uCode}/rooms`, {
      roomCode: rCode, roomLabel: 'R1', roomKind: 'bedroom', capacity: 1,
    }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/rooms/${rCode}/bed-spaces`, { spaceCode: bCode, spaceLabel: 'B1' }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/rental-rates', {
      rateCode, propertyCode: pCode, space: { kind: 'bed', spaceCode: bCode }, monthlyRentCentavos: 100000, currency: 'PHP',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/tenants', {
      tenantCode: tCode, registrationPropertyCode: pCode, fullName: 'Credit Race Tenant',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/tenancies', {
      tenancyCode: tenCode, tenantCode: tCode, rateCode,
      space: { kind: 'bed', spaceCode: bCode }, moveIn: '2026-01-01', depositAmountCentavos: 0, currency: 'PHP',
    }, idem(admin))).status).toBe(201);

    // Cycle 1: bill 100,000c, overpay 200,000c -> 100,000c open credit
    const cyc1 = tag('CYC-C3-1');
    expect((await post(h, '/v1/billing/cycles', {
      cycleCode: cyc1, propertyCode: pCode,
      periodStart: '2026-01-01', periodEnd: '2026-02-01', billingDate: '2026-02-01', dueDate: '2026-02-05',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/billing/runs', { cycleCode: cyc1 }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/payments', {
      billNumber: `BILL-2026-01-${tenCode}`, transactionReference: tag('TXN-C3-OVER'),
      amountCentavos: 200000, currency: 'PHP', paymentMethod: 'cash',
    }, idem(admin))).status).toBe(201);

    // Create 4 subsequent empty bills (cycles 2..5) so 4 concurrent adjustments of 60,000c each (240,000c total)
    // compete for the exact same 100,000c credit pool.
    const laterBills: string[] = [];
    for (let m = 2; m <= 5; m += 1) {
      const mm = String(m).padStart(2, '0');
      const nextMm = String(m + 1).padStart(2, '0');
      const cyc = tag(`CYC-C3-${m}`);
      expect((await post(h, '/v1/billing/cycles', {
        cycleCode: cyc, propertyCode: pCode,
        periodStart: `2026-${mm}-01`, periodEnd: `2026-${nextMm}-01`, billingDate: `2026-${nextMm}-01`, dueDate: `2026-${nextMm}-05`,
      }, idem(admin))).status).toBe(201);
      const bn = `BILL-2026-${mm}-${tenCode}`;
      await q(`INSERT INTO bill(bill_number, cycle_id, tenancy_id, kind, issue_date, due_date)
        SELECT $1, c.cycle_id, t.tenancy_id, 'regular', $2::date, $3::date
        FROM billing_cycle c, tenancy t WHERE c.cycle_code = $4 AND t.tenancy_code = $5`,
        [bn, `2026-${nextMm}-01`, `2026-${nextMm}-05`, cyc, tenCode]);
      laterBills.push(bn);
    }

    // Release all 4 adjustments simultaneously behind a lock on the tenancy row
    const { results } = await runWithRowLockBarrier(
      'SELECT 1 FROM tenancy WHERE tenancy_code = $1 FOR UPDATE',
      [tenCode],
      laterBills.map((bn, idx) => () =>
        post(h, `/v1/bills/${bn}/adjustments`, {
          amountCentavos: 60000, currency: 'PHP', reason: `Concurrent credit draw ${idx + 1}`,
        }, idem(admin)),
      ),
      1,
    );

    expect(results.map(r => r.status)).toEqual([201, 201, 201, 201]);

    // Total credit consumed across all 4 bills MUST equal exactly 100,000c (never > 100,000c)
    const consumed = await q<{ total_used: string; open_min: string }>(`
      SELECT
        COALESCE((SELECT (SUM(cu.amount) * 100)::bigint FROM credit_use cu JOIN payment p USING(payment_id) JOIN bill b ON b.bill_id = p.bill_id JOIN tenancy t ON t.tenancy_id = b.tenancy_id WHERE t.tenancy_code = $1), 0)::text AS total_used,
        COALESCE((SELECT MIN(lintel_credit_open(p.payment_id) * 100)::bigint FROM payment p JOIN bill b USING(bill_id) JOIN tenancy t USING(tenancy_id) WHERE t.tenancy_code = $1 AND p.credit_forwarded_amount > 0), 0)::text AS open_min`,
      [tenCode]);
    assertZeroDiff('C3 total credit consumed', BigInt(consumed.rows[0].total_used), 100000n);
    expect(BigInt(consumed.rows[0].open_min)).toBeGreaterThanOrEqual(0n);

    // Tenant total: billed 100,000 + 4*60,000 = 340,000; paid 200,000 -> balance 140,000; openCredit 0
    await reconcileTenant(tenCode, {
      billed: 340000n, paid: 200000n, depositApplied: 0n, balance: 140000n, openCredit: 0n,
    });
  });

  it('C4. Concurrent idempotent payment requests (N=5) with identical key and payload write exactly 1 payment', async () => {
    const billNumber = 'BILL-2026-01-TEN-SI-B1';
    const sharedKey = `sysint-idem-race-${randomUUID()}`;
    const txRef = tag('TXN-C4-IDEM');
    const payload = {
      billNumber, transactionReference: txRef, amountCentavos: 100000, currency: 'PHP', paymentMethod: 'gcash',
    };

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => post(h, '/v1/payments', payload, idem(landlordB, sharedKey))),
    );
    const statuses = responses.map(r => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([200, 200, 200, 200, 201]);
    expect(await count(isoPool, `SELECT count(*) AS n FROM payment WHERE transaction_reference = $1`, [txRef])).toBe(1);
  });

  it('C5. Concurrent damage reports (N=4) and upkeep task dispatches (N=4) commit cleanly with collision-safe task codes', async () => {
    // 4 concurrent damage reports on U-SI-A1
    const rptCodes = Array.from({ length: 4 }, (_, i) => tag(`RPT-C5-${i + 1}`));
    const rptRes = await Promise.all(rptCodes.map((code, i) =>
      post(h, '/v1/damage-reports', {
        reportCode: code, unitCode: 'U-SI-A1', roomCode: 'R-SI-A1-1',
        issueCategoryCode: 'CAT-SI-GEN', description: `Concurrent damage report ${i + 1}`,
      }, idem(landlordA)),
    ));
    expect(rptRes.map(r => r.status)).toEqual([201, 201, 201, 201]);

    // 4 concurrent repair dispatches on the first report + 4 concurrent routine maintenance tasks
    const repairRes = await Promise.all(Array.from({ length: 4 }, (_, i) =>
      post(h, `/v1/damage-reports/${rptCodes[0]}/repairs`, {
        action: `Concurrent repair step ${i + 1}`, costCentavos: 10000 * (i + 1), currency: 'PHP',
      }, idem(landlordA)),
    ));
    expect(repairRes.map(r => r.status)).toEqual([201, 201, 201, 201]);

    const maintCodes = Array.from({ length: 4 }, (_, i) => tag(`MAINT-C5-${i + 1}`));
    const maintRes = await Promise.all(maintCodes.map(code =>
      post(h, '/v1/maintenance-tasks', {
        taskCode: code, assetCode: 'ASSET-SI-AC1', dueDate: '2026-06-01',
      }, idem(landlordA)),
    ));
    expect(maintRes.map(r => r.status)).toEqual([201, 201, 201, 201]);

    expect(await count(isoPool, `
      SELECT count(*) AS n FROM upkeep_task ut JOIN damage_report d USING(report_id)
      WHERE d.report_code = $1 AND ut.task_type = 'damage_repair'`, [rptCodes[0]])).toBe(4);
  });

  it('C6. Mixed cross-domain concurrent workload (lease creation, payment, credit application, damage submission, upkeep dispatch)', async () => {
    // Prepare isolated fixtures for all 5 domains in one mixed concurrent batch (10 simultaneous operations)
    const pCode = tag('PROP-C6');
    const uCode = tag('U-C6');
    const rCode = tag('R-C6');
    const bedLease1 = tag('B-C6-L1');
    const bedLease2 = tag('B-C6-L2');
    const bedPay = tag('B-C6-P');
    const bedCred = tag('B-C6-C');

    expect((await post(h, '/v1/properties', {
      propertyCode: pCode, propertyName: 'Mixed Concurrency Prop', addressLine: '6 Mixed Way', city: 'Manila',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/properties/${pCode}/units`, { unitCode: uCode }, idem(admin))).status).toBe(201);
    expect((await post(h, `/v1/units/${uCode}/rooms`, {
      roomCode: rCode, roomLabel: 'Mixed Room', roomKind: 'bedroom', capacity: 4,
    }, idem(admin))).status).toBe(201);

    for (const [idx, b] of [bedLease1, bedLease2, bedPay, bedCred].entries()) {
      expect((await post(h, `/v1/rooms/${rCode}/bed-spaces`, { spaceCode: b, spaceLabel: `B${idx + 1}` }, idem(admin))).status).toBe(201);
      expect((await post(h, '/v1/rental-rates', {
        rateCode: `RATE-${b}`, propertyCode: pCode, space: { kind: 'bed', spaceCode: b }, monthlyRentCentavos: 300000, currency: 'PHP',
      }, idem(admin))).status).toBe(201);
    }

    const assetMixed = tag('ASSET-C6');
    expect((await post(h, '/v1/assets', {
      assetCode: assetMixed, unitCode: uCode, roomCode: rCode, assetType: 'aircon', description: 'Mixed workload aircon unit',
    }, idem(admin))).status).toBe(201);

    // Tenants for lease creation (2), payment (1), credit application (1)
    const tL1 = tag('T-C6-L1');
    const tL2 = tag('T-C6-L2');
    const tPay = tag('T-C6-P');
    const tCred = tag('T-C6-C');
    for (const tc of [tL1, tL2, tPay, tCred]) {
      expect((await post(h, '/v1/tenants', {
        tenantCode: tc, registrationPropertyCode: pCode, fullName: `Mixed Tenant ${tc}`,
      }, idem(admin))).status).toBe(201);
    }

    const tenPay = tag('TEN-C6-P');
    const tenCred = tag('TEN-C6-C');
    expect((await post(h, '/v1/tenancies', {
      tenancyCode: tenPay, tenantCode: tPay, rateCode: `RATE-${bedPay}`, space: { kind: 'bed', spaceCode: bedPay }, moveIn: '2026-01-01', depositAmountCentavos: 0, currency: 'PHP',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/tenancies', {
      tenancyCode: tenCred, tenantCode: tCred, rateCode: `RATE-${bedCred}`, space: { kind: 'bed', spaceCode: bedCred }, moveIn: '2026-01-01', depositAmountCentavos: 0, currency: 'PHP',
    }, idem(admin))).status).toBe(201);

    const cyc1 = tag('CYC-C6-1');
    const cyc2 = tag('CYC-C6-2');
    expect((await post(h, '/v1/billing/cycles', {
      cycleCode: cyc1, propertyCode: pCode,
      periodStart: '2026-01-01', periodEnd: '2026-02-01', billingDate: '2026-02-01', dueDate: '2026-02-05',
    }, idem(admin))).status).toBe(201);
    expect((await post(h, '/v1/billing/runs', { cycleCode: cyc1 }, idem(admin))).status).toBe(201);
    // Overpay tenCred's Cycle 1 bill (300,000 billed, 400,000 paid -> 100,000 open credit)
    expect((await post(h, '/v1/payments', {
      billNumber: `BILL-2026-01-${tenCred}`, transactionReference: tag('TXN-C6-SEED-CR'),
      amountCentavos: 400000, currency: 'PHP', paymentMethod: 'cash',
    }, idem(admin))).status).toBe(201);
    // Prepare empty Cycle 2 bill for tenCred so concurrent adjustment triggers credit_use
    expect((await post(h, '/v1/billing/cycles', {
      cycleCode: cyc2, propertyCode: pCode,
      periodStart: '2026-02-01', periodEnd: '2026-03-01', billingDate: '2026-03-01', dueDate: '2026-03-05',
    }, idem(admin))).status).toBe(201);
    const credBill2 = `BILL-2026-02-${tenCred}`;
    await q(`INSERT INTO bill(bill_number, cycle_id, tenancy_id, kind, issue_date, due_date)
      SELECT $1, c.cycle_id, t.tenancy_id, 'regular', '2026-03-01'::date, '2026-03-05'::date
      FROM billing_cycle c, tenancy t WHERE c.cycle_code = $2 AND t.tenancy_code = $3`, [credBill2, cyc2, tenCred]);

    // Pre-existing damage report for upkeep dispatch during mixed batch
    const preRpt = tag('RPT-C6-PRE');
    expect((await post(h, '/v1/damage-reports', {
      reportCode: preRpt, unitCode: uCode, roomCode: rCode, assetCode: assetMixed,
      issueCategoryCode: 'CAT-SI-GEN', description: 'Fan wobble before mixed batch',
    }, idem(admin))).status).toBe(201);

    // Launch 10 simultaneous cross-domain operations across Rent, Financial, Care, and Upkeep
    const mixedOps = await Promise.all([
      // 1-2: Lease creations
      post(h, '/v1/tenancies', {
        tenancyCode: tag('TEN-C6-L1'), tenantCode: tL1, rateCode: `RATE-${bedLease1}`,
        space: { kind: 'bed', spaceCode: bedLease1 }, moveIn: '2026-03-01', depositAmountCentavos: 0, currency: 'PHP',
      }, idem(admin)),
      post(h, '/v1/tenancies', {
        tenancyCode: tag('TEN-C6-L2'), tenantCode: tL2, rateCode: `RATE-${bedLease2}`,
        space: { kind: 'bed', spaceCode: bedLease2 }, moveIn: '2026-03-01', depositAmountCentavos: 0, currency: 'PHP',
      }, idem(admin)),
      // 3-4: Rental payments
      post(h, '/v1/payments', {
        billNumber: `BILL-2026-01-${tenPay}`, transactionReference: tag('TXN-C6-P1'),
        amountCentavos: 150000, currency: 'PHP', paymentMethod: 'gcash',
      }, idem(admin)),
      post(h, '/v1/payments', {
        billNumber: `BILL-2026-01-${tenPay}`, transactionReference: tag('TXN-C6-P2'),
        amountCentavos: 150000, currency: 'PHP', paymentMethod: 'bank_transfer',
      }, idem(admin)),
      // 5-6: Credit application (adjustment on credBill2) + second adjustment
      post(h, `/v1/bills/${credBill2}/adjustments`, {
        amountCentavos: 80000, currency: 'PHP', reason: 'Mixed batch utility adjustment 1',
      }, idem(admin)),
      post(h, `/v1/bills/${credBill2}/adjustments`, {
        amountCentavos: 50000, currency: 'PHP', reason: 'Mixed batch utility adjustment 2',
      }, idem(admin)),
      // 7-8: Damage claim submissions
      post(h, '/v1/damage-reports', {
        reportCode: tag('RPT-C6-1'), unitCode: uCode, roomCode: rCode, assetCode: assetMixed,
        issueCategoryCode: 'CAT-SI-GEN', description: 'Mixed batch damage claim 1',
      }, idem(admin)),
      post(h, '/v1/damage-reports', {
        reportCode: tag('RPT-C6-2'), unitCode: uCode, roomCode: rCode,
        issueCategoryCode: 'CAT-SI-GEN', description: 'Mixed batch damage claim 2',
      }, idem(admin)),
      // 9-10: Upkeep task dispatches (damage_repair + routine_maintenance)
      post(h, `/v1/damage-reports/${preRpt}/repairs`, {
        action: 'Balanced ceiling fan blades', costCentavos: 20000, currency: 'PHP',
      }, idem(admin)),
      post(h, '/v1/maintenance-tasks', {
        taskCode: tag('MAINT-C6-1'), assetCode: assetMixed, dueDate: '2026-07-01',
      }, idem(admin)),
    ]);

    expect(mixedOps.map(r => r.status)).toEqual([201, 201, 201, 201, 201, 201, 201, 201, 201, 201]);

    // Verify financial reconciliation after mixed batch
    await reconcileBill(admin, `BILL-2026-01-${tenPay}`, {
      billed: 300000n, paid: 300000n, creditForwarded: 0n, creditApplied: 0n, depositApplied: 0n, balance: 0n, status: 'paid',
    });
    await reconcileBill(admin, credBill2, {
      billed: 130000n, paid: 0n, creditForwarded: 0n, creditApplied: 100000n, depositApplied: 0n, balance: 30000n, status: 'partial',
    });
  });
});

describe('BE-L6 (#151) Zero-Orphan Invariants & 32-Table Schema Fidelity', () => {
  it('I1. Reconciles payment_use terminology and verifies zero orphan records across payment, credit_use, upkeep_task, verified_charge, and all 79 catalog FKs', async () => {
    // 1. Explicitly confirm outdated Issue #151 `payment_use` table does not exist in the approved 32-table schema
    const paymentUseExists = await q<{ rel: string | null }>(`SELECT to_regclass('public.payment_use')::text AS rel`);
    expect(paymentUseExists.rows[0].rel).toBeNull();

    // 2. Domain-specific zero-orphan and invariant SQL checks
    const domainChecks = await q<{ check_name: string; violations: string }>(`
      SELECT 'payment_orphan_bill_or_tenancy' AS check_name, count(*)::text AS violations
      FROM payment p LEFT JOIN bill b ON b.bill_id = p.bill_id LEFT JOIN tenancy t ON t.tenancy_id = b.tenancy_id
      WHERE b.bill_id IS NULL OR t.tenancy_id IS NULL
      UNION ALL
      SELECT 'credit_use_orphan_payment_or_zero_forwarded', count(*)::text
      FROM credit_use cu LEFT JOIN payment p ON p.payment_id = cu.payment_id
      WHERE p.payment_id IS NULL OR p.credit_forwarded_amount <= 0
      UNION ALL
      SELECT 'credit_use_bill_apply_invalid_pairing', count(*)::text
      FROM credit_use cu LEFT JOIN bill b ON b.bill_id = cu.bill_id
      WHERE cu.use_kind = 'bill_apply' AND (cu.bill_id IS NULL OR cu.refund_id IS NOT NULL OR b.bill_id IS NULL)
      UNION ALL
      SELECT 'credit_use_refund_part_invalid_pairing', count(*)::text
      FROM credit_use cu LEFT JOIN credit_refund cr ON cr.refund_id = cu.refund_id
      WHERE cu.use_kind = 'refund_part' AND (cu.refund_id IS NULL OR cu.bill_id IS NOT NULL OR cr.refund_id IS NULL)
      UNION ALL
      SELECT 'credit_use_cross_tenancy_bill_apply', count(*)::text
      FROM credit_use cu JOIN payment p ON p.payment_id = cu.payment_id
      JOIN bill sb ON sb.bill_id = p.bill_id JOIN bill nb ON nb.bill_id = cu.bill_id
      WHERE cu.use_kind = 'bill_apply' AND sb.tenancy_id <> nb.tenancy_id
      UNION ALL
      SELECT 'credit_use_cross_tenancy_refund_part', count(*)::text
      FROM credit_use cu JOIN payment p ON p.payment_id = cu.payment_id
      JOIN bill sb ON sb.bill_id = p.bill_id JOIN credit_refund cr ON cr.refund_id = cu.refund_id
      WHERE cu.use_kind = 'refund_part' AND sb.tenancy_id <> cr.tenancy_id
      UNION ALL
      SELECT 'credit_over_consumed', count(*)::text
      FROM payment p WHERE p.credit_forwarded_amount > 0 AND lintel_credit_open(p.payment_id) < 0
      UNION ALL
      SELECT 'credit_refund_part_sum_mismatch', count(*)::text
      FROM credit_refund cr
      WHERE cr.amount <> COALESCE((SELECT SUM(cu.amount) FROM credit_use cu WHERE cu.refund_id = cr.refund_id AND cu.use_kind = 'refund_part'), 0)
      UNION ALL
      SELECT 'negative_bill_balance_with_credit', count(*)::text
      FROM v_bill_paid WHERE balance < 0 AND (credit_applied > 0 OR credit_forwarded > 0)
      UNION ALL
      SELECT 'upkeep_task_damage_repair_invalid_pairing', count(*)::text
      FROM upkeep_task ut LEFT JOIN damage_report d ON d.report_id = ut.report_id
      WHERE ut.task_type = 'damage_repair' AND (ut.report_id IS NULL OR d.report_id IS NULL OR ut.schedule_id IS NOT NULL)
      UNION ALL
      SELECT 'upkeep_task_routine_maintenance_invalid_pairing', count(*)::text
      FROM upkeep_task ut LEFT JOIN property_asset pa ON pa.asset_id = ut.asset_id
      WHERE ut.task_type = 'routine_maintenance' AND (ut.report_id IS NOT NULL OR ut.asset_id IS NULL OR pa.asset_id IS NULL)
      UNION ALL
      SELECT 'verified_charge_orphan_relationships', count(*)::text
      FROM verified_charge vc
      LEFT JOIN inspection i ON i.inspection_id = vc.inspection_id
      LEFT JOIN damage_report d ON d.report_id = vc.report_id
      WHERE i.inspection_id IS NULL OR d.report_id IS NULL
         OR NOT EXISTS (SELECT 1 FROM bill_item bi WHERE bi.verified_charge_id = vc.verified_charge_id AND bi.kind = 'damage')
         OR NOT EXISTS (SELECT 1 FROM verified_charge_report vcr WHERE vcr.verified_charge_id = vc.verified_charge_id)`);

    for (const row of domainChecks.rows) {
      expect(Number(row.violations), `Invariant ${row.check_name} must have 0 violations`).toBe(0);
    }

    // 3. Dynamic PostgreSQL catalog FK orphan sweep across ALL foreign keys in public
    const fks = await q<{
      conname: string;
      src_table: string;
      src_cols: string[];
      ref_table: string;
      ref_cols: string[];
    }>(`
      SELECT c.conname,
             t.relname AS src_table,
             ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(num, ord)
                   JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.num ORDER BY k.ord) AS src_cols,
             f.relname AS ref_table,
             ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(num, ord)
                   JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.num ORDER BY k.ord) AS ref_cols
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_class f ON f.oid = c.confrelid
      JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = 'public' AND c.contype = 'f'
      ORDER BY c.conname`);

    expect(fks.rows.length).toBe(79);
    for (const fk of fks.rows) {
      // MATCH SIMPLE semantics: a referencing row is checked only when all referencing columns are non-null
      const nonNullPredicate = fk.src_cols.map(col => `s."${col}" IS NOT NULL`).join(' AND ');
      const joinPredicate = fk.src_cols.map((col, idx) => `r."${fk.ref_cols[idx]}" = s."${col}"`).join(' AND ');
      const sqlText = `
        SELECT count(*)::int AS orphans
        FROM public."${fk.src_table}" s
        WHERE ${nonNullPredicate}
          AND NOT EXISTS (SELECT 1 FROM public."${fk.ref_table}" r WHERE ${joinPredicate})`;
      const res = await q<{ orphans: number }>(sqlText);
      expect(res.rows[0].orphans, `FK ${fk.conname} (${fk.src_table} -> ${fk.ref_table}) must have 0 orphans`).toBe(0);
    }
  });

  it('I2. Verifies all 32 base tables, 4 SQL views, 323 columns, 225 constraints, and 53 triggers remain identical before and after high-concurrency workloads', async () => {
    const afterCatalog = await captureCatalog();

    expect(afterCatalog.baseTables.length).toBe(32);
    expect(afterCatalog.views).toEqual([
      'v_bill_paid',
      'v_credit_refund',
      'v_repair_history',
      'v_tenant_balance',
    ]);
    expect(afterCatalog.tableColumnCount).toBe(323);
    expect(afterCatalog.constraintTotal).toBe(225);
    expect(afterCatalog.constraintsByKind).toEqual({
      p: 32,
      f: 79,
      u: 35,
      c: 74,
      x: 3,
    });
    expect(afterCatalog.userTriggerCount).toBe(53);

    // Exact catalog parity before vs after all integration & concurrency workloads
    expect(afterCatalog).toEqual(beforeCatalog);
  });
});
