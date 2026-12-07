// Shared helpers for Lintel Upkeep writes (FR-008 scope; wire-rules.md:
// "Space/rate/charge/report/baseline/evidence IDs must share the actual
// permitted ancestry"; security-privacy.md: scope covers every secondary body
// ID, baseline and evidence ref). Every public code in a body resolves under
// the caller's current scope inside the write transaction; an unknown or
// out-of-scope code is the same 404 with no fields. Codes that each resolve but
// do not share ancestry are 400 INVALID_INPUT naming the disagreeing field, as
// for GET /v1/occupancy (app/README.md).
import { sql, type SQL } from 'drizzle-orm';
import type { Executor } from '../core/db.ts';
import { HttpProblem, problems } from '../core/problem.ts';
import { staffPropertyPredicate, type Actor } from '../core/scope.ts';
import { TENANCY_SPACE } from '../rent/tenancy-routes.ts';

/** SQLSTATE of a PostgreSQL error anywhere in the cause chain. */
export function pgState(error: unknown): string | undefined {
  for (let e: unknown = error; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
}

/** The requirement ID a care trigger message leads with ('FR-012 matching performed baseline required'). */
export function pgRule(error: unknown): string | undefined {
  for (let e: unknown = error; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const m = /^(FR-\d{3})\b/.exec(String((e as { message?: unknown }).message ?? ''));
    if (m && (e as { code?: unknown }).code !== undefined) return m[1];
  }
  return undefined;
}

/**
 * A database guard (CHECK or trigger, SQLSTATE 23514 or 55000) refused a care
 * write the service checks did not catch first. Answered as 422 UNPROCESSABLE
 * with the requirement the guard enforces (app/README.md: reviewable choice;
 * no document names the status for a care domain-guard refusal).
 */
export function guardProblem(rule: string, detail: string): HttpProblem {
  return new HttpProblem(422, 'UNPROCESSABLE', detail, { rule });
}

export const disagree = (path: string, message: string) => problems.invalidInput('The supplied references do not share one space ancestry.', [{ path, message }]);

/** Resolve attachment evidence refs inside the target property scope (SR-29; unknown or out of scope is 404). */
export async function resolveEvidenceRefs(
  tx: Executor,
  actor: Actor,
  propertyId: string,
  refs: readonly string[] | undefined,
): Promise<string[]> {
  if (!refs || refs.length === 0) return [];
  const unique = [...new Set(refs)];
  const ownerCheck = actor.role === 'tenant' ? sql`AND actor_id = ${actor.userId}` : sql``;
  const rows = await tx.execute<{ n: number }>(sql`
    SELECT count(DISTINCT target_id)::int AS n FROM audit_log
    WHERE action = 'EVIDENCE_CREATE' AND target_type = 'evidence'
      AND property_id = ${propertyId}::bigint ${ownerCheck}
      AND target_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(unique)}::jsonb))`);
  if ((rows.rows[0]?.n ?? 0) !== unique.length) throw problems.notFound();
  return [...refs];
}

export type UnitRef = { unit_id: string; property_id: string };
export type RoomRef = { room_id: string; unit_id: string };
export type BedRef = { bed_space_id: string; room_id: string; unit_id: string };

export async function scopedUnit(tx: Executor, actor: Actor, code: string): Promise<UnitRef> {
  const rows = await tx.execute<UnitRef>(sql`
    SELECT u.unit_id::text AS unit_id, u.property_id::text AS property_id FROM rental_unit u
    WHERE u.unit_code = ${code} AND ${staffPropertyPredicate(actor, sql`u.property_id`)}`);
  if (!rows.rows[0]) throw problems.notFound();
  return rows.rows[0];
}

export async function scopedRoom(tx: Executor, actor: Actor, code: string): Promise<RoomRef> {
  const rows = await tx.execute<RoomRef>(sql`
    SELECT r.room_id::text AS room_id, r.unit_id::text AS unit_id FROM room r JOIN rental_unit u ON u.unit_id = r.unit_id
    WHERE r.room_code = ${code} AND ${staffPropertyPredicate(actor, sql`u.property_id`)}`);
  if (!rows.rows[0]) throw problems.notFound();
  return rows.rows[0];
}

export async function scopedBed(tx: Executor, actor: Actor, code: string): Promise<BedRef> {
  const rows = await tx.execute<BedRef>(sql`
    SELECT b.bed_space_id::text AS bed_space_id, b.room_id::text AS room_id, r.unit_id::text AS unit_id
    FROM bed_space b JOIN room r ON r.room_id = b.room_id JOIN rental_unit u ON u.unit_id = r.unit_id
    WHERE b.space_code = ${code} AND ${staffPropertyPredicate(actor, sql`u.property_id`)}`);
  if (!rows.rows[0]) throw problems.notFound();
  return rows.rows[0];
}

/**
 * Resolve a unit/room/bed target under staff scope. Each supplied code is 404
 * when unknown or out of scope; a room outside the unit or a bed outside the
 * room/unit is 400. A bed without a room code names its own room.
 */
export async function scopedSpace(tx: Executor, actor: Actor, body: { unitCode: string; roomCode?: string | null; spaceCode?: string | null }) {
  const unit = await scopedUnit(tx, actor, body.unitCode);
  const room = body.roomCode == null ? null : await scopedRoom(tx, actor, body.roomCode);
  const bed = body.spaceCode == null ? null : await scopedBed(tx, actor, body.spaceCode);
  if (room && room.unit_id !== unit.unit_id) throw disagree('roomCode', 'The room is not in the unit');
  if (bed && bed.unit_id !== unit.unit_id) throw disagree('spaceCode', 'The bed space is not in the unit');
  if (bed && room && bed.room_id !== room.room_id) throw disagree('spaceCode', 'The bed space is not in the room');
  return { unit, roomId: room?.room_id ?? bed?.room_id ?? null, bedId: bed?.bed_space_id ?? null };
}

export type TenancyRef = { tenancy_id: string; tenancy_code: string; unit_id: string; room_id: string | null; bed_space_id: string | null; leg_room: string | null; property_id: string; status: string };

/** Tenancy t with its space context: unit_id, room_id (room of the room or bed leg), the bed leg and the room leg. */
export const tenancyRefSelect = sql`
  SELECT t.tenancy_id::text AS tenancy_id, t.tenancy_code, u.unit_id::text AS unit_id, r.room_id::text AS room_id,
         t.bed_space_id::text AS bed_space_id, t.room_id::text AS leg_room, p.property_id::text AS property_id, t.status
  FROM tenancy t ${TENANCY_SPACE}`;

export async function scopedTenancy(tx: Executor, actor: Actor, code: string): Promise<TenancyRef> {
  const rows = await tx.execute<TenancyRef>(sql`${tenancyRefSelect} WHERE t.tenancy_code = ${code} AND ${staffPropertyPredicate(actor, sql`p.property_id`)}`);
  if (!rows.rows[0]) throw problems.notFound();
  return rows.rows[0];
}

export type AssetRef = { asset_id: string; unit_id: string; room_id: string | null; bed_space_id: string | null; property_id: string };

export async function scopedAsset(tx: Executor, actor: Actor, code: string): Promise<AssetRef> {
  const rows = await tx.execute<AssetRef>(sql`
    SELECT a.asset_id::text AS asset_id, a.unit_id::text AS unit_id, a.room_id::text AS room_id, a.bed_space_id::text AS bed_space_id,
           u.property_id::text AS property_id
    FROM property_asset a JOIN rental_unit u ON u.unit_id = a.unit_id
    WHERE a.asset_code = ${code} AND ${staffPropertyPredicate(actor, sql`u.property_id`)}`);
  if (!rows.rows[0]) throw problems.notFound();
  return rows.rows[0];
}

/**
 * Whether a space leg (unit, optional room, optional bed) lies inside or above
 * a tenancy's space: the asset applicability rule of lintel_guard_condition and
 * lintel_guard_inspection (migration 008). A unit stay covers the whole unit; a
 * room stay covers unit-level items and its room; a bed stay covers unit-level
 * items, room-level items of its room and its own bed.
 */
export function legAppliesToTenancy(leg: { unit_id: string; room_id: string | null; bed_space_id: string | null }, t: TenancyRef): boolean {
  if (leg.unit_id !== t.unit_id) return false;
  if (t.leg_room === null && t.bed_space_id === null) return true;
  if (leg.room_id !== null && leg.room_id !== t.room_id) return false;
  if (t.bed_space_id !== null && leg.bed_space_id !== null && leg.bed_space_id !== t.bed_space_id) return false;
  return true;
}

/** The same rule in SQL for an asset alias a and a tenancy context alias tc (unit_id, room_id, leg_room, bed_space_id). */
export function assetAppliesSql(a: string, tc: { unitId: string; roomId: string | null; legRoom: string | null; bedId: string | null }): SQL {
  const unit = sql.raw(`${a}.unit_id`);
  const room = sql.raw(`${a}.room_id`);
  const bed = sql.raw(`${a}.bed_space_id`);
  if (tc.legRoom === null && tc.bedId === null) return sql`${unit} = ${tc.unitId}`;
  const roomOk = sql`(${room} IS NULL OR ${room} = ${tc.roomId})`;
  if (tc.bedId === null) return sql`${unit} = ${tc.unitId} AND ${roomOk}`;
  return sql`${unit} = ${tc.unitId} AND ${roomOk} AND (${bed} IS NULL OR ${bed} = ${tc.bedId})`;
}
