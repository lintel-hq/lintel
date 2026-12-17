# Lintel Data Dictionary

Version: 0.2. Date: 2026-10-13. Owner: Carl. Status: reviewed internal design; applied on isolated PG16 for the proposed database foundation; formal G1/G2 sign-off pending.

Authority: [PRD](../01-requirements/prd.md), [rulings](schema-rulings.md), [constraint catalog](constraints-index.md) and the live [DBML](erd.dbml). The frozen C01/C02 pack supplies provenance, not executable current DDL. Column inventory, type and nullability are checked by `python scripts/check_baseline.py`.

The model contains 27 domain tables, 5 infra tables and 4 derived views. Money is NUMERIC(12,2) at the database boundary and integer centavos in application code. Date ranges are half-open. UUID actor FKs reference app_user.id. Dictionary default values and key/CHECK notes mirror DBML; exact constraint names and migration placement live in the catalog. The [database execution record](../07-testing/evidence/2026-10-13-pg16-foundation/README.md) bounds the exercised SQL behavior; application behavior is not inferred from it.

## Integrity write protocol (ADR0039 / ADR0041 / ADR0042)

Migrations 023-028 establish and preserve the 32-table baseline. `credit_use` and `credit_refund` are SELECT-only to `lintel_app` for ledger mutations (`lintel_app` has scoped column UPDATE on `credit_refund` payout fields and `billing_cycle` reversal fields); credit-entry triggers execute as the narrowly privileged NOLOGIN `lintel_ledger_writer`. The mutating apply/refund/settle helpers and internal trigger functions are not executable by PUBLIC or `lintel_app`; the trigger functions also reject foreign-table attachments. Canonical triggers continue to fire on PG16. Payment, bill-line, close and deposit-settlement entry points retain their existing transaction/credit-lock behavior.

`check_cycle_reversal_offsets` is a deferred constraint trigger on `billing_cycle`: each nonzero regular-bill run total requires its matching negating adjustment at commit, using the canonical description and reversal timestamp. Independent adjustments are retained. `rental_unit.property_id`, `room.unit_id`, `bed_space.room_id`, the `property_asset` unit/room/bed legs and `billing_cycle.property_id` are immutable identity anchors. Labels and supported non-parent patches remain editable. A bill's cycle property must agree with its tenancy's space property.

Allocation-rule DML uses an exclusive property configuration advisory lock; billing holds the shared lock before reading/planning through commit. Rule create/PATCH takes that lock before rule row locks. The same lock protects matching-set inserts and version edits. See ADR0039 and the constraint catalog for exact triggers and function permissions.

ADR0040/migration 026 removes table-wide UPDATE, DELETE and TRUNCATE on allocation_rule from PUBLIC/lintel_app. lintel_app retains SELECT/INSERT and column UPDATE only on rule_name, method, params, is_active and updated_at. Unsupported deletion and identity/scope rewrites fail before tuple locking; the retained posted-version guard still checks supported edits after configuration waits. Explicit row-locking callers and privileged migration owners follow the configuration-before-row protocol.

## T01 property - Property

Purpose: the building registry and the FR-008 scope anchor. One row per building. All cycles, rates, rules, and access grants hang off it.

Granularity: one row per property.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| property_id | bigint | NO | identity | PK | Surrogate key. |
| property_code | text | NO | - | UNIQUE | Human code. Canonical format PROP-001 (09 form wins; 08 PROP-GUADALUPE-01 retired to display name). |
| property_name | text | NO | - | - | Display name (carries the old PROP-GUADALUPE-01 value as name, not code). |
| address_line | text | NO | - | - | Street address. 09 name wins over 08 `address`. |
| city | text | NO | - | - | City. 09 column, no 08 counterpart. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last write time. |

Relationships: No outbound FK; parent relationships follow the DBML.

## T02 rental_unit - Rental Unit

Purpose: the lettable unit grouping (example U-1205). Groups rooms and beds for the A1 split and anchors unit-scoped charges.

Granularity: one row per unit within a property.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| unit_id | bigint | NO | identity | PK | Surrogate key. |
| property_id | bigint | NO | - | FK -> property.property_id | Owning property. |
| unit_code | text | NO | - | UNIQUE | Human code (example U-1205). Scalar codes stay human-facing UNIQUEs only; internal joins use real FKs. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last write time. |

Relationships: property_id -> property.property_id

## T03 room - Room

Purpose: the room grain for room-scoped allocation, capacity checks, and restriction targeting.

Granularity: one row per room within a unit.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| room_id | bigint | NO | identity | PK | Surrogate key. |
| unit_id | bigint | NO | - | FK -> rental_unit.unit_id | Owning unit. |
| room_code | text | NO | - | UNIQUE | Human code (example U-1205-BR1). |
| room_label | text | NO | - | - | Display label within the unit. 09 name wins. |
| room_kind | text | NO | - | CHECK studio/bedroom | Room kind. No `common` value (09 wins over 08; C01:749 FLAG-15). |
| capacity | smallint | NO | - | CHECK >= 1 | Bed count the room holds. Lower-bound-vs-active semantics retained. |
| has_ac | bool | NO | false | - | AC present flag; drives AC-room charge scope. |
| restriction_state | text | NO | 'clear' | CHECK clear/restricted | Stored restriction state. Writer is the care module only. |
| restricted_at | timestamptz | YES | - | - | Time the current restriction started; NULL when clear. |
| restriction_reason | text | YES | - | - | Free-text reason for the current restriction. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last write time. |

Relationships: unit_id -> rental_unit.unit_id

## T04 bed_space - Bed Space

Purpose: the bed grain for assignment, overlap exclusion, and per-bed restriction. One occupant by definition, so no capacity column.

Granularity: one row per bed within a room.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| bed_space_id | bigint | NO | identity | PK | Surrogate key. |
| room_id | bigint | NO | - | FK -> room.room_id | Owning room. |
| space_code | text | NO | - | UNIQUE | Human code (example U-1205-BR1-B1). |
| space_label | text | NO | - | - | Display label within the room. 09 name wins. |
| restriction_state | text | NO | 'clear' | CHECK clear/restricted | Stored restriction state, same semantics as room. |
| restricted_at | timestamptz | YES | - | - | Time the current restriction started; NULL when clear. |
| restriction_reason | text | YES | - | - | Free-text reason for the current restriction. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last write time. |

