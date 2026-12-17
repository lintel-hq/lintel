import { z } from 'zod';

// Runtime wire shapes only. SQL scope, ancestry, state, money and concurrency
// invariants remain the database/service checks in the reviewed design.
const O = z.strictObject;
const T = z.string().min(1);
const C = T.regex(/^[A-Z][A-Z0-9-]*$/);
const D = z.iso.date();
const DT = z.iso.datetime({ offset: true }).and(z.string().regex(/T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/));
const U = z.uuid();
const MAX = 999999999999; // NUMERIC(12,2) expressed in integer centavos.
const money = z.int().min(0).max(MAX);
/** ADR0023 D8: a verified charge is at most PHP 100,000.00 (10,000,000 centavos). */
export const VERIFIED_CHARGE_MAX = 10_000_000;
const positive = z.int().min(1).max(MAX);
/** ADR0029 D7: the closed payment method list. */
export const PAYMENT_METHODS = ['cash', 'gcash', 'maya', 'bank_transfer', 'check', 'other'] as const;
const paymentMethod = z.enum(PAYMENT_METHODS);
/** ADR0029 D4: an OR number is 1 to 20 uppercase letters, digits and hyphens, starting with a letter or digit. */
export const OFFICIAL_RECEIPT_PATTERN = /^[0-9A-Z][0-9A-Z-]{0,19}$/;
const officialReceipt = z.string().regex(OFFICIAL_RECEIPT_PATTERN);
const signed = z.union([positive, z.int().min(-MAX).max(-1)]);
const aggregate = z.int(); // SUM-derived balances may include credit/reversal totals.
const role = z.enum(['landlord', 'admin', 'tenant']);
const evidence = T.regex(/^EV-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/);
const refs = z.array(evidence);
const currency = z.literal('PHP');
const scope = z.enum(['unit', 'room', 'individual']);
const method = z.enum(['included', 'equal', 'room_based', 'occupancy_day', 'fixed']);
const damageClass = z.enum(['normal_wear', 'existing_damage', 'tenant_caused', 'undetermined']);
const damageStatus = z.enum(['REPORTED', 'VERIFIED', 'FOR_REPAIR', 'REPAIRED', 'CLOSED']);
const taskStatus = z.enum(['pending', 'done', 'cancelled']);
const assetType = z.enum(['bed', 'cabinet', 'door', 'window', 'aircon', 'light', 'outlet', 'refrigerator', 'table', 'sink', 'other']);
const utilityType = z.enum(['electricity', 'water', 'internet', 'aircon', 'other']);
const jsonObject = z.record(z.string(), z.unknown()); // Redacted read-only audit data.
const space = z.discriminatedUnion('kind', [O({ kind: z.literal('unit'), unitCode: C }), O({ kind: z.literal('room'), roomCode: C }), O({ kind: z.literal('bed'), spaceCode: C })]);
const restrictionTarget = z.discriminatedUnion('kind', [O({ kind: z.literal('room'), roomCode: C }), O({ kind: z.literal('bed'), spaceCode: C })]);
const target = z.discriminatedUnion('scope', [O({ scope: z.literal('unit'), unitCode: C }), O({ scope: z.literal('room'), unitCode: C, roomCode: C }), O({ scope: z.literal('individual'), unitCode: C, tenancyCode: C })]);
const params = O({ fixedShares: z.array(z.union([O({ tenancyCode: C, amountCentavos: money }), O({ tenancyCode: C, pctBasisPoints: z.int().min(0).max(10000) })])).optional() });
const ruleInputs = O({ occupantCount: z.int().positive().nullable(), daysPresent: z.int().nonnegative().nullable(), daysTotal: z.int().positive().nullable(), fixedAmountCentavos: money.nullable(), fixedPctBasisPoints: z.int().min(0).max(10000).nullable() });
const page = O({ page: z.int().min(1).default(1), limit: z.int().min(1).max(100).default(20) });
const user = O({ id: U, email: z.email(), role, status: z.enum(['active', 'disabled']), tenantCode: C.nullable(), createdAt: DT });
const propertyScope = z.discriminatedUnion('kind', [O({ kind: z.literal('all') }), O({ kind: z.literal('properties'), propertyCodes: z.array(C) }), O({ kind: z.literal('self'), tenantCode: C })]);
const actor = U.nullable();
const result = O({ resultId: T, resource: T, code: z.enum(['CREATED', 'UPDATED', 'POSTED', 'CLOSED', 'DUPLICATE_IGNORED']) });
const problemBase = O({ type: T, title: T, status: z.int().min(400).max(599), detail: T, instance: T,
  code: z.enum(['INVALID_INPUT', 'INVALID_CREDENTIALS', 'SESSION_INVALID', 'FORBIDDEN', 'FORBIDDEN_ROLE', 'CSRF_ORIGIN', 'CSRF_TOKEN', 'NOT_FOUND', 'CAPACITY_EXCEEDED', 'OVERLAP_REJECTED', 'SPACE_RESTRICTED', 'ALREADY_ENDED', 'ALREADY_PAID', 'LAST_ADMIN', 'DUPLICATE_RESOURCE', 'UNPROCESSABLE', 'KEY_REUSE', 'RATE_LIMITED', 'ACCOUNT_LOCKED', 'INTERNAL']),
  retryable: z.boolean(), rule: T.optional(), details: z.array(O({ path: T, message: T })).optional() });
