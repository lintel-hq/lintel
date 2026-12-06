// Lintel Upkeep verified-charge write, the B3 in-process seam
// (POST /v1/inspections/{inspectionCode}/verified-charge; FR-018, FR-021,
// FR-024; FR-008 scope; BR-DMG-07, BR-INSP-03..06; ADR0023; contract 1.6.0
// wire-rules.md "Rulings applied in 1.6.0"; migrations 009 and 017).
//
// Staff record the verified tenant-caused damage charge of a performed
// move-out inspection: admin on any property, a landlord on a current grant of
// the inspection's property. A domain mutation under the Idempotency-Key
// replay store with Origin and CSRF, as POST /v1/payments.
//
// Order of answers (ADR0023 D9): role, Origin, CSRF and body 400 (core guards;
// the contract bounds amountCentavos to 1..10,000,000, D8), a code sent twice
// in reportCodes 400; then, inside the transaction, the inspection resolved
// under staff scope through tenancy -> space leg (unknown or out of scope is
// the same 404) and locked FOR UPDATE; a body tenancyCode that is not the
// inspection's tenancy 400 on tenancyCode (D2); an existing charge on the
// inspection 409 DUPLICATE_RESOURCE naming inspectionCode (D5); the
// guard_verified conditions, each 422 UNPROCESSABLE rule FR-018 with its reason
// (D3); each report code in sent order, 422 naming it (D1; an unknown code and a
// report outside the inspection share one detail); no final bill header 422
// rule FR-021 "final bill not issued" (D4). Any refusal throws inside the
// transaction, so nothing is written (no charge, link, line, audit or replay).
//
// The insert (savepoint) stores report_id = the first sent code, verified_by =
// the caller, verified_at = now() and scoped evidenceRefs validated under the
// inspection's property (SR-29; nonexistent or foreign-property evidenceRefs
// answer 404 NOT_FOUND with zero writes). Migration 009 posts the final damage line
// (damage:<inspectionId>) and migration 017 links report_id at position 1; the
// route links the other codes at positions 2..n. uq_verified_charge_inspection_tenancy
// is the arbiter of last resort for a concurrent second post (409, D10); a
// database guard refusal the checks above did not catch maps to 422 with the
// rule the trigger names. resultId is the inspectionCode, resource
// verified-charge, code CREATED (D6). Audit VERIFIED_CHARGE_CREATE on target
// verified_charge with the inspection code as target id.
import { sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { mount, readBody, respond, type Deps, type Env } from '../core/http.ts';
import { runIdempotent, type MutationOutcome } from '../core/idempotency.ts';
import { HttpProblem, problems } from '../core/problem.ts';
import { staffPropertyPredicate } from '../core/scope.ts';
import { pathCode } from '../rent/common.ts';
import { money } from '../rent/space-ref.ts';
import { TENANCY_SPACE } from '../rent/tenancy-routes.ts';
import { guardProblem, pgRule, pgState, resolveEvidenceRefs } from './care-common.ts';

interface PostVerifiedCharge { tenancyCode: string; amountCentavos: number; currency: 'PHP'; evidenceRefs: string[]; reportCodes: string[] }

type InspectionRow = { inspection_id: string; kind: 'move_in' | 'move_out'; status: 'pending' | 'performed'; tenancy_id: string; tenancy_code: string; tenancy_status: string; property_id: string };
type ReportRow = { report_id: string; report_code: string; inspection_id: string | null; tenancy_id: string | null; classification: string; verified: boolean };

const duplicateCharge = () => problems.duplicate('inspectionCode', 'A verified charge for this inspection already exists.');
const refuse = (detail: string) => guardProblem('FR-018', detail);
const refuseCode = (index: number, detail: string) => new HttpProblem(422, 'UNPROCESSABLE', detail, { rule: 'FR-018', details: [{ path: `reportCodes.${index}`, message: detail }] });

function pgConstraint(error: unknown): string | undefined {
  for (let e: unknown = error; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const constraint = (e as { constraint?: unknown }).constraint;
    if (typeof constraint === 'string') return constraint;
  }
  return undefined;
}

export function mountVerifiedChargeRoutes(app: Hono<Env>, deps: Deps): void {
  mount(app, deps, 'POST', '/v1/inspections/{inspectionCode}/verified-charge', async c => {
    const inspectionCode = pathCode(c, 'inspectionCode');
    const body = await readBody<PostVerifiedCharge>(c);
    const repeated = body.reportCodes.find((code, i) => body.reportCodes.indexOf(code) !== i);
    if (repeated !== undefined) throw problems.invalidInput('A report code is sent more than once.', [{ path: 'reportCodes', message: `${repeated} is sent more than once` }]);
    const actor = c.get('actor');
    // wire-rules.md: re-check current inspection and evidence scope before replay (FR-008, FR-024, SR-29).
    const preScope = await deps.database.db.execute<{ property_id: string }>(sql`
      SELECT p.property_id::text AS property_id
      FROM inspection i JOIN tenancy t ON t.tenancy_id = i.tenancy_id ${TENANCY_SPACE}
      WHERE i.inspection_code = ${inspectionCode} AND ${staffPropertyPredicate(actor, sql`p.property_id`)}`);
    if (!preScope.rows[0]) throw problems.notFound();
    const out = await runIdempotent(deps.database, {
      actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
      execute: async tx => {
        const found = await tx.execute<InspectionRow>(sql`
          SELECT i.inspection_id::text AS inspection_id, i.kind, i.status, t.tenancy_id::text AS tenancy_id, t.tenancy_code,
                 t.status AS tenancy_status, p.property_id::text AS property_id
          FROM inspection i JOIN tenancy t ON t.tenancy_id = i.tenancy_id ${TENANCY_SPACE}
          WHERE i.inspection_code = ${inspectionCode} AND ${staffPropertyPredicate(actor, sql`p.property_id`)}`);
        const insp = found.rows[0];
        if (!insp) throw problems.notFound();
        // Serialize writers on this inspection; a concurrent second post waits here and then sees the first charge.
        await tx.execute(sql`SELECT 1 FROM inspection WHERE inspection_id = ${insp.inspection_id} FOR UPDATE`);
        if (body.tenancyCode !== insp.tenancy_code) {
          throw problems.invalidInput('The tenancyCode is not the tenancy of the inspection.', [{ path: 'tenancyCode', message: 'Not the tenancy of the inspection' }]);
        }
        await resolveEvidenceRefs(tx, actor, insp.property_id, body.evidenceRefs);
        const charged = await tx.execute(sql`SELECT 1 FROM verified_charge WHERE inspection_id = ${insp.inspection_id}`);
        if (charged.rows.length) throw duplicateCharge();

        // guard_verified, checked first so each refusal carries its reason (ADR0023 D3).
        if (insp.kind !== 'move_out') throw refuse('The inspection is a move-in inspection; a verified charge needs a performed move-out inspection.');
        if (insp.status !== 'performed') throw refuse('The move-out inspection is not performed.');
        if (insp.tenancy_status !== 'ended') throw refuse('The tenancy has not ended.');
        const facts = await tx.execute<{ baseline: boolean; chargeable: boolean }>(sql`
          SELECT EXISTS (SELECT 1 FROM condition_record cr JOIN inspection b ON b.inspection_id = cr.inspection_id
                         WHERE b.tenancy_id = ${insp.tenancy_id} AND b.kind = 'move_in' AND b.status = 'performed') AS baseline,
                 EXISTS (SELECT 1 FROM damage_report r WHERE r.inspection_id = ${insp.inspection_id} AND r.tenancy_id = ${insp.tenancy_id}
                         AND r.classification = 'tenant_caused' AND r.verified_by IS NOT NULL) AS chargeable`);
        if (!facts.rows[0].baseline) throw refuse('The tenancy has no performed move-in baseline.');
        if (!facts.rows[0].chargeable) throw refuse('The inspection has no verified tenant-caused damage report.');

        // Every sent code, in order: a verified tenant-caused report of this inspection and tenancy (ADR0023 D1).
        const reports = await tx.execute<ReportRow>(sql`
          SELECT r.report_id::text AS report_id, r.report_code, r.inspection_id::text AS inspection_id, r.tenancy_id::text AS tenancy_id,
                 r.classification, r.verified_by IS NOT NULL AS verified
          FROM damage_report r
          WHERE r.report_code IN (SELECT jsonb_array_elements_text(${JSON.stringify(body.reportCodes)}::jsonb))`);
        const byCode = new Map(reports.rows.map(r => [r.report_code, r]));
        const reportIds = body.reportCodes.map((code, i) => {
          const r = byCode.get(code);
          if (!r || r.inspection_id !== insp.inspection_id || r.tenancy_id !== insp.tenancy_id) throw refuseCode(i, `${code} is not a damage report of this inspection.`);
          if (!r.verified) throw refuseCode(i, `${code} is not verified.`);
          if (r.classification !== 'tenant_caused') throw refuseCode(i, `${code} is not classified tenant-caused.`);
          return r.report_id;
        });

        const finalBill = await tx.execute(sql`SELECT 1 FROM bill WHERE tenancy_id = ${insp.tenancy_id} AND kind = 'final'`);
        if (!finalBill.rows.length) throw guardProblem('FR-021', 'final bill not issued');

        try {
          await tx.transaction(async sp => {
            const inserted = await sp.execute<{ verified_charge_id: string }>(sql`
              INSERT INTO verified_charge (inspection_id, report_id, tenancy_id, amount, classification_snapshot, verified_by, verified_at, evidence_refs)
              VALUES (${insp.inspection_id}, ${reportIds[0]}, ${insp.tenancy_id}, ${money(body.amountCentavos)}, 'tenant_caused', ${actor.userId}, now(),
                      ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(body.evidenceRefs)}::jsonb)))
              RETURNING verified_charge_id::text AS verified_charge_id`);
            const chargeId = inserted.rows[0].verified_charge_id;
            // Position 1 (report_id) is linked by migration 017; the rest follow in sent order.
            for (let i = 1; i < reportIds.length; i += 1) {
              await sp.execute(sql`INSERT INTO verified_charge_report (verified_charge_id, report_id, position) VALUES (${chargeId}, ${reportIds[i]}, ${i + 1})`);
            }
          });
        } catch (error) {
          const state = pgState(error);
          if (state === '23505' && pgConstraint(error) === 'uq_verified_charge_inspection_tenancy') throw duplicateCharge();
          if (state === '23514') throw guardProblem(pgRule(error) ?? 'FR-018', 'The database refused the verified charge for this inspection.');
          throw error;
        }
        const posted = await tx.execute<{ bill_number: string }>(sql`
          SELECT bl.bill_number FROM verified_charge vc JOIN bill_item bi ON bi.verified_charge_id = vc.verified_charge_id JOIN bill bl ON bl.bill_id = bi.bill_id
          WHERE vc.inspection_id = ${insp.inspection_id}`);
        return {
          result: { resultId: inspectionCode, resource: 'verified-charge', code: 'CREATED' },
          status: 201,
          audit: {
            action: 'VERIFIED_CHARGE_CREATE', targetType: 'verified_charge', targetId: inspectionCode, propertyId: BigInt(insp.property_id),
            before: null,
            after: { inspectionCode, tenancyCode: insp.tenancy_code, reportCodes: body.reportCodes, amountCentavos: body.amountCentavos, currency: body.currency,
              evidenceRefs: body.evidenceRefs, billNumber: posted.rows[0]?.bill_number ?? null },
          },
        } satisfies MutationOutcome;
      },
    });
    return respond(c, out.body, out.status);
  });
}
