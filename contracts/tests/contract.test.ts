import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { schemas } from '../zod/index.ts';
import { loadContract, checkContract } from '../scripts/check-contract.ts';

/** ADR0033: the place fields every Statement fixture now carries (contract 1.13.0); TEN-1205-01's bed in 001_core1205. */
const place = { propertyAddressLine: 'Synthetic address', propertyCity: 'Synthetic city', stay: { kind: 'bed', unitCode: 'U-1205', roomCode: 'U-1205-BR1', roomLabel: 'BR1', spaceCode: 'U-1205-BR1-B1', spaceLabel: 'B1' } };

describe('requirement-backed contract regression checks', () => {
  it('TC-FR-004-CONTRACT-01 rejects fractional and overflowing centavos', () => {
    expect(schemas.MoneyCentavos.safeParse(50000).success).toBe(true);
    expect(schemas.MoneyCentavos.safeParse(50000.5).success).toBe(false);
    expect(schemas.MoneyCentavos.safeParse(1000000000000).success).toBe(false);
  });
  it('TC-FR-008-CONTRACT-01 rejects the retired maintenance/service roles', () => {
    expect(schemas.Role.safeParse('tenant').success).toBe(true);
    expect(schemas.Role.safeParse('maintenance').success).toBe(false);
    expect(schemas.Role.safeParse('service').success).toBe(false);
  });
  it('TC-FR-010-CONTRACT-01 prevents reporter-supplied verification fields', () => {
    const report = { unitCode: 'U-1205', issueCategoryCode: 'CAT-PLUMBING', description: 'Synthetic fixture issue' };
    expect(schemas.CreateDamageReport.safeParse(report).success).toBe(true);
    expect(schemas.CreateDamageReport.safeParse({ ...report, classification: 'tenant_caused' }).success).toBe(false);
    expect(schemas.CreateDamageReport.safeParse({ ...report, verifiedBy: '00000000-0000-4000-8000-000000000001' }).success).toBe(false);
  });
  it('TC-FR-002-CONTRACT-01 encodes exactly one requested space grain', () => {
    expect(schemas.SpaceRef.safeParse({ kind: 'bed', spaceCode: 'U-1205-BR1-B1' }).success).toBe(true);
    expect(schemas.SpaceRef.safeParse({ kind: 'bed', spaceCode: 'U-1205-BR1-B1', roomCode: 'U-1205-BR1' }).success).toBe(false);
  });
  it('TC-FR-014-CONTRACT-01 cannot store overdue as a task status', () => {
    expect(schemas.TaskStatus.safeParse('pending').success).toBe(true);
    expect(schemas.TaskStatus.safeParse('overdue').success).toBe(false);
  });
  it('TC-FR-012-CONTRACT-01 accepts opaque evidence refs and rejects URLs/paths', () => {
    expect(schemas.EvidenceRef.safeParse('EV-00000000-0000-4000-8000-000000000001').success).toBe(true);
    expect(schemas.EvidenceRef.safeParse('https://untrusted.invalid/photo').success).toBe(false);
    expect(schemas.EvidenceRef.safeParse('../../.env').success).toBe(false);
  });
  it('TC-NFR-API-002-CONTRACT-01 requires the violated rule on a 422 problem', () => {
    const problem = { type: 'about:blank', title: 'Unprocessable', status: 422, detail: 'Synthetic rule failure', instance: '/v1/payments', code: 'UNPROCESSABLE', retryable: false };
    expect(schemas.Problem.safeParse(problem).success).toBe(false);
    expect(schemas.Problem.safeParse({ ...problem, rule: 'FR-003' }).success).toBe(true);
  });
  it('TC-FR-004-CONTRACT-02 preserves individual-scope recipient shape', () => {
    expect(schemas.ChargeTarget.safeParse({ scope: 'individual', unitCode: 'U-1205', tenancyCode: 'TEN-1205-06' }).success).toBe(true);
    expect(schemas.ChargeTarget.safeParse({ scope: 'individual', unitCode: 'U-1205' }).success).toBe(false);
  });
  it('TC-NFR-API-001-CONTRACT-01 checks authored schemas/routes/headers/golden fixture', () => {
    expect(checkContract(loadContract()).errors).toEqual([]);
  });
  it('TC-NFR-API-001-CONTRACT-02 detects an independently edited YAML schema', () => {
    const document = structuredClone(loadContract());
    document.components.schemas.MoneyCentavos.maximum = 1000000000000;
    expect(checkContract(document).errors.some((s: string) => s.includes('schema drift MoneyCentavos'))).toBe(true);
  });
  it('TC-NFR-API-001-CONTRACT-03 detects missing route and CSRF/idempotency headers', () => {
    const document = structuredClone(loadContract());
    delete document.paths['/v1/tenancies'].post;
    expect(checkContract(document).errors.some((s: string) => s.includes('method/path drift'))).toBe(true);
    const changed = structuredClone(loadContract());
    changed.paths['/v1/payments'].post.parameters = [];
    expect(checkContract(changed).errors.some((s: string) => s.includes('header drift POST /v1/payments'))).toBe(true);
  });
  it('TC-FR-019-CONTRACT-01 restricts and clears only persisted room or bed targets', () => {
    for (const name of ['RestrictSpace', 'ClearSpace']) {
      const request = { reportCode: 'DMG-1205-01', reason: 'Synthetic verified finding' };
      expect(schemas[name].safeParse({ ...request, space: { kind: 'room', roomCode: 'U-1205-BR1' } }).success).toBe(true);
      expect(schemas[name].safeParse({ ...request, space: { kind: 'bed', spaceCode: 'U-1205-BR1-B1' } }).success).toBe(true);
      expect(schemas[name].safeParse({ ...request, space: { kind: 'unit', unitCode: 'U-1205' } }).success).toBe(false);
    }
  });
  it('TC-FR-012-CONTRACT-02 allows the empty checklist when no registered assets apply', () => {
    expect(schemas.CompleteInspection.safeParse({ conditionCodes: [] }).success).toBe(true);
    expect(schemas.CompleteInspection.safeParse({ conditionCodes: ['COND-1205-01'] }).success).toBe(true);
    expect(schemas.CompleteInspection.safeParse({}).success).toBe(false);
  });
  it('TC-FR-016-CONTRACT-01 requires the property for a single-property dashboard', () => {
    expect(schemas.DashboardQuery?.safeParse({ propertyCode: 'PROP-001' }).success).toBe(true);
    expect(schemas.DashboardQuery?.safeParse({}).success).toBe(false);
    const parameters = loadContract().paths['/v1/dashboard/summary'].get.parameters;
    expect(parameters.find((p: any) => p.in === 'query' && p.name === 'propertyCode')?.required).toBe(true);
  });
  it('TC-FR-008-CONTRACT-02 detects removal of session authentication', () => {
    const document = structuredClone(loadContract());
    document.paths['/v1/payments'].post.security = [];
    expect(checkContract(document).errors.some((s: string) => s.includes('security drift POST /v1/payments'))).toBe(true);
  });
  it('TC-FR-008-CONTRACT-03 detects changes to required authentication header definitions', () => {
    const document = structuredClone(loadContract());
    document.components.parameters.CsrfToken.name = 'X-Unchecked-Token';
    document.components.parameters.IdempotencyKey.required = false;
    const errors = checkContract(document).errors;
    expect(errors.some((s: string) => s.includes('header definition drift CsrfToken'))).toBe(true);
    expect(errors.some((s: string) => s.includes('header definition drift IdempotencyKey'))).toBe(true);
  });
  it('TC-NFR-API-001-CONTRACT-04 detects changed query and required path parameters', () => {
    const document = structuredClone(loadContract());
    document.paths['/v1/bills'].get.parameters = document.paths['/v1/bills'].get.parameters.filter((p: any) => p.name !== 'billingCycleId');
    document.paths['/v1/tenants/{id}'].get.parameters[0].required = false;
    document.paths['/v1/dashboard/summary'].get['x-query-schema'] = { $ref: '#/components/schemas/PageQuery' };
    const errors = checkContract(document).errors;
    expect(errors.some((s: string) => s.includes('query parameter drift GET /v1/bills'))).toBe(true);
    expect(errors.some((s: string) => s.includes('path parameter drift GET /v1/tenants/{id}'))).toBe(true);
    expect(errors.some((s: string) => s.includes('query schema drift GET /v1/dashboard/summary'))).toBe(true);
  });
  it('TC-FR-008-CONTRACT-04 accepts DUPLICATE_RESOURCE as a 409 problem that names the clashing field', () => {
    const problem = { type: 'about:blank', title: 'Conflict', status: 409, detail: 'A user with this email already exists.', instance: '/v1/auth/users', code: 'DUPLICATE_RESOURCE', retryable: false, details: [{ path: 'email', message: 'Already exists' }] };
    expect(schemas.Problem.safeParse(problem).success).toBe(true);
    expect(schemas.Problem.safeParse({ ...problem, code: 'DUPLICATE_EMAIL' }).success).toBe(false);
    const conflict = loadContract().components.responses.Problem409;
    expect(conflict.description).toContain('DUPLICATE_RESOURCE');
  });
  it('TC-FR-008-CONTRACT-05 allows the rotated session cookie on authenticated responses and detects its removal', () => {
    const document = loadContract();
    expect(document.paths['/v1/auth/me'].get.responses['200'].headers['Set-Cookie']).toBeDefined();
    expect(document.paths['/v1/properties'].get.responses['200'].headers['Set-Cookie']).toBeDefined();
    expect(document.paths['/v1/health'].get.responses['200'].headers['Set-Cookie']).toBeUndefined();
    expect(document.components.responses.Problem401.headers['Set-Cookie']).toBeUndefined();
    const changed = structuredClone(document);
    delete changed.paths['/v1/auth/me'].get.responses['200'].headers['Set-Cookie'];
    delete changed.components.responses.Problem404.headers['Set-Cookie'];
    const errors = checkContract(changed).errors;
    expect(errors.some((s: string) => s.includes('session rotation Set-Cookie drift GET /v1/auth/me'))).toBe(true);
    expect(errors.some((s: string) => s.includes('session rotation Set-Cookie drift Problem404'))).toBe(true);
  });
  it('TC-FR-018-CONTRACT-01 allows a ready verified charge without a bill number and keeps reportCodes an array', () => {
    const charge = { inspectionCode: 'INSP-1205-MO-01', tenancyCode: 'TEN-1205-01', reportCodes: ['DMG-1205-01'], amountCentavos: 150000, currency: 'PHP', classificationSnapshot: 'tenant_caused', verifiedBy: '00000000-0000-4000-8000-000000000001', verifiedAt: '2026-09-30T08:00:00.000Z', evidenceRefs: [], state: 'ready', billNumber: null, createdAt: '2026-09-30T08:00:00.000Z' };
    expect(schemas.VerifiedCharge.safeParse(charge).success).toBe(true);
    expect(schemas.VerifiedCharge.safeParse({ ...charge, state: 'billed', billNumber: 'BILL-1205-F-01' }).success).toBe(true);
    expect(schemas.VerifiedCharge.safeParse({ ...charge, reportCodes: 'DMG-1205-01' }).success).toBe(false);
    const { billNumber, ...missing } = charge;
    expect(billNumber).toBeNull();
    expect(schemas.VerifiedCharge.safeParse(missing).success).toBe(false);
  });
  it('TC-FR-014-CONTRACT-02 maintenance reads filter by property and asset only; care reads keep tenancyCode', () => {
    const document = loadContract();
    for (const path of ['/v1/maintenance-schedules', '/v1/maintenance-tasks', '/v1/recurring-maintenance']) {
      const names = document.paths[path].get.parameters.filter((p: any) => p.in === 'query').map((p: any) => p.name).sort();
      expect(names).toEqual(['assetCode', 'limit', 'page', 'propertyCode']);
      expect(document.paths[path].get['x-query-schema']).toEqual({ $ref: '#/components/schemas/MaintenanceQuery' });
    }
    for (const path of ['/v1/inspections', '/v1/condition-records', '/v1/damage-reports']) {
      const names = document.paths[path].get.parameters.filter((p: any) => p.in === 'query').map((p: any) => p.name).sort();
      expect(names).toEqual(['assetCode', 'limit', 'page', 'propertyCode', 'tenancyCode']);
    }
    expect(schemas.MaintenanceQuery?.safeParse({ assetCode: 'AST-1205-01' }).success).toBe(true);
    expect(schemas.MaintenanceQuery?.safeParse({ tenancyCode: 'TEN-1205-01' }).success).toBe(false);
  });
  it('TC-NFR-API-001-CONTRACT-05 keeps the ADR0020 wire rulings published in 1.2.0', () => {
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.2.0', 'ALREADY_PAID', 'roomLabel', 'spaceLabel', 'Asia/Manila', 'posted cycle', 'previous balance', 'property code is immutable']) {
      expect(rules).toContain(phrase);
    }
  });
  it('TC-NFR-API-001-CONTRACT-06 keeps the ADR0021 overpayment credit rulings published in 1.3.0', () => {
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.3.0', '201 CREATED', 'oldest credit first', 'creditForwardedCentavos', 'creditAppliedCentavos', 'DUPLICATE_RESOURCE, answered first']) {
      expect(rules).toContain(phrase);
    }
    expect(rules).not.toContain('is not offered by this version');
  });
  it('TC-FR-003-CONTRACT-01 Payment and Statement carry the credit figures as required nonnegative integers', () => {
    const payment = { billNumber: 'BILL-1205-01', transactionReference: 'REF-1', amountCentavos: 600000, creditForwardedCentavos: 45000, currency: 'PHP', paidAt: '2026-10-01T08:00:00+08:00', createdAt: '2026-10-01T08:00:00+08:00', officialReceiptNumber: null, paymentMethod: null };
    expect(schemas.Payment.safeParse(payment).success).toBe(true);
    const { creditForwardedCentavos, ...noCredit } = payment;
    expect(creditForwardedCentavos).toBe(45000);
    expect(schemas.Payment.safeParse(noCredit).success).toBe(false);
    expect(schemas.Payment.safeParse({ ...payment, creditForwardedCentavos: -1 }).success).toBe(false);
    const statement = { billNumber: 'BILL-1205-01', cycleCode: 'CYC-2026-09', tenancyCode: 'TEN-1205-01', kind: 'regular', issueDate: '2026-10-01', dueDate: '2026-10-05', items: [],
      billedCentavos: 555000, paidCentavos: 600000, depositAppliedCentavos: 0, balanceCentavos: 0, creditAppliedCentavos: 0, creditForwardedCentavos: 45000, creditRefundOwedCentavos: 0, creditBalanceCentavos: 0,
      previousBalanceCentavos: 0, totalDueCentavos: 0, currency: 'PHP', status: 'paid', propertyName: 'Sampaloc Residences', tenantName: 'Juan Dela Cruz', ...place };
    expect(schemas.Statement.safeParse(statement).success).toBe(true);
    for (const field of ['creditAppliedCentavos', 'creditForwardedCentavos'] as const) {
      const { [field]: _, ...missing } = statement;
      expect(schemas.Statement.safeParse(missing).success).toBe(false);
      expect(schemas.Statement.safeParse({ ...statement, [field]: -1 }).success).toBe(false);
    }
    const yaml = loadContract().components.schemas;
    expect(yaml.Payment.required).toContain('creditForwardedCentavos');
    expect(yaml.Statement.required).toEqual(expect.arrayContaining(['creditAppliedCentavos', 'creditForwardedCentavos']));
  });
  it('TC-NFR-API-001-CONTRACT-07 keeps the ADR0022 credit refund rulings published in 1.4.0', () => {
    const document = loadContract();
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.4.0', 'REFUND-<tenancyCode>-<n>', 'settlement marker', 'oldest first', 'ALREADY_PAID', 'DUPLICATE_RESOURCE naming transactionReference', 'creditRefundOwedCentavos', 'Not legal advice']) {
      expect(rules).toContain(phrase);
    }
    const listing = document.paths['/v1/tenancies/{id}/credit-refunds'].get;
    expect(listing.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/CreditRefundPage');
    const payout = document.paths['/v1/credit-refunds/{id}/payout'].post;
    expect(payout['x-roles']).toEqual(['admin', 'landlord']);
    expect(payout['x-idempotency']).toBe('committed-domain-key');
    expect(payout.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/CreditRefundPayout');
  });
  it('TC-FR-007-CONTRACT-01 CreditRefund, CreditRefundPayout and Statement.creditRefundOwedCentavos carry the ADR0022 refund', () => {
    const owed = { refundCode: 'REFUND-TEN-1205-01-1', tenancyCode: 'TEN-1205-01', amountCentavos: 35000, currency: 'PHP', status: 'owed', transactionReference: null, paidAt: null, createdAt: '2026-10-17T04:00:00Z' };
    expect(schemas.CreditRefund.safeParse(owed).success).toBe(true);
    expect(schemas.CreditRefund.safeParse({ ...owed, status: 'paid', transactionReference: 'RF-1', paidAt: '2026-10-17T05:00:00+08:00' }).success).toBe(true);
    expect(schemas.CreditRefund.safeParse({ ...owed, status: 'forfeited' }).success).toBe(false);
    expect(schemas.CreditRefund.safeParse({ ...owed, amountCentavos: 0 }).success).toBe(false);
    expect(schemas.CreditRefund.safeParse({ ...owed, refundCode: 'refund-1' }).success).toBe(false);
    expect(schemas.CreditRefundPayout.safeParse({ transactionReference: 'RF-1' }).success).toBe(true);
    expect(schemas.CreditRefundPayout.safeParse({ transactionReference: '' }).success).toBe(false);
    expect(schemas.CreditRefundPayout.safeParse({ transactionReference: 'RF-1', amountCentavos: 35000 }).success).toBe(false);
    const statement = { billNumber: 'BILL-1205-01', cycleCode: 'CYC-2026-09', tenancyCode: 'TEN-1205-01', kind: 'final', issueDate: '2026-09-30', dueDate: '2026-10-05', items: [],
      billedCentavos: 0, paidCentavos: 0, depositAppliedCentavos: 0, balanceCentavos: 0, creditAppliedCentavos: 0, creditForwardedCentavos: 0, creditRefundOwedCentavos: 35000, creditBalanceCentavos: 0,
      previousBalanceCentavos: 0, totalDueCentavos: 0, currency: 'PHP', status: 'paid', propertyName: 'Synthetic Lintel Property', tenantName: 'Synthetic Tenant 1', ...place };
    expect(schemas.Statement.safeParse(statement).success).toBe(true);
    const { creditRefundOwedCentavos: _, ...missing } = statement;
    expect(schemas.Statement.safeParse(missing).success).toBe(false);
    expect(schemas.Statement.safeParse({ ...statement, creditRefundOwedCentavos: -1 }).success).toBe(false);
    expect(loadContract().components.schemas.Statement.required).toContain('creditRefundOwedCentavos');
  });
  it('TC-NFR-API-001-CONTRACT-08 keeps the tenant credit refund read published in 1.5.0', () => {
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.5.0', 'property_or_self', 'its own tenant record', 'same 404', 'payout stays staff only']) {
      expect(rules).toContain(phrase);
    }
  });
  it('TC-FR-007-CONTRACT-02 a tenant reads the credit refunds of its own stays only; the payout stays staff only', () => {
    const document = loadContract();
    const listing = document.paths['/v1/tenancies/{id}/credit-refunds'].get;
    expect(listing['x-roles']).toEqual(['admin', 'landlord', 'tenant']);
    expect(listing['x-property-scope']).toBe('property_or_self');
    expect(listing['x-requirements']).toEqual(['FR-003', 'FR-005', 'FR-007', 'FR-008']);
    expect(listing.responses['404'].$ref).toBe('#/components/responses/Problem404');
    expect(listing.parameters[0].schema.$ref).toBe('#/components/schemas/PublicCode');
    const payout = document.paths['/v1/credit-refunds/{id}/payout'].post;
    expect(payout['x-roles']).toEqual(['admin', 'landlord']);
    expect(payout['x-property-scope']).toBe('property');
    // The tenant reads the same CreditRefund: public codes, amount, state, payout reference and date; no private key or recorder.
    expect(Object.keys(document.components.schemas.CreditRefund.properties).sort()).toEqual(['amountCentavos', 'createdAt', 'currency', 'paidAt', 'refundCode', 'status', 'tenancyCode', 'transactionReference']);
    expect(schemas.CreditRefund.safeParse({ refundCode: 'REFUND-TEN-1205-03-1', tenancyCode: 'TEN-1205-03', amountCentavos: 160000, currency: 'PHP', status: 'paid', transactionReference: 'RF-1', paidAt: 'Sat 2026-10-17 5:00 AM PST (UTC+08:00)', createdAt: 'Sat 2026-10-17 4:00 AM PST (UTC+08:00)', refundId: 7 }).success).toBe(false);
  });
  it('TC-NFR-API-001-CONTRACT-09 keeps the ADR0023 verified-charge write rulings published in 1.6.0', () => {
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.6.0', 'ADR0023', '10,000,000', '400 INVALID_INPUT on tenancyCode', '409 DUPLICATE_RESOURCE naming inspectionCode',
      'move-out inspection not performed', 'tenancy not ended', 'no performed move-in baseline', 'no verified tenant-caused damage report', 'final bill not issued',
      'resultId the inspectionCode, resource verified-charge, code CREATED', 'An unknown code is the same 422, not 404', 'stored as given', 'A refusal writes nothing', 'every report linked to the charge']) {
      expect(rules).toContain(phrase);
    }
  });
  it('TC-FR-018-CONTRACT-02 the verified-charge write bounds the amount to PHP 100,000 and keeps one or more report codes; staff only with replay, CSRF and Origin', () => {
    const body = { tenancyCode: 'TEN-1205-01', amountCentavos: 150000, currency: 'PHP', evidenceRefs: ['EV-00000000-0000-4000-8000-000000000001'], reportCodes: ['REPORT-MOVEOUT-01', 'REPORT-MOVEOUT-02'] };
    expect(schemas.PostVerifiedCharge.safeParse(body).success).toBe(true);
    expect(schemas.PostVerifiedCharge.safeParse({ ...body, amountCentavos: 10_000_000 }).success).toBe(true);
    expect(schemas.PostVerifiedCharge.safeParse({ ...body, amountCentavos: 10_000_001 }).success).toBe(false);
    expect(schemas.PostVerifiedCharge.safeParse({ ...body, amountCentavos: 0 }).success).toBe(false);
    expect(schemas.PostVerifiedCharge.safeParse({ ...body, amountCentavos: 1500.5 }).success).toBe(false);
    expect(schemas.PostVerifiedCharge.safeParse({ ...body, reportCodes: [] }).success).toBe(false);
    const document = loadContract();
    expect(document.components.schemas.PostVerifiedCharge.properties.amountCentavos).toEqual({ type: 'integer', minimum: 1, maximum: 10000000 });
    // The read keeps the general money bound: charges written before 1.6.0 or by the database stay readable.
    expect(document.components.schemas.VerifiedCharge.properties.amountCentavos.maximum).toBe(999999999999);
    const write = document.paths['/v1/inspections/{inspectionCode}/verified-charge'].post;
    expect(write['x-roles']).toEqual(['admin', 'landlord']);
    expect(write['x-property-scope']).toBe('property');
    expect(write['x-idempotency']).toBe('committed-domain-key');
    expect(write['x-origin-required']).toBe(true);
    expect(write.responses['201'].content['application/json'].schema.$ref).toBe('#/components/schemas/MutationResult');
    for (const status of ['400', '404', '409', '422']) expect(write.responses[status].$ref).toBe(`#/components/responses/Problem${status}`);
    expect(schemas.MutationResult.safeParse({ resultId: 'INSP-OUT-TEN-1205-01', resource: 'verified-charge', code: 'CREATED' }).success).toBe(true);
  });
  it('TC-NFR-API-001-CONTRACT-10 keeps the ADR0024 inspection perform write rulings published in 1.7.0', () => {
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.7.0', 'ADR0024', 'POST /v1/inspections/{inspectionCode}/complete performs a pending inspection',
      'conditionCodes must equal the inspection\'s condition records exactly', '400 INVALID_INPUT on conditionCodes', 'The inspection is already performed.',
      '422 UNPROCESSABLE (rule FR-020)', 'is not a condition record of this inspection.', 'conditionCodes.<index>', 'resultId the inspectionCode, resource inspection, code UPDATED',
      'does not require a performed move-in baseline', '409 DUPLICATE_RESOURCE naming assetCode', 'A refusal writes nothing']) {
      expect(rules).toContain(phrase);
    }
  });
  it('TC-FR-012-CONTRACT-03 the inspection perform write keeps its shape: conditionCodes only, 200 MutationResult, staff only with replay, CSRF and Origin; condition record create keeps its 409', () => {
    const document = loadContract();
    expect(Object.keys(document.components.schemas.CompleteInspection.properties)).toEqual(['conditionCodes']);
    expect(schemas.CompleteInspection.safeParse({ conditionCodes: ['COND-IN-TEN-1205-01'], performedAt: '2026-10-17T09:00:00+08:00' }).success).toBe(false);
    expect(schemas.CompleteInspection.safeParse({ conditionCodes: ['cond-lower'] }).success).toBe(false);
    const write = document.paths['/v1/inspections/{inspectionCode}/complete'].post;
    expect(write['x-roles']).toEqual(['admin', 'landlord']);
    expect(write['x-property-scope']).toBe('property');
    expect(write['x-idempotency']).toBe('committed-domain-key');
    expect(write['x-origin-required']).toBe(true);
    expect(write.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/MutationResult');
    expect(write.responses['201']).toBeUndefined();
    for (const status of ['400', '404', '422']) expect(write.responses[status].$ref).toBe(`#/components/responses/Problem${status}`);
    expect(schemas.MutationResult.safeParse({ resultId: 'INSP-OUT-TEN-1205-01', resource: 'inspection', code: 'UPDATED' }).success).toBe(true);
    expect(document.paths['/v1/condition-records'].post.responses['409'].$ref).toBe('#/components/responses/Problem409');
  });
  it('TC-NFR-API-001-CONTRACT-11 keeps the ADR0025 tenancy transfer rulings published in 1.8.0', () => {
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.8.0', 'ADR0025', 'POST /v1/tenancies/{id}/transfer moves a tenant',
      'one transfer_out on the old stay', 'one transfer_in on the new stay', 'FINAL-<billingCycleCode>-<old code>', 'INSP-IN-<new code>',
      'The deposit pool and any credit stay with the old tenancy', '400 INVALID_INPUT on billingCycleCode', 'A transfer moves the tenant to another space.',
      '409 ALREADY_ENDED', '400 INVALID_INPUT on transferDate', '409 DUPLICATE_RESOURCE naming tenancyCode', '409 CAPACITY_EXCEEDED',
      'the old stay stays active and open', 'resultId the new tenancyCode, resource tenancy, code CREATED', 'X-Idempotent-Replay true']) {
      expect(rules).toContain(phrase);
    }
  });
  it('TC-FR-002-CONTRACT-02 the tenancy transfer keeps its shape: TransferTenancy fields, 200 replay and 201 MutationResult, staff only with replay, CSRF and Origin', () => {
    const document = loadContract();
    expect(Object.keys(document.components.schemas.TransferTenancy.properties)).toEqual(['tenancyCode', 'rateCode', 'space', 'transferDate', 'expectedMoveOut', 'depositAmountCentavos', 'currency', 'billingCycleCode']);
    const body = { tenancyCode: 'TEN-XFER-01', rateCode: 'RATE-B1', space: { kind: 'bed', spaceCode: 'U-1205-BR1-B1' }, transferDate: '2026-10-15', depositAmountCentavos: 0, currency: 'PHP', billingCycleCode: 'CYC-2026-10' };
    expect(schemas.TransferTenancy.safeParse(body).success).toBe(true);
    expect(schemas.TransferTenancy.safeParse({ ...body, tenantCode: 'T-0002' }).success).toBe(false);
    expect(schemas.TransferTenancy.safeParse({ ...body, billingCycleCode: undefined }).success).toBe(false);
    const write = document.paths['/v1/tenancies/{id}/transfer'].post;
    expect(write['x-roles']).toEqual(['admin', 'landlord']);
    expect(write['x-property-scope']).toBe('property');
    expect(write['x-idempotency']).toBe('committed-domain-key');
    expect(write['x-origin-required']).toBe(true);
    for (const status of ['200', '201']) {
      expect(write.responses[status].content['application/json'].schema.$ref).toBe('#/components/schemas/MutationResult');
      expect(write.responses[status].headers['X-Idempotent-Replay'].schema.enum).toEqual(['true', 'false']);
    }
    for (const status of ['400', '404', '409']) expect(write.responses[status].$ref).toBe(`#/components/responses/Problem${status}`);
    expect(schemas.MutationResult.safeParse({ resultId: 'TEN-XFER-01', resource: 'tenancy', code: 'CREATED' }).success).toBe(true);
  });
  it('TC-NFR-API-001-CONTRACT-12 keeps the ADR0029 payment OR number, method and statement name rulings published in 1.9.0', () => {
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.9.0', 'ADR0029', 'CreatePayment.paymentMethod is required, one of cash, gcash, maya, bank_transfer, check, other',
      'CreatePayment.officialReceiptNumber is optional', '^[0-9A-Z][0-9A-Z-]{0,19}$', '400 INVALID_INPUT on officialReceiptNumber',
      '409 DUPLICATE_RESOURCE naming officialReceiptNumber', 'the same number at another property is accepted', 'a payment recorded before 1.9.0 reads null',
      'then a taken transactionReference 409, then a taken OR number at the bill\'s property 409', '422 KEY_REUSE', 'no route edits a payment',
      'carries propertyName', 'tenantName', 'it sees its own name and never another tenant\'s']) {
      expect(rules).toContain(phrase);
    }
  });
  it('TC-FR-003-CONTRACT-02 a payment takes a required closed-list method and an optional OR number of 1 to 20 uppercase letters, digits and hyphens; reads return both, null when absent', () => {
    const body = { billNumber: 'BILL-1205-01', transactionReference: 'GCASH-REF-1', amountCentavos: 255000, currency: 'PHP', paymentMethod: 'gcash', officialReceiptNumber: '0001234' };
    expect(schemas.CreatePayment.safeParse(body).success).toBe(true);
    const { officialReceiptNumber: _or, ...noReceipt } = body;
    expect(schemas.CreatePayment.safeParse(noReceipt).success).toBe(true);
    expect(schemas.CreatePayment.safeParse({ ...body, officialReceiptNumber: null }).success).toBe(true);
    const { paymentMethod: _m, ...noMethod } = body;
    expect(schemas.CreatePayment.safeParse(noMethod).success).toBe(false);
    for (const method of ['cash', 'gcash', 'maya', 'bank_transfer', 'check', 'other']) expect(schemas.CreatePayment.safeParse({ ...body, paymentMethod: method }).success).toBe(true);
    for (const method of ['card', 'GCash', 'Bank transfer', '', null]) expect(schemas.CreatePayment.safeParse({ ...body, paymentMethod: method }).success).toBe(false);
    for (const number of ['1', 'OR-2026-0001', 'A'.repeat(20), '0000001']) expect(schemas.CreatePayment.safeParse({ ...body, officialReceiptNumber: number }).success).toBe(true);
    for (const number of ['', ' 123', 'or-1', '-123', 'OR 1', 'OR/1', 'A'.repeat(21)]) expect(schemas.CreatePayment.safeParse({ ...body, officialReceiptNumber: number }).success).toBe(false);
    const yaml = loadContract().components.schemas;
    expect(yaml.CreatePayment.required).toContain('paymentMethod');
    expect(yaml.CreatePayment.required).not.toContain('officialReceiptNumber');
    expect(yaml.CreatePayment.properties.paymentMethod.enum).toEqual(['cash', 'gcash', 'maya', 'bank_transfer', 'check', 'other']);
    expect(yaml.Payment.required).toEqual(expect.arrayContaining(['officialReceiptNumber', 'paymentMethod']));
    const write = loadContract().paths['/v1/payments'].post;
    expect(write.responses['409'].$ref).toBe('#/components/responses/Problem409');
    expect(write.responses['400'].$ref).toBe('#/components/responses/Problem400');
  });
  it('TC-FR-005-CONTRACT-01 every Statement carries a nonempty propertyName and tenantName', () => {
    const yaml = loadContract().components.schemas;
    expect(yaml.Statement.required).toEqual(expect.arrayContaining(['propertyName', 'tenantName']));
    for (const field of ['propertyName', 'tenantName']) expect(yaml.Statement.properties[field].minLength).toBe(1);
    expect(yaml.StatementPage.properties.items.items.required).toEqual(expect.arrayContaining(['propertyName', 'tenantName']));
    const statement = { billNumber: 'BILL-1205-01', cycleCode: 'CYC-2026-09', tenancyCode: 'TEN-1205-01', kind: 'regular', issueDate: '2026-09-30', dueDate: '2026-10-05', items: [],
      billedCentavos: 0, paidCentavos: 0, depositAppliedCentavos: 0, balanceCentavos: 0, creditAppliedCentavos: 0, creditForwardedCentavos: 0, creditRefundOwedCentavos: 0, creditBalanceCentavos: 0,
      previousBalanceCentavos: 0, totalDueCentavos: 0, currency: 'PHP', status: 'paid', propertyName: 'Synthetic Lintel Property', tenantName: 'Synthetic Tenant 1', ...place };
    expect(schemas.Statement.safeParse(statement).success).toBe(true);
    for (const field of ['propertyName', 'tenantName'] as const) {
      const { [field]: _, ...missing } = statement;
      expect(schemas.Statement.safeParse(missing).success).toBe(false);
      expect(schemas.Statement.safeParse({ ...statement, [field]: '' }).success).toBe(false);
    }
  });
  it('TC-NFR-API-001-CONTRACT-13 keeps the ADR0030 dashboard billing rulings published in 1.10.0', () => {
    const document = loadContract();
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.10.0', 'ADR0030', 'GET /v1/dashboard/summary returns the required object billing',
      'A credit refund owed to a tenant and a deposit held are not counted', 'whose balance is above zero', 'a bill below zero is not netted',
      'past due when its balance is above zero and its due date is before the Asia/Manila calendar date of the read, partly paid or not',
      'a bill due today is not past due', 'not on the database session\'s current_date', 'a partly paid bill past its due date still reads partial on its statement and is counted here',
      'matches GET /v1/bills?pastDue=true&propertyCode={propertyCode} bill for bill', 'pastDue accepts only true', 'propertyCode keeps the bills of that property and narrows after scope',
      'status=overdue keeps its meaning',
      'posted billing cycle with the greatest periodStart', 'periodEnd is exclusive', 'collectedCentavos sums billed minus balance',
      'A property with no bill returns zeros and latestCycle null', 'a tenant 403']) {
      expect(rules).toContain(phrase);
    }
    const read = document.paths['/v1/dashboard/summary'].get;
    expect(read['x-roles']).toEqual(['admin', 'landlord']);
    expect(read['x-property-scope']).toBe('property');
  });
  it('TC-NFR-API-001-CONTRACT-15 keeps the ADR0027 billing run answers and the ADR0032 guards and reversal published in 1.12.0', () => {
    const document = loadContract();
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.12.0', 'ADR0027', 'ADR0032',
      'then the cycle row lock; then a posted cycle; then the billing date; then the charge refusals in charge order; then a taken bill number',
      'X-Idempotent-Replay false, and writes nothing (no audit row and no replay record)',
      'after the Asia/Manila calendar date of the request', '422 UNPROCESSABLE with rule FR-003', 'A run on or after the billing date is accepted however late',
      'There is no separate period-start refusal', '422 UNPROCESSABLE with rule FR-004',
      'BILL-<YYYY-MM of periodStart>-<tenancyCode> when the cycle\'s periodStart is the first day of a month, and BILL-<cycleCode>-<tenancyCode> for any other start day',
      '409 DUPLICATE_RESOURCE naming cycleCode', 'POST /v1/billing/runs/{id}/reversal', 'an open cycle is 422 UNPROCESSABLE with rule FR-006',
      '409 ALREADY_PAID naming cycleCode', 'a final bill naming the cycle is not part of the run', 'adj:<n>', 'nothing is deleted or edited', 'the cycle stays posted',
      'a run already reversed answers 200 MutationResult', 'BILLING_RUN_REVERSAL', 'carries the required reversedAt', 'rent is not prorated']) {
      expect(rules).toContain(phrase);
    }
  });
  it('TC-FR-006-CONTRACT-01 POST /v1/billing/runs/{id}/reversal takes a nonempty reason and answers MutationResult; BillingCycle carries a nullable reversedAt', () => {
    const document = loadContract();
    const op = document.paths['/v1/billing/runs/{id}/reversal'].post;
    expect(op.operationId).toBe('post_v1_billing_runs_id_reversal');
    expect(op['x-roles']).toEqual(['admin', 'landlord']);
    expect(op['x-property-scope']).toBe('property');
    expect(op['x-idempotency']).toBe('committed-domain-key');
    expect(op['x-origin-required']).toBe(true);
    expect(op['x-requirements']).toEqual(['FR-006', 'FR-003', 'FR-024']);
    expect(op.requestBody.content['application/json'].schema.$ref).toBe('#/components/schemas/BillingRunReversal');
    expect(op.responses['201'].content['application/json'].schema.$ref).toBe('#/components/schemas/MutationResult');
    for (const status of ['200', '404', '409', '422', '429']) expect(op.responses[status]).toBeDefined();
    const params = op.parameters as { name?: string; $ref?: string }[];
    expect(params.map(p => p.name ?? p.$ref)).toEqual(['id', '#/components/parameters/Origin', '#/components/parameters/CsrfToken', '#/components/parameters/IdempotencyKey']);
    expect(schemas.BillingRunReversal.safeParse({ reason: 'Wrong water charge' }).success).toBe(true);
    for (const body of [{}, { reason: '' }, { reason: 'x', cycleCode: 'CYC-2026-09' }, { reason: 1 }]) expect(schemas.BillingRunReversal.safeParse(body).success).toBe(false);
    const yaml = document.components.schemas;
    expect(yaml.BillingCycle.required).toContain('reversedAt');
    const cycle = { cycleCode: 'CYC-2026-09', propertyCode: 'PROP-001', periodStart: '2026-09-01', periodEnd: '2026-10-01', billingDate: '2026-10-01', dueDate: '2026-10-05', status: 'posted', createdAt: '2026-10-01T00:00:00Z' };
    expect(schemas.BillingCycle.safeParse({ ...cycle, reversedAt: null }).success).toBe(true);
    expect(schemas.BillingCycle.safeParse({ ...cycle, reversedAt: '2026-10-20T08:00:00+08:00' }).success).toBe(true);
    expect(schemas.BillingCycle.safeParse(cycle).success).toBe(false);
    expect(schemas.BillingCycle.safeParse({ ...cycle, reversedAt: '2026-10-20' }).success).toBe(false);
    expect(schemas.BillingCycle.safeParse({ ...cycle, status: 'reversed', reversedAt: null }).success).toBe(false);
  });
  it('TC-FR-005-CONTRACT-02 GET /v1/bills takes the optional ADR0030 pastDue (true only) and propertyCode filters beside status', () => {
    const document = loadContract();
    const params = document.paths['/v1/bills'].get.parameters as { name: string; required: boolean; schema: { enum?: string[]; pattern?: string } }[];
    const byName = Object.fromEntries(params.map(p => [p.name, p]));
    expect(byName.pastDue.required).toBe(false);
    expect(byName.pastDue.schema.enum).toEqual(['true']);
    expect(byName.propertyCode.required).toBe(false);
    expect(byName.propertyCode.schema.pattern).toBe('^[A-Z][A-Z0-9-]*$');
    expect(byName.status.schema.enum).toEqual(['paid', 'partial', 'unpaid', 'overdue']);
    const query = schemas.BillQuery;
    expect(query.safeParse({ pastDue: 'true', propertyCode: 'PROP-001' }).success).toBe(true);
    expect(query.safeParse({ pastDue: 'true', status: 'partial' }).success).toBe(true);
    expect(query.safeParse({}).success).toBe(true);
    for (const pastDue of ['false', '1', 'yes', 'TRUE', true]) expect(query.safeParse({ pastDue }).success).toBe(false);
    expect(query.safeParse({ propertyCode: 'prop-001' }).success).toBe(false);
    expect(query.safeParse({ propertyCode: '' }).success).toBe(false);
  });
  it('TC-FR-016-CONTRACT-02 the dashboard carries a required billing object: counts, nonnegative owed and overdue centavos in PHP, and the latest posted cycle or null', () => {
    const yaml = loadContract().components.schemas;
    expect(yaml.Dashboard.required).toContain('billing');
    expect(yaml.Dashboard.properties.billing.required).toEqual(['currency', 'outstandingBills', 'outstandingCentavos', 'overdueBills', 'overdueCentavos', 'latestCycle']);
    const cycle = { cycleCode: 'CYC-2026-09', periodStart: '2026-09-01', periodEnd: '2026-10-01', dueDate: '2026-10-05', bills: 8, billedCentavos: 3450000, collectedCentavos: 150000 };
    const billing = { currency: 'PHP', outstandingBills: 6, outstandingCentavos: 3300000, overdueBills: 6, overdueCentavos: 3300000, latestCycle: cycle };
    const dashboard = { propertyCode: 'PROP-001', occupancy: [{ unitCode: 'U-1205', capacity: 5, occupants: 5 }], pendingInspections: 0, pendingMaintenanceTasks: 0, restrictedSpaces: 0, billing };
    expect(schemas.Dashboard.safeParse(dashboard).success).toBe(true);
    expect(schemas.Dashboard.safeParse({ ...dashboard, billing: { ...billing, latestCycle: null } }).success).toBe(true);
    // A cycle's SUM-derived amounts may be negative after a negative adjustment (statement aggregate shape).
    expect(schemas.Dashboard.safeParse({ ...dashboard, billing: { ...billing, latestCycle: { ...cycle, billedCentavos: -100, collectedCentavos: -100 } } }).success).toBe(true);
    const { billing: _b, ...older } = dashboard;
    expect(schemas.Dashboard.safeParse(older).success).toBe(false);
    for (const field of ['outstandingBills', 'outstandingCentavos', 'overdueBills', 'overdueCentavos'] as const) {
      expect(schemas.Dashboard.safeParse({ ...dashboard, billing: { ...billing, [field]: -1 } }).success).toBe(false);
      expect(schemas.Dashboard.safeParse({ ...dashboard, billing: { ...billing, [field]: 1.5 } }).success).toBe(false);
      const { [field]: _, ...missing } = billing;
      expect(schemas.Dashboard.safeParse({ ...dashboard, billing: missing }).success).toBe(false);
    }
    expect(schemas.Dashboard.safeParse({ ...dashboard, billing: { ...billing, currency: 'USD' } }).success).toBe(false);
    expect(schemas.Dashboard.safeParse({ ...dashboard, billing: { ...billing, extra: 1 } }).success).toBe(false);
    expect(schemas.Dashboard.safeParse({ ...dashboard, billing: { ...billing, latestCycle: { ...cycle, periodEnd: undefined } } }).success).toBe(false);
    expect(schemas.Dashboard.safeParse({ ...dashboard, billing: { ...billing, latestCycle: { ...cycle, bills: -1 } } }).success).toBe(false);
  });
  it('TC-NFR-API-001-CONTRACT-14 keeps the ADR0031 task edit, cancel and reopen rulings published in 1.11.0', () => {
    const document = loadContract();
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.11.0', 'ADR0031', 'Only dueDate can be edited, and only on a pending task',
      'The patch changes nothing.', 'Only a pending task can be edited.', 'The schedule already has a task due on this date.',
      'The reason is blank.', 'The task is already cancelled.', 'A done task cannot be cancelled.', 'The task is cancelled.',
      'The task is already pending.', 'Neither cancel nor reopen changes the schedule', 'keeps its (scheduleCode, dueDate) pair',
      'cancelledAt and cancelReason are null unless the task is cancelled', 'a cancelled task is never overdue', 'a tenant 403']) {
      expect(rules).toContain(phrase);
    }
    const ops = [
      ['/v1/maintenance-tasks/{taskCode}', 'patch', 'PatchMaintenanceTask'],
      ['/v1/maintenance-tasks/{taskCode}/cancel', 'post', 'CancelMaintenanceTask'],
      ['/v1/maintenance-tasks/{taskCode}/reopen', 'post', 'ReopenMaintenanceTask'],
    ] as const;
    for (const [path, method, body] of ops) {
      const op = document.paths[path][method];
      expect(op['x-roles']).toEqual(['admin', 'landlord']);
      expect(op['x-property-scope']).toBe('property');
      expect(op['x-requirements']).toEqual(['FR-014']);
      expect(op['x-idempotency']).toBe('committed-domain-key');
      expect(op['x-origin-required']).toBe(true);
      expect(op.requestBody.content['application/json'].schema.$ref).toBe(`#/components/schemas/${body}`);
      expect(op.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/MutationResult');
      expect(Object.keys(op.responses).sort()).toEqual(['200', '400', '401', '403', '404', '409', '422', '429', '500']);
      const names = (op.parameters as { name?: string; $ref?: string }[]).map(p => p.name ?? p.$ref);
      for (const name of ['taskCode', '#/components/parameters/Origin', '#/components/parameters/CsrfToken', '#/components/parameters/IdempotencyKey']) expect(names).toContain(name);
    }
  });
  it('TC-FR-014-CONTRACT-03 a task edit takes dueDate only; cancel and reopen take a required reason; a task reads status cancelled with cancelledAt and cancelReason', () => {
    expect(schemas.TaskStatus.safeParse('cancelled').success).toBe(true);
    expect(schemas.TaskStatus.safeParse('overdue').success).toBe(false);
    expect(schemas.PatchMaintenanceTask.safeParse({ dueDate: '2026-11-02' }).success).toBe(true);
    expect(schemas.PatchMaintenanceTask.safeParse({}).success).toBe(true);
    for (const field of ['taskCode', 'assetCode', 'scheduleCode', 'status']) {
      expect(schemas.PatchMaintenanceTask.safeParse({ dueDate: '2026-11-02', [field]: 'X-1' }).success).toBe(false);
    }
    expect(schemas.PatchMaintenanceTask.safeParse({ dueDate: '2026-13-02' }).success).toBe(false);
    for (const name of ['CancelMaintenanceTask', 'ReopenMaintenanceTask'] as const) {
      expect(schemas[name].safeParse({ reason: 'Aircon replaced' }).success).toBe(true);
      expect(schemas[name].safeParse({}).success).toBe(false);
      expect(schemas[name].safeParse({ reason: '' }).success).toBe(false);
      expect(schemas[name].safeParse({ reason: 'x', note: 'y' }).success).toBe(false);
    }
    const task = { taskCode: 'TASK-1', scheduleCode: null, assetCode: 'ASSET-1', dueDate: '2026-11-02', status: 'cancelled', completedAt: null,
      cancelledAt: '2026-10-20T08:00:00+08:00', cancelReason: 'Aircon replaced', overdue: false, createdAt: '2026-10-01T08:00:00+08:00' };
    expect(schemas.MaintenanceTask.safeParse(task).success).toBe(true);
    expect(schemas.MaintenanceTask.safeParse({ ...task, status: 'pending', cancelledAt: null, cancelReason: null }).success).toBe(true);
    for (const field of ['cancelledAt', 'cancelReason'] as const) {
      const { [field]: _, ...missing } = task;
      expect(schemas.MaintenanceTask.safeParse(missing).success).toBe(false);
    }
    const yaml = loadContract().components.schemas;
    expect(yaml.MaintenanceTask.required).toEqual(expect.arrayContaining(['cancelledAt', 'cancelReason']));
    expect(yaml.TaskStatus.enum).toEqual(['pending', 'done', 'cancelled']);
  });
  it('TC-NFR-API-001-CONTRACT-16 keeps the ADR0033 statement address and stay space rulings published in 1.13.0', () => {
    const document = loadContract();
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.13.0', 'ADR0033', 'carries propertyAddressLine and propertyCity', 'the space of the bill\'s own tenancy',
      'kind unit: unitCode.', 'kind room: unitCode, roomCode and roomLabel.', 'kind bed: unitCode, roomCode, roomLabel, spaceCode and spaceLabel.',
      'never the tenant\'s current one', 'a transferred stay\'s final bill names the old space', 'read at request time and are not stored on the bill',
      'it sees only the address and space of its own stays', 'no other tenancy\'s space is added', 'no migration is needed']) {
      expect(rules).toContain(phrase);
    }
  });
  it('TC-FR-005-CONTRACT-03 every Statement carries the property address and the stay space by grain, each field required within its kind', () => {
    const yaml = loadContract().components.schemas;
    expect(yaml.Statement.required).toEqual(expect.arrayContaining(['propertyAddressLine', 'propertyCity', 'stay']));
    for (const field of ['propertyAddressLine', 'propertyCity']) expect(yaml.Statement.properties[field].minLength).toBe(1);
    expect(yaml.StatementPage.properties.items.items.required).toEqual(expect.arrayContaining(['propertyAddressLine', 'propertyCity', 'stay']));
    const kinds = (yaml.Statement.properties.stay.anyOf ?? yaml.Statement.properties.stay.oneOf) as { properties: { kind: { const: string } }; required: string[] }[];
    expect(Object.fromEntries(kinds.map(k => [k.properties.kind.const, [...k.required].sort()]))).toEqual({
      unit: ['kind', 'unitCode'], room: ['kind', 'roomCode', 'roomLabel', 'unitCode'], bed: ['kind', 'roomCode', 'roomLabel', 'spaceCode', 'spaceLabel', 'unitCode'],
    });
    const base = { billNumber: 'BILL-1205-01', cycleCode: 'CYC-2026-09', tenancyCode: 'TEN-1205-01', kind: 'regular', issueDate: '2026-09-30', dueDate: '2026-10-05', items: [],
      billedCentavos: 0, paidCentavos: 0, depositAppliedCentavos: 0, balanceCentavos: 0, creditAppliedCentavos: 0, creditForwardedCentavos: 0, creditRefundOwedCentavos: 0, creditBalanceCentavos: 0,
      previousBalanceCentavos: 0, totalDueCentavos: 0, currency: 'PHP', status: 'paid', propertyName: 'Synthetic Lintel Property', tenantName: 'Synthetic Tenant 1',
      propertyAddressLine: 'Synthetic address', propertyCity: 'Synthetic city' };
    const unit = { kind: 'unit', unitCode: 'U-1205' };
    const room = { kind: 'room', unitCode: 'U-1205', roomCode: 'U-1205-BR1', roomLabel: 'BR1' };
    const bed = { kind: 'bed', unitCode: 'U-1205', roomCode: 'U-1205-BR1', roomLabel: 'BR1', spaceCode: 'U-1205-BR1-B1', spaceLabel: 'B1' };
    for (const stay of [unit, room, bed]) expect(schemas.Statement.safeParse({ ...base, stay }).success).toBe(true);
    for (const field of ['propertyAddressLine', 'propertyCity'] as const) {
      const { [field]: _, ...missing } = base;
      expect(schemas.Statement.safeParse({ ...missing, stay: bed }).success).toBe(false);
      expect(schemas.Statement.safeParse({ ...base, [field]: '', stay: bed }).success).toBe(false);
    }
    expect(schemas.Statement.safeParse(base).success).toBe(false);
    for (const field of ['unitCode', 'roomCode', 'roomLabel', 'spaceCode', 'spaceLabel'] as const) {
      const { [field]: _, ...missing } = bed;
      expect(schemas.Statement.safeParse({ ...base, stay: missing }).success).toBe(false);
      expect(schemas.Statement.safeParse({ ...base, stay: { ...bed, [field]: null } }).success).toBe(false);
    }
    expect(schemas.Statement.safeParse({ ...base, stay: { ...room, spaceCode: 'U-1205-BR1-B1' } }).success).toBe(false);
    expect(schemas.Statement.safeParse({ ...base, stay: { ...unit, roomCode: 'U-1205-BR1' } }).success).toBe(false);
    expect(schemas.Statement.safeParse({ ...base, stay: { ...bed, roomLabel: '' } }).success).toBe(false);
    expect(schemas.Statement.safeParse({ ...base, stay: { ...bed, unitCode: 'u-1205' } }).success).toBe(false);
    expect(schemas.Statement.safeParse({ ...base, stay: { ...bed, kind: 'property' } }).success).toBe(false);
  });
  it('TC-NFR-API-001-CONTRACT-17 keeps the ADR0034 tenant payment read published in 1.14.0', () => {
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.14.0', 'ADR0034', 'property_or_self', 'its own tenant record', 'same 404', 'ended stays included',
      'POST /v1/payments and GET /v1/history/payments keep roles admin and landlord', 'acknowledgement receipt', 'not a BIR official receipt or invoice',
      '1.14.0 lets a tenant read the payments of its own bills']) {
      expect(rules).toContain(phrase);
    }
  });
  it('TC-FR-003-CONTRACT-03 a tenant reads the payments of its own bills on GET /v1/payments; recording and the payment history stay staff only', () => {
    const document = loadContract();
    const read = document.paths['/v1/payments'].get;
    expect(read['x-roles']).toEqual(['admin', 'landlord', 'tenant']);
    expect(read['x-property-scope']).toBe('property_or_self');
    expect(read['x-requirements']).toEqual(['FR-003', 'FR-005', 'FR-008']);
    expect(read.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/PaymentPage');
    expect(read.responses['404'].$ref).toBe('#/components/responses/Problem404');
    expect((read.parameters as { name: string }[]).map(p => p.name)).toEqual(['page', 'limit', 'billId', 'tenancyId']);
    const write = document.paths['/v1/payments'].post;
    expect(write['x-roles']).toEqual(['admin', 'landlord']);
    expect(write['x-property-scope']).toBe('property');
    const history = document.paths['/v1/history/payments'].get;
    expect(history['x-roles']).toEqual(['admin', 'landlord']);
    expect(history['x-property-scope']).toBe('property');
    // The tenant reads the same Payment staff read: no new field, no recorder or private key.
    expect(Object.keys(document.components.schemas.Payment.properties).sort()).toEqual(['amountCentavos', 'billNumber', 'createdAt', 'creditForwardedCentavos', 'currency', 'officialReceiptNumber', 'paidAt', 'paymentMethod', 'transactionReference']);
    const payment = { billNumber: 'BILL-1205-01', transactionReference: 'GCASH-REF-1', amountCentavos: 255000, creditForwardedCentavos: 0, currency: 'PHP', paidAt: '2026-10-05T10:00:00+08:00', createdAt: '2026-10-05T10:00:00+08:00', officialReceiptNumber: null, paymentMethod: null };
    expect(schemas.Payment.safeParse(payment).success).toBe(true);
    expect(schemas.Payment.safeParse({ ...payment, recordedBy: 'staff' }).success).toBe(false);
    expect(schemas.Payment.safeParse({ ...payment, paymentId: 7 }).success).toBe(false);
  });
  it('TC-NFR-API-001-CONTRACT-18 keeps the ADR0035 bill status on the Asia/Manila calendar date published in 1.15.0', () => {
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.15.0', 'ADR0035', "(now() AT TIME ZONE 'Asia/Manila')::date", 'The database session\'s current_date is not used',
      'A bill due today (Asia/Manila) with nothing settled is unpaid', 'due yesterday (Asia/Manila) with nothing settled it is overdue, at every hour',
      'the Asia/Manila calendar date of the read after the due date since 1.15.0', '1.15.0 applies ADR0035']) {
      expect(rules).toContain(phrase);
    }
    expect(rules).not.toContain('nothing settled and the database current_date after the due date)');
  });
  it('TC-NFR-API-001-CONTRACT-20 keeps the ADR0037 tenancy fields and transfer pair published in 1.17.0', () => {
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.17.0', 'ADR0037', 'the ADR0025 D5 pairing; nothing is stored', 'a plain close followed by an assign writes move_out and assign rows and is not a pair',
      "returned only when its property is the stay's own property", 'matched against the stored status, not a date', '1.17.0 applies ADR0037']) {
      expect(rules).toContain(phrase);
    }
  });
  it('TC-FR-002-CONTRACT-03 a Tenancy carries propertyCode, tenantName and the nullable transfer codes on both reads; TenancyQuery keeps its filters (ADR0037)', () => {
    const document = loadContract();
    const yaml = document.components.schemas;
    // creditBalanceCentavos joined in 1.18.0 (ADR0038).
    const fields = ['createdAt', 'creditBalanceCentavos', 'currency', 'depositAmountCentavos', 'expectedMoveOut', 'moveIn', 'moveOut', 'propertyCode', 'rateCode', 'space', 'status', 'tenancyCode', 'tenantCode', 'tenantName',
      'transferredFromTenancyCode', 'transferredToTenancyCode'];
    expect(Object.keys(yaml.Tenancy.properties).sort()).toEqual(fields);
    expect([...yaml.Tenancy.required].sort()).toEqual(fields);
    expect(Object.keys(yaml.TenancyPage.properties.items.items.properties).sort()).toEqual(fields);
    expect(document.paths['/v1/tenancies/{id}'].get.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/Tenancy');
    expect(document.paths['/v1/tenancies'].get.responses['200'].content['application/json'].schema.$ref).toBe('#/components/schemas/TenancyPage');
    const names = (document.paths['/v1/tenancies'].get.parameters as { name: string }[]).map(p => p.name).sort();
    expect(names).toEqual(['limit', 'page', 'propertyCode', 'status', 'tenantId', 'unitCode']);
    expect(document.paths['/v1/tenancies'].get['x-roles']).toEqual(['admin', 'landlord']);
    const tenancy = { tenancyCode: 'TEN-1205-01', tenantCode: 'T-1205-01', rateCode: 'RATE-1205-BR1-B1', space: { kind: 'bed', spaceCode: 'U-1205-BR1-B1' }, moveIn: '2026-09-01', moveOut: null,
      expectedMoveOut: null, depositAmountCentavos: 400000, currency: 'PHP', status: 'active', createdAt: '2026-09-01T00:00:00Z', propertyCode: 'PROP-1205', tenantName: 'Synthetic Tenant',
      transferredFromTenancyCode: null, transferredToTenancyCode: null, creditBalanceCentavos: 0 };
    expect(schemas.Tenancy.safeParse(tenancy).success).toBe(true);
    expect(schemas.Tenancy.safeParse({ ...tenancy, transferredToTenancyCode: 'TEN-1205-01-T' }).success).toBe(true);
    expect(schemas.Tenancy.safeParse({ ...tenancy, transferredToTenancyCode: 'ten-1205' }).success).toBe(false);
    expect(schemas.Tenancy.safeParse({ ...tenancy, tenantName: '' }).success).toBe(false);
    const { propertyCode: _p, ...noProperty } = tenancy;
    expect(schemas.Tenancy.safeParse(noProperty).success).toBe(false);
    const { transferredFromTenancyCode: _f, ...noFrom } = tenancy;
    expect(schemas.Tenancy.safeParse(noFrom).success).toBe(false);
    expect(schemas.Tenancy.safeParse({ ...tenancy, contactEmail: 'a@example.com' }).success).toBe(false);
    expect(schemas.TenancyPage.safeParse({ items: [tenancy], page: 1, limit: 20, total: 1 }).success).toBe(true);
  });
  it('TC-NFR-API-001-CONTRACT-21 publishes version 1.19.0 with ADR0038 unused credit and BE-L7/BE-L8 auth registration and recovery', () => {
    const document = loadContract();
    expect(document.info.version).toBe('1.19.0');
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.18.0', 'ADR0038', 'minus its credit_application rows minus its credit_refund_part rows', 'never below zero, and 0 when the tenancy has no credit',
      'not part of balanceCentavos, previousBalanceCentavos or totalDueCentavos', 'never summed across a transfer pair or across the tenant\'s stays', 'a tenant reads it only for its own stays, through its own statements',
      '1.18.0 applies ADR0038', '## Rulings applied in 1.19.0', 'POST /v1/auth/register', 'POST /v1/auth/forgot-password']) {
      expect(rules).toContain(phrase);
    }
    expect(document.paths['/v1/auth/register'].post['x-roles']).toEqual([]);
    expect(document.paths['/v1/auth/register'].post['x-origin-required']).toBe(true);
    expect(document.paths['/v1/auth/forgot-password'].post['x-roles']).toEqual([]);
    expect(document.paths['/v1/auth/forgot-password'].post['x-origin-required']).toBe(true);
    expect(schemas.RegisterUser.safeParse({ fullName: 'Ana Cruz', email: 'ana@example.test', role: 'landlord', password: 'long passphrase 123' }).success).toBe(true);
    expect(schemas.RegisterUser.safeParse({ fullName: 'Ana Cruz', email: 'ana@example.test', role: 'admin', password: 'long passphrase 123' }).success).toBe(false);
    expect(schemas.ForgotPassword.safeParse({ email: 'ana@example.test' }).success).toBe(true);
  });
  it('TC-FR-003-CONTRACT-04 Tenancy and Statement carry creditBalanceCentavos as a required nonnegative integer; reads, roles and scopes are unchanged (ADR0038)', () => {
    const document = loadContract();
    const yaml = document.components.schemas;
    for (const name of ['Tenancy', 'Statement']) {
      expect(yaml[name].properties.creditBalanceCentavos).toMatchObject({ type: 'integer', minimum: 0 });
      expect(yaml[name].required).toContain('creditBalanceCentavos');
    }
    expect(yaml.TenancyPage.properties.items.items.required).toContain('creditBalanceCentavos');
    expect(yaml.StatementPage.properties.items.items.required).toContain('creditBalanceCentavos');
    expect(document.paths['/v1/tenancies/{id}'].get['x-roles']).toEqual(['admin', 'landlord']);
    expect(document.paths['/v1/tenancies'].get['x-roles']).toEqual(['admin', 'landlord']);
    for (const path of ['/v1/statements', '/v1/statements/{id}']) {
      expect(document.paths[path].get['x-roles']).toEqual(['admin', 'landlord', 'tenant']);
      expect(document.paths[path].get['x-property-scope']).toBe('property_or_self');
    }
    const tenancy = { tenancyCode: 'TEN-1205-01', tenantCode: 'T-1205-01', rateCode: 'RATE-1205-BR1-B1', space: { kind: 'bed', spaceCode: 'U-1205-BR1-B1' }, moveIn: '2026-09-01', moveOut: null,
      expectedMoveOut: null, depositAmountCentavos: 400000, currency: 'PHP', status: 'active', createdAt: '2026-09-01T00:00:00Z', propertyCode: 'PROP-1205', tenantName: 'Synthetic Tenant',
      transferredFromTenancyCode: null, transferredToTenancyCode: null, creditBalanceCentavos: 45000 };
    expect(schemas.Tenancy.safeParse(tenancy).success).toBe(true);
    expect(schemas.Tenancy.safeParse({ ...tenancy, creditBalanceCentavos: 0 }).success).toBe(true);
    expect(schemas.Tenancy.safeParse({ ...tenancy, creditBalanceCentavos: -1 }).success).toBe(false);
    expect(schemas.Tenancy.safeParse({ ...tenancy, creditBalanceCentavos: 1.5 }).success).toBe(false);
    const { creditBalanceCentavos: _t, ...noTenancyCredit } = tenancy;
    expect(schemas.Tenancy.safeParse(noTenancyCredit).success).toBe(false);
    const statement = { billNumber: 'BILL-1205-01', cycleCode: 'CYC-2026-09', tenancyCode: 'TEN-1205-01', kind: 'regular', issueDate: '2026-10-01', dueDate: '2026-10-05', items: [],
      billedCentavos: 555000, paidCentavos: 600000, depositAppliedCentavos: 0, balanceCentavos: 0, creditAppliedCentavos: 0, creditForwardedCentavos: 45000, creditRefundOwedCentavos: 0, creditBalanceCentavos: 45000,
      previousBalanceCentavos: 0, totalDueCentavos: 0, currency: 'PHP', status: 'paid', propertyName: 'Sampaloc Residences', tenantName: 'Juan Dela Cruz', ...place };
    expect(schemas.Statement.safeParse(statement).success).toBe(true);
    expect(schemas.Statement.safeParse({ ...statement, creditBalanceCentavos: -1 }).success).toBe(false);
    const { creditBalanceCentavos: _s, ...noStatementCredit } = statement;
    expect(schemas.Statement.safeParse(noStatementCredit).success).toBe(false);
  });
  it('TC-FR-005-CONTRACT-04 the derived bill status keeps its four values on Statement and BillQuery; ADR0035 changes only the day, not the wire shape', () => {
    const document = loadContract();
    const yaml = document.components.schemas;
    expect(yaml.Statement.properties.status.enum).toEqual(['paid', 'partial', 'unpaid', 'overdue']);
    const query = (document.paths['/v1/bills'].get.parameters as { name: string; schema?: { enum?: string[] } }[]).find(p => p.name === 'status');
    expect(query?.schema?.enum).toEqual(['paid', 'partial', 'unpaid', 'overdue']);
  });
  it('TC-NFR-API-001-CONTRACT-19 keeps the ADR0036 maintenance task overdue on the Asia/Manila calendar date published in 1.16.0', () => {
    const rules = readFileSync(new URL('../wire-rules.md', import.meta.url), 'utf8');
    for (const phrase of ['## Rulings applied in 1.16.0', 'ADR0036', "status pending and due_date < (now() AT TIME ZONE 'Asia/Manila')::date",
      'A pending task due today (Asia/Manila) is not overdue; a pending task due yesterday (Asia/Manila) is overdue, at every hour',
      'overdue stays pending and due before the Asia/Manila calendar date of the read since 1.16.0', 'Current stays are not changed and keep the database current_date',
      '1.16.0 applies ADR0036']) {
      expect(rules).toContain(phrase);
    }
    // The 1.11.0 and 1.15.0 sentences that kept the task on the database current_date are corrected.
    expect(rules).not.toContain('overdue stays pending and due before the database current_date, so');
    expect(rules).not.toContain('Maintenance task overdue and current stays are not bill status and keep the database current_date');
  });
  it('TC-FR-014-CONTRACT-04 MaintenanceTask.overdue stays a required boolean on the one task read and TaskStatus has no overdue value; ADR0036 changes only the day, not the wire shape', () => {
    const document = loadContract();
    const task = document.components.schemas.MaintenanceTask;
    expect(task.properties.overdue).toEqual({ type: 'boolean' });
    expect(task.required).toContain('overdue');
    expect(task.properties.status.enum).toEqual(['pending', 'done', 'cancelled']);
    // MaintenanceTask is read through GET /v1/maintenance-tasks only; the task writes answer with the Write envelope.
    const readers = Object.entries(document.paths as Record<string, Record<string, { responses?: unknown }>>)
      .flatMap(([path, ops]) => Object.entries(ops).filter(([, op]) => JSON.stringify(op?.responses ?? {}).includes('#/components/schemas/MaintenanceTaskPage')).map(([method]) => `${method.toUpperCase()} ${path}`));
    expect(readers).toEqual(['GET /v1/maintenance-tasks']);
    expect(JSON.stringify(document.paths).includes('#/components/schemas/MaintenanceTask"')).toBe(false);
  });
});