const problem = problemBase.and(z.union([
  z.object({ status: z.literal(422), rule: T }),
  z.object({ status: z.union([z.int().min(400).max(421), z.int().min(423).max(599)]) }),
]));
const allocation = O({ chargeCode: C, tenancyCode: C, ruleCode: C, method, amountCentavos: money, currency, inputs: ruleInputs });
const item = z.discriminatedUnion('kind', [
  O({ kind: z.literal('rent'), itemKey: T, description: T, amountCentavos: positive, currency }),
  O({ kind: z.literal('utility'), itemKey: T, description: T, amountCentavos: positive, currency, allocation }),
  O({ kind: z.literal('damage'), itemKey: T, description: T, amountCentavos: positive, currency, inspectionCode: C, evidenceRefs: refs }),
  O({ kind: z.literal('adjustment'), itemKey: T, description: T, amountCentavos: signed, currency })]);
/** ADR0033 D5: the space of the bill's own stay, by the grain of the tenancy's leg; codes are display labels (BR-STMT-05). */
const statementStay = z.discriminatedUnion('kind', [
  O({ kind: z.literal('unit'), unitCode: C }),
  O({ kind: z.literal('room'), unitCode: C, roomCode: C, roomLabel: T }),
  O({ kind: z.literal('bed'), unitCode: C, roomCode: C, roomLabel: T, spaceCode: C, spaceLabel: T }),
]);
const statement = O({ billNumber: C, cycleCode: C, tenancyCode: C, kind: z.enum(['regular', 'final']), issueDate: D, dueDate: D,
  items: z.array(item), billedCentavos: aggregate, paidCentavos: z.int().nonnegative(), depositAppliedCentavos: z.int().nonnegative(), balanceCentavos: aggregate,
  creditAppliedCentavos: z.int().nonnegative(), creditForwardedCentavos: z.int().nonnegative(), creditRefundOwedCentavos: z.int().nonnegative(), creditBalanceCentavos: z.int().nonnegative(), previousBalanceCentavos: aggregate, totalDueCentavos: aggregate, currency, status: z.enum(['paid', 'partial', 'unpaid', 'overdue']),
  propertyName: T, tenantName: T, propertyAddressLine: T, propertyCity: T, stay: statementStay });
/** ADR0030 D4 to D7: the property's billing figures, all read from v_bill_paid (bill money is never stored). */
const dashboardBilling = O({ currency, outstandingBills: z.int().nonnegative(), outstandingCentavos: z.int().nonnegative(), overdueBills: z.int().nonnegative(), overdueCentavos: z.int().nonnegative(),
  latestCycle: O({ cycleCode: C, periodStart: D, periodEnd: D, dueDate: D, bills: z.int().nonnegative(), billedCentavos: aggregate, collectedCentavos: aggregate }).nullable() });
