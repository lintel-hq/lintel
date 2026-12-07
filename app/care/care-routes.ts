// Lintel Upkeep reads (FR-009 assets; FR-010 categories and damage reports;
// FR-012 condition records; FR-015 repairs; FR-016 repair history; FR-008
// scope; SR-12; BR-AUTH-02/03; wire-rules.md). Staff rows are scoped by the
// property of the unit they hang off, with the staff predicate in the same
// statement as the read. A tenant reads only the damage reports it submitted
// (SR-12, security-privacy.md: "Own submissions only"); issue categories are a
// lookup readable by every role and are not private care history. An
// out-of-scope or unknown code is the same 404 with no fields.
//
// The inspection, verified-charge, maintenance schedule, maintenance task and
// recurring flag reads (ADR0020 D7/D8) live in inspection-maintenance-routes.ts.
import { sql, type SQL } from 'drizzle-orm';
import type { Hono } from 'hono';
import { pageHeaders } from '../core/admin-routes.ts';
import { mount, readQuery, respond, type Deps, type Env } from '../core/http.ts';
import { problems } from '../core/problem.ts';
import { staffPropertyPredicate, type Actor } from '../core/scope.ts';
import { iso, pageSql, pathCode, type PageQuery } from '../rent/common.ts';
import { centavos } from '../rent/tenancy-routes.ts';
import { mountAssetWriteRoutes } from './asset-writes.ts';
import { mountReportWriteRoutes } from './report-writes.ts';
import { mountEvidenceRoutes } from './evidence-routes.ts';

type AssetQuery = PageQuery & { unitCode?: string; roomCode?: string };
type CareQuery = PageQuery & { propertyCode?: string; tenancyCode?: string; assetCode?: string };

const and = (parts: (SQL | null)[]) => sql.join(parts.filter((x): x is SQL => x !== null), sql` AND `);

async function count(deps: Deps, from: SQL, where: SQL): Promise<number> {
  return Number((await deps.database.db.execute<{ n: number }>(sql`SELECT count(*)::int AS n ${from} WHERE ${where}`)).rows[0].n);
}

// ---- assets (FR-009) ----
type AssetRow = { asset_code: string; unit_code: string; room_code: string | null; space_code: string | null; asset_type: string; description: string; installed_at: string | null; retired_at: string | null; created_at: string };
const assetFrom = sql`FROM property_asset a JOIN rental_unit u ON u.unit_id = a.unit_id LEFT JOIN room r ON r.room_id = a.room_id LEFT JOIN bed_space b ON b.bed_space_id = a.bed_space_id`;
const assetSelect = sql`SELECT a.asset_code, u.unit_code, r.room_code, b.space_code, a.asset_type, a.description, a.installed_at::text AS installed_at,
  ${iso(sql`a.retired_at`)} AS retired_at, ${iso(sql`a.created_at`)} AS created_at ${assetFrom}`;
const assetDto = (r: AssetRow) => ({ assetCode: r.asset_code, unitCode: r.unit_code, roomCode: r.room_code, spaceCode: r.space_code, assetType: r.asset_type, description: r.description, installedAt: r.installed_at, retiredAt: r.retired_at, createdAt: r.created_at });

// ---- condition records (FR-012) ----
type ConditionRow = { condition_code: string; asset_code: string; inspection_code: string | null; tenancy_code: string | null; condition_state: string; notes: string | null; attachment_refs: string[]; recorded_by: string | null; recorded_at: string };
const conditionFrom = sql`FROM condition_record c JOIN property_asset a ON a.asset_id = c.asset_id JOIN rental_unit u ON u.unit_id = a.unit_id JOIN property p ON p.property_id = u.property_id
  LEFT JOIN inspection i ON i.inspection_id = c.inspection_id LEFT JOIN tenancy t ON t.tenancy_id = c.tenancy_id`;
