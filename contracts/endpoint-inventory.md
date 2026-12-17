# Lintel Endpoint Inventory

Version:1.18.0. Date:2026-10-21. Status: authored review surface; app/README.md lists the implemented routes. The original 50 method/path pairs retain their spelling. Additions expose existing care, configuration and security requirements. CSV/audit export and peer/stub endpoints are not scheduled.

| Method | Path | Request schema | Response schema | Roles | Scope | Requirement |
|---|---|---|---|---|---|---|
| POST | /v1/auth/login | Login | LoginResult | public | none | FR-008 |
| POST | /v1/auth/register | RegisterUser | RegisterResult | public | none | FR-008 |
| POST | /v1/auth/forgot-password | ForgotPassword | ForgotPasswordResult | public | none | FR-008 |
| POST | /v1/auth/logout | - | no body | admin, landlord, tenant | self | FR-008 |
| GET | /v1/auth/me | - | Me | admin, landlord, tenant | self | FR-008 |
| POST | /v1/auth/users | CreateUser | MutationResult | admin | admin | FR-008 |
| GET | /v1/auth/users | - | UserPage | admin | admin | FR-008 |
| POST | /v1/properties | CreateProperty | MutationResult | admin | admin | FR-001 |
| GET | /v1/properties | - | PropertyPage | admin, landlord | property | FR-001, FR-008 |
| GET | /v1/properties/{id} | - | Property | admin, landlord | property | FR-001 |
| PATCH | /v1/properties/{id} | PatchProperty | MutationResult | admin, landlord | property | FR-001 |
| POST | /v1/properties/{id}/units | CreateUnit | MutationResult | admin, landlord | property | FR-001 |
| GET | /v1/properties/{id}/units | - | UnitPage | admin, landlord | property | FR-001 |
| GET | /v1/units/{unitCode} | - | UnitDetail | admin, landlord | property | FR-001 |
| PATCH | /v1/units/{unitCode} | PatchUnit | MutationResult | admin, landlord | property | FR-001 |
| POST | /v1/units/{unitCode}/rooms | CreateRoom | MutationResult | admin, landlord | property | FR-001 |
| GET | /v1/units/{unitCode}/rooms | - | RoomPage | admin, landlord | property | FR-001 |
| GET | /v1/rooms/{roomCode} | - | RoomDetail | admin, landlord | property | FR-001 |
| PATCH | /v1/rooms/{roomCode} | PatchRoom | MutationResult | admin, landlord | property | FR-001 |
| POST | /v1/rooms/{roomCode}/bed-spaces | CreateBedSpace | MutationResult | admin, landlord | property | FR-001 |
| GET | /v1/rooms/{roomCode}/bed-spaces | - | BedSpacePage | admin, landlord | property | FR-001 |
| GET | /v1/bed-spaces/{spaceCode} | - | BedSpace | admin, landlord | property | FR-001 |
| PATCH | /v1/bed-spaces/{spaceCode} | PatchBedSpace | MutationResult | admin, landlord | property | FR-001 |
| GET | /v1/occupancy | - | OccupancyPage | admin, landlord | property | FR-001, FR-002 |
| POST | /v1/tenants | CreateTenant | MutationResult | admin, landlord | property | FR-002 |
| GET | /v1/tenants | - | TenantPage | admin, landlord | property | FR-002 |
| GET | /v1/tenants/{id} | - | Tenant | admin, landlord, tenant | property_or_self | FR-002, FR-008 |
| POST | /v1/tenancies | CreateTenancy | MutationResult | admin, landlord | property | FR-002, FR-012, FR-024 |
| GET | /v1/tenancies | - | TenancyPage | admin, landlord | property | FR-002 |
| GET | /v1/tenancies/{id} | - | Tenancy | admin, landlord | property | FR-002 |
| POST | /v1/tenancies/{id}/transfer | TransferTenancy | MutationResult | admin, landlord | property | FR-002, FR-006, FR-024 |
| POST | /v1/tenancies/{id}/close | CloseTenancy | MutationResult | admin, landlord | property | FR-007, FR-020, FR-024 |
| GET | /v1/tenancies/{id}/history | - | OccupancyHistoryPage | admin, landlord | property | FR-006 |
| POST | /v1/billing/runs | BillingRun | MutationResult | admin, landlord | property | FR-003, FR-004, FR-005, FR-025, FR-024 |
| GET | /v1/billing/runs | - | BillingCyclePage | admin, landlord | property | FR-003 |
| GET | /v1/billing/runs/{id} | - | BillingCycle | admin, landlord | property | FR-003 |
| POST | /v1/billing/runs/{id}/reversal | BillingRunReversal | MutationResult | admin, landlord | property | FR-006, FR-003, FR-024 |
| POST | /v1/billing/cycles | CreateBillingCycle | MutationResult | admin, landlord | property | FR-003 |
| GET | /v1/billing/cycles | - | BillingCyclePage | admin, landlord | property | FR-003 |
| POST | /v1/utility-charges | CreateUtilityCharge | MutationResult | admin, landlord | property | FR-004 |
| GET | /v1/utility-charges | - | UtilityChargePage | admin, landlord | property | FR-004 |
| GET | /v1/utility-charges/{id}/allocations | - | AllocationPage | admin, landlord | property | FR-004, FR-005 |
| GET | /v1/statements | - | StatementPage | admin, landlord, tenant | property_or_self | FR-005, FR-008 |
| GET | /v1/statements/{id} | - | Statement | admin, landlord, tenant | property_or_self | FR-005, FR-008 |
| GET | /v1/tenants/{id}/statements | - | StatementPage | admin, landlord, tenant | property_or_self | FR-005, FR-008 |
| POST | /v1/payments | CreatePayment | MutationResult | admin, landlord | property | FR-003, FR-024 |
| GET | /v1/payments | - | PaymentPage | admin, landlord, tenant | property_or_self | FR-003, FR-005, FR-008 |
| GET | /v1/bills/{id} | - | Statement | admin, landlord, tenant | property_or_self | FR-005, FR-008 |
| GET | /v1/bills | - | StatementPage | admin, landlord | property | FR-005 |
| GET | /v1/history/occupancy | - | OccupancyHistoryPage | admin, landlord | property | FR-006 |
| GET | /v1/history/billing | - | StatementPage | admin, landlord | property | FR-006 |
| GET | /v1/history/payments | - | PaymentPage | admin, landlord | property | FR-006 |
| GET | /v1/audit-log | - | AuditEntryPage | admin | admin | FR-006, FR-008 |
| GET | /v1/health | - | Health | public | none | NFR-AVAIL-003 |
| PATCH | /v1/auth/me | PatchMe | MutationResult | admin, landlord, tenant | self | FR-008 |
| POST | /v1/auth/password-reset | PasswordReset | MutationResult | public | none | FR-008 |
| PATCH | /v1/auth/users/{id} | PatchUser | MutationResult | admin | admin | FR-008 |
| POST | /v1/auth/users/{id}/password-reset | - | PasswordResetResult | admin | admin | FR-008 |
| GET | /v1/auth/users/{id}/property-grants | - | PropertyGrantPage | admin | admin | FR-008 |
| POST | /v1/auth/users/{id}/property-grants | CreatePropertyGrant | MutationResult | admin | admin | FR-008 |
| DELETE | /v1/auth/users/{id}/property-grants/{propertyCode} | - | MutationResult | admin | admin | FR-008 |
| GET | /v1/rental-rates | - | RatePage | admin, landlord | property | FR-002 |
| POST | /v1/rental-rates | CreateRate | MutationResult | admin, landlord | property | FR-002 |
| GET | /v1/rental-rates/{rateCode} | - | Rate | admin, landlord | property | FR-002 |
| PATCH | /v1/rental-rates/{rateCode} | PatchRate | MutationResult | admin, landlord | property | FR-002 |
| GET | /v1/allocation-rules | - | AllocationRulePage | admin, landlord | property | FR-004 |
| POST | /v1/allocation-rules | CreateAllocationRule | MutationResult | admin, landlord | property | FR-004 |
| GET | /v1/allocation-rules/{ruleCode} | - | AllocationRule | admin, landlord | property | FR-004 |
| PATCH | /v1/allocation-rules/{ruleCode} | PatchAllocationRule | MutationResult | admin, landlord | property | FR-004 |
| GET | /v1/tenancies/{id}/deposit-settlements | - | DepositSettlementPage | admin, landlord | property | FR-002, FR-007 |
| POST | /v1/tenancies/{id}/deposit-settlements | CreateDepositSettlement | MutationResult | admin, landlord | property | FR-002, FR-007 |
| GET | /v1/tenancies/{id}/credit-refunds | - | CreditRefundPage | admin, landlord, tenant | property_or_self | FR-003, FR-005, FR-007, FR-008 |
| POST | /v1/credit-refunds/{id}/payout | CreditRefundPayout | MutationResult | admin, landlord | property | FR-003, FR-007, FR-024 |
| POST | /v1/bills/{id}/adjustments | Adjustment | MutationResult | admin, landlord | property | FR-006 |
| GET | /v1/dashboard/summary | - | Dashboard | admin, landlord | property | FR-016 |
| GET | /v1/assets | - | AssetPage | admin, landlord | property | FR-009 |
| POST | /v1/assets | CreateAsset | MutationResult | admin, landlord | property | FR-009 |
| GET | /v1/assets/{assetCode} | - | Asset | admin, landlord | property | FR-009 |
| PATCH | /v1/assets/{assetCode} | PatchAsset | MutationResult | admin, landlord | property | FR-009 |
| GET | /v1/issue-categories | - | IssueCategoryPage | admin, landlord, tenant | lookup | FR-010 |
| POST | /v1/issue-categories | CreateIssueCategory | MutationResult | admin | admin | FR-010 |
| GET | /v1/inspections | - | InspectionPage | admin, landlord | property | FR-012 |
| POST | /v1/inspections | CreateInspection | MutationResult | admin, landlord | property | FR-012, FR-020 |
| GET | /v1/inspections/{inspectionCode} | - | Inspection | admin, landlord | property | FR-012 |
| POST | /v1/inspections/{inspectionCode}/complete | CompleteInspection | MutationResult | admin, landlord | property | FR-012 |
| GET | /v1/condition-records | - | ConditionRecordPage | admin, landlord | property | FR-009, FR-012 |
| POST | /v1/condition-records | CreateConditionRecord | MutationResult | admin, landlord | property | FR-009, FR-012 |
| GET | /v1/condition-records/{conditionCode} | - | ConditionRecord | admin, landlord | property | FR-012 |
| GET | /v1/damage-reports | - | DamageReportPage | admin, landlord, tenant | own_report_or_property | FR-010, FR-017 |
| POST | /v1/damage-reports | CreateDamageReport | MutationResult | admin, landlord, tenant | own_report_or_property | FR-010, FR-017 |
| GET | /v1/damage-reports/{reportCode} | - | DamageReport | admin, landlord, tenant | own_report_or_property | FR-010 |
| POST | /v1/damage-reports/{reportCode}/verify | VerifyDamage | MutationResult | admin, landlord | property | FR-011 |
| POST | /v1/damage-reports/{reportCode}/transition | TransitionDamage | MutationResult | admin, landlord | property | FR-010, FR-015 |
| GET | /v1/damage-reports/{reportCode}/repairs | - | RepairPage | admin, landlord | property | FR-015 |
| POST | /v1/damage-reports/{reportCode}/repairs | CreateRepair | MutationResult | admin, landlord | property | FR-015 |
| GET | /v1/inspections/{inspectionCode}/verified-charge | - | VerifiedCharge | admin, landlord | property | FR-018, FR-021 |
| POST | /v1/inspections/{inspectionCode}/verified-charge | PostVerifiedCharge | MutationResult | admin, landlord | property | FR-018, FR-021, FR-024 |
| POST | /v1/care/restrictions | RestrictSpace | MutationResult | admin, landlord | property | FR-019, FR-022 |
| POST | /v1/care/clearances | ClearSpace | MutationResult | admin, landlord | property | FR-019, FR-023 |
| GET | /v1/maintenance-schedules | - | MaintenanceSchedulePage | admin, landlord | property | FR-014 |
| POST | /v1/maintenance-schedules | CreateMaintenanceSchedule | MutationResult | admin, landlord | property | FR-014 |
| PATCH | /v1/maintenance-schedules/{scheduleCode} | PatchMaintenanceSchedule | MutationResult | admin, landlord | property | FR-014 |
| POST | /v1/maintenance-schedules/{scheduleCode}/generate | - | MutationResult | admin, landlord | property | FR-014 |
| GET | /v1/maintenance-tasks | - | MaintenanceTaskPage | admin, landlord | property | FR-014 |
| POST | /v1/maintenance-tasks | CreateMaintenanceTask | MutationResult | admin, landlord | property | FR-014 |
| POST | /v1/maintenance-tasks/{taskCode}/complete | - | MutationResult | admin, landlord | property | FR-014 |
| PATCH | /v1/maintenance-tasks/{taskCode} | PatchMaintenanceTask | MutationResult | admin, landlord | property | FR-014 |
| POST | /v1/maintenance-tasks/{taskCode}/cancel | CancelMaintenanceTask | MutationResult | admin, landlord | property | FR-014 |
| POST | /v1/maintenance-tasks/{taskCode}/reopen | ReopenMaintenanceTask | MutationResult | admin, landlord | property | FR-014 |
| GET | /v1/recurring-maintenance | - | RecurringFlagPage | admin, landlord | property | FR-013 |
| GET | /v1/assets/{assetCode}/repair-history | - | RepairPage | admin, landlord | property | FR-009, FR-016 |
| GET | /v1/report-context | - | ReportContext | admin, landlord, tenant | own_report_or_property | FR-010, FR-017 |
| POST | /v1/evidence | EvidenceUpload | MutationResult | admin, landlord, tenant | evidence | FR-008, FR-012, FR-018 |
| GET | /v1/evidence/{evidenceRef} | - | EvidenceObject | admin, landlord, tenant | evidence | FR-008, FR-012, FR-018 |

Script-counted pairs: 114; source baseline pairs: 50; JSON schemas: 158. Actual Hono route coverage is a later implementation check; this manifest is an authored contract inventory.

Source: [wire rules](wire-rules.md), [YAML](openapi.yaml), [Zod](zod/index.ts), PRD/use-cases and current schema/ADR design.
