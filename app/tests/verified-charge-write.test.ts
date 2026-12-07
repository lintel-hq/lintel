// POST /v1/inspections/{inspectionCode}/verified-charge on real PostgreSQL 16
// (FR-018, FR-021, FR-024; FR-008 scope; ADR0023; contract 1.6.0 wire-rules.md
// "Rulings applied in 1.6.0"). Fixtures run through the superuser pool with
// every guard and trigger active: the close writes the move-out inspection and
// the final bill header; the charge insert posts the final damage line
// (migration 009) and links its reports (migration 017).
//
// Two refusal states cannot arise through the routes and are built directly to
// prove the route still refuses them: a performed move-out inspection on an
// active tenancy (a move-out inspection is normally written by the close) and
// an ended tenancy without a final bill header (a stay inserted already ended,
// so no close ran).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schemas } from '../../contracts/zod/index.ts';
import { authed, createUser, ensureProperty, expectProblem, get, harness, login, nextIp, post, type Harness, type Session } from './helpers.ts';
import { cycle, rows, space, tenancy } from './ledger-fixtures.ts';

let h: Harness;
let admin: Session;
let adminId: string;
let landlord: Session; // PROP-VCW-A only
let tenant: Session;

const q = (text: string, params: unknown[] = []) => rows(h.fixtures, text, params);
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
let evA = '';
let evB = '';

async function asset(code: string, spaceCode: string): Promise<void> {
  await q(`INSERT INTO property_asset(asset_code,unit_id,room_id,bed_space_id,asset_type,description)
    SELECT $1,r.unit_id,r.room_id,b.bed_space_id,'bed','Synthetic bed' FROM bed_space b JOIN room r USING(room_id) WHERE b.space_code=$2`, [code, spaceCode]);
}

async function perform(inspectionCode: string, tenancyCode: string, assetCode: string, state: 'good' | 'damaged'): Promise<void> {
  await q(`INSERT INTO condition_record(condition_code,asset_id,inspection_id,tenancy_id,condition_state,recorded_by)
    SELECT 'COND-'||$1,a.asset_id,i.inspection_id,i.tenancy_id,$3,$4 FROM inspection i, property_asset a
    WHERE i.inspection_code=$1 AND a.asset_code=$2 AND i.tenancy_id=(SELECT tenancy_id FROM tenancy WHERE tenancy_code=$5)`, [inspectionCode, assetCode, state, adminId, tenancyCode]);
  await q(`UPDATE inspection SET status='performed',performed_at=now(),performed_by=$2 WHERE inspection_code=$1`, [inspectionCode, adminId]);
}

/**
 * A stay on its own bed with its own asset.
 * baseline: perform the move-in inspection. close: 'closed' ends the stay through the close effects (move-out
 * inspection and final header); 'active' keeps it active; 'no-final' inserts it already ended (no final header).
 * In the last two the move-out inspection is inserted directly. performOut: perform the move-out inspection.
 */