const conditionSelect = sql`SELECT c.condition_code, a.asset_code, i.inspection_code, t.tenancy_code, c.condition_state, c.notes, c.attachment_refs,
  c.recorded_by::text AS recorded_by, ${iso(sql`c.recorded_at`)} AS recorded_at ${conditionFrom}`;
const conditionDto = (r: ConditionRow) => ({ conditionCode: r.condition_code, assetCode: r.asset_code, inspectionCode: r.inspection_code, tenancyCode: r.tenancy_code, conditionState: r.condition_state, notes: r.notes, attachmentRefs: r.attachment_refs, recordedBy: r.recorded_by, recordedAt: r.recorded_at });

// ---- damage reports (FR-010/011/015) ----
type ReportRow = {
  report_code: string; unit_code: string; room_code: string | null; space_code: string | null; tenancy_code: string | null; asset_code: string | null; inspection_code: string | null;
  category_code: string; baseline_code: string | null; description: string; classification: string; status: string; attachment_refs: string[];
  reported_by: string | null; reported_at: string; verified_by: string | null; verified_at: string | null; resolution_note: string | null; resolved_by: string | null; resolved_at: string | null; created_at: string;
};
const reportFrom = sql`FROM damage_report d JOIN rental_unit u ON u.unit_id = d.unit_id JOIN property p ON p.property_id = u.property_id
  JOIN issue_category ic ON ic.issue_category_id = d.issue_category_id
  LEFT JOIN room r ON r.room_id = d.room_id LEFT JOIN bed_space b ON b.bed_space_id = d.bed_space_id LEFT JOIN tenancy t ON t.tenancy_id = d.tenancy_id
  LEFT JOIN property_asset a ON a.asset_id = d.asset_id LEFT JOIN inspection i ON i.inspection_id = d.inspection_id
  LEFT JOIN condition_record bc ON bc.condition_id = d.baseline_condition_id`;
const reportSelect = sql`SELECT d.report_code, u.unit_code, r.room_code, b.space_code, t.tenancy_code, a.asset_code, i.inspection_code, ic.category_code,
  bc.condition_code AS baseline_code, d.description, d.classification, d.status, d.attachment_refs,
  d.reported_by::text AS reported_by, ${iso(sql`d.reported_at`)} AS reported_at, d.verified_by::text AS verified_by, ${iso(sql`d.verified_at`)} AS verified_at,
  d.resolution_note, d.resolved_by::text AS resolved_by, ${iso(sql`d.resolved_at`)} AS resolved_at, ${iso(sql`d.created_at`)} AS created_at ${reportFrom}`;
const reportDto = (r: ReportRow) => ({
  reportCode: r.report_code, unitCode: r.unit_code, roomCode: r.room_code, spaceCode: r.space_code, tenancyCode: r.tenancy_code, assetCode: r.asset_code,
  inspectionCode: r.inspection_code, issueCategoryCode: r.category_code, baselineConditionCode: r.baseline_code, description: r.description,
  classification: r.classification, status: r.status, attachmentRefs: r.attachment_refs, reportedBy: r.reported_by, reportedAt: r.reported_at,
  verifiedBy: r.verified_by, verifiedAt: r.verified_at, resolutionNote: r.resolution_note, resolvedBy: r.resolved_by, resolvedAt: r.resolved_at, createdAt: r.created_at,
});

/** SR-12: a tenant sees only its own submissions; staff see their current property scope. */
function reportScope(actor: Actor): SQL {
  return actor.role === 'tenant' ? sql`d.reported_by = ${actor.userId}` : staffPropertyPredicate(actor, sql`u.property_id`);
}

// ---- repairs (FR-015/016) ----
type RepairRow = { report_code: string; action: string; cost_centavos: string; repaired_at: string | null; recorded_by: string | null; created_at: string };
const repairDto = (r: RepairRow) => ({ reportCode: r.report_code, action: r.action, costCentavos: Number(r.cost_centavos), currency: 'PHP', repairedAt: r.repaired_at, recordedBy: r.recorded_by, createdAt: r.created_at });