Relationships: room_id -> room.room_id

## T05 tenant - Tenant

Purpose: the person registry. Stable identity across transfers (close-old/open-new keyed on tenant_id, never UPDATE).

Granularity: one row per person.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| tenant_id | bigint | NO | identity | PK | Surrogate key. |
| registration_property_id | bigint | NO | - | FK -> property.property_id | Initial registry scope before a tenancy exists; later scoped relationships do not change person identity (SR-33). |
| tenant_code | text | NO | - | UNIQUE; format T-0001 | Human code. Canonical format T-0001 zero-padded 4-digit (09 wins; C01:750). |
| full_name | text | NO | - | - | Legal or preferred full name. |
| contact_phone | text | YES | - | - | Optional free-format contact text; no invented national phone rule. |
| contact_email | text | YES | - | UQ-when-present partial | Optional validated nonempty email; unique when supplied. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last write time. |

Relationships: registration_property_id -> property.property_id

## T06 rental_rate - Rental Rate

Purpose: the pinned rent term. Each tenancy pins one rate row at creation; changes insert a new row and flip is_active, never UPDATE the pinned row.

Granularity: one row per rate version; tenancies pin one row.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| rate_id | bigint | NO | identity | PK | Surrogate key. |
| rate_code | text | NO | - | UNIQUE | Public label, for example RATE-1205-01; scoped lookups resolve the internal FK. |
| property_id | bigint | NO | - | FK -> property.property_id | Scope anchor (property leg always set). |
| unit_id | bigint | YES | - | FK -> rental_unit.unit_id | Exactly one rate space leg is set; its ancestry agrees with the property. |
| room_id | bigint | YES | - | FK -> room.room_id | Rate space leg, mutually exclusive with unit and bed. |
| bed_space_id | bigint | YES | - | FK -> bed_space.bed_space_id | Rate space leg, mutually exclusive with unit and room. |
| monthly_rent | numeric(12,2) | NO | - | CHECK >= 0 | Monthly rent. Integer centavos in code, NUMERIC(12,2) at the DB boundary; never float (INV-MONEY-001). |
| is_active | bool | NO | true | - | Version flag. OQ1 ruled: is_active wins over effective daterange (C01:737). |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last write time. |

Relationships: property_id -> property.property_id; unit_id -> rental_unit.unit_id; room_id -> room.room_id; bed_space_id -> bed_space.bed_space_id

## T07 tenancy - Tenancy

Purpose: the merge hub. One stay of one tenant in exactly one space level, with deposit, lifecycle status, and the stay range that the EXCLUDE guards.

Granularity: one row per stay (transfer = close old row upper bound + open new row, never UPDATE).

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| tenancy_id | bigint | NO | identity | PK | Surrogate key; tiebreak order for Largest Remainder. |
| tenancy_code | text | NO | - | UNIQUE | Human code (example TEN-1205-01). |
| tenant_id | bigint | NO | - | FK -> tenant.tenant_id | Who stays. |
| rate_id | bigint | NO | - | FK -> rental_rate.rate_id | Pinned rate at creation. |
| unit_id | bigint | YES | - | FK -> rental_unit.unit_id | Space leg 1 of 3; exactly one of the three is non-null. |
| room_id | bigint | YES | - | FK -> room.room_id | Space leg 2 of 3. |
| bed_space_id | bigint | YES | - | FK -> bed_space.bed_space_id | Space leg 3 of 3. Seed uses bed path. |
| stay | daterange | NO | - | CHECK lower NOT NULL AND NOT isempty; one-level CHECK num_nonnulls=1; 3 partial EXCLUDEs | Stay range, '[)' convention, unbounded upper = open-ended. |
| status | text | NO | 'active' | CHECK active/ended/cancelled | Lifecycle status. 09 set wins; no `reserved`. Stored; bill/derived states stay derived. |
| deposit_amount | numeric(12,2) | NO | 0 | CHECK >= 0 | Deposit held. Sign-by-kind handling lives on settlement rows. |
| expected_move_out | date | YES | - | RESTORED per C01 ruling FLAG-04 | RESTORED per FLAG-04. Clock for move-out inspection trigger and reminders. 09 drops it; fusion restores it. |
| closed_at | timestamptz | YES | - | - | Close time; set when status leaves active. 09 name wins. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: tenant_id -> tenant.tenant_id; rate_id -> rental_rate.rate_id; unit_id -> rental_unit.unit_id; room_id -> room.room_id; bed_space_id -> bed_space.bed_space_id

## T08 billing_cycle - Billing Cycle

Purpose: the serialization and idempotency row for a billing run. One row per property per period; the run locks this row FOR UPDATE.

Granularity: one row per property per period.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| cycle_id | bigint | NO | identity | PK | Surrogate key. |
| property_id | bigint | NO | - | FK -> property.property_id | Scoped property; part of UQ. |
| cycle_code | text | NO | - | UNIQUE | Human code (example CYC-2026-09). |
| period_start | date | NO | - | - | Period inclusive start. Demo: 2026-09-01. |
| period_end | date | NO | - | CHECK start < end; end exclusive | Period exclusive end. Demo: 2026-10-01. Fused CHECK is strict < [INF]. |
| billing_date | date | NO | - | - | Billing run date. |
| due_date | date | NO | - | CK due >= billing | Payment due date. |
| status | text | NO | 'open' | CHECK open/posted/reversed | Run status. |
| run_idempotency_key | text | YES | - | UNIQUE | Dedup key set by the billing run at post time. |
| posted_at | timestamptz | YES | - | - | Post time; set by the billing run at post time. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| reversal_reason | text | YES | - | - | Reversal reason provided by staff when reversing a posted cycle. |
| reversed_by | uuid | YES | - | FK -> app_user.id | Staff actor who authorized and recorded the reversal. |
| reversed_at | timestamptz | YES | - | - | Timestamp when the billing run reversal occurred. |