const publicSnapshot = O({ propertyCode: C, unitCode: C, roomCode: C.nullable(), spaceCode: C.nullable(), restrictionState: z.enum(['clear', 'restricted']), restrictedAt: DT.nullable(), restrictionReason: T.nullable() });
const baseCreateUser = { email: z.email(), password: z.string().min(12).max(128) };

export const schemas: Record<string, z.ZodType> = {
  PublicCode: C, MoneyCentavos: money, PositiveMoneyCentavos: positive, SignedMoneyCentavos: signed, Role: role, EvidenceRef: evidence,
  Date: D, DateTime: DT, SpaceRef: space, RestrictionTarget: restrictionTarget, ChargeTarget: target, TaskStatus: taskStatus, DamageStatus: damageStatus, DamageClassification: damageClass,
  PageQuery: page, PropertyScope: propertyScope, User: user, MutationResult: result, Problem: problem,
  Login: O({ email: z.email(), password: T }), LoginResult: O({ user, propertyScope, csrfToken: T }), Me: O({ user, propertyScope, csrfToken: T }),
  RegisterUser: O({ fullName: z.string().min(1).max(160), email: z.email(), role: z.enum(['landlord', 'tenant']), password: z.string().min(12).max(128), confirmPassword: z.string().min(12).max(128).optional() }),
  RegisterResult: O({ userId: U, role: z.enum(['landlord', 'tenant']), status: z.enum(['active', 'disabled']), activationRequired: z.boolean(), message: T }),
  ForgotPassword: O({ email: z.email() }),
  ForgotPasswordResult: O({ accepted: z.literal(true), message: T }),
  CreateUser: z.discriminatedUnion('role', [O({ ...baseCreateUser, role: z.literal('admin') }), O({ ...baseCreateUser, role: z.literal('landlord') }), O({ ...baseCreateUser, role: z.literal('tenant'), tenantCode: C })]),
  PatchUser: z.union([O({ status: z.enum(['active', 'disabled']) }), O({ role: z.enum(['admin', 'landlord']), status: z.enum(['active', 'disabled']).optional() }), O({ role: z.literal('tenant'), tenantCode: C, status: z.enum(['active', 'disabled']).optional() })]),
  PatchMe: O({ currentPassword: T, email: z.email().optional(), newPassword: z.string().min(12).max(128).optional() }),
  PasswordReset: O({ token: T, newPassword: z.string().min(12).max(128) }), PasswordResetResult: O({ userId: U, resetToken: T, expiresAt: DT }),
  Property: O({ propertyCode: C, propertyName: T, addressLine: T, city: T, createdAt: DT }),
  CreateProperty: O({ propertyCode: C, propertyName: T, addressLine: T, city: T }), PatchProperty: O({ propertyName: T.optional(), addressLine: T.optional(), city: T.optional() }),
  Unit: O({ unitCode: C, propertyCode: C, capacity: z.int().nonnegative(), occupants: z.int().nonnegative(), availability: z.enum(['vacant', 'occupied', 'restricted']), createdAt: DT }),
  CreateUnit: O({ unitCode: C }), PatchUnit: O({ unitCode: C }),
  Room: O({ roomCode: C, unitCode: C, roomLabel: T, roomKind: z.enum(['studio', 'bedroom']), capacity: z.int().min(1).max(32767), hasAc: z.boolean(), restrictionState: z.enum(['clear', 'restricted']), createdAt: DT }),
  CreateRoom: O({ roomCode: C, roomLabel: T, roomKind: z.enum(['studio', 'bedroom']), capacity: z.int().min(1).max(32767), hasAc: z.boolean().default(false) }),
  PatchRoom: O({ roomLabel: T.optional(), roomKind: z.enum(['studio', 'bedroom']).optional(), capacity: z.int().min(1).max(32767).optional(), hasAc: z.boolean().optional() }),
  BedSpace: O({ spaceCode: C, roomCode: C, spaceLabel: T, restrictionState: z.enum(['clear', 'restricted']), availability: z.enum(['vacant', 'occupied', 'restricted']), createdAt: DT }),
  CreateBedSpace: O({ spaceCode: C, spaceLabel: T }), PatchBedSpace: O({ spaceLabel: T }),
  Occupancy: O({ unitCode: C, roomCode: C, capacity: z.int().nonnegative(), occupants: z.int().nonnegative(), restrictionState: z.enum(['clear', 'restricted']) }),
  Tenant: O({ tenantCode: C, registrationPropertyCode: C, fullName: T, contactPhone: z.string().nullable(), contactEmail: z.email().nullable(), createdAt: DT }),
  CreateTenant: O({ tenantCode: C, registrationPropertyCode: C, fullName: T, contactPhone: z.string().nullable().optional(), contactEmail: z.email().nullable().optional() }),
  Rate: O({ rateCode: C, propertyCode: C, space, monthlyRentCentavos: money, currency, isActive: z.boolean(), createdAt: DT }),
  CreateRate: O({ rateCode: C, propertyCode: C, space, monthlyRentCentavos: money, currency }), PatchRate: O({ isActive: z.boolean() }),
  /** ADR0037 D3 to D5: propertyCode and tenantName are read at request time; the transfer codes are the ADR0025 D5 pair inside the stay's property, else null. */
  Tenancy: O({ tenancyCode: C, tenantCode: C, rateCode: C, space, moveIn: D, moveOut: D.nullable(), expectedMoveOut: D.nullable(), depositAmountCentavos: money, currency, status: z.enum(['active', 'ended', 'cancelled']), createdAt: DT,
    propertyCode: C, tenantName: T, transferredFromTenancyCode: C.nullable(), transferredToTenancyCode: C.nullable(),
    /** ADR0038 D1: unused credit of the tenancy (payment credit minus credit applied minus credit refunded), derived on read. */
    creditBalanceCentavos: z.int().nonnegative() }),
  CreateTenancy: O({ tenancyCode: C, tenantCode: C, rateCode: C, space, moveIn: D, expectedMoveOut: D.nullable().optional(), depositAmountCentavos: money, currency }),
  TransferTenancy: O({ tenancyCode: C, rateCode: C, space, transferDate: D, expectedMoveOut: D.nullable().optional(), depositAmountCentavos: money, currency, billingCycleCode: C }),
  CloseTenancy: O({ moveOut: D, billingCycleCode: C }),
  BillingCycle: O({ cycleCode: C, propertyCode: C, periodStart: D, periodEnd: D, billingDate: D, dueDate: D, status: z.enum(['open', 'posted']), createdAt: DT, reversedAt: DT.nullable() }),
  CreateBillingCycle: O({ cycleCode: C, propertyCode: C, periodStart: D, periodEnd: D, billingDate: D, dueDate: D }), BillingRun: O({ cycleCode: C }), BillingRunReversal: O({ reason: T }),
  UtilityCharge: O({ chargeCode: C, cycleCode: C, target, utilityType, description: T, amountCentavos: positive, currency, createdAt: DT }),
  CreateUtilityCharge: O({ chargeCode: C, billingCycleCode: C, target, utilityType, description: T, amountCentavos: positive, currency }),
  RuleInputs: ruleInputs, Allocation: allocation, BillItem: item, Statement: statement,
  AllocationRule: O({ ruleCode: C, ruleName: T, propertyCode: C, unitCode: C.nullable(), scope, method, utilityType: utilityType.nullable(), params, isActive: z.boolean(), createdAt: DT }),
  CreateAllocationRule: O({ ruleCode: C, ruleName: T, propertyCode: C, unitCode: C.nullable().optional(), scope, method, utilityType: utilityType.nullable().optional(), params }),
  PatchAllocationRule: O({ ruleName: T.optional(), method: method.optional(), params: params.optional(), isActive: z.boolean().optional() }),
  Payment: O({ billNumber: C, transactionReference: T, amountCentavos: positive, creditForwardedCentavos: money, currency, paidAt: DT, createdAt: DT, officialReceiptNumber: officialReceipt.nullable(), paymentMethod: paymentMethod.nullable() }),
  CreatePayment: O({ billNumber: C, transactionReference: T, amountCentavos: positive, currency, paymentMethod, officialReceiptNumber: officialReceipt.nullable().optional() }),
  DepositSettlement: O({ tenancyCode: C, billNumber: C.nullable(), kind: z.enum(['deposit_hold', 'deposit_apply', 'refund', 'settlement']), amountCentavos: money, currency, status: z.enum(['open', 'settled']), createdAt: DT }),
  CreateDepositSettlement: z.discriminatedUnion('kind', [O({ kind: z.literal('deposit_hold'), amountCentavos: positive, currency }), O({ kind: z.literal('deposit_apply'), billNumber: C, amountCentavos: positive, currency }), O({ kind: z.literal('refund'), amountCentavos: positive, currency }), O({ kind: z.literal('settlement'), amountCentavos: z.literal(0), currency })]),
  Adjustment: O({ amountCentavos: signed, currency, reason: T }),
  CreditRefund: O({ refundCode: C, tenancyCode: C, amountCentavos: positive, currency, status: z.enum(['owed', 'paid']), transactionReference: T.nullable(), paidAt: DT.nullable(), createdAt: DT }),
  CreditRefundPayout: O({ transactionReference: T }),
  OccupancyHistory: O({ tenancyCode: C.nullable(), event: z.enum(['assign', 'transfer_out', 'transfer_in', 'move_out', 'restrict', 'clear']), spaceSnapshot: publicSnapshot, recordedAt: DT }),
  AuditEntry: O({ action: T, actorType: z.enum(['user', 'system']), actorId: z.string().nullable(), propertyCode: C.nullable(), targetType: z.string().nullable(), targetCode: z.string().nullable(), before: jsonObject.nullable(), after: jsonObject.nullable(), meta: jsonObject, createdAt: DT }),
  PropertyGrant: O({ userId: U, propertyCode: C, grantedAt: DT }), CreatePropertyGrant: O({ propertyCode: C }),
  Asset: O({ assetCode: C, unitCode: C, roomCode: C.nullable(), spaceCode: C.nullable(), assetType, description: T, installedAt: D.nullable(), retiredAt: DT.nullable(), createdAt: DT }),
  CreateAsset: O({ assetCode: C, unitCode: C, roomCode: C.nullable().optional(), spaceCode: C.nullable().optional(), assetType, description: T, installedAt: D.nullable().optional() }),
  PatchAsset: O({ description: T.optional(), retiredAt: DT.nullable().optional() }),
  IssueCategory: O({ categoryCode: C, name: T, description: z.string().nullable(), createdAt: DT }), CreateIssueCategory: O({ categoryCode: C, name: T, description: z.string().optional() }),
  Inspection: O({ inspectionCode: C, tenancyCode: C, kind: z.enum(['move_in', 'move_out']), status: z.enum(['pending', 'performed']), requestedAt: DT, performedAt: DT.nullable(), performedBy: actor, createdAt: DT }),
  CreateInspection: O({ inspectionCode: C, tenancyCode: C, kind: z.enum(['move_in', 'move_out']) }), CompleteInspection: O({ conditionCodes: z.array(C) }),
  ConditionRecord: O({ conditionCode: C, assetCode: C, inspectionCode: C.nullable(), tenancyCode: C.nullable(), conditionState: T, notes: z.string().nullable(), attachmentRefs: refs, recordedBy: actor, recordedAt: DT }),
  CreateConditionRecord: O({ conditionCode: C, assetCode: C, inspectionCode: C.nullable().optional(), tenancyCode: C.nullable().optional(), conditionState: T, notes: z.string().optional(), attachmentRefs: refs.optional() }),
  DamageReport: O({ reportCode: C, unitCode: C, roomCode: C.nullable(), spaceCode: C.nullable(), tenancyCode: C.nullable(), assetCode: C.nullable(), inspectionCode: C.nullable(), issueCategoryCode: C, baselineConditionCode: C.nullable(), description: T, classification: damageClass, status: damageStatus, attachmentRefs: refs, reportedBy: actor, reportedAt: DT, verifiedBy: actor, verifiedAt: DT.nullable(), resolutionNote: z.string().nullable(), resolvedBy: actor, resolvedAt: DT.nullable(), createdAt: DT }),
  CreateDamageReport: O({ reportCode: C.optional(), unitCode: C, roomCode: C.nullable().optional(), spaceCode: C.nullable().optional(), tenancyCode: C.nullable().optional(), assetCode: C.nullable().optional(), issueCategoryCode: C, description: T, attachmentRefs: refs.optional(), reportedAt: DT.optional() }),
  VerifyDamage: O({ classification: damageClass, tenancyCode: C.nullable().optional(), inspectionCode: C.nullable().optional(), baselineConditionCode: C.nullable().optional() }),
  TransitionDamage: O({ status: z.enum(['FOR_REPAIR', 'REPAIRED', 'CLOSED']), resolutionNote: T.optional() }),
  Repair: O({ reportCode: C, action: T, costCentavos: money, currency, repairedAt: DT.nullable(), recordedBy: actor, createdAt: DT }), CreateRepair: O({ action: T, costCentavos: money, currency, repairedAt: DT.nullable().optional() }),
  VerifiedCharge: O({ inspectionCode: C, tenancyCode: C, reportCodes: z.array(C), amountCentavos: positive, currency, classificationSnapshot: z.literal('tenant_caused'), verifiedBy: U, verifiedAt: DT, evidenceRefs: refs, state: z.enum(['ready', 'billed']), billNumber: C.nullable(), createdAt: DT }),
  PostVerifiedCharge: O({ tenancyCode: C, amountCentavos: z.int().min(1).max(VERIFIED_CHARGE_MAX), currency, evidenceRefs: refs, reportCodes: z.array(C).min(1) }),
  RestrictSpace: O({ space: restrictionTarget, reportCode: C, reason: T }), ClearSpace: O({ space: restrictionTarget, reportCode: C, reason: T }),
  MaintenanceSchedule: O({ scheduleCode: C, assetCode: C, intervalDays: z.int().min(1).max(2147483647), nextDueDate: D, isActive: z.boolean(), createdAt: DT }),
  CreateMaintenanceSchedule: O({ scheduleCode: C, assetCode: C, intervalDays: z.int().min(1).max(2147483647), nextDueDate: D }), PatchMaintenanceSchedule: O({ intervalDays: z.int().min(1).max(2147483647).optional(), nextDueDate: D.optional(), isActive: z.boolean().optional() }),
  MaintenanceTask: O({ taskCode: C, scheduleCode: C.nullable(), assetCode: C, dueDate: D, status: taskStatus, completedAt: DT.nullable(), cancelledAt: DT.nullable(), cancelReason: z.string().nullable(), overdue: z.boolean(), createdAt: DT }),
  CreateMaintenanceTask: O({ taskCode: C, scheduleCode: C.nullable().optional(), assetCode: C, dueDate: D }),
  PatchMaintenanceTask: O({ dueDate: D.optional() }), CancelMaintenanceTask: O({ reason: T }), ReopenMaintenanceTask: O({ reason: T }),
  RecurringFlag: O({ assetCode: C, categoryCode: C, reportCount: z.int().min(3), windowStart: DT, asOf: DT }),
  ReportContext: O({ tenancyCode: C, propertyCode: C, unitCode: C, roomCode: C.nullable(), spaceCode: C.nullable(), assetCodes: z.array(C), categoryCodes: z.array(C) }),
  EvidenceUpload: O({ propertyCode: C, mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']), contentBase64: T.regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/) }),
  EvidenceObject: O({ evidenceRef: evidence, mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']), contentBase64: T }),
  Health: O({ status: z.literal('ok'), database: z.literal('ready') }),
  Dashboard: O({ propertyCode: C, occupancy: z.array(O({ unitCode: C, capacity: z.int().nonnegative(), occupants: z.int().nonnegative() })), pendingInspections: z.int().nonnegative(), pendingMaintenanceTasks: z.int().nonnegative(), restrictedSpaces: z.int().nonnegative(),
    billing: dashboardBilling }),
  DashboardQuery: O({ propertyCode: C }),
};

const filters: Record<string, Record<string, z.ZodType>> = {
  ScopedQuery: { propertyCode: C.optional() }, TenancyQuery: { propertyCode: C.optional(), status: z.enum(['active', 'ended', 'cancelled']).optional(), unitCode: C.optional(), tenantId: C.optional() },
  CycleQuery: { propertyCode: C.optional(), status: z.enum(['open', 'posted']).optional() }, ChargeQuery: { billingCycleId: C.optional() }, StatementQuery: { tenancyId: C.optional(), from: D.optional(), to: D.optional() },
  PaymentQuery: { billId: C.optional(), tenancyId: C.optional() }, BillQuery: { tenancyId: C.optional(), billingCycleId: C.optional(), status: z.enum(['paid', 'partial', 'unpaid', 'overdue']).optional(),
    propertyCode: C.optional(), pastDue: z.enum(['true']).optional() },
  AuditQuery: { from: DT.optional(), to: DT.optional(), actorId: U.optional() }, AssetQuery: { unitCode: C.optional(), roomCode: C.optional() },
  CareQuery: { propertyCode: C.optional(), tenancyCode: C.optional(), assetCode: C.optional() }, MaintenanceQuery: { propertyCode: C.optional(), assetCode: C.optional() }, HistoryQuery: { propertyCode: C.optional(), tenancyId: C.optional(), from: D.optional(), to: D.optional() },
};
for (const [name, shape] of Object.entries(filters)) schemas[name] = page.extend(shape);
schemas.RoomDetail = (schemas.Room as z.ZodObject<any>).extend({ bedSpaces: z.array(schemas.BedSpace) });
schemas.UnitDetail = (schemas.Unit as z.ZodObject<any>).extend({ rooms: z.array(schemas.RoomDetail) });
schemas.OccupancyQuery = z.union([page.extend({ unitCode: C, roomCode: C.optional() }), page.extend({ roomCode: C, unitCode: C.optional() })]);
for (const name of ['User', 'Property', 'Unit', 'Room', 'BedSpace', 'Occupancy', 'Tenant', 'Rate', 'Tenancy', 'BillingCycle', 'UtilityCharge', 'Statement', 'Payment', 'Allocation', 'AllocationRule', 'DepositSettlement', 'CreditRefund', 'OccupancyHistory', 'AuditEntry', 'PropertyGrant', 'Asset', 'IssueCategory', 'Inspection', 'ConditionRecord', 'DamageReport', 'Repair', 'VerifiedCharge', 'MaintenanceSchedule', 'MaintenanceTask', 'RecurringFlag']) {
  schemas[`${name}Page`] = O({ items: z.array(schemas[name]), page: z.int().positive(), limit: z.int().min(1).max(100), total: z.int().nonnegative() });
}
schemas.GoldenScenario = O({ cycleCode: C, currency, charges: z.array(O({ chargeCode: C, target, amountCentavos: positive, method, allocations: z.array(allocation) })),
  coreTotals: O({ masterCentavos: money, room2Centavos: money, room3Centavos: money }), statement, moveOut: O({ tenancyCode: C, damageCentavos: positive, depositHeldCentavos: money, depositAppliedCentavos: money, depositRefundedCentavos: money }) });

export function jsonSchemas() {
  return Object.fromEntries(Object.entries(schemas).map(([name, schema]) => {
    const { $schema, ...document } = z.toJSONSchema(schema, { io: 'input' });
    return [name, document];
  }));
}