export function mountCareRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps.database;
  mountAssetWriteRoutes(app, deps);
  mountEvidenceRoutes(app, deps);
  mountReportWriteRoutes(app, deps);

  mount(app, deps, 'GET', '/v1/issue-categories', async c => {
    const q = readQuery<PageQuery>(c);
    const rows = await db.execute<{ category_code: string; name: string; description: string | null; created_at: string }>(sql`
      SELECT category_code, name, description, ${iso(sql`created_at`)} AS created_at FROM issue_category
      ORDER BY created_at, issue_category_id ${pageSql(q)}`);
    const total = await count(deps, sql`FROM issue_category`, sql`TRUE`);
    const items = rows.rows.map(r => ({ categoryCode: r.category_code, name: r.name, description: r.description, createdAt: r.created_at }));
    return respond(c, { items, page: q.page, limit: q.limit, total }, 200, pageHeaders(c.req.path, q, total));
  });

  mount(app, deps, 'GET', '/v1/assets', async c => {
    const q = readQuery<AssetQuery>(c);
    const where = and([staffPropertyPredicate(c.get('actor'), sql`u.property_id`),
      q.unitCode === undefined ? null : sql`u.unit_code = ${q.unitCode}`,
      q.roomCode === undefined ? null : sql`r.room_code = ${q.roomCode}`]);
    const rows = await db.execute<AssetRow>(sql`${assetSelect} WHERE ${where} ORDER BY a.created_at, a.asset_id ${pageSql(q)}`);
    const total = await count(deps, assetFrom, where);
    return respond(c, { items: rows.rows.map(assetDto), page: q.page, limit: q.limit, total }, 200, pageHeaders(c.req.path, q, total, { unitCode: q.unitCode, roomCode: q.roomCode }));
  });

  mount(app, deps, 'GET', '/v1/assets/{assetCode}', async c => {
    const code = pathCode(c, 'assetCode');
    const rows = await db.execute<AssetRow>(sql`${assetSelect} WHERE a.asset_code = ${code} AND ${staffPropertyPredicate(c.get('actor'), sql`u.property_id`)}`);
    if (!rows.rows[0]) throw problems.notFound();
    return respond(c, assetDto(rows.rows[0]));
  });

  mount(app, deps, 'GET', '/v1/assets/{assetCode}/repair-history', async c => {
    const code = pathCode(c, 'assetCode');
    const q = readQuery<PageQuery>(c);
    const asset = await db.execute<{ asset_id: string }>(sql`
      SELECT a.asset_id::text AS asset_id FROM property_asset a JOIN rental_unit u ON u.unit_id = a.unit_id
      WHERE a.asset_code = ${code} AND ${staffPropertyPredicate(c.get('actor'), sql`u.property_id`)}`);
    if (!asset.rows[0]) throw problems.notFound();
    const assetId = asset.rows[0].asset_id;
    const rows = await db.execute<RepairRow>(sql`
      SELECT h.report_code, h.action, ${centavos(sql`h.cost`)} AS cost_centavos, ${iso(sql`h.repaired_at`)} AS repaired_at,
             h.recorded_by::text AS recorded_by, ${iso(sql`h.created_at`)} AS created_at
      FROM v_repair_history h WHERE h.asset_id = ${assetId}
      ORDER BY h.created_at, h.repair_id ${pageSql(q)}`);
    const total = await count(deps, sql`FROM v_repair_history`, sql`asset_id = ${assetId}`);
    return respond(c, { items: rows.rows.map(repairDto), page: q.page, limit: q.limit, total }, 200, pageHeaders(c.req.path, q, total));
  });

  mount(app, deps, 'GET', '/v1/condition-records', async c => {
    const q = readQuery<CareQuery>(c);
    const where = and([staffPropertyPredicate(c.get('actor'), sql`u.property_id`),
      q.propertyCode === undefined ? null : sql`p.property_code = ${q.propertyCode}`,
      q.tenancyCode === undefined ? null : sql`t.tenancy_code = ${q.tenancyCode}`,
      q.assetCode === undefined ? null : sql`a.asset_code = ${q.assetCode}`]);
    const rows = await db.execute<ConditionRow>(sql`${conditionSelect} WHERE ${where} ORDER BY c.recorded_at, c.condition_id ${pageSql(q)}`);
    const total = await count(deps, conditionFrom, where);
    return respond(c, { items: rows.rows.map(conditionDto), page: q.page, limit: q.limit, total }, 200,
      pageHeaders(c.req.path, q, total, { propertyCode: q.propertyCode, tenancyCode: q.tenancyCode, assetCode: q.assetCode }));
  });

  mount(app, deps, 'GET', '/v1/condition-records/{conditionCode}', async c => {
    const code = pathCode(c, 'conditionCode');
    const rows = await db.execute<ConditionRow>(sql`${conditionSelect} WHERE c.condition_code = ${code} AND ${staffPropertyPredicate(c.get('actor'), sql`u.property_id`)}`);
    if (!rows.rows[0]) throw problems.notFound();
    return respond(c, conditionDto(rows.rows[0]));
  });

  mount(app, deps, 'GET', '/v1/damage-reports', async c => {
    const q = readQuery<CareQuery>(c);
    const where = and([reportScope(c.get('actor')),
      q.propertyCode === undefined ? null : sql`p.property_code = ${q.propertyCode}`,
      q.tenancyCode === undefined ? null : sql`t.tenancy_code = ${q.tenancyCode}`,
      q.assetCode === undefined ? null : sql`a.asset_code = ${q.assetCode}`]);
    const rows = await db.execute<ReportRow>(sql`${reportSelect} WHERE ${where} ORDER BY d.created_at, d.report_id ${pageSql(q)}`);
    const total = await count(deps, reportFrom, where);
    return respond(c, { items: rows.rows.map(reportDto), page: q.page, limit: q.limit, total }, 200,
      pageHeaders(c.req.path, q, total, { propertyCode: q.propertyCode, tenancyCode: q.tenancyCode, assetCode: q.assetCode }));
  });

  mount(app, deps, 'GET', '/v1/damage-reports/{reportCode}', async c => {
    const code = pathCode(c, 'reportCode');
    const rows = await db.execute<ReportRow>(sql`${reportSelect} WHERE d.report_code = ${code} AND ${reportScope(c.get('actor'))}`);
    if (!rows.rows[0]) throw problems.notFound();
    return respond(c, reportDto(rows.rows[0]));
  });

  mount(app, deps, 'GET', '/v1/damage-reports/{reportCode}/repairs', async c => {
    const code = pathCode(c, 'reportCode');
    const q = readQuery<PageQuery>(c);
    const report = await db.execute<{ report_id: string }>(sql`
      SELECT d.report_id::text AS report_id FROM damage_report d JOIN rental_unit u ON u.unit_id = d.unit_id
      WHERE d.report_code = ${code} AND ${staffPropertyPredicate(c.get('actor'), sql`u.property_id`)}`);
    if (!report.rows[0]) throw problems.notFound();
    const reportId = report.rows[0].report_id;
    const rows = await db.execute<RepairRow>(sql`
      SELECT ${code}::text AS report_code, rp.action_description AS action, ${centavos(sql`rp.cost`)} AS cost_centavos, ${iso(sql`rp.completed_at`)} AS repaired_at,
             rp.recorded_by::text AS recorded_by, ${iso(sql`rp.created_at`)} AS created_at
      FROM upkeep_task rp WHERE rp.report_id = ${reportId} AND rp.task_type = 'damage_repair'
      ORDER BY rp.created_at, rp.task_id ${pageSql(q)}`);
    const total = await count(deps, sql`FROM upkeep_task`, sql`report_id = ${reportId} AND task_type = 'damage_repair'`);
    return respond(c, { items: rows.rows.map(repairDto), page: q.page, limit: q.limit, total }, 200, pageHeaders(c.req.path, q, total));
  });
}