Relationships: property_id -> property.property_id

## T09 bill - Bill

Purpose: the statement header per tenancy per cycle. Totals are derived, never typed.

Granularity: one header per (cycle_id, tenancy_id, kind).

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| bill_id | bigint | NO | identity | PK | Surrogate key; payment lock target (SELECT FOR UPDATE). |
| bill_number | text | NO | - | UNIQUE | Human number. 09 column, no 08 counterpart. |
| cycle_id | bigint | NO | - | FK -> billing_cycle.cycle_id | Parent cycle; part of UQ. |
| tenancy_id | bigint | NO | - | FK -> tenancy.tenancy_id | Billed tenancy; part of UQ. |
| kind | text | NO | 'regular' | CHECK regular/final | Final marks the move-out statement that may carry the damage line. |
| issue_date | date | NO | - | - | Issue date. |
| due_date | date | NO | - | - | Due date. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: cycle_id -> billing_cycle.cycle_id; tenancy_id -> tenancy.tenancy_id

## T10 bill_item - Bill Item

Purpose: New rent/utility/damage/adjustment money line. Previous balance is display-only.

Granularity: one row per line per bill.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| item_id | bigint | NO | identity | PK | Surrogate key. |
| bill_id | bigint | NO | - | FK -> bill.bill_id | Parent bill; part of UQ. |
| item_key | text | NO | - | rent / util:<charge_id> / damage:<inspectionId> / adj:<n> | rent, util:<charge_id>, damage:<inspectionId>, adj:<n>; previous balance is display-only. |
| kind | text | NO | - | CHECK rent/utility/damage/adjustment | Line kind. |
| description | text | NO | - | - | Human line description. |
| amount | numeric(12,2) | NO | - | CHECK <> 0 AND (adjustment OR > 0) | Line amount. Negatives only for adjustment. |
| allocation_id | bigint | YES | - | UNIQUE; FK -> utility_allocation.allocation_id; CK kind=utility iff set; a share is billed once | Share source; set exactly for utility lines. |
| verified_charge_id | bigint | YES | - | UNIQUE; FK -> verified_charge.verified_charge_id; added by migration 009 | Damage-line link; set exactly for damage lines from a verified charge. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: bill_id -> bill.bill_id; allocation_id -> utility_allocation.allocation_id; verified_charge_id -> verified_charge.verified_charge_id

## T11 utility_charge - Utility Charge

Purpose: the metered or fixed charge total that the A6 anchor compares against SUM(allocations). Every charge is unit-targeted.

Granularity: one row per charge per cycle per scope.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| charge_id | bigint | NO | identity | PK | Surrogate key. |
| charge_code | text | NO | - | UNIQUE | Human code (example CHG-EL-COMMON). |
| cycle_id | bigint | NO | - | FK -> billing_cycle.cycle_id | Parent cycle. |
| unit_id | bigint | NO | - | FK -> rental_unit.unit_id | Target unit; always set. |
| room_id | bigint | YES | - | FK -> room.room_id; CK scope=room iff set | Target room; set exactly when scope is room. |
| tenancy_id | bigint | YES | - | FK -> tenancy.tenancy_id; scope = individual iff set | The single recipient, scoped to the charge unit and billing period (SR-32). |
| scope | text | NO | - | CHECK unit/room/individual | Allocation scope. |
| utility_type | text | NO | - | CHECK electricity/water/internet/aircon/other | Utility type. 09 column. |
| description | text | NO | - | - | Human description. |
| amount | numeric(12,2) | NO | - | CHECK > 0 | Stored charge total; the zero-variance anchor. |
| created_by | uuid | YES | - | FK -> app_user.id | Author; nullable. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: cycle_id -> billing_cycle.cycle_id; unit_id -> rental_unit.unit_id; room_id -> room.room_id; tenancy_id -> tenancy.tenancy_id; created_by -> app_user.id

## T12 allocation_rule - Allocation Rule

Purpose: the reusable split policy (method + scope + utility type). Snapshotted per allocation row; selection stays fail-closed.

Granularity: one row per rule version.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| rule_id | bigint | NO | identity | PK | Surrogate key. |
| rule_code | text | NO | - | UNIQUE | Public label, for example RULE-EQUAL-UNIT; scoped lookups resolve the internal FK. |
| rule_name | text | NO | - | - | Human name. 08 UQ (rule_name, method) is superseded by scoped shape. |
| property_id | bigint | NO | - | FK -> property.property_id | Scope anchor. |
| unit_id | bigint | YES | - | FK -> rental_unit.unit_id; NULL = property default | Scope unit; NULL means property default. |
| scope | text | NO | - | - | Rule scope; pairs with method. |
| method | text | NO | - | CHECK included/equal/room_based/occupancy_day/fixed; CK room_based => scope=room | Split method. Underscore spelling locked (C02:651 D-28). |
| utility_type | text | YES | - | - | Applicable utility type; NULL means all types. |
| params | jsonb | NO | '{}' | - | Method params. |
| is_active | bool | NO | true | - | Active flag; inactive rows are never selected. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last write time. |

Relationships: property_id -> property.property_id; unit_id -> rental_unit.unit_id

## T13 utility_allocation - Utility Allocation

Purpose: the per-tenancy share of a charge with its typed reproducibility snapshot. Append-only.

Granularity: one row per (charge, tenancy).

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| allocation_id | bigint | NO | identity | PK | Surrogate key. |
| charge_id | bigint | NO | - | FK -> utility_charge.charge_id | Parent charge; part of UQ. |
| tenancy_id | bigint | NO | - | FK -> tenancy.tenancy_id | Owing tenancy; part of UQ. |
| allocation_rule_id | bigint | NO | - | FK -> allocation_rule.rule_id | Rule used; 09 FK name wins. |
| amount | numeric(12,2) | NO | - | CHECK >= 0 | Share amount. |
| occupant_count | int | YES | - | CK > 0 | Snapshot: occupants in scope at run time. |
| days_present | int | YES | - | - | Snapshot: days present (occupancy_day method; mid-cycle TEN-1205-05 proof). |
| days_total | int | YES | - | - | Snapshot: days in period. |
| fixed_amount | numeric(12,2) | YES | - | - | Snapshot: fixed-method amount. |
| fixed_pct | numeric(5,2) | YES | - | CK 0-100 | Snapshot: fixed-method percent. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: charge_id -> utility_charge.charge_id; tenancy_id -> tenancy.tenancy_id; allocation_rule_id -> allocation_rule.rule_id