async function stay(code: string, spaceCode: string, cycleCode: string, opts: { baseline?: boolean; close?: 'closed' | 'active' | 'no-final'; performOut?: boolean } = {}): Promise<void> {
  const { baseline = true, close = 'closed', performOut = true } = opts;
  await tenancy(h.fixtures, code, spaceCode, `'2026-01-01'::date`, `T-${code}`, close === 'no-final' ? `'2026-09-30'::date` : null);
  await asset(`ASSET-${code}`, spaceCode);
  if (baseline) await perform(`INSP-IN-${code}`, code, `ASSET-${code}`, 'good');
  if (close === 'closed') {
    const client = await h.fixtures.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('lintel.billing_cycle_id',(SELECT cycle_id::text FROM billing_cycle WHERE cycle_code=$1),true)`, [cycleCode]);
      await client.query(`UPDATE tenancy SET status='ended',stay=daterange(lower(stay),'2026-09-30','[)'),closed_at=now() WHERE tenancy_code=$1`, [code]);
      await client.query('COMMIT');
    } finally { client.release(); }
  } else {
    await q(`INSERT INTO inspection(inspection_code,tenancy_id,kind) SELECT 'INSP-OUT-'||$1,tenancy_id,'move_out' FROM tenancy WHERE tenancy_code=$1`, [code]);
  }
  if (performOut) await perform(`INSP-OUT-${code}`, code, `ASSET-${code}`, 'damaged');
}

/** A damage report of the stay's move-out inspection (or of no inspection) on the stay's asset, against its baseline. */
async function report(reportCode: string, tenancyCode: string, opts: { classification?: string; verified?: boolean; onInspection?: boolean } = {}): Promise<void> {
  const { classification = 'tenant_caused', verified = true, onInspection = true } = opts;
  await q(`INSERT INTO damage_report(report_code,unit_id,room_id,bed_space_id,tenancy_id,inspection_id,asset_id,issue_category_id,baseline_condition_id,description,reported_by)
    SELECT $1,a.unit_id,a.room_id,a.bed_space_id,t.tenancy_id,${onInspection ? `(SELECT inspection_id FROM inspection WHERE inspection_code='INSP-OUT-'||$2)` : 'NULL'},a.asset_id,
      (SELECT issue_category_id FROM issue_category WHERE category_code='CAT-VCW'),(SELECT condition_id FROM condition_record WHERE condition_code='COND-INSP-IN-'||$2),
      'Synthetic move-out finding',$3
    FROM tenancy t, property_asset a WHERE t.tenancy_code=$2 AND a.asset_code='ASSET-'||$2`, [reportCode, tenancyCode, adminId]);
  if (classification !== 'undetermined' || verified) {
    await q(`UPDATE damage_report SET classification=$2${verified ? `,status='VERIFIED',verified_by=$3,verified_at=now()` : ''} WHERE report_code=$1`,
      verified ? [reportCode, classification, adminId] : [reportCode, classification]);
  }
}

beforeAll(async () => {
  h = harness();
  const a = await createUser(h.fixtures, 'admin');
  adminId = a.id;
  admin = await login(h, a.email);
  for (const code of ['PROP-VCW-A', 'PROP-VCW-B']) await ensureProperty(h.fixtures, code);
  h.ip = nextIp();
  landlord = await login(h, (await createUser(h.fixtures, 'landlord', { grants: ['PROP-VCW-A'] })).email);
  h.ip = nextIp();
  tenant = await login(h, (await createUser(h.fixtures, 'tenant')).email);
  await space(h.fixtures, 'PROP-VCW-A', 'U-VCW-A');
  await space(h.fixtures, 'PROP-VCW-A', 'U-VCW-C');
  await space(h.fixtures, 'PROP-VCW-B', 'U-VCW-B');
  await q(`INSERT INTO issue_category(category_code,name) VALUES('CAT-VCW','vcw cabinet')`);
  await cycle(h.fixtures, 'PROP-VCW-A', 'CYC-VCW-A', '2026-09-01', '2026-10-01', '2026-10-01', '2026-10-05');
  await cycle(h.fixtures, 'PROP-VCW-B', 'CYC-VCW-B', '2026-09-01', '2026-10-01', '2026-10-01', '2026-10-05');
  // The charged stay: two verified tenant-caused reports, one unverified, one verified normal wear.
  await stay('TEN-VCW-1', 'U-VCW-A-R1-B1', 'CYC-VCW-A');
  await report('REP-VCW-1A', 'TEN-VCW-1');
  await report('REP-VCW-1B', 'TEN-VCW-1');
  await report('REP-VCW-1U', 'TEN-VCW-1', { verified: false });
  await report('REP-VCW-1N', 'TEN-VCW-1', { classification: 'normal_wear' });
  await report('REP-VCW-1X', 'TEN-VCW-1', { onInspection: false }); // verified tenant-caused, filed outside the inspection
  // Guard refusals.
  await stay('TEN-VCW-2', 'U-VCW-A-R1-B2', 'CYC-VCW-A', { performOut: false }); // move-out pending
  await stay('TEN-VCW-3', 'U-VCW-A-R1-B3', 'CYC-VCW-A', { close: 'active' }); // performed move-out, tenancy active
  await report('REP-VCW-3A', 'TEN-VCW-3');
  await stay('TEN-VCW-4', 'U-VCW-A-R1-B4', 'CYC-VCW-A', { baseline: false }); // no performed move-in baseline
  await stay('TEN-VCW-5', 'U-VCW-C-R1-B1', 'CYC-VCW-A'); // no verified tenant-caused report
  await report('REP-VCW-5U', 'TEN-VCW-5', { verified: false });
  await stay('TEN-VCW-6', 'U-VCW-C-R1-B2', 'CYC-VCW-A', { close: 'no-final' }); // no final bill header
  await report('REP-VCW-6A', 'TEN-VCW-6');
  // Concurrency, and the other property.
  await stay('TEN-VCW-7', 'U-VCW-C-R1-B3', 'CYC-VCW-A');
  await report('REP-VCW-7A', 'TEN-VCW-7');
  await stay('TEN-VCW-B', 'U-VCW-B-R1-B1', 'CYC-VCW-B');
  await report('REP-VCW-BA', 'TEN-VCW-B');
  const upA = await post(h, '/v1/evidence', { propertyCode: 'PROP-VCW-A', mediaType: 'image/png', contentBase64: PNG_B64 }, authed(landlord, { 'Idempotency-Key': randomUUID() }));
  if (upA.status !== 201) throw new Error(`evidence setup A failed: ${upA.status}`);
  evA = ((await upA.json()) as { resultId: string }).resultId;
  const upB = await post(h, '/v1/evidence', { propertyCode: 'PROP-VCW-B', mediaType: 'image/png', contentBase64: PNG_B64 }, authed(admin, { 'Idempotency-Key': randomUUID() }));
  if (upB.status !== 201) throw new Error(`evidence setup B failed: ${upB.status}`);
  evB = ((await upB.json()) as { resultId: string }).resultId;
});
afterAll(async () => { await h.close(); });
beforeEach(() => { h.ip = nextIp(); });

const path = (inspection: string) => `/v1/inspections/${inspection}/verified-charge`;
const body = (tenancyCode: string, reportCodes: string[], amountCentavos = 150000, evidenceRefs: string[] = [evA]) => ({ tenancyCode, amountCentavos, currency: 'PHP', evidenceRefs, reportCodes });
const send = (s: Session, inspection: string, b: unknown, key = randomUUID()) => post(h, path(inspection), b, authed(s, { 'Idempotency-Key': key }));

/** Every table the write touches; a refusal leaves all of them unchanged. */
async function footprint(): Promise<string> {
  const [r] = await q(`SELECT (SELECT count(*) FROM verified_charge)||'/'||(SELECT count(*) FROM verified_charge_report)||'/'||
    (SELECT count(*) FROM bill_item WHERE kind='damage')||'/'||(SELECT count(*) FROM audit_log WHERE action='VERIFIED_CHARGE_CREATE')||'/'||
    (SELECT count(*) FROM audit_log WHERE meta ? 'idempotency') AS f`);
  return r.f as string;
}

async function refused(res: Response, status: number, code: string, before: string) {
  const problem = await expectProblem(res, status, code);
  expect(await footprint()).toBe(before);
  return problem;
}

describe('FR-018/FR-021 verified-charge write (ADR0023)', () => {
  it('TC-FR-018-APP-23 staff record one charge linked to every sent report: 201 with resultId the inspection code, the final damage line, the read, the audit row and the replay', async () => {
    const b = body('TEN-VCW-1', ['REP-VCW-1B', 'REP-VCW-1A']);
    const key = randomUUID();
    const res = await send(landlord, 'INSP-OUT-TEN-VCW-1', b, key);
    expect(res.status).toBe(201);
    const result = await res.json();
    expect(schemas.MutationResult.safeParse(result).success).toBe(true);
    expect(result).toEqual({ resultId: 'INSP-OUT-TEN-VCW-1', resource: 'verified-charge', code: 'CREATED' });
    // The read lists every linked report in the sent order; scoped evidenceRefs are validated under SR-29.
    const read = await get(h, path('INSP-OUT-TEN-VCW-1'), { Cookie: landlord.cookie });
    const charge = await read.json() as Record<string, unknown>;
    expect(schemas.VerifiedCharge.safeParse(charge).success).toBe(true);
    expect(charge).toMatchObject({ inspectionCode: 'INSP-OUT-TEN-VCW-1', tenancyCode: 'TEN-VCW-1', reportCodes: ['REP-VCW-1B', 'REP-VCW-1A'],
      amountCentavos: 150000, currency: 'PHP', classificationSnapshot: 'tenant_caused', verifiedBy: (landlord.body.user as { id: string }).id,
      evidenceRefs: [evA], state: 'billed', billNumber: 'FINAL-CYC-VCW-A-TEN-VCW-1' });
    // One damage line on the final bill, key damage:<inspectionId> (FR-021); report_id keeps the first sent code.
    const lines = await q(`SELECT bi.item_key = 'damage:'||i.inspection_id AS canonical, bi.amount::text, bl.bill_number, d.report_code
      FROM verified_charge vc JOIN inspection i USING(inspection_id) JOIN bill_item bi ON bi.verified_charge_id=vc.verified_charge_id
      JOIN bill bl ON bl.bill_id=bi.bill_id JOIN damage_report d ON d.report_id=vc.report_id WHERE i.inspection_code='INSP-OUT-TEN-VCW-1'`);
    expect(lines).toEqual([{ canonical: true, amount: '1500.00', bill_number: 'FINAL-CYC-VCW-A-TEN-VCW-1', report_code: 'REP-VCW-1B' }]);
    const audits = await q(`SELECT actor_id, target_type, target_id, after_row FROM audit_log WHERE action='VERIFIED_CHARGE_CREATE' AND target_id='INSP-OUT-TEN-VCW-1'`);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ target_type: 'verified_charge', target_id: 'INSP-OUT-TEN-VCW-1' });
    expect(audits[0].after_row).toMatchObject({ tenancyCode: 'TEN-VCW-1', reportCodes: ['REP-VCW-1B', 'REP-VCW-1A'], amountCentavos: 150000, billNumber: 'FINAL-CYC-VCW-A-TEN-VCW-1' });
    // Same key and body: the original minimal result, no new write; same key, changed body: KEY_REUSE.
    const before = await footprint();
    const replay = await send(landlord, 'INSP-OUT-TEN-VCW-1', b, key);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ resultId: 'INSP-OUT-TEN-VCW-1', resource: 'verified-charge', code: 'DUPLICATE_IGNORED' });
    await refused(await send(landlord, 'INSP-OUT-TEN-VCW-1', { ...b, amountCentavos: 1 }, key), 422, 'KEY_REUSE', before);
  });

  it('TC-FR-018-APP-24 a second charge on the inspection is 409 DUPLICATE_RESOURCE naming inspectionCode, after scope resolution', async () => {
    const before = await footprint();
    const p = await refused(await send(admin, 'INSP-OUT-TEN-VCW-1', body('TEN-VCW-1', ['REP-VCW-1A'], 99)), 409, 'DUPLICATE_RESOURCE', before);
    expect(p.details).toEqual([{ path: 'inspectionCode', message: 'Already exists' }]);
    // Out of scope is answered first, with no hint that a charge exists there; nonexistent or foreign-property evidenceRefs answer 404.
    await refused(await send(admin, 'INSP-OUT-TEN-VCW-7', body('TEN-VCW-7', ['REP-VCW-7A'], 150000, [`EV-${randomUUID()}`])), 404, 'NOT_FOUND', before);
    await refused(await send(admin, 'INSP-OUT-TEN-VCW-7', body('TEN-VCW-7', ['REP-VCW-7A'], 150000, [evB])), 404, 'NOT_FOUND', before);
    expect((await send(admin, 'INSP-OUT-TEN-VCW-B', body('TEN-VCW-B', ['REP-VCW-BA'], 150000, [evB]))).status).toBe(201);
    const hidden = await refused(await send(landlord, 'INSP-OUT-TEN-VCW-B', body('TEN-VCW-B', ['REP-VCW-BA'], 150000, [evB])), 404, 'NOT_FOUND', await footprint());
    expect(hidden.details).toBeUndefined();
  });

  it('TC-FR-018-APP-25 two concurrent posts on one inspection: one 201, one 409 DUPLICATE_RESOURCE; one charge and one damage line', async () => {
    const before = await q(`SELECT count(*)::int AS n FROM verified_charge`);
    const b = body('TEN-VCW-7', ['REP-VCW-7A'], 10_000_000); // the PHP 100,000 bound is accepted
    const [x, y] = await Promise.all([send(admin, 'INSP-OUT-TEN-VCW-7', b), send(admin, 'INSP-OUT-TEN-VCW-7', b)]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    const loser = x.status === 409 ? x : y;
    expect((await expectProblem(loser, 409, 'DUPLICATE_RESOURCE')).details).toEqual([{ path: 'inspectionCode', message: 'Already exists' }]);
    expect((await q(`SELECT count(*)::int AS n FROM verified_charge`))[0].n).toBe(before[0].n + 1);
    expect(await q(`SELECT bi.amount::text FROM bill_item bi JOIN bill bl USING(bill_id) WHERE bl.bill_number='FINAL-CYC-VCW-A-TEN-VCW-7' AND bi.kind='damage'`)).toEqual([{ amount: '100000.00' }]);
    expect((await q(`SELECT count(*)::int AS n FROM audit_log WHERE action='VERIFIED_CHARGE_CREATE' AND target_id='INSP-OUT-TEN-VCW-7'`))[0].n).toBe(1);
  });

  it('TC-FR-018-APP-26 staff only: unknown and out-of-scope inspections are the same 404; tenant 403; a missing CSRF token 403; nothing is written', async () => {
    const before = await footprint();
    const unknown = await refused(await send(landlord, 'INSP-NONE', body('TEN-VCW-5', ['REP-VCW-5U'])), 404, 'NOT_FOUND', before);
    const hidden = await refused(await send(landlord, 'INSP-OUT-TEN-VCW-B', body('TEN-VCW-1', ['REP-VCW-BA'])), 404, 'NOT_FOUND', before);
    expect(hidden).toEqual({ ...unknown, instance: hidden.instance });
    await refused(await send(tenant, 'INSP-OUT-TEN-VCW-5', body('TEN-VCW-5', ['REP-VCW-5U'])), 403, 'FORBIDDEN_ROLE', before);
    await refused(await post(h, path('INSP-OUT-TEN-VCW-5'), body('TEN-VCW-5', ['REP-VCW-5U']), { Cookie: landlord.cookie, 'Idempotency-Key': randomUUID() }), 403, 'CSRF_TOKEN', before);
  });

  it('TC-FR-018-APP-27 a differing tenancyCode is 400 on tenancyCode (before the guard refusals); the amount is 1 to 10,000,000; reportCodes holds one or more distinct codes', async () => {
    const before = await footprint();
    for (const other of ['TEN-VCW-1', 'TEN-NONE']) {
      const p = await refused(await send(landlord, 'INSP-OUT-TEN-VCW-2', body(other, ['REP-VCW-1A'])), 400, 'INVALID_INPUT', before);
      expect(p.details).toEqual([{ path: 'tenancyCode', message: 'Not the tenancy of the inspection' }]);
    }
    for (const amountCentavos of [10_000_001, 0, -5, 1.5]) {
      const p = await refused(await send(landlord, 'INSP-OUT-TEN-VCW-5', body('TEN-VCW-5', ['REP-VCW-5U'], amountCentavos)), 400, 'INVALID_INPUT', before);
      expect((p.details as { path: string }[]).map(d => d.path)).toEqual(['amountCentavos']);
    }
    await refused(await send(landlord, 'INSP-OUT-TEN-VCW-5', body('TEN-VCW-5', [])), 400, 'INVALID_INPUT', before);
    const twice = await refused(await send(landlord, 'INSP-OUT-TEN-VCW-5', body('TEN-VCW-5', ['REP-VCW-5U', 'REP-VCW-5U'])), 400, 'INVALID_INPUT', before);
    expect(twice.details).toEqual([{ path: 'reportCodes', message: 'REP-VCW-5U is sent more than once' }]);
  });

  it('TC-FR-018-APP-28 each guard_verified condition is 422 UNPROCESSABLE (rule FR-018) with its reason; nothing is written', async () => {
    const before = await footprint();
    const cases: [string, string, string[], string][] = [
      ['INSP-IN-TEN-VCW-5', 'TEN-VCW-5', ['REP-VCW-5U'], 'The inspection is a move-in inspection; a verified charge needs a performed move-out inspection.'],
      ['INSP-OUT-TEN-VCW-2', 'TEN-VCW-2', ['REP-VCW-1A'], 'The move-out inspection is not performed.'],
      ['INSP-OUT-TEN-VCW-3', 'TEN-VCW-3', ['REP-VCW-3A'], 'The tenancy has not ended.'],
      ['INSP-OUT-TEN-VCW-4', 'TEN-VCW-4', ['REP-VCW-1A'], 'The tenancy has no performed move-in baseline.'],
      ['INSP-OUT-TEN-VCW-5', 'TEN-VCW-5', ['REP-VCW-5U'], 'The inspection has no verified tenant-caused damage report.'],
    ];
    for (const [inspection, tenancyCode, codes, detail] of cases) {
      const p = await refused(await send(landlord, inspection, body(tenancyCode, codes)), 422, 'UNPROCESSABLE', before);
      expect({ inspection, rule: p.rule, detail: p.detail }).toEqual({ inspection, rule: 'FR-018', detail });
    }
  });

  it('TC-FR-018-APP-29 every report code must be a verified tenant-caused report of the inspection: 422 naming the first offending code; an unknown code is 422 too, with the same detail as a report outside the inspection', async () => {
    await stay('TEN-VCW-8', 'U-VCW-C-R1-B4', 'CYC-VCW-A');
    await report('REP-VCW-8A', 'TEN-VCW-8');
    await report('REP-VCW-8U', 'TEN-VCW-8', { verified: false });
    await report('REP-VCW-8N', 'TEN-VCW-8', { classification: 'normal_wear' });
    await report('REP-VCW-8X', 'TEN-VCW-8', { onInspection: false });
    const before = await footprint();
    const cases: [string[], number, string][] = [
      [['REP-VCW-8A', 'REP-NONE'], 1, 'REP-NONE is not a damage report of this inspection.'],
      [['REP-VCW-8A', 'REP-VCW-1A'], 1, 'REP-VCW-1A is not a damage report of this inspection.'],
      [['REP-VCW-BA'], 0, 'REP-VCW-BA is not a damage report of this inspection.'],
      [['REP-VCW-8X'], 0, 'REP-VCW-8X is not a damage report of this inspection.'],
      [['REP-VCW-8U', 'REP-NONE'], 0, 'REP-VCW-8U is not verified.'],
      [['REP-VCW-8A', 'REP-VCW-8N'], 1, 'REP-VCW-8N is not classified tenant-caused.'],
    ];
    for (const [codes, index, detail] of cases) {
      const p = await refused(await send(landlord, 'INSP-OUT-TEN-VCW-8', body('TEN-VCW-8', codes)), 422, 'UNPROCESSABLE', before);
      expect({ codes, rule: p.rule, detail: p.detail, details: p.details }).toEqual({ codes, rule: 'FR-018', detail, details: [{ path: `reportCodes.${index}`, message: detail }] });
    }
    expect((await send(landlord, 'INSP-OUT-TEN-VCW-8', body('TEN-VCW-8', ['REP-VCW-8A']))).status).toBe(201);
  });
});

describe('FR-021 final bill header (ADR0023 D4)', () => {
  it('TC-FR-021-APP-01 an ended tenancy without a final bill header is 422 UNPROCESSABLE (rule FR-021) "final bill not issued"; nothing is written', async () => {
    const before = await footprint();
    const p = await refused(await send(admin, 'INSP-OUT-TEN-VCW-6', body('TEN-VCW-6', ['REP-VCW-6A'])), 422, 'UNPROCESSABLE', before);
    expect({ rule: p.rule, detail: p.detail }).toEqual({ rule: 'FR-021', detail: 'final bill not issued' });
  });
});
