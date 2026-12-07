// Lintel Upkeep damage workflow writes and the report form context (FR-010
// filing and transitions; FR-011 classification at verification; FR-015
// repairs; FR-017 tenant filing; FR-008 scope; FR-024 replay; UC-05;
// BR-DMG-01..09; wire-rules.md; security-privacy.md). Every write runs in the
// domain replay store with the report row locked through the caller's scope.
//
// Filing (UC-05): a tenant files for its own active stay; the server supplies
// the reporter and the tenancy, and every space, asset and tenancy code must
// lie in that stay's space (404 otherwise, no disclosure of other spaces).
// Staff file inside their current property scope. A report starts REPORTED
// and undetermined. Verification (REPORTED -> VERIFIED) records the four-way
// classification with the verifier and time; existing_damage and
// tenant_caused need the matching performed move-in baseline
// (lintel_guard_report). Transitions follow the stored machine VERIFIED ->
// FOR_REPAIR -> REPAIRED -> CLOSED; REPAIRED needs a completed repair and
// CLOSED needs a completed repair or an authorized resolution note
// (BR-DMG-03). Domain-guard refusals answer 422 UNPROCESSABLE with the rule
// (app/README.md: reviewable choice). Evidence refs cannot resolve until an
// evidence store exists, so a non-empty attachmentRefs is 404.
import { sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import type { Executor } from '../core/db.ts';
import { mount, readBody, respond, type Deps, type Env } from '../core/http.ts';
import { runIdempotent, type MutationOutcome } from '../core/idempotency.ts';
import { problems } from '../core/problem.ts';
import { staffPropertyPredicate, type Actor } from '../core/scope.ts';
import { pathCode } from '../rent/common.ts';
import { TENANCY_SPACE } from '../rent/tenancy-routes.ts';
import { guarded } from './asset-writes.ts';
import {
  assetAppliesSql, disagree, guardProblem, legAppliesToTenancy, resolveEvidenceRefs, scopedAsset, scopedSpace, scopedTenancy,
  tenancyRefSelect, type AssetRef, type TenancyRef,
} from './care-common.ts';

type Leg = { unit_id: string; room_id: string | null; bed_space_id: string | null };

/** The tenant's own current stay: status active and the stay contains the database date (app/README.md). */
async function ownActiveTenancies(tx: Executor, actor: Actor): Promise<TenancyRef[]> {
  if (actor.tenantId === null) return [];
  const rows = await tx.execute<TenancyRef>(sql`${tenancyRefSelect}
    WHERE t.tenant_id = ${actor.tenantId} AND t.status = 'active' AND t.stay @> current_date ORDER BY t.tenancy_id`);
  return rows.rows;
}

/** Resolve a code to a row with no scope predicate; the caller decides scope. Unknown is 404. */
async function one<T>(tx: Executor, query: ReturnType<typeof sql>): Promise<T> {
  const rows = await tx.execute(query);
  if (!rows.rows[0]) throw problems.notFound();
  return rows.rows[0] as T;
}

/**
 * Tenant filing target: each supplied code must exist and lie inside the
 * tenant's stay space (unit-level, its room, its bed; a unit stay covers the
 * unit). Anything else is the same 404 as an unknown code.
 */
async function tenantLeg(tx: Executor, t: TenancyRef, body: { unitCode: string; roomCode?: string | null; spaceCode?: string | null }): Promise<Leg> {
  const unit = await one<{ unit_id: string }>(tx, sql`SELECT unit_id::text AS unit_id FROM rental_unit WHERE unit_code = ${body.unitCode}`);
  if (unit.unit_id !== t.unit_id) throw problems.notFound();
  let roomId: string | null = null;
  if (body.roomCode != null) {
    const room = await one<{ room_id: string; unit_id: string }>(tx, sql`SELECT room_id::text AS room_id, unit_id::text AS unit_id FROM room WHERE room_code = ${body.roomCode}`);
    if (!legAppliesToTenancy({ unit_id: room.unit_id, room_id: room.room_id, bed_space_id: null }, t)) throw problems.notFound();
    roomId = room.room_id;
  }
  let bedId: string | null = null;
  if (body.spaceCode != null) {
    const bed = await one<{ bed_space_id: string; room_id: string; unit_id: string }>(tx, sql`
      SELECT b.bed_space_id::text AS bed_space_id, b.room_id::text AS room_id, r.unit_id::text AS unit_id FROM bed_space b JOIN room r ON r.room_id = b.room_id WHERE b.space_code = ${body.spaceCode}`);
    if (!legAppliesToTenancy(bed, t)) throw problems.notFound();
    if (roomId !== null && bed.room_id !== roomId) throw disagree('spaceCode', 'The bed space is not in the room');
    roomId = bed.room_id;
    bedId = bed.bed_space_id;
  }
  return { unit_id: unit.unit_id, room_id: roomId, bed_space_id: bedId };
}

/** An asset named on a report must share the report's space ancestry. */
function assetFitsLeg(asset: AssetRef, leg: Leg): boolean {
  if (asset.unit_id !== leg.unit_id) return false;
  if (leg.room_id !== null && asset.room_id !== null && asset.room_id !== leg.room_id) return false;
  if (leg.bed_space_id !== null && asset.bed_space_id !== null && asset.bed_space_id !== leg.bed_space_id) return false;
  return true;
}

type ReportLock = {
  report_id: string; report_code: string; property_id: string; unit_id: string; room_id: string | null; bed_space_id: string | null;
  asset_id: string | null; tenancy_id: string | null; tenancy_code: string | null; inspection_code: string | null; baseline_code: string | null;
  status: string; classification: string; resolution_note: string | null;
};

async function scopedReport(executor: Executor, actor: Actor, code: string): Promise<void> {
  const rows = await executor.execute(sql`
    SELECT 1 FROM damage_report d JOIN rental_unit u ON u.unit_id = d.unit_id
    WHERE d.report_code = ${code} AND ${staffPropertyPredicate(actor, sql`u.property_id`)}`);
  if (!rows.rows[0]) throw problems.notFound();
}

async function scopedInspection(executor: Executor, actor: Actor, code: string): Promise<{ inspection_id: string; tenancy_code: string }> {
  return one<{ inspection_id: string; tenancy_code: string }>(executor, sql`
    SELECT i.inspection_id::text AS inspection_id, t.tenancy_code FROM inspection i JOIN tenancy t ON t.tenancy_id = i.tenancy_id ${TENANCY_SPACE}
    WHERE i.inspection_code = ${code} AND ${staffPropertyPredicate(actor, sql`p.property_id`)}`);
}

async function scopedBaseline(executor: Executor, actor: Actor, code: string): Promise<{ condition_id: string }> {
  return one<{ condition_id: string }>(executor, sql`
    SELECT c.condition_id::text AS condition_id FROM condition_record c JOIN property_asset a ON a.asset_id = c.asset_id JOIN rental_unit u ON u.unit_id = a.unit_id
    WHERE c.condition_code = ${code} AND ${staffPropertyPredicate(actor, sql`u.property_id`)}`);
}

async function resolveCreateTarget(executor: Executor, actor: Actor, body: {
  unitCode: string; roomCode?: string | null; spaceCode?: string | null; tenancyCode?: string | null; assetCode?: string | null;
  issueCategoryCode: string; attachmentRefs?: string[];
}): Promise<{ leg: Leg; propertyId: string; tenancy: TenancyRef | null; asset: AssetRef | null; categoryId: string; attachmentRefs: string[] }> {
  let leg: Leg;
  let propertyId: string;
  let tenancy: TenancyRef | null = null;
  let asset: AssetRef | null = null;
  if (actor.role === 'tenant') {
    const stays = await ownActiveTenancies(executor, actor);
    // lintel_guard_tenancy forbids overlapping stays of one tenant, so at most one stay is current.
    tenancy = stays[0] ?? null;
    if (!tenancy || (body.tenancyCode != null && body.tenancyCode !== tenancy.tenancy_code)) throw problems.notFound();
    leg = await tenantLeg(executor, tenancy, body);
    propertyId = tenancy.property_id;
    if (body.assetCode != null) {
      asset = await one<AssetRef>(executor, sql`
        SELECT a.asset_id::text AS asset_id, a.unit_id::text AS unit_id, a.room_id::text AS room_id, a.bed_space_id::text AS bed_space_id, u.property_id::text AS property_id
        FROM property_asset a JOIN rental_unit u ON u.unit_id = a.unit_id
        WHERE a.asset_code = ${body.assetCode} AND (a.retired_at IS NULL OR a.retired_at > now())`);
      // Report context: only the assets of the tenant's own stay space are permitted.
      if (!legAppliesToTenancy(asset, tenancy)) throw problems.notFound();
    }
  } else {
    const space = await scopedSpace(executor, actor, body);
    leg = { unit_id: space.unit.unit_id, room_id: space.roomId, bed_space_id: space.bedId };
    propertyId = space.unit.property_id;
    if (body.tenancyCode != null) tenancy = await scopedTenancy(executor, actor, body.tenancyCode);
    if (body.assetCode != null) asset = await scopedAsset(executor, actor, body.assetCode);
  }
  const category = await one<{ issue_category_id: string }>(executor, sql`SELECT issue_category_id::text AS issue_category_id FROM issue_category WHERE category_code = ${body.issueCategoryCode}`);
  const attachmentRefs = await resolveEvidenceRefs(executor, actor, propertyId, body.attachmentRefs);
  if (tenancy && !legAppliesToTenancy(leg, tenancy)) throw disagree('tenancyCode', "The reported space is outside the tenancy's space");
  if (asset && !assetFitsLeg(asset, leg)) throw disagree('assetCode', 'The asset is outside the reported space');
  return { leg, propertyId, tenancy, asset, categoryId: category.issue_category_id, attachmentRefs };
}

async function lockReport(tx: Executor, actor: Actor, code: string): Promise<ReportLock> {
  const rows = await tx.execute<ReportLock>(sql`
    SELECT d.report_id::text AS report_id, d.report_code, u.property_id::text AS property_id, d.unit_id::text AS unit_id, d.room_id::text AS room_id,
           d.bed_space_id::text AS bed_space_id, d.asset_id::text AS asset_id, d.tenancy_id::text AS tenancy_id, t.tenancy_code,
           i.inspection_code, bc.condition_code AS baseline_code, d.status, d.classification, d.resolution_note
    FROM damage_report d JOIN rental_unit u ON u.unit_id = d.unit_id
      LEFT JOIN tenancy t ON t.tenancy_id = d.tenancy_id LEFT JOIN inspection i ON i.inspection_id = d.inspection_id
      LEFT JOIN condition_record bc ON bc.condition_id = d.baseline_condition_id
    WHERE d.report_code = ${code} AND ${staffPropertyPredicate(actor, sql`u.property_id`)}
    FOR UPDATE OF d`);
  if (!rows.rows[0]) throw problems.notFound();
  return rows.rows[0];
}

const TRANSITIONS: Record<string, string[]> = { VERIFIED: ['FOR_REPAIR', 'CLOSED'], FOR_REPAIR: ['REPAIRED', 'CLOSED'], REPAIRED: ['CLOSED'] };

export function mountReportWriteRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps.database;

  mount(app, deps, 'GET', '/v1/report-context', async c => {
    const actor = c.get('actor');
    // Only a tenant has a stay of its own; the route takes no query naming one (app/README.md, Gaps).
    const stays = actor.role === 'tenant' ? await ownActiveTenancies(db, actor) : [];
    if (stays.length !== 1) throw problems.notFound();
    const t = stays[0];
    const codes = await db.execute<{ property_code: string; unit_code: string; room_code: string | null; space_code: string | null }>(sql`
      SELECT p.property_code, u.unit_code, r.room_code, b.space_code FROM tenancy t ${TENANCY_SPACE} WHERE t.tenancy_id = ${t.tenancy_id}`);
    const assets = await db.execute<{ asset_code: string }>(sql`
      SELECT a.asset_code FROM property_asset a
      WHERE ${assetAppliesSql('a', { unitId: t.unit_id, roomId: t.room_id, legRoom: t.leg_room, bedId: t.bed_space_id })}
        AND (a.retired_at IS NULL OR a.retired_at > now())
      ORDER BY a.created_at, a.asset_id`);
    const categories = await db.execute<{ category_code: string }>(sql`SELECT category_code FROM issue_category ORDER BY created_at, issue_category_id`);
    const k = codes.rows[0];
    return respond(c, {
      tenancyCode: t.tenancy_code, propertyCode: k.property_code, unitCode: k.unit_code, roomCode: k.room_code, spaceCode: k.space_code,
      assetCodes: assets.rows.map(r => r.asset_code), categoryCodes: categories.rows.map(r => r.category_code),
    });
  });

  mount(app, deps, 'POST', '/v1/damage-reports', async c => {
    const body = await readBody<{
      reportCode?: string; unitCode: string; roomCode?: string | null; spaceCode?: string | null; tenancyCode?: string | null; assetCode?: string | null;
      issueCategoryCode: string; description: string; attachmentRefs?: string[]; reportedAt?: string;
    }>(c);
    // No document defines a server-generated report code (app/README.md, Gaps).
    const reportCode = body.reportCode;
    if (reportCode === undefined) {
      throw problems.invalidInput('A report code is required.', [{ path: 'reportCode', message: 'Required: no document defines a server-generated report code' }]);
    }
    if (body.description.trim() === '') {
      throw problems.invalidInput('The damage description is blank.', [{ path: 'description', message: 'Must not be blank' }]);
    }
    const actor = c.get('actor');
    // wire-rules.md: re-check current scope before a replay (FR-008, FR-024).
    await resolveCreateTarget(db, actor, body);
    const out = await guarded('FR-010', () => runIdempotent(deps.database, {
      actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
      execute: async tx => {
        const { leg, propertyId, tenancy, asset, categoryId, attachmentRefs } = await resolveCreateTarget(tx, actor, body);
        const inserted = await tx.execute(sql`
          INSERT INTO damage_report (report_code, unit_id, room_id, bed_space_id, tenancy_id, asset_id, issue_category_id, description, attachment_refs, reported_by, reported_at)
          VALUES (${reportCode}, ${leg.unit_id}, ${leg.room_id}, ${leg.bed_space_id}, ${tenancy?.tenancy_id ?? null}, ${asset?.asset_id ?? null},
                  ${categoryId}, ${body.description}, ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(attachmentRefs)}::jsonb)),
                  ${actor.userId}, coalesce(${body.reportedAt ?? null}::timestamptz, now()))
          ON CONFLICT DO NOTHING RETURNING report_id`);
        if (!inserted.rows[0]) throw problems.duplicate('reportCode', 'A damage report with this code already exists.');
        return {
          result: { resultId: reportCode, resource: 'damage_report', code: 'CREATED' },
          status: 201,
          audit: {
            action: 'REPORT_CREATE', targetType: 'damage_report', targetId: reportCode, propertyId: BigInt(propertyId), before: null,
            after: {
              reportCode, unitCode: body.unitCode, roomCode: body.roomCode ?? null, spaceCode: body.spaceCode ?? null,
              tenancyCode: tenancy?.tenancy_code ?? null, assetCode: body.assetCode ?? null, issueCategoryCode: body.issueCategoryCode,
              status: 'REPORTED', classification: 'undetermined',
            },
          },
        } satisfies MutationOutcome;
      },
    }));
    return respond(c, out.body, out.status);
  });

  mount(app, deps, 'POST', '/v1/damage-reports/{reportCode}/verify', async c => {
    const code = pathCode(c, 'reportCode');
    const body = await readBody<{ classification: string; tenancyCode?: string | null; inspectionCode?: string | null; baselineConditionCode?: string | null }>(c);
    const actor = c.get('actor');
    // wire-rules.md: re-check current scope before a replay (FR-008, FR-024).
    await scopedReport(db, actor, code);
    if (body.tenancyCode != null) await scopedTenancy(db, actor, body.tenancyCode);
    if (body.inspectionCode != null) await scopedInspection(db, actor, body.inspectionCode);
    if (body.baselineConditionCode != null) await scopedBaseline(db, actor, body.baselineConditionCode);
    const out = await guarded('FR-011', () => runIdempotent(deps.database, {
      actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
      execute: async tx => {
        const r = await lockReport(tx, actor, code);
        const tenancy = body.tenancyCode == null ? null : await scopedTenancy(tx, actor, body.tenancyCode);
        const inspection = body.inspectionCode == null ? null : await scopedInspection(tx, actor, body.inspectionCode);
        const baseline = body.baselineConditionCode == null ? null : await scopedBaseline(tx, actor, body.baselineConditionCode);
        if (r.status !== 'REPORTED') throw guardProblem('FR-011', 'Only a REPORTED report can be verified.');
        if (tenancy && r.tenancy_code !== null && tenancy.tenancy_code !== r.tenancy_code) throw disagree('tenancyCode', 'The report already names another tenancy');
        const tenancyCode = tenancy?.tenancy_code ?? r.tenancy_code ?? inspection?.tenancy_code ?? null;
        const effective = tenancy ?? (tenancyCode === null ? null : await scopedTenancy(tx, actor, tenancyCode));
        if (effective && !legAppliesToTenancy(r, effective)) throw disagree('tenancyCode', "The reported space is outside the tenancy's space");
        if (inspection && inspection.tenancy_code !== tenancyCode) throw disagree('inspectionCode', 'The inspection belongs to another tenancy');
        if (body.classification === 'tenant_caused' && effective === null) throw guardProblem('FR-011', 'A tenant-caused classification needs the tenancy.');
        if (body.classification === 'existing_damage' && baseline === null) throw guardProblem('FR-012', 'An existing-damage classification needs the baseline condition record.');
        const before = { status: r.status, classification: r.classification, tenancyCode: r.tenancy_code, inspectionCode: r.inspection_code, baselineConditionCode: r.baseline_code };
        await tx.execute(sql`
          UPDATE damage_report SET status = 'VERIFIED', classification = ${body.classification}, verified_by = ${actor.userId}, verified_at = now(),
            tenancy_id = ${effective?.tenancy_id ?? null}, inspection_id = coalesce(${inspection?.inspection_id ?? null}::bigint, inspection_id),
            baseline_condition_id = coalesce(${baseline?.condition_id ?? null}::bigint, baseline_condition_id), updated_at = now()
          WHERE report_id = ${r.report_id}`);
        return {
          result: { resultId: code, resource: 'damage_report', code: 'UPDATED' },
          status: 200,
          audit: {
            action: 'REPORT_VERIFY', targetType: 'damage_report', targetId: code, propertyId: BigInt(r.property_id), before,
            after: { status: 'VERIFIED', classification: body.classification, tenancyCode, inspectionCode: body.inspectionCode ?? r.inspection_code, baselineConditionCode: body.baselineConditionCode ?? r.baseline_code },
          },
        } satisfies MutationOutcome;
      },
    }));
    return respond(c, out.body, out.status);
  });

  mount(app, deps, 'POST', '/v1/damage-reports/{reportCode}/transition', async c => {
    const code = pathCode(c, 'reportCode');
    const body = await readBody<{ status: 'FOR_REPAIR' | 'REPAIRED' | 'CLOSED'; resolutionNote?: string }>(c);
    if (body.resolutionNote !== undefined && body.status !== 'CLOSED') {
      throw problems.invalidInput('A resolution note is recorded only when closing.', [{ path: 'resolutionNote', message: 'Allowed only with status CLOSED' }]);
    }
    if (body.resolutionNote !== undefined && body.resolutionNote.trim() === '') {
      throw problems.invalidInput('The resolution note is blank.', [{ path: 'resolutionNote', message: 'Must not be blank' }]);
    }
    const actor = c.get('actor');
    await scopedReport(db, actor, code);
    const out = await guarded('FR-010', () => runIdempotent(deps.database, {
      actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
      execute: async tx => {
        const r = await lockReport(tx, actor, code);
        if (!(TRANSITIONS[r.status] ?? []).includes(body.status)) throw guardProblem('FR-010', `A ${r.status} report cannot move to ${body.status}.`);
        const repaired = Number((await tx.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM upkeep_task
          WHERE report_id = ${r.report_id} AND task_type = 'damage_repair' AND completed_at IS NOT NULL`)).rows[0].n) > 0;
        if (body.status === 'REPAIRED' && !repaired) throw guardProblem('FR-010', 'REPAIRED needs a completed repair (a repair with repairedAt).');
        if (body.status === 'CLOSED' && !repaired && body.resolutionNote === undefined) {
          throw guardProblem('FR-010', 'Closing without a completed repair needs an authorized resolution note.');
        }
        const resolving = body.resolutionNote !== undefined;
        await tx.execute(sql`
          UPDATE damage_report SET status = ${body.status},
            resolution_note = CASE WHEN ${resolving} THEN ${body.resolutionNote ?? null} ELSE resolution_note END,
            resolved_by = CASE WHEN ${resolving} THEN ${actor.userId}::uuid ELSE resolved_by END,
            resolved_at = CASE WHEN ${resolving} THEN now() ELSE resolved_at END,
            updated_at = now()
          WHERE report_id = ${r.report_id}`);
        return {
          result: { resultId: code, resource: 'damage_report', code: body.status === 'CLOSED' ? 'CLOSED' : 'UPDATED' },
          status: 200,
          audit: {
            action: 'REPORT_TRANSITION', targetType: 'damage_report', targetId: code, propertyId: BigInt(r.property_id),
            before: { status: r.status }, after: { status: body.status, resolved: resolving },
          },
        } satisfies MutationOutcome;
      },
    }));
    return respond(c, out.body, out.status);
  });

  mount(app, deps, 'POST', '/v1/damage-reports/{reportCode}/repairs', async c => {
    const code = pathCode(c, 'reportCode');
    const body = await readBody<{ action: string; costCentavos: number; currency: 'PHP'; repairedAt?: string | null }>(c);
    if (body.action.trim() === '') {
      throw problems.invalidInput('The repair action is blank.', [{ path: 'action', message: 'Must not be blank' }]);
    }
    const actor = c.get('actor');
    await scopedReport(db, actor, code);
    const out = await guarded('FR-015', () => runIdempotent(deps.database, {
      actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
      execute: async tx => {
        const r = await lockReport(tx, actor, code);
        const [cnt] = (await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM upkeep_task WHERE report_id = ${r.report_id} AND task_type = 'damage_repair'`)).rows;
        let seq = (cnt?.n ?? 0) + 1;
        for (;;) {
          const taskCode = `REP-${code}-${seq}`;
          const inserted = await tx.execute(sql`
            INSERT INTO upkeep_task (
              task_type, task_code, unit_id, room_id, bed_space_id, asset_id, report_id,
              action_description, cost, due_date, status, completed_at, recorded_by
            ) VALUES (
              'damage_repair',
              ${taskCode},
              ${r.unit_id},
              ${r.room_id},
              ${r.bed_space_id},
              ${r.asset_id},
              ${r.report_id},
              ${body.action},
              (${body.costCentavos}::bigint)::numeric / 100,
              (${body.repairedAt ?? null}::timestamptz AT TIME ZONE 'UTC')::date,
              ${body.repairedAt ? 'done' : 'pending'},
              ${body.repairedAt ?? null}::timestamptz,
              ${actor.userId}
            )
            ON CONFLICT (task_code) DO NOTHING RETURNING task_id`);
          if (inserted.rows[0]) break;
          seq += 1;
        }
        return {
          result: { resultId: code, resource: 'repair', code: 'CREATED' },
          status: 201,
          audit: {
            action: 'REPAIR_CREATE', targetType: 'damage_report', targetId: code, propertyId: BigInt(r.property_id), before: null,
            after: { action: body.action, costCentavos: body.costCentavos, currency: 'PHP', repairedAt: body.repairedAt ?? null },
          },
        } satisfies MutationOutcome;
      },
    }));
    return respond(c, out.body, out.status);
  });
}