## T14 payment - Payment

Purpose: money in against one bill. Multiple payments per bill; concurrency serializes on SELECT bill FOR UPDATE then INSERT. Since migration 019 a payment can carry the OR number and the payment method (ADR0029); neither can change after the insert (payments are append-only).

Granularity: one row per payment event.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| payment_id | bigint | NO | identity | PK | Surrogate key. |
| bill_id | bigint | NO | - | FK -> bill.bill_id | Paid bill; index (bill_id). |
| amount | numeric(12,2) | NO | - | CHECK > 0 | Paid amount. |
| transaction_reference | text | NO | - | UNIQUE | External reference; replay dedup key. |
| paid_at | timestamptz | NO | now() | - | Payment time. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| official_receipt_number | text | YES | - | CHECK pattern; unique per property (trigger) | The official receipt (OR) number the landlord issued for this payment, as entered: 1 to 20 uppercase letters, digits and hyphens, starting with a letter or digit; NULL when none was recorded and for every payment recorded before migration 019 (ADR0029 D3 to D5, D8). Index (official_receipt_number). |
| payment_method | text | YES | - | CHECK IN list | How the payment was made: cash, gcash, maya, bank_transfer, check or other. The payment route always writes it; NULL only for payments recorded before migration 019 or inserted by the fixture seeds (ADR0029 D7, D8). |
| credit_forwarded_amount | numeric(12,2) | NO | 0 | CHECK >= 0 | Amount paid exceeding the bill's remaining due, carried forward as open credit. |

Relationships: bill_id -> bill.bill_id

## T15 deposit_settlement - Deposit Settlement

Purpose: the deposit lifecycle (hold, apply, settlement, refund) per tenancy with open/settled status.

Granularity: one row per lifecycle step.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| settlement_id | bigint | NO | identity | PK | Surrogate key. |
| tenancy_id | bigint | NO | - | FK -> tenancy.tenancy_id | Owning tenancy. |
| bill_id | bigint | YES | - | FK -> bill.bill_id | Linked bill when the step posts to a bill; NULL for pure holds. |
| amount | numeric(12,2) | NO | - | CHECK >= 0; kind gives direction; settlement is 0; apply credits linked final bill | Nonnegative amount; kind gives direction; settlement is a zero-money closing marker. |
| kind | text | NO | - | CHECK deposit_hold/deposit_apply/settlement/refund | Lifecycle kind. 4-kind set required; fold into tenancy rejected (V3-08). |
| status | text | NO | 'open' | CHECK open/settled | Step status. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: tenancy_id -> tenancy.tenancy_id; bill_id -> bill.bill_id

## T16 occupancy_history - Occupancy History

Purpose: the append-only occupancy and space-state event log, including transfer pairing and restrict/clear trail. A transfer records one transfer_out row on the old tenancy and one transfer_in row on the new tenancy in one transaction (migration 018, ADR0025 D3 to D5); the pair is derived (same tenant, same recorded_at, old upper bound = new lower bound) and a deferred trigger refuses a lone leg at commit.

Granularity: one row per event.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| history_id | bigint | NO | identity | PK | Surrogate key. |
| tenancy_id | bigint | YES | - | FK -> tenancy.tenancy_id; NULL allowed only for restrict/clear on vacant space; CHECK: tenancy-scoped events require NOT NULL (CV1-01) | Linked tenancy. CV1-01 nullable ruling (C01:746). |
| event | text | NO | - | CHECK assign/transfer_out/transfer_in/move_out/restrict/clear | Event kind. |
| space_snapshot | jsonb | NO | - | - | Space state at event time; the evidence leg when tenancy_id is NULL. |
| recorded_at | timestamptz | NO | now() | - | Event time. Index (tenancy_id, recorded_at). |

Relationships: tenancy_id -> tenancy.tenancy_id

## T17 property_asset - Property Asset

Purpose: registered landlord-managed assets (beds, cabinets, doors, windows, AC, lights, outlets, refrigerators, tables, sinks, other).

Granularity: one row per asset.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| asset_id | bigint | NO | identity | PK | Surrogate key. |
| asset_code | text | NO | - | UNIQUE | Human code. |
| unit_id | bigint | NO | - | FK -> rental_unit.unit_id | Owning unit; always set. |
| room_id | bigint | YES | - | FK -> room.room_id; NULL = unit-level or common-area asset | Owning room; NULL means unit-level or common-area asset (V3-15 ruling). |
| bed_space_id | bigint | YES | - | FK -> bed_space.bed_space_id; optional physical-bed attribution; requires same room/unit | Physical asset attribution within its room/unit; a bed asset is not an occupancy bed row. |
| retired_at | timestamptz | YES | - | - | Retirement preserves observations and repair history; no hard delete. |
| asset_type | text | NO | - | CHECK bed/cabinet/door/window/aircon/light/outlet/refrigerator/table/sink/other | Closed prototype set from SR-15; future additions require a schema change. |
| description | text | NO | - | - | Human description. |
| installed_at | date | YES | - | - | Install date. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last write time. |

Relationships: unit_id -> rental_unit.unit_id; room_id -> room.room_id; bed_space_id -> bed_space.bed_space_id

## T18 issue_category - Issue Category

Purpose: lookup table for issue types (plumbing, electrical, etc.). One lookup table per value set. The recurring rule keys on (asset, category).

