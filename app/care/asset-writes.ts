// Lintel Upkeep asset, condition record and issue category writes (FR-009
// assets; FR-010 issue categories; FR-012 condition records; FR-008 scope;
// FR-024 Idempotency-Key replay; contract 1.1.0 DUPLICATE_RESOURCE;
// wire-rules.md). Every write runs in the domain replay store: scope and every
// body code resolve under current grants inside the replay transaction (404
// first), then ancestry (400), then the unique key through INSERT ... ON
// CONFLICT DO NOTHING (409 naming the code field). The business row and its
// audit row commit together; a refused attempt writes and caches nothing.
//
// Issue categories are an admin-only lookup (routes.json scope admin; no
// property). Assets hang off a unit and optionally a room and a bed of that
// unit (BR-COND-01, ck_property_asset_bed_scope, lintel_guard_asset). A
// condition record names an asset and optionally the tenancy and the
// inspection it belongs to (BR-COND-02/03, SR-14); a performed inspection's
// checklist is immutable (lintel_guard_condition), answered 422 with rule
// FR-012; a second record of one asset on one inspection is 409
// DUPLICATE_RESOURCE naming assetCode (ADR0024 D4, contract 1.7.0). Evidence refs cannot resolve until an evidence store exists
// (app/README.md, Gaps), so a non-empty attachmentRefs is 404.
import { sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { mount, readBody, respond, type Deps, type Env } from '../core/http.ts';
import { runIdempotent, type IdempotentResponse, type MutationOutcome } from '../core/idempotency.ts';
import { problems } from '../core/problem.ts';
import { staffPropertyPredicate } from '../core/scope.ts';
import { pathCode } from '../rent/common.ts';
import { TENANCY_SPACE } from '../rent/tenancy-routes.ts';
import { disagree, guardProblem, legAppliesToTenancy, pgRule, pgState, resolveEvidenceRefs, scopedAsset, scopedSpace, scopedTenancy, type TenancyRef } from './care-common.ts';

/** Map a database guard that fired despite the service checks (a race or an unlisted path). */
export async function guarded(rule: string, run: () => Promise<IdempotentResponse>): Promise<IdempotentResponse> {
  try {
    return await run();
  } catch (error) {
    const state = pgState(error);
    // Care trigger messages lead with the requirement they enforce (for example 'FR-012 ...').
    if (state === '23514' || state === '55000') throw guardProblem(pgRule(error) ?? rule, 'A care data guard refused the change.');
    throw error;
  }
}

export function mountAssetWriteRoutes(app: Hono<Env>, deps: Deps): void {
  mount(app, deps, 'POST', '/v1/issue-categories', async c => {
    const body = await readBody<{ categoryCode: string; name: string; description?: string }>(c);
    const actor = c.get('actor');
    const out = await runIdempotent(deps.database, {
      actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
      execute: async tx => {
        const inserted = await tx.execute(sql`
          INSERT INTO issue_category (category_code, name, description) VALUES (${body.categoryCode}, ${body.name}, ${body.description ?? null})
          ON CONFLICT DO NOTHING RETURNING issue_category_id`);
        if (!inserted.rows[0]) throw problems.duplicate('categoryCode', 'An issue category with this code already exists.');
        return {
          result: { resultId: body.categoryCode, resource: 'issue_category', code: 'CREATED' },
          status: 201,
          audit: { action: 'CATEGORY_CREATE', targetType: 'issue_category', targetId: body.categoryCode, propertyId: null, before: null, after: { ...body, description: body.description ?? null } },
        } satisfies MutationOutcome;
      },
    });
    return respond(c, out.body, out.status);
  });

  mount(app, deps, 'POST', '/v1/assets', async c => {
    const body = await readBody<{ assetCode: string; unitCode: string; roomCode?: string | null; spaceCode?: string | null; assetType: string; description: string; installedAt?: string | null }>(c);
    const actor = c.get('actor');
    const out = await guarded('FR-009', () => runIdempotent(deps.database, {
      actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
      execute: async tx => {
        const space = await scopedSpace(tx, actor, body);
        const inserted = await tx.execute(sql`
          INSERT INTO property_asset (asset_code, unit_id, room_id, bed_space_id, asset_type, description, installed_at)
          VALUES (${body.assetCode}, ${space.unit.unit_id}, ${space.roomId}, ${space.bedId}, ${body.assetType}, ${body.description}, ${body.installedAt ?? null})
          ON CONFLICT DO NOTHING RETURNING asset_id`);
        if (!inserted.rows[0]) throw problems.duplicate('assetCode', 'An asset with this code already exists.');
        const roomCode = space.roomId === null ? null
          : (await tx.execute<{ room_code: string }>(sql`SELECT room_code FROM room WHERE room_id = ${space.roomId}`)).rows[0].room_code;
        return {
          result: { resultId: body.assetCode, resource: 'asset', code: 'CREATED' },
          status: 201,
          audit: {
            action: 'ASSET_CREATE', targetType: 'asset', targetId: body.assetCode, propertyId: BigInt(space.unit.property_id), before: null,
            after: { assetCode: body.assetCode, unitCode: body.unitCode, roomCode, spaceCode: body.spaceCode ?? null, assetType: body.assetType, description: body.description, installedAt: body.installedAt ?? null },
          },
        } satisfies MutationOutcome;
      },
    }));
    return respond(c, out.body, out.status);
  });

  mount(app, deps, 'PATCH', '/v1/assets/{assetCode}', async c => {
    const code = pathCode(c, 'assetCode');
    const body = await readBody<{ description?: string; retiredAt?: string | null }>(c);
    if (body.description === undefined && body.retiredAt === undefined) throw problems.invalidInput('The patch changes nothing.');
    const actor = c.get('actor');
    const out = await runIdempotent(deps.database, {
      actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
      execute: async tx => {
        const rows = await tx.execute<{ asset_id: string; property_id: string; description: string; retired_at: string | null; same_retired: boolean }>(sql`
          SELECT a.asset_id::text AS asset_id, u.property_id::text AS property_id, a.description,
                 to_char(a.retired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS retired_at,
                 a.retired_at IS NOT DISTINCT FROM ${body.retiredAt ?? null}::timestamptz AS same_retired
          FROM property_asset a JOIN rental_unit u ON u.unit_id = a.unit_id
          WHERE a.asset_code = ${code} AND ${staffPropertyPredicate(actor, sql`u.property_id`)}
          FOR UPDATE OF a`);
        const row = rows.rows[0];
        if (!row) throw problems.notFound();
        const changesDescription = body.description !== undefined && body.description !== row.description;
        const changesRetired = body.retiredAt !== undefined && !row.same_retired;
        if (!changesDescription && !changesRetired) throw problems.invalidInput('The patch changes nothing.');
        const updated = await tx.execute<{ retired_at: string | null }>(sql`
          UPDATE property_asset SET
            description = ${changesDescription ? body.description! : row.description},
            retired_at = CASE WHEN ${changesRetired} THEN ${body.retiredAt ?? null}::timestamptz ELSE retired_at END,
            updated_at = now()
          WHERE asset_id = ${row.asset_id}
          RETURNING to_char(retired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS retired_at`);
        return {
          result: { resultId: code, resource: 'asset', code: 'UPDATED' },
          status: 200,
          audit: {
            action: 'ASSET_UPDATE', targetType: 'asset', targetId: code, propertyId: BigInt(row.property_id),
            before: { description: row.description, retiredAt: row.retired_at },
            after: { description: changesDescription ? body.description! : row.description, retiredAt: updated.rows[0].retired_at },
          },
        } satisfies MutationOutcome;
      },
    });
    return respond(c, out.body, out.status);
  });

  mount(app, deps, 'POST', '/v1/condition-records', async c => {
    const body = await readBody<{ conditionCode: string; assetCode: string; inspectionCode?: string | null; tenancyCode?: string | null; conditionState: string; notes?: string; attachmentRefs?: string[] }>(c);
    const actor = c.get('actor');
    const out = await guarded('FR-012', () => runIdempotent(deps.database, {
      actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
      execute: async tx => {
        const asset = await scopedAsset(tx, actor, body.assetCode);
        let inspection: { inspection_id: string; tenancy_code: string; status: string } | null = null;
        if (body.inspectionCode != null) {
          const rows = await tx.execute<{ inspection_id: string; tenancy_code: string; status: string }>(sql`
            SELECT i.inspection_id::text AS inspection_id, t.tenancy_code, i.status
            FROM inspection i JOIN tenancy t ON t.tenancy_id = i.tenancy_id ${TENANCY_SPACE}
            WHERE i.inspection_code = ${body.inspectionCode} AND ${staffPropertyPredicate(actor, sql`p.property_id`)}
            FOR UPDATE OF i`);
          if (!rows.rows[0]) throw problems.notFound();
          inspection = rows.rows[0];
        }
        const tenancyCode = body.tenancyCode ?? inspection?.tenancy_code ?? null;
        const tenancy: TenancyRef | null = tenancyCode === null ? null : await scopedTenancy(tx, actor, tenancyCode);
        const attachmentRefs = await resolveEvidenceRefs(tx, actor, asset.property_id, body.attachmentRefs);
        if (inspection && tenancy && inspection.tenancy_code !== tenancy.tenancy_code) throw disagree('inspectionCode', 'The inspection belongs to another tenancy');
        if (tenancy && !legAppliesToTenancy(asset, tenancy)) throw disagree('assetCode', "The asset is outside the tenancy's space");
        if (inspection?.status === 'performed') throw guardProblem('FR-012', 'The inspection is performed; its checklist is immutable.');
        // ADR0024 D4: one record per asset per inspection (guard_inspection refuses a checklist with two; records are append-only).
        // Checked under the inspection row lock taken above, which the perform write takes too.
        if (inspection) {
          const taken = await tx.execute(sql`SELECT 1 FROM condition_record WHERE inspection_id = ${inspection.inspection_id} AND asset_id = ${asset.asset_id}`);
          if (taken.rows.length) throw problems.duplicate('assetCode', 'A condition record of this asset already exists on this inspection.');
        }
        const inserted = await tx.execute(sql`
          INSERT INTO condition_record (condition_code, asset_id, inspection_id, tenancy_id, condition_state, notes, attachment_refs, recorded_by)
          VALUES (${body.conditionCode}, ${asset.asset_id}, ${inspection?.inspection_id ?? null}, ${tenancy?.tenancy_id ?? null}, ${body.conditionState},
                  ${body.notes ?? null}, ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(attachmentRefs)}::jsonb)), ${actor.userId})
          ON CONFLICT DO NOTHING RETURNING condition_id`);
        if (!inserted.rows[0]) throw problems.duplicate('conditionCode', 'A condition record with this code already exists.');
        return {
          result: { resultId: body.conditionCode, resource: 'condition_record', code: 'CREATED' },
          status: 201,
          audit: {
            action: 'CONDITION_CREATE', targetType: 'condition_record', targetId: body.conditionCode, propertyId: BigInt(asset.property_id), before: null,
            after: { conditionCode: body.conditionCode, assetCode: body.assetCode, inspectionCode: body.inspectionCode ?? null, tenancyCode, conditionState: body.conditionState, notes: body.notes ?? null, attachmentRefs },
          },
        } satisfies MutationOutcome;
      },
    }));
    return respond(c, out.body, out.status);
  });
}