Granularity: one row per category.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| issue_category_id | bigint | NO | identity | PK | Surrogate key. |
| category_code | text | NO | - | UNIQUE | Human code. |
| name | text | NO | - | - | Category name (example plumbing). |
| description | text | YES | - | - | Category description. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: No outbound FK; parent relationships follow the DBML.

## T19 inspection - Inspection

Purpose: move-in and move-out inspection records per tenancy. The move-in inspection_id IS the baseline pointer; no separate flag column.

Granularity: one row per inspection (at least move-in + move-out per tenancy).

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| inspection_id | bigint | NO | identity | PK | Surrogate key. |
| inspection_code | text | NO | - | UNIQUE | Human code (INSP- prefix per 08:49 example). |
| tenancy_id | bigint | NO | - | FK -> tenancy.tenancy_id | Inspected tenancy; real FK under fusion, not scalar. |
| kind | text | NO | - | CHECK move_in/move_out | Inspection kind. |
| status | text | NO | 'pending' | CHECK pending/performed | pending or performed; performed requires actor, time and completed checklist. |
| requested_at | timestamptz | NO | now() | - | Request time. |
| performed_at | timestamptz | YES | - | - | Performance time; NULL until performed. |
| performed_by | uuid | YES | - | FK -> app_user.id | Performer; nullable until performed. Actor FK type follows app_user uuid. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: tenancy_id -> tenancy.tenancy_id; performed_by -> app_user.id

## T20 condition_record - Condition Record

Purpose: append-only snapshot of an asset condition at a point in time. Move-in checklist rows create the baseline.

Granularity: one row per asset per observation.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| condition_id | bigint | NO | identity | PK | Surrogate key. |
| condition_code | text | NO | - | UNIQUE | Public label, for example COND-0001; scoped lookups resolve the internal FK. |
| asset_id | bigint | NO | - | FK -> property_asset.asset_id | Observed asset. |
| inspection_id | bigint | YES | - | FK -> inspection.inspection_id | Source inspection; NULL allowed for ad-hoc notes [INF]. |
| tenancy_id | bigint | YES | - | FK -> tenancy.tenancy_id; NOT NULL when inspection_id set; NULL allowed for vacant ad-hoc observation | Required for inspection-linked observations; optional only for ad-hoc vacant-space notes. |
| condition_state | text | NO | - | - | Condition snapshot text. Vocabulary is not frozen; values ride the inspection checklist until the freeze rules one. See lookup section. |
| notes | text | YES | - | - | Free-text notes. |
| attachment_refs | text[] | NO | '{}' | private opaque EV-UUID evidence refs; photos optional | Private opaque evidence references; photos are optional and access is scoped. |
| recorded_by | uuid | YES | - | FK -> app_user.id | Recorder. |
| recorded_at | timestamptz | NO | now() | - | Observation time. |

Relationships: asset_id -> property_asset.asset_id; inspection_id -> inspection.inspection_id; tenancy_id -> tenancy.tenancy_id; recorded_by -> app_user.id

## T21 damage_report - Damage Report

Purpose: the structured damage report and its 5-stage lifecycle. Classification is a TEXT CHECK column on this row (Damage Classification absorbed, no table).

Granularity: one row per report.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| report_id | bigint | NO | identity | PK | Surrogate key. |
| report_code | text | NO | - | UNIQUE | Human code. |
| unit_id | bigint | NO | - | FK -> rental_unit.unit_id | Report unit. |
| room_id | bigint | YES | - | FK -> room.room_id | Report room; NULL when unit-level. No bed_space_id FK ( |
| bed_space_id | bigint | YES | - | FK -> bed_space.bed_space_id | Optional bed target; ancestry is checked in the scoped transaction. |
| tenancy_id | bigint | YES | - | FK -> tenancy.tenancy_id; occupant-period attribution; optional for vacant-space report | Explicit occupant-period attribution; required before a tenant-caused charge. |
| inspection_id | bigint | YES | - | FK -> inspection.inspection_id; move-out comparison groups reports for one charge | Performed move-out comparison groups chargeable reports for the tenancy. |
| baseline_condition_id | bigint | YES | - | FK -> condition_record.condition_id; required for existing_damage; same asset/tenancy/scope | Real prior-baseline FK, required for existing_damage with matching tenancy, asset and space. |
| attachment_refs | text[] | NO | '{}' | - | Private evidence refs supplied with the report; no arbitrary URL fetching. |
| asset_id | bigint | YES | - | FK -> property_asset.asset_id | Reported asset; NULL when location-only. |
| issue_category_id | bigint | NO | - | FK -> issue_category.issue_category_id | Issue category. |
| classification | text | NO | 'undetermined' | CHECK normal_wear/existing_damage/tenant_caused/undetermined | 4-way classification (V3-16). Starts undetermined unless the reporter cites a baseline record [INF]. |
| description | text | NO | - | - | Structured description (PROP:68 fields). |
| status | text | NO | 'REPORTED' | CHECK REPORTED/VERIFIED/FOR_REPAIR/REPAIRED/CLOSED | Lifecycle stage. Canonical wording REPORTED wins per JOINT:139. |
| reported_by | uuid | YES | - | FK -> app_user.id | Reporter (tenant or landlord). Tenant self-reporting is |
| reported_at | timestamptz | NO | now() | - | Report time. |
| verified_by | uuid | YES | - | FK -> app_user.id | Verifier (landlord or authorized staff). |
| verified_at | timestamptz | YES | - | - | Verification time. |
| resolution_note | text | YES | - | - | Nonempty authorized explanation when closing without a completed repair. |
| resolved_by | uuid | YES | - | FK -> app_user.id | Authorized resolution actor; required with resolution_note and resolved_at. |
| resolved_at | timestamptz | YES | - | - | Time of authorized resolution; recorded with note and actor. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last write time. |

Relationships: unit_id -> rental_unit.unit_id; room_id -> room.room_id; bed_space_id -> bed_space.bed_space_id; tenancy_id -> tenancy.tenancy_id; inspection_id -> inspection.inspection_id; baseline_condition_id -> condition_record.condition_id; asset_id -> property_asset.asset_id; issue_category_id -> issue_category.issue_category_id; reported_by -> app_user.id; verified_by -> app_user.id; resolved_by -> app_user.id

## T22 upkeep_task - Upkeep Task

Purpose: consolidated work orders covering both routine maintenance tasks and damage repairs on physical assets and spaces. Unified under ADR0042.

Granularity: one row per upkeep task or damage repair.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| task_id | bigint | NO | identity | PK | Surrogate key. |
| task_type | text | NO | - | CHECK routine_maintenance/damage_repair | Task classification discriminator. |
| task_code | text | NO | - | UNIQUE | Public business identifier (MTASK-xxxx or REP-xxxx). |
| unit_id | bigint | NO | - | FK -> rental_unit.unit_id | Unit spatial scope. |
| room_id | bigint | YES | - | FK -> room.room_id | Optional room spatial scope. |
| bed_space_id | bigint | YES | - | FK -> bed_space.bed_space_id | Optional bed space spatial scope. |
| asset_id | bigint | YES | - | FK -> property_asset.asset_id | Linked asset; mandatory for routine maintenance, authentic for damage repairs. |
| report_id | bigint | YES | - | FK -> damage_report.report_id | Linked damage report; set for damage repairs, NULL for routine maintenance. |
| schedule_id | bigint | YES | - | FK -> maintenance_schedule.schedule_id | Originating schedule; set for scheduled routine maintenance, NULL for ad-hoc and repairs. |
| action_description | text | NO | - | CHECK nonblank | Description of maintenance or repair action taken. |
| cost | numeric(12,2) | NO | 0 | CHECK >= 0 | Repair or upkeep cost. |
| due_date | date | YES | - | - | Due date for routine maintenance; NULL for damage repairs. |
| status | text | NO | 'pending' | CHECK pending/done/cancelled | Task execution status. |
| completed_at | timestamptz | YES | - | - | Timestamp when upkeep or repair completed. |
| recorded_by | uuid | YES | - | FK -> app_user.id | Staff user who recorded the task or repair. |
| cancelled_at | timestamptz | YES | - | - | Timestamp when task was cancelled. |
| cancel_reason | text | YES | - | - | Non-blank cancellation reason. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last update timestamp. |

Relationships: unit_id -> rental_unit.unit_id; room_id -> room.room_id; bed_space_id -> bed_space.bed_space_id; asset_id -> property_asset.asset_id; report_id -> damage_report.report_id; schedule_id -> maintenance_schedule.schedule_id; recorded_by -> app_user.id

## T23 verified_charge - Verified Charge

Purpose: Authorized move-out charge with inspection/tenancy and immutable evidence provenance; one canonical bill-item FK links its posted line.

Granularity: one row per verified charge; guarded to one per (inspection, tenancy).

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| verified_charge_id | bigint | NO | identity | PK | Surrogate key. |
| inspection_id | bigint | NO | - | FK -> inspection.inspection_id | Required performed move-out inspection. No mid-tenancy financial damage posting. |
| report_id | bigint | YES | - | FK -> damage_report.report_id | Source report; NULL allowed. The first sent report when several are charged; every charged report is a verified_charge_report row (ADR0023 D1). |
| tenancy_id | bigint | NO | - | FK -> tenancy.tenancy_id | Charged tenancy. |
| amount | numeric(12,2) | NO | - | CHECK > 0 | Chargeable amount. Demo suggests 1500.00 (09:71 and 09:116 samples). |
| classification_snapshot | text | NO | - | CHECK = tenant_caused | Frozen classification at verification; only tenant-caused rows insertable and only post-verification. |
| verified_by | uuid | NO | - | FK -> app_user.id | Verifier. |
| verified_at | timestamptz | NO | - | - | Verification time. |
| state | text | NO | 'ready' | CHECK ready/billed | Posting state; minimal [INF]. |
| evidence_refs | text[] | NO | '{}' | snapshot of private evidence refs at verification | Immutable verification-time evidence snapshot; relates to scoped report/baseline evidence. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: inspection_id -> inspection.inspection_id; report_id -> damage_report.report_id; tenancy_id -> tenancy.tenancy_id; verified_by -> app_user.id

## T24 maintenance_schedule - Maintenance Schedule

Purpose: recurring schedules per asset. Generates tasks with due dates.

Granularity: one row per schedule per asset.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| schedule_id | bigint | NO | identity | PK | Surrogate key. |
| schedule_code | text | NO | - | UNIQUE | Public label, for example MSCH-0001; scoped lookups resolve the internal FK. |
| asset_id | bigint | NO | - | FK -> property_asset.asset_id | Scheduled asset. |
| interval_days | int | NO | - | CHECK > 0 | Recurrence interval in days. |
| next_due_date | date | NO | - | - | Next due date. |
| is_active | bool | NO | true | - | Active flag. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last write time. |

Relationships: asset_id -> property_asset.asset_id

## T25 credit_use - Credit Use

Purpose: consolidated credit consumption ledger tracking credit applications against later bills and credit conversions into move-out refunds. Unified under ADR0041.

Granularity: one row per credit consumption event.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| use_id | bigint | NO | identity | PK | Surrogate key. |
| payment_id | bigint | NO | - | FK -> payment.payment_id | Overpayment credit source. |
| use_kind | text | NO | - | CHECK bill_apply/refund_part | Credit usage discriminator. |
| bill_id | bigint | YES | - | FK -> bill.bill_id | Target bill for bill application (use_kind = 'bill_apply'). |
| refund_id | bigint | YES | - | FK -> credit_refund.refund_id | Target refund for refund conversion (use_kind = 'refund_part'). |
| amount | numeric(12,2) | NO | - | CHECK > 0 | Credit amount consumed. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: payment_id -> payment.payment_id; bill_id -> bill.bill_id; refund_id -> credit_refund.refund_id

## T26 credit_refund - Credit Refund

Purpose: refund payable to a tenant after tenancy closure and deposit settlement. Holds payout reference and lifecycle status directly. Consolidated under ADR0041.

Granularity: one row per refund event of a tenancy.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| refund_id | bigint | NO | identity | PK | Surrogate key. |
| refund_code | text | NO | - | UNIQUE | Public code REFUND-<tenancyCode>-<n>. |
| tenancy_id | bigint | NO | - | FK -> tenancy.tenancy_id | The ended tenancy the credit belonged to; index (tenancy_id). |
| amount | numeric(12,2) | NO | - | CHECK > 0 | Refund amount. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| status | text | NO | 'owed' | CHECK owed/paid | Refund lifecycle status. |
| transaction_reference | text | YES | - | UNIQUE | Payout transaction reference once paid. |
| paid_at | timestamptz | YES | - | - | Timestamp when payout was executed. |
| payout_recorded_by | uuid | YES | - | FK -> app_user.id | Staff user who recorded the payout. |

Relationships: tenancy_id -> tenancy.tenancy_id; payout_recorded_by -> app_user.id

## T27 verified_charge_report - Verified Charge Report

Purpose: the damage reports one verified charge charges, in the order staff sent them (ADR0023 D1). Position 1 is verified_charge.report_id, linked by the link_verified_report trigger for every new charge and backfilled by migration 017 for existing ones; every linked report must be a verified (verified_by set) tenant-caused report of the charge's inspection and tenancy (guard_verified_report). Append-only.

Granularity: one row per (verified charge, report).

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| verified_charge_id | bigint | NO | - | PK part; FK -> verified_charge.verified_charge_id; UNIQUE with position | The charge. |
| report_id | bigint | NO | - | PK part; FK -> damage_report.report_id | A charged report of the same inspection and tenancy; index (report_id). |
| position | int | NO | - | CHECK >= 1; UNIQUE with verified_charge_id | Sent order; 1 is the charge's report_id. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: verified_charge_id -> verified_charge.verified_charge_id; report_id -> damage_report.report_id

## Infra tables (excluded from the conceptual ERD)

### I01 app_user - App User

Purpose: single-app role and session identity for both modules. One row per user.

Granularity: one infrastructure record at its declared primary-key grain.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| id | uuid | NO | - | PK | Surrogate key; actor FK type for all care actor columns. |
| email | citext | NO | - | UNIQUE | Login email. |
| password_hash | text | NO | - | - | Argon2id PHC string. Parameters p=1, m=65536, t=3 (V1-FIX-4). |
| role | text | NO | - | CHECK landlord/admin/tenant | Role enum. |
| tenant_id | bigint | YES | - | FK -> tenant.tenant_id; CHECK active tenant requires tenant_id, non-tenant requires NULL (mig 029) | Self-scope for tenant-role users; nullable while disabled pending admin linking. |
| status | text | NO | 'active' | CHECK active/disabled | active or disabled; accounts are disabled rather than deleted. |
| failed_login_count | int | NO | 0 | - | Lockout counter. |
| locked_until | timestamptz | YES | - | - | Lockout expiry. |
| last_login_at | timestamptz | YES | - | - | Last login time. |
| reset_token_hash | text | YES | - | - | One-time reset token hash (15 min). |
| reset_expires_at | timestamptz | YES | - | - | Reset expiry. |
| created_at | timestamptz | NO | now() | - | Row creation time. |
| updated_at | timestamptz | NO | now() | - | Last write time. |
| full_name | text | YES | - | CHECK NULL or non-blank (mig 029) | Optional registrant display name captured during self-registration (BE-L7). |

Relationships: tenant_id -> tenant.tenant_id

### I02 user_property_access - User Property Access

Purpose: FR-008 per-property RBAC scope predicate. One row per (user, property).

Granularity: one infrastructure record at its declared primary-key grain.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| user_id | uuid | NO | - | FK -> app_user.id | Grantee. |
| property_id | bigint | NO | - | FK -> property.property_id | Scoped property. |
| granted_by | uuid | YES | - | FK -> app_user.id | Granter. |
| granted_at | timestamptz | NO | now() | - | Grant time. |

Relationships: user_id -> app_user.id; property_id -> property.property_id; granted_by -> app_user.id

### I03 sessions - Sessions

Purpose: DB session lifecycle. Table name `sessions` ruled (08 app_session stale). One row per session.

Granularity: one infrastructure record at its declared primary-key grain.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| id | uuid | NO | - | PK | Session id. |
| token_hash | bytea | NO | - | UNIQUE | SHA256 of the 256-bit token; only the hash is stored. |
| csrf_token_hash | bytea | NO | - | - | CSRF double-submit counterpart. |
| user_id | uuid | NO | - | FK -> app_user.id | Owner; cascade. Index on user_id WHERE revoked_at IS NULL. |
| role | text | NO | - | - | Role snapshot at login. |
| scope | jsonb | NO | - | - | Scope snapshot. |
| created_at | timestamptz | NO | now() | - | Creation time. |
| last_seen_at | timestamptz | YES | - | - | Last activity. |
| idle_expires_at | timestamptz | NO | - | - | Idle expiry (30m policy). Index on expires_at. |
| expires_at | timestamptz | NO | - | - | Absolute expiry (8h policy). |
| rotated_from | uuid | YES | - | - | Prior session on rotation. |
| revoked_at | timestamptz | YES | - | - | Revocation time; NULL means live. |
| revoke_reason | text | YES | - | - | Revocation reason. Stored values only; session labels are display-only. |
| user_agent | text | YES | - | - | Client agent string. |
| ip_hash | text | YES | - | - | Hashed IP. |

Relationships: user_id -> app_user.id

### I04 outbox - Outbox

Purpose: internal worker queue for reminder/notification rows only (overdue reminders, alert log). No cross-system delivery.

Granularity: one infrastructure record at its declared primary-key grain.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| outbox_id | bigint | NO | identity | PK | Surrogate key. |
| aggregate | text | NO | - | - | Aggregate name. |
| topic | text | NO | - | CHECK reminder (inspection_request deleted with wire) | Only reminder survives; inspection_request deleted with the wire. |
| event_key | text | NO | - | UNIQUE | Dedup key; worker index (status, next_attempt_at). |
| payload | jsonb | NO | - | - | Notification payload. |
| status | text | NO | 'pending' | CHECK pending/sent/failed/dead | Worker status. |
| attempts | int | NO | 0 | - | Attempt count. |
| next_attempt_at | timestamptz | NO | now() | - | Next attempt time. |
| sent_at | timestamptz | YES | - | - | Send time. |
| created_at | timestamptz | NO | now() | - | Row creation time. |

Relationships: No outbound FK; parent relationships follow the DBML.

### I05 audit_log - Audit Log

Purpose: append-only tamper-evident trail for both modules, written in the writer tx. One row per action.

Granularity: one infrastructure record at its declared primary-key grain.

| field | type | nullable | default | constraints | description |
|---|---|---|---|---|---|
| id | bigserial | NO | - | PK | Surrogate key (bigserial = nextval sequence, not an identity column); order source for RESTRICT/CLEAR pairing (Q6). |
| created_at | timestamptz | NO | now() | - | Action time. Index on created_at. |
| actor_type | text | NO | - | - | Actor type. Index on (actor_type, actor_id). |
| actor_id | text | YES | - | - | Actor id. |
| actor_role | text | YES | - | - | Actor role. |
| session_id | uuid | YES | - | - | Session id. |
| action | text | NO | - | - | Action verb (example RESTRICT, CLEAR; strings align with C03 before freezing per C02:539). |
| target_type | text | YES | - | - | Target type. Index on (target_type, target_id). |
| target_id | text | YES | - | - | Target id. |
| property_id | bigint | YES | - | FK -> property.property_id | Scoped property. Index on property_id. |
| before_row | jsonb | YES | - | redacted | Before image, redacted. |
| after_row | jsonb | YES | - | redacted | After image, redacted. |
| ip_hash | text | YES | - | - | Hashed IP. |
| meta | jsonb | NO | '{}' | redacted metadata; successful domain-key replay facts under idempotency; no passwords/tokens/PII response | Redacted metadata. Idempotency stores hashes and minimal non-PII result IDs for successful domain writes. |

Relationships: property_id -> property.property_id

## Views and money semantics

### V1 v_bill_paid - Bill paid state

Aggregate each source separately: billed = SUM(bill_item.amount), paid = SUM(payment.amount), deposit_applied = SUM(deposit_settlement.amount WHERE kind = 'deposit_apply'), credit_applied = SUM(credit_use.amount WHERE use_kind = 'bill_apply') on the consuming bill and credit_forwarded = SUM(payment.credit_forwarded_amount) of the bill's payments (migration 027, ADR0041). Balance = billed - paid + credit_forwarded - deposit_applied - credit_applied, so an overpaid bill reads 0, never negative. Do not join all detail sets before SUM. paid/partial/unpaid/overdue are derived, with no stored total or status: paid when paid - credit_forwarded + deposit_applied + credit_applied reaches billed, partial when it is above zero, otherwise overdue when the Asia/Manila calendar date of the read, (now() AT TIME ZONE 'Asia/Manila')::date, is after due_date, else unpaid (migration 022, ADR0035). A deposit application is not a second payment row.

### V2 v_tenant_balance - Tenant balance

Aggregate v_bill_paid by tenancy. The regular and final bill have different kind values; the final bill does not copy earlier posted rent/utilities. Previous balance is a display aggregate over other outstanding bills and is never a second debt row.

### V3 v_repair_history - Repair history

Project upkeep_task WHERE task_type = 'damage_repair' joined to damage_report and left-joined to property_asset (migration 028, ADR0042), exposing task_id AS repair_id, action_description AS action, cost, completed_at AS repaired_at, recorded_by and created_at. History is preserved by RESTRICT and no hard-delete route. Recurring detection remains a query over asset/category/reported_at, fixed at 3 reports in 6 months.

### V4 v_credit_refund - Credit refund state

One row per credit_refund exposing payout_recorded_by AS recorded_by (migration 027, ADR0041): status is 'paid' once payout fields are recorded, otherwise 'owed'. transaction_reference, paid_at and payout_recorded_by are NULL while status = 'owed' and all non-NULL when status = 'paid'.

## Reproducibility and lineage

For each table, primary/unique/composite keys, CHECKs, FK actions and indexes are named in constraints-index.md. The seed catalog fixes the golden data without claiming it has run. schema-rulings.md maps every current choice to its prior issue and requirement. normalization.md explains the deliberate snapshots and redundant scope legs.

## Applied foundation notes

Migrations 001-026 evolved the schema to 37 tables; migration 027 (ADR0041)
consolidates the financial core into `payment` (with `credit_forwarded_amount`),
`credit_use`, `credit_refund`, and `billing_cycle` (-4 tables), and migration 028
(ADR0042) consolidates corrective repairs and routine maintenance into `upkeep_task`
(-1 table), yielding the approved 32-table (27 domain + 5 infra), 323-column,
79-FK, 4-view baseline. There is no separate migration-ledger table. Money checks
retain their named inequalities and also reject PostgreSQL NaN in 011.
Migrations 012/013 serialize bill-line creation with posting and preserve a
charge's posted source cycle. Current capacity can shrink after occupants leave.
All keys and FDs remain unchanged; see ADR0019 and the constraint catalog.

The app role is NOLOGIN trusted server infrastructure. Scope helpers inspect
current staff grants for inspection/verification/restriction operations; they
are not authenticated HTTP middleware or general row-level security. Services
must bind the current actor and scoped SQL. Audit payload redaction, billing
methods/remainders, worker execution and complete HTTP idempotency remain G3
work. Automatic assignment/close/care effects and their atomic fixture paths
have native test evidence. No deployed application or graded database is claimed.

Migration 014 grants UPDATE(bill_id) only to enable PostgreSQL bill row locking.
The append-only statement trigger still rejects every bill update, including a
no-op key update; other bill columns remain permission-denied. The positive
app-role payment and both mutation-denial paths have native regression evidence.
This avoids privileged definer functions and lets future services prelock the
bill in SR-10 order while preserving the immutable ledger behavior.
