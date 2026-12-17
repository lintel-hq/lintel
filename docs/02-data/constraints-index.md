# Lintel Constraint and Index Catalog

Version: 0.2. Date: 2026-10-13. Owner: Carl. Status: reviewed model applied on isolated PG16; proposed foundation review and formal G1/G2 sign-off pending.

Sources: [rulings](schema-rulings.md), [PRD](../01-requirements/prd.md), [DBML](erd.dbml), and frozen C01/C02/C08 and the historical 08/09 data documents. Counts are produced by scripts/check_baseline.py. Rows retain the original creation placement in 001-010; corrective migrations 011-013 are recorded below.

## 1. Policy and placement

D = ON DELETE RESTRICT, ON UPDATE CASCADE. Grants use D; the sourced session-to-user CASCADE is the sole parent-delete exception. Soft asset retirement and account disable preserve history. Cross-row capacity, ancestry, authorization and verification predicates run inside scoped transactions, not a fake aggregate CHECK.

001 installs btree_gist only. 004 creates all billing tables before adding the allocation FK and creates views last. 005 installs citext before app_user and adds fk_utility_charge_created_by after its UUID target exists. 009 adds the verified-charge link on bill_item. Down drops late FKs before their target tables. No applied migration is edited; the isolated build follows this live catalog rather than the frozen snapshot.

## ADR0039 integrity and configuration protocol

Migration 023 (updated by migration 027 / ADR0041) removes app INSERT/UPDATE/DELETE on `credit_use` and retains `lintel_ledger_writer` ownership of the fixed-search-path credit-entry triggers and apply/refund/settle mutators. The internal entry trigger functions reject noncanonical tables and cannot be attached by PUBLIC or `lintel_app`. Existing bill/credit/deposit locks and append-only protections remain. Deferred constraint trigger `check_cycle_reversal_offsets` on `billing_cycle` validates every nonzero run bill's canonical negating line at commit. This is a SQL-owned constraint trigger, not a row CHECK.

Migration 024 adds guard_stable_ancestry on rental_unit, room, bed_space, property_asset and billing_cycle and guard_bill_property on bill. Identity parent legs are immutable, and bill cycle/tenancy properties must agree. No FK actions or column shapes change.

Migration 025 adds a_lock_allocation_configuration BEFORE allocation_rule DML and lintel_lock_allocation_configuration(property_id,write). Shared billing and exclusive configuration transaction advisory locks serialize the whole matching set by property, before caller rule row locks. Multiple-property locks use ascending IDs. Existing guard_rule still refuses posted-version changes after waiting. These are normal triggers/functions; they add no dictionary column or row constraint.

Migration 026 / ADR0040 removes table-wide UPDATE, DELETE and TRUNCATE on allocation_rule from PUBLIC/lintel_app and grants lintel_app UPDATE only on rule_name, method, params, is_active and updated_at. DELETE and identity/scope changes fail with 42501 before acquiring a tuple lock. This closes the DELETE/key-UPDATE versus billing/FK deadlock that a row BEFORE trigger cannot prevent. SELECT/INSERT and posted-version immutability remain. Explicit FOR UPDATE callers still acquire the configuration lock first; migration owners follow that protocol too. These are privileges, not added row constraints.

## 2. Named catalog

| Name | Type | Table | Mig | Columns | Ref target | ON DELETE / UPDATE | Inv / BR ref | Description |
|---|---|---|---|---|---|---|---|---|
| pk_property | PK | property | 002 | property_id | - | - | - | bigint identity key (C01 T01). |
| uq_property_code | UNIQUE | property | 002 | property_code | - | - | - | Display code, one frozen format `PROP-001` (C01 FLAG-16). |
| pk_rental_unit | PK | rental_unit | 002 | unit_id | - | - | - | bigint identity key (C01 T02). |
| uq_rental_unit_code | UNIQUE | rental_unit | 002 | unit_code | - | - | - | Display code `U-1205`; codes are labels, never auth inputs (C08 BR-STMT-05). |
| fk_rental_unit_property | FK | rental_unit | 002 | property_id | property.property_id | D | - | Child total participation (C01 6.1 rel 1). |
| pk_room | PK | room | 002 | room_id | - | - | - | bigint identity key (C01 T03). |
| uq_room_code | UNIQUE | room | 002 | room_code | - | - | - | Display code `U-1205-BR1`. |
| fk_room_unit | FK | room | 002 | unit_id | rental_unit.unit_id | D | - | Child total participation (C01 6.1 rel 2). |
| uq_room_unit_label | UNIQUE | room | 002 | unit_id, room_label | - | - | - | Natural key inside the unit (C01 DBML indexes). |
| ck_room_kind | CHECK | room | 002 | room_kind | - | - | - | IN (studio, bedroom); `common` value dropped (C01 FLAG-15). |
| ck_room_capacity | CHECK | room | 002 | capacity | - | - | INV-OCC-001 | capacity >= 1, smallint form (09:39, C02 D-06). Capacity COUNT is not a DB check, see section 4. |
| ck_room_restriction_state | CHECK | room | 002 | restriction_state | - | - | INV-OCC-003 | IN (clear, restricted), default clear (C01 FLAG-01). |
| pk_bed_space | PK | bed_space | 002 | bed_space_id | - | - | - | bigint identity key (C01 T04). |
| uq_bed_space_code | UNIQUE | bed_space | 002 | space_code | - | - | - | Display code `U-1205-BR1-B1`. |
| fk_bed_space_room | FK | bed_space | 002 | room_id | room.room_id | D | - | Child total participation (C01 6.1 rel 3). |
| uq_bed_space_room_label | UNIQUE | bed_space | 002 | room_id, space_label | - | - | - | Natural key inside the room (C01 DBML indexes). |
| ck_bed_space_restriction_state | CHECK | bed_space | 002 | restriction_state | - | - | INV-OCC-003 | IN (clear, restricted), default clear (C01 FLAG-01). |
| pk_tenant | PK | tenant | 003 | tenant_id | - | - | - | bigint identity key (C01 T05). |
| uq_tenant_code | UNIQUE | tenant | 003 | tenant_code | - | - | - | Format `T-0001` zero-padded 4-digit (C01 FLAG-16). |
| uq_tenant_email | UNIQUE INDEX (partial) | tenant | 003 | contact_email | - | - | [CANDIDATE] | Partial unique WHERE contact_email IS NOT NULL (09:49; OD-12 open). Postgres cannot put a predicate on a table UNIQUE, so this ships as `CREATE UNIQUE INDEX uq_tenant_email ON tenant (contact_email) WHERE contact_email IS NOT NULL`, not an auto-created constraint. |
| pk_rental_rate | PK | rental_rate | 003 | rate_id | - | - | - | bigint identity key (C01 T06). |
| fk_rental_rate_property | FK | rental_rate | 003 | property_id | property.property_id | D | - | Rate scope anchor (C01 T06, 09:57). |
| fk_rental_rate_unit | FK | rental_rate | 003 | unit_id | rental_unit.unit_id | D | - | Nullable scope level. |
| fk_rental_rate_room | FK | rental_rate | 003 | room_id | room.room_id | D | - | Nullable scope level. |
| fk_rental_rate_bed_space | FK | rental_rate | 003 | bed_space_id | bed_space.bed_space_id | D | - | Nullable scope level. |
| ck_rental_rate_amount | CHECK | rental_rate | 003 | monthly_rent | - | - | INV-MONEY-001 | monthly_rent >= 0, NUMERIC(12,2). Finite money: NaN rejected by 011; same name/columns. |
| pk_tenancy | PK | tenancy | 003 | tenancy_id | - | - | - | bigint identity key, the merge hub (C01 T07). |
| uq_tenancy_code | UNIQUE | tenancy | 003 | tenancy_code | - | - | - | Display code `TEN-1205-01`. |
| fk_tenancy_tenant | FK | tenancy | 003 | tenant_id | tenant.tenant_id | D | - | Child total participation (C01 6.1 rel 4). |
| fk_tenancy_rate | FK | tenancy | 003 | rate_id | rental_rate.rate_id | D | - | Rate pinned at creation, never swapped (09:17; C01 FLAG-03). |
| fk_tenancy_unit | FK | tenancy | 003 | unit_id | rental_unit.unit_id | D | - | One of three space legs, nullable (C01 T07). |
| fk_tenancy_room | FK | tenancy | 003 | room_id | room.room_id | D | - | One of three space legs, nullable. |
| fk_tenancy_bed_space | FK | tenancy | 003 | bed_space_id | bed_space.bed_space_id | D | - | One of three space legs, nullable. |
| ck_tenancy_one_level | CHECK | tenancy | 003 | unit_id, room_id, bed_space_id | - | - | INV-TEN-001 (BR-OCC-01, BR-TEN-01) | CHECK (num_nonnulls(unit_id, room_id, bed_space_id) = 1), 08:90 and 11:15; ships in 003. |
| ck_tenancy_stay_bounds | CHECK | tenancy | 003 | stay | - | - | A4 | CHECK (lower(stay) IS NOT NULL AND NOT isempty(stay)), 08:43; `'[)'` convention (09:21). |
| ck_tenancy_status | CHECK | tenancy | 003 | status | - | - | - | IN (active, ended, cancelled); `reserved` dropped (09:53, C02 D-09). |
| ck_tenancy_deposit | CHECK | tenancy | 003 | deposit_amount | - | - | INV-MONEY-001 | deposit_amount >= 0, NUMERIC(12,2). Finite money: NaN rejected by 011; same name/columns. |
| ex_no_overlap_bed | EXCLUDE | tenancy | 003 | bed_space_id, stay | - | - | INV-OCC-002 (BR-OCC-04/05/12) | EXCLUDE USING gist (bed_space_id WITH =, stay WITH &&) WHERE (bed_space_id IS NOT NULL); text at 08:91; ships in 003 after btree_gist (C02 V1-FIX-1). |
| ex_no_overlap_room | EXCLUDE | tenancy | 003 | room_id, stay | - | - | INV-OCC-002 | Room-path partial equivalent required by 08:43 and 11:15; text authored at scaffold, default name [INF] (C02:207). |
| ex_no_overlap_unit | EXCLUDE | tenancy | 003 | unit_id, stay | - | - | INV-OCC-002 | Unit-path partial equivalent, same requirement; default name [INF] (C02:207). |
| pk_billing_cycle | PK | billing_cycle | 004 | cycle_id | - | - | - | bigint identity key (C01 T08). |
| uq_billing_cycle_code | UNIQUE | billing_cycle | 004 | cycle_code | - | - | - | Display code `CYC-2026-09`. |
| uq_billing_cycle_property_period | UNIQUE | billing_cycle | 004 | property_id, period_start | - | - | INV-IDEM-001 | One cycle per property per period; the `unitCode + yearMonth` form is wrong (C02 V1-FIX-2). |
| uq_billing_cycle_run_key | UNIQUE | billing_cycle | 004 | run_idempotency_key | - | - | INV-IDEM-001 | Run idempotency key, set at post time (C01 FLAG-05). |
| fk_billing_cycle_property | FK | billing_cycle | 004 | property_id | property.property_id | D | - | Child total participation (C01 6.1 rel 8). |
| ck_billing_cycle_period | CHECK | billing_cycle | 004 | period_start, period_end | - | - | A3 | CHECK (period_start < period_end); end exclusive, the 08 `<=` form is loosened [INF] (C02 D-25, freeze cites C01 FLAG-05). |
| ck_billing_cycle_due | CHECK | billing_cycle | 004 | due_date, billing_date | - | - | - | CHECK (due_date >= billing_date), 09:63. |
| ck_billing_cycle_status | CHECK | billing_cycle | 004 | status | - | - | - | IN (open, posted); lock is FOR UPDATE, not a stored status (SR-03). |
| pk_bill | PK | bill | 004 | bill_id | - | - | - | bigint identity key (C01 T09). |
| uq_bill_number | UNIQUE | bill | 004 | bill_number | - | - | - | Display number (09:67). |
| uq_bill_cycle_tenancy_kind | UNIQUE | bill | 004 | cycle_id, tenancy_id, kind | - | - | INV-IDEM-001 (A3) | One regular and one final bill per cycle/tenancy; required by UC-04; reruns remain unique (SR-17). |
| fk_bill_cycle | FK | bill | 004 | cycle_id | billing_cycle.cycle_id | D | - | Child total participation (C01 6.1 rel 10). |
| fk_bill_tenancy | FK | bill | 004 | tenancy_id | tenancy.tenancy_id | D | - | Child total participation (C01 6.1 rel 11). |
| ck_bill_kind | CHECK | bill | 004 | kind | - | - | A5 | IN (regular, final); the verified charge lands on a `final` bill (09:114). |
| pk_bill_item | PK | bill_item | 004 | item_id | - | - | - | bigint identity key (C01 T10). |
| uq_bill_item_key | UNIQUE | bill_item | 004 | bill_id, item_key | - | - | INV-IDEM-001 (A3) | One line per key on a bill; 09 form ruled over the 08 cycle form, plus restored prev-balance per C01 FLAG-06. |
| fk_bill_item_bill | FK | bill_item | 004 | bill_id | bill.bill_id | D | - | Child total participation (C01 6.1 rel 12). |
| fk_bill_item_allocation | FK | bill_item | 004 | allocation_id | utility_allocation.allocation_id | D | INV-ALLOC-002 | Nullable link to the share the line explains (09:71). Intra-file 004 rule: create bill_item and utility_allocation tables first, then ALTER TABLE bill_item ADD CONSTRAINT (C02:215 creates the referencing table before the referenced one). |
| uq_bill_item_verified_charge | UNIQUE | bill_item | 009 | verified_charge_id | - | - | INV-DMG-002 | Exactly one damage line per verified charge (C01 V3-19). |
| fk_bill_item_verified_charge | FK | bill_item | 009 | verified_charge_id | verified_charge.verified_charge_id | D | INV-DMG-002 | Added by migration 009 (ALTER TABLE), the FK target does not exist in 004 (C02:271). |
| ck_bill_item_kind | CHECK | bill_item | 004 | kind | - | - | - | IN (rent, utility, damage, adjustment), 09:71. |
| ck_bill_item_amount | CHECK | bill_item | 004 | amount, kind | - | - | INV-MONEY-001 | CHECK (amount <> 0 AND (kind = 'adjustment' OR amount > 0)); adjustment may be negative (C01 FLAG-09). Finite money: NaN rejected by 011; same name/columns. |
| ck_bill_item_allocation_kind | CHECK | bill_item | 004 | allocation_id, kind | - | - | INV-ALLOC-002 | CHECK ((allocation_id IS NOT NULL) = (kind = 'utility')), 09:71. |
| pk_utility_charge | PK | utility_charge | 004 | charge_id | - | - | - | bigint identity key (C01 T11). |
| uq_utility_charge_code | UNIQUE | utility_charge | 004 | charge_code | - | - | - | Display code `CHG-EL-COMMON`. |
| fk_utility_charge_cycle | FK | utility_charge | 004 | cycle_id | billing_cycle.cycle_id | D | - | Child total participation (C01 6.1 rel 14). |
| fk_utility_charge_unit | FK | utility_charge | 004 | unit_id | rental_unit.unit_id | D | INV-ALLOC-003 | Every charge is unit-targeted (09:75). |
| fk_utility_charge_room | FK | utility_charge | 004 | room_id | room.room_id | D | INV-ALLOC-003 | Set only when scope is room (08:51). |
| fk_utility_charge_created_by | FK | utility_charge | 005 | created_by | app_user.id | D | - | Nullable actor, uuid per C01 CV1-02. Ships as a 005 ALTER TABLE ADD CONSTRAINT, not inline in 004 (C02:159-170 runs 004 before the 005 app_user table). |
| ck_utility_charge_scope | CHECK | utility_charge | 004 | scope | - | - | INV-ALLOC-003 | IN (unit, room, individual), 08:51. |
| ck_utility_charge_room_iff | CHECK | utility_charge | 004 | scope, room_id | - | - | INV-ALLOC-003 (BR-UTIL-02/03) | CHECK ((room_id IS NOT NULL) = (scope = 'room')), agreed on both sides (C02:220). |
| ck_utility_charge_type | CHECK | utility_charge | 004 | utility_type | - | - | - | IN (electricity, water, internet, aircon, other), 09:75. |
| ck_utility_charge_amount | CHECK | utility_charge | 004 | amount | - | - | INV-MONEY-001, A6 | amount > 0; the stored amount is the zero-variance anchor (C01 2.5). Finite money: NaN rejected by 011; same name/columns. |
| pk_allocation_rule | PK | allocation_rule | 004 | rule_id | - | - | - | bigint identity key (C01 T12). |
| fk_allocation_rule_property | FK | allocation_rule | 004 | property_id | property.property_id | D | - | Rule scope anchor (09:79). |
| fk_allocation_rule_unit | FK | allocation_rule | 004 | unit_id | rental_unit.unit_id | D | - | Nullable; NULL means the property default rule (09:79). |
| ck_allocation_rule_method | CHECK | allocation_rule | 004 | method | - | - | INV-ALLOC-003 | IN (included, equal, room_based, occupancy_day, fixed); underscores locked (C02 D-28). |
| ck_allocation_rule_room_based | CHECK | allocation_rule | 004 | method, scope | - | - | INV-ALLOC-003 | CHECK (method <> 'room_based' OR scope = 'room'), 09:79. |
| pk_utility_allocation | PK | utility_allocation | 004 | allocation_id | - | - | - | bigint identity key (C01 T13). |
| uq_utility_allocation_charge_tenancy | UNIQUE | utility_allocation | 004 | charge_id, tenancy_id | - | - | INV-IDEM-001 (A3) | One share per charge per tenancy, 08:95. |
| fk_utility_allocation_charge | FK | utility_allocation | 004 | charge_id | utility_charge.charge_id | D | - | Child total participation (C01 6.1 rel 16). |
| fk_utility_allocation_tenancy | FK | utility_allocation | 004 | tenancy_id | tenancy.tenancy_id | D | - | Child total participation (C01 6.1 rel 17). |
| fk_utility_allocation_rule | FK | utility_allocation | 004 | allocation_rule_id | allocation_rule.rule_id | D | INV-ALLOC-002 | NOT NULL rule reference, the stored provenance of the split (V2-09:146-151). |
| ck_utility_allocation_amount | CHECK | utility_allocation | 004 | amount | - | - | INV-MONEY-001 | amount >= 0, NUMERIC(12,2). Finite money: NaN rejected by 011; same name/columns. |
| ck_utility_allocation_occupants | CHECK | utility_allocation | 004 | occupant_count | - | - | INV-ALLOC-002 | occupant_count IS NULL OR occupant_count > 0 (C01 DBML note). |
| ck_utility_allocation_fixed_pct | CHECK | utility_allocation | 004 | fixed_pct | - | - | INV-ALLOC-002 | fixed_pct IS NULL OR fixed_pct BETWEEN 0 AND 100 (C01 DBML note). |
| pk_payment | PK | payment | 004 | payment_id | - | - | - | bigint identity key (C01 T14). |
| uq_payment_transaction_reference | UNIQUE | payment | 004 | transaction_reference | - | - | INV-IDEM-001 (A3) | Replay of a reference writes zero new rows, 08:96 and 09:87-100. |
| fk_payment_bill | FK | payment | 004 | bill_id | bill.bill_id | D | - | Child total participation; multiple payments per bill allowed (08:57). |
| ck_payment_amount | CHECK | payment | 004 | amount | - | - | INV-MONEY-001 | amount > 0, NUMERIC(12,2). Finite money: NaN rejected by 011; same name/columns. |
| ck_payment_official_receipt_number | CHECK | payment | 019 | official_receipt_number | - | - | FR-003 | NULL or ^[0-9A-Z][0-9A-Z-]{0,19}$ (ADR0029 D4). Per-property uniqueness is the guard_payment_receipt trigger (section 4). |
| ck_payment_method | CHECK | payment | 019 | payment_method | - | - | FR-003 | NULL or IN (cash, gcash, maya, bank_transfer, check, other) (ADR0029 D7); NULL only for rows recorded before 019 or inserted by fixture seeds. |
| pk_deposit_settlement | PK | deposit_settlement | 004 | settlement_id | - | - | - | bigint identity key (C01 T15). |
| fk_deposit_settlement_tenancy | FK | deposit_settlement | 004 | tenancy_id | tenancy.tenancy_id | D | - | Child total participation (C01 6.1 rel 20). |
| fk_deposit_settlement_bill | FK | deposit_settlement | 004 | bill_id | bill.bill_id | D | - | Nullable link to the bill the settlement applies to (09:102-116). |
| ck_deposit_settlement_kind | CHECK | deposit_settlement | 004 | kind | - | - | - | IN (deposit_hold, deposit_apply, settlement, refund), 09:104-114. |
| ck_deposit_settlement_status | CHECK | deposit_settlement | 004 | status | - | - | INV-DEP-001 [CANDIDATE] | IN (open, settled), 09:102-116; INV-DEP-001 is a C08 Table B candidate. |
| ck_deposit_settlement_amount | CHECK | deposit_settlement | 004 | amount | - | - | INV-DEP-001 [CANDIDATE] (BR-TEN-05) | amount >= 0; kind encodes direction; settlement = 0, other money kinds > 0; no duplicate payment for deposit_apply (SR-08). Finite money: NaN rejected by 011; same name/columns. |
| pk_occupancy_history | PK | occupancy_history | 004 | history_id | - | - | - | bigint identity key (C01 T16). |
| fk_occupancy_history_tenancy | FK | occupancy_history | 004 | tenancy_id | tenancy.tenancy_id | D | INV-HIST-002 | Nullable under ruling CV1-01 (C01 T16). |
| ck_occupancy_history_event | CHECK | occupancy_history | 004 | event | - | - | INV-HIST-002 (BR-OCC-11) | IN (assign, transfer_out, transfer_in, move_out, restrict, clear), 08:61 and 09:118-130. |
| ck_occupancy_history_tenancy_scope | CHECK | occupancy_history | 004 | event, tenancy_id | - | - | INV-HIST-002 | CHECK (event IN ('restrict','clear') OR tenancy_id IS NOT NULL); restrict or clear on vacant space uses NULL tenancy plus space_snapshot (C01 CV1-01). |
| pk_property_asset | PK | property_asset | 007 | asset_id | - | - | - | bigint identity key (C01 T17). |
| uq_property_asset_code | UNIQUE | property_asset | 007 | asset_code | - | - | - | Display code for a registered asset. |
| fk_property_asset_unit | FK | property_asset | 007 | unit_id | rental_unit.unit_id | D | - | Child total participation; a real FK replaces the old scalar ref (C01 V3-15). |
| fk_property_asset_room | FK | property_asset | 007 | room_id | room.room_id | D | INV-HIST-003 | Nullable; NULL means a unit-level or common-area asset (C01 V3-15, FLAG-15). |
| ck_property_asset_type | CHECK | property_asset | 007 | asset_type | - | - | FR-009 | IN (bed, cabinet, door, window, aircon, light, outlet, refrigerator, table, sink, other), closed source-derived prototype list (SR-15). |
| pk_issue_category | PK | issue_category | 007 | issue_category_id | - | - | - | bigint identity key, lookup table (C01 T18). |
| uq_issue_category_code | UNIQUE | issue_category | 007 | category_code | - | - | INV-MNT-001 | Keeps the recurring rule keyed on a stable category, not free text (C01 OD-4). |
| pk_inspection | PK | inspection | 008 | inspection_id | - | - | - | bigint identity key (C01 T19). |
| uq_inspection_code | UNIQUE | inspection | 008 | inspection_code | - | - | - | Human code `INSP-*`; the damage item key embeds it (08:49). |
| fk_inspection_tenancy | FK | inspection | 008 | tenancy_id | tenancy.tenancy_id | D | INV-DMG-001 | Real FK under fusion, not a scalar payload (C08 1.3). |
| fk_inspection_performed_by | FK | inspection | 008 | performed_by | app_user.id | D | INV-DMG-002 | Nullable actor, uuid per C01 CV1-02. |
| ck_inspection_kind | CHECK | inspection | 008 | kind | - | - | - | IN (move_in, move_out), PROP:161 and JOINT:156-164. |
| ck_inspection_status | CHECK | inspection | 008 | status | - | - | - | IN (pending, performed); extended workflow states are not adopted (SR-28). |
| pk_condition_record | PK | condition_record | 008 | condition_id | - | - | - | bigint identity key (C01 T20). |
| fk_condition_record_asset | FK | condition_record | 008 | asset_id | property_asset.asset_id | D | INV-HIST-003 | Child total participation (C01 6.1 rel 25). |
| fk_condition_record_inspection | FK | condition_record | 008 | inspection_id | inspection.inspection_id | D | INV-DMG-001 | Nullable; the move-in inspection for the tenancy IS the baseline pointer (C01 3.2). |
| fk_condition_record_tenancy | FK | condition_record | 008 | tenancy_id | tenancy.tenancy_id | D | INV-DMG-001 | Optional only for ad-hoc vacant observations; inspection-linked rows require matching tenancy (SR-14). |
| fk_condition_record_recorded_by | FK | condition_record | 008 | recorded_by | app_user.id | D | - | Nullable actor. |
| pk_damage_report | PK | damage_report | 009 | report_id | - | - | - | bigint identity key (C01 T21). |
| uq_damage_report_code | UNIQUE | damage_report | 009 | report_code | - | - | - | Display code for the report. |
| fk_damage_report_unit | FK | damage_report | 009 | unit_id | rental_unit.unit_id | D | - | Child total participation (C01 6.1 rel 26). |
| fk_damage_report_room | FK | damage_report | 009 | room_id | room.room_id | D | - | Nullable target of the report. |
| fk_damage_report_asset | FK | damage_report | 009 | asset_id | property_asset.asset_id | D | INV-DMG-001 | Nullable; recurring detection keys on it (C01 3.3). |
| fk_damage_report_category | FK | damage_report | 009 | issue_category_id | issue_category.issue_category_id | D | INV-MNT-001 | Child total participation (C01 6.1 rel 23). |
| fk_damage_report_reported_by | FK | damage_report | 009 | reported_by | app_user.id | D | - | Nullable actor (tenant or landlord submits, PROP:67). |
| fk_damage_report_verified_by | FK | damage_report | 009 | verified_by | app_user.id | D | INV-DMG-002 | Nullable until the verification step records it (V2-09:243). |
| ck_damage_report_classification | CHECK | damage_report | 009 | classification | - | - | INV-DMG-001, INV-DMG-002 | IN (normal_wear, existing_damage, tenant_caused, undetermined); the 4-value set is a CHECK, not a lookup (C01 V3-16, FLAG-14). |
| ck_damage_report_status | CHECK | damage_report | 009 | status | - | - | INV-DMG-002 | IN (REPORTED, VERIFIED, FOR_REPAIR, REPAIRED, CLOSED); REPORTED wording wins (JOINT:139). |
| ck_payment_credit_forwarded | CHECK | payment | 027 | credit_forwarded_amount | - | - | INV-MONEY-001 | credit_forwarded_amount >= 0, finite NUMERIC(12,2). |
| fk_billing_cycle_reversed_by | FK | billing_cycle | 027 | reversed_by | app_user.id | D | FR-006 | Staff who reversed the billing run. |
| ck_billing_cycle_reversal_state | CHECK | billing_cycle | 027 | status, reversal_reason, reversed_by, reversed_at | - | - | FR-006 | Reversed cycle requires non-blank reason, staff actor, and timestamp; open/posted cycle must have all three NULL. |
| pk_credit_use | PK | credit_use | 027 | use_id | - | - | - | bigint identity key (ADR0041). |
| fk_credit_use_payment | FK | credit_use | 027 | payment_id | payment.payment_id | D | INV-DERIV-001 | Consuming payment credit source. |
| fk_credit_use_bill | FK | credit_use | 027 | bill_id | bill.bill_id | D | INV-DERIV-001 | Target bill for bill application (use_kind = 'bill_apply'). |
| fk_credit_use_refund | FK | credit_use | 027 | refund_id | credit_refund.refund_id | D | INV-DERIV-001 | Target refund for refund conversion (use_kind = 'refund_part'). |
| ck_credit_use_amount | CHECK | credit_use | 027 | amount | - | - | INV-MONEY-001 | amount > 0, finite NUMERIC(12,2). |
| ck_credit_use_kind | CHECK | credit_use | 027 | use_kind | - | - | - | use_kind IN ('bill_apply', 'refund_part'). |
| ck_credit_use_polymorphic | CHECK | credit_use | 027 | use_kind, bill_id, refund_id | - | - | - | Polymorphic target check: bill_apply requires bill_id; refund_part requires refund_id. |
| uq_credit_use_refund_payment | UNIQUE | credit_use | 027 | refund_id, payment_id | - | - | - | One refund part per credit per refund. |
| ck_credit_refund_status | CHECK | credit_refund | 027 | status | - | - | - | status IN ('owed', 'paid'). |
| uq_credit_refund_tx_ref | UNIQUE INDEX (partial) | credit_refund | 027 | transaction_reference | - | - | - | Payout transaction reference is unique across paid refunds. |
| fk_credit_refund_payout_recorded_by | FK | credit_refund | 027 | payout_recorded_by | app_user.id | D | - | Staff user who recorded the payout. |
| ck_credit_refund_payout_state | CHECK | credit_refund | 027 | status, transaction_reference, paid_at, payout_recorded_by | - | - | FR-007 | Owed refund has payout fields NULL; paid refund has all payout fields non-NULL. |
| pk_upkeep_task | PK | upkeep_task | 028 | task_id | - | - | - | bigint identity key (ADR0042). |
| uq_upkeep_task_code | UNIQUE | upkeep_task | 028 | task_code | - | - | FR-014, FR-008 | Public task identifier. |
| fk_upkeep_task_unit | FK | upkeep_task | 028 | unit_id | rental_unit.unit_id | D | - | Unit spatial scope. |
| fk_upkeep_task_room | FK | upkeep_task | 028 | room_id | room.room_id | D | - | Room spatial scope. |
| fk_upkeep_task_bed_space | FK | upkeep_task | 028 | bed_space_id | bed_space.bed_space_id | D | - | Bed space spatial scope. |
| fk_upkeep_task_asset | FK | upkeep_task | 028 | asset_id | property_asset.asset_id | D | INV-HIST-003 | Linked asset; mandatory for routine maintenance. |
| fk_upkeep_task_report | FK | upkeep_task | 028 | report_id | damage_report.report_id | D | INV-HIST-003 | Linked damage report for repairs. |
| fk_upkeep_task_schedule | FK | upkeep_task | 028 | schedule_id | maintenance_schedule.schedule_id | D | - | Source schedule for routine maintenance. |
| fk_upkeep_task_recorded_by | FK | upkeep_task | 028 | recorded_by | app_user.id | D | - | Staff actor who recorded the repair or task. |
| uq_upkeep_task_schedule_due | UNIQUE | upkeep_task | 028 | schedule_id, due_date | - | - | FR-014 | One generated task per schedule due date. |
| ck_upkeep_task_type | CHECK | upkeep_task | 028 | task_type | - | - | - | task_type IN ('routine_maintenance', 'damage_repair'). |
| ck_upkeep_task_status | CHECK | upkeep_task | 028 | status | - | - | - | status IN ('pending', 'done', 'cancelled'). |
| ck_upkeep_task_cost | CHECK | upkeep_task | 028 | cost | - | - | INV-MONEY-001 | cost >= 0, finite NUMERIC(12,2). |
| ck_upkeep_task_action_description | CHECK | upkeep_task | 028 | action_description | - | - | - | length(btrim(action_description)) > 0. |
| ck_upkeep_task_type_invariants | CHECK | upkeep_task | 028 | task_type, asset_id, due_date, report_id, schedule_id | - | - | - | Routine maintenance requires asset and due date; damage repair requires report. |
| ck_upkeep_task_cancel | CHECK | upkeep_task | 028 | status, cancelled_at, cancel_reason | - | - | FR-014 | Cancelled task requires reason and timestamp; other statuses have them NULL. |
| ck_upkeep_task_completion | CHECK | upkeep_task | 028 | status, completed_at | - | - | - | Done task requires completed_at; other statuses have completed_at NULL. |
| pk_verified_charge | PK | verified_charge | 009 | verified_charge_id | - | - | - | bigint identity key (C01 T23). |
| uq_verified_charge_inspection_tenancy | UNIQUE | verified_charge | 009 | inspection_id, tenancy_id | - | - | INV-DMG-002 | One charge per inspection per tenancy [INF] (C02:270); replaces the deleted inbox dedup. |
| fk_verified_charge_inspection | FK | verified_charge | 009 | inspection_id | inspection.inspection_id | D | INV-DMG-002 | Child total participation; provenance is a real FK (C08 1.3). |
| fk_verified_charge_report | FK | verified_charge | 009 | report_id | damage_report.report_id | D | INV-DMG-002 | Nullable link to the report that was verified. |
| fk_verified_charge_tenancy | FK | verified_charge | 009 | tenancy_id | tenancy.tenancy_id | D | INV-DMG-002 | Child total participation (C01 6.1 rel 27). |
| fk_verified_charge_verified_by | FK | verified_charge | 009 | verified_by | app_user.id | D | INV-DMG-002 | NOT NULL; the DB half of the authorized-verification gate (V2-09:243). |
| ck_verified_charge_amount | CHECK | verified_charge | 009 | amount | - | - | INV-MONEY-001 | amount > 0, NUMERIC(12,2). Finite money: NaN rejected by 011; same name/columns. |
| ck_verified_charge_classification | CHECK | verified_charge | 009 | classification_snapshot | - | - | INV-DMG-002 (fused INV-INT-003) | CHECK (= 'tenant_caused'); only tenant-caused charges are insertable (V2-09:235, PROP:83). |
| ck_verified_charge_state | CHECK | verified_charge | 009 | state | - | - | INV-DMG-002 | IN (ready, billed), minimal set [INF] (C02:270). |
| pk_maintenance_schedule | PK | maintenance_schedule | 010 | schedule_id | - | - | - | bigint identity key (C01 T24). |
| fk_maintenance_schedule_asset | FK | maintenance_schedule | 010 | asset_id | property_asset.asset_id | D | INV-HIST-003 | Child total participation (C01 6.1 rel 29). |
| ck_maintenance_schedule_interval | CHECK | maintenance_schedule | 010 | interval_days | - | - | - | interval_days > 0 (C02:276). |
| pk_credit_refund | PK | credit_refund | 016 | refund_id | - | - | - | bigint identity key. |
| uq_credit_refund_code | UNIQUE | credit_refund | 016 | refund_code | - | - | - | Public code REFUND-<tenancyCode>-<n> (ADR0022 D4). |
| fk_credit_refund_tenancy | FK | credit_refund | 016 | tenancy_id | tenancy.tenancy_id | D | - | Only an ended tenancy with a settled deposit pool gets a refund (trigger-computed; verify ADR0022 assertion). |
| ck_credit_refund_amount | CHECK | credit_refund | 016 | amount | - | - | INV-MONEY-001 | amount > 0, finite NUMERIC(12,2); equals its parts (verify ADR0022 assertion). |
| pk_verified_charge_report | PK | verified_charge_report | 017 | verified_charge_id, report_id | - | - | - | A report is linked to a charge once (ADR0023 D1). |
| uq_verified_charge_report_position | UNIQUE | verified_charge_report | 017 | verified_charge_id, position | - | - | - | One report per position; position 1 is verified_charge.report_id (guard_verified_report). |
| ck_verified_charge_report_position | CHECK | verified_charge_report | 017 | position | - | - | - | position >= 1. |
| fk_verified_charge_report_charge | FK | verified_charge_report | 017 | verified_charge_id | verified_charge.verified_charge_id | D | INV-IMMUT-001 | Append-only links of an append-only charge. |
| fk_verified_charge_report_report | FK | verified_charge_report | 017 | report_id | damage_report.report_id | D | FR-018 | A verified tenant-caused report of the charged inspection and tenancy (guard_verified_report; verify ADR0023 assertion). |
| pk_app_user | PK | app_user | 005 | id | - | - | - | uuid PK (09:136; C01 1.4). |
| uq_app_user_email | UNIQUE | app_user | 005 | email | - | - | - | citext unique login identifier (09:136). |
| fk_app_user_tenant | FK | app_user | 005 | tenant_id | tenant.tenant_id | D | INV-AUTH-002 [CANDIDATE] | Nullable self-scope to a tenant row (09:136); only the INV-AUTH mapping is candidate. |
| ck_app_user_role | CHECK | app_user | 005 | role | - | - | INV-AUTH-006 [CANDIDATE] | IN (landlord, admin, tenant), 09:136; only the INV-AUTH mapping is candidate. |
| ck_app_user_tenant_scope | CHECK | app_user | 029 | role, tenant_id, status | - | - | INV-AUTH-002 [CANDIDATE] | CHECK ((role <> 'tenant' AND tenant_id IS NULL) OR (role = 'tenant' AND (tenant_id IS NOT NULL OR status = 'disabled'))), updated in migration 029 so disabled self-registered tenants await admin linking while active tenants still require tenant_id. |
| ck_app_user_full_name | CHECK | app_user | 029 | full_name | - | - | FR-008 | CHECK (full_name IS NULL OR length(btrim(full_name)) > 0), added in migration 029 for optional registrant display name. |
| pk_user_property_access | PK | user_property_access | 005 | user_id, property_id | - | - | INV-AUTH-002 [CANDIDATE] | Composite primary key (09:138). |
| fk_user_property_access_user | FK | user_property_access | 005 | user_id | app_user.id | D | INV-AUTH-002 [CANDIDATE] | RESTRICT preserves explicit grant lifecycle; revocation is an audited action, not a cascading parent delete (SR-16). |
| fk_user_property_access_property | FK | user_property_access | 005 | property_id | property.property_id | D | FR-008 | RESTRICT preserves explicit grant lifecycle; revocation is an audited action, not a cascading parent delete (SR-16). |
| fk_user_property_access_granted_by | FK | user_property_access | 005 | granted_by | app_user.id | D | - | Nullable actor of the grant. |
| pk_sessions | PK | sessions | 005 | id | - | - | - | uuid PK (09:140). |
| uq_sessions_token_hash | UNIQUE | sessions | 005 | token_hash | - | - | INV-AUTH-011 [CANDIDATE] | Only the hash is stored; unique per live token (09:142); only the INV-AUTH mapping is candidate. |
| fk_sessions_user | FK | sessions | 005 | user_id | app_user.id | CASCADE / CASCADE | INV-AUTH-009 [CANDIDATE] | Overrides D; the one sourced cascade on file (09:142, C02:237); only the INV-AUTH mapping is candidate. |
| pk_outbox | PK | outbox | 005 | outbox_id | - | - | - | bigint identity key (09:150). |
| uq_outbox_event_key | UNIQUE | outbox | 005 | event_key | - | - | INV-TX-002 | Exactly-once per reminder key (V2-09:257-262). |
| ck_outbox_topic | CHECK | outbox | 005 | topic | - | - | INV-TX-002 | CHECK (= 'reminder'); the inspection_request topic is deleted with the wire (C01 FLAG-17). |
| ck_outbox_status | CHECK | outbox | 005 | status | - | - | INV-TX-002 | IN (pending, sent, failed, dead); APPLIED / DUPLICATE_IGNORED / STALE_REJECTED are display labels only (C02 V1-FIX-3). |
| pk_audit_log | PK | audit_log | 006 | id | - | - | INV-AUDIT-001 | bigserial key (09:144). |
| fk_audit_log_property | FK | audit_log | 006 | property_id | property.property_id | D | INV-AUDIT-001, FR-008 | Nullable property scope on the audit row (09:146). |
| ck_rental_rate_one_level | CHECK | rental_rate | 003 | unit_id, room_id, bed_space_id | - | - | FR-002 | num_nonnulls(unit_id, room_id, bed_space_id) = 1; ancestry and property checked in scoped SQL (SR-06). |
| ck_room_restriction_triple | CHECK | room | 002 | restriction_state, restricted_at, restriction_reason | - | - | FR-019 | clear requires timestamp/reason NULL; restricted requires timestamp and nonempty reason (SR-05). |
| ck_bed_space_restriction_triple | CHECK | bed_space | 002 | restriction_state, restricted_at, restriction_reason | - | - | FR-019 | clear requires timestamp/reason NULL; restricted requires timestamp and nonempty reason (SR-05). |
| fk_property_asset_bed_space | FK | property_asset | 007 | bed_space_id | bed_space.bed_space_id | D | FR-009 | Optional physical-bed attribution; same room/unit ancestry validated in transaction (SR-22). |
| ck_property_asset_bed_scope | CHECK | property_asset | 007 | bed_space_id, room_id | - | - | FR-009 | bed_space_id IS NULL OR room_id IS NOT NULL (SR-22). |
| uq_inspection_tenancy_kind | UNIQUE | inspection | 008 | tenancy_id, kind | - | - | FR-012, FR-020 | Exactly one move-in and one move-out inspection header per tenancy; retry returns existing ID (SR-28). |
| ck_inspection_performed | CHECK | inspection | 008 | status, performed_at, performed_by | - | - | FR-012 | performed requires time and performer; pending has neither; checklist completeness is a scoped transaction gate (SR-14/28). |
| ck_condition_record_inspection_tenancy | CHECK | condition_record | 008 | inspection_id, tenancy_id | - | - | FR-012 | inspection_id IS NULL OR tenancy_id IS NOT NULL; matching inspection tenancy is checked in scoped SQL (SR-14). |
| fk_damage_report_bed_space | FK | damage_report | 009 | bed_space_id | bed_space.bed_space_id | D | FR-010, FR-012 | Explicit scope/provenance/actor link; cross-row ancestry checked inside the transaction (SR-14/22/28). |
| fk_damage_report_tenancy | FK | damage_report | 009 | tenancy_id | tenancy.tenancy_id | D | FR-010, FR-012 | Explicit scope/provenance/actor link; cross-row ancestry checked inside the transaction (SR-14/22/28). |
| fk_damage_report_inspection | FK | damage_report | 009 | inspection_id | inspection.inspection_id | D | FR-010, FR-012 | Explicit scope/provenance/actor link; cross-row ancestry checked inside the transaction (SR-14/22/28). |
| fk_damage_report_baseline_condition | FK | damage_report | 009 | baseline_condition_id | condition_record.condition_id | D | FR-010, FR-012 | Explicit scope/provenance/actor link; cross-row ancestry checked inside the transaction (SR-14/22/28). |
| fk_damage_report_resolved_by | FK | damage_report | 009 | resolved_by | app_user.id | D | FR-010, FR-012 | Explicit scope/provenance/actor link; cross-row ancestry checked inside the transaction (SR-14/22/28). |
| ck_damage_report_baseline | CHECK | damage_report | 009 | classification, baseline_condition_id | - | - | INV-DMG-001 | classification <> existing_damage OR baseline_condition_id IS NOT NULL; baseline must match tenancy/asset/space (SR-14). |
| ck_damage_report_tenant_cause | CHECK | damage_report | 009 | classification, tenancy_id | - | - | INV-DMG-002 | classification <> tenant_caused OR tenancy_id IS NOT NULL; only authorized verification can set tenant_caused (SR-12). |
| ck_damage_report_resolution | CHECK | damage_report | 009 | resolution_note, resolved_by, resolved_at | - | - | FR-010 | All three resolution fields absent or all present with nonempty note. Closure also requires a completed repair or authorized resolution transaction (SR-28). |
| ck_app_user_status | CHECK | app_user | 005 | status | - | - | FR-008 | IN (active, disabled), default active (SR-11/16). |
| uq_audit_domain_idempotency | UNIQUE INDEX (partial expression) | audit_log | 006 | actor_id, meta | - | - | FR-024 | UNIQUE (actor_id, (meta->idempotency->>route), (meta->idempotency->>key_hash)) WHERE meta has idempotency; records request_digest and non-PII original result. A conflict rolls back domain writes (SR-27). |
| uq_rental_rate_code | UNIQUE | rental_rate | 003 | rate_code | - | - | FR-002, FR-008 | Public identifier added by SR-31; authorization still uses scoped SQL. |
| uq_allocation_rule_code | UNIQUE | allocation_rule | 004 | rule_code | - | - | FR-004, FR-008 | Public identifier added by SR-31; authorization still uses scoped SQL. |
| uq_condition_record_code | UNIQUE | condition_record | 008 | condition_code | - | - | FR-012, FR-008 | Public identifier added by SR-31; authorization still uses scoped SQL. |
| uq_maintenance_schedule_code | UNIQUE | maintenance_schedule | 010 | schedule_code | - | - | FR-014, FR-008 | Public identifier added by SR-31; authorization still uses scoped SQL. |
| fk_utility_charge_tenancy | FK | utility_charge | 004 | tenancy_id | tenancy.tenancy_id | D | FR-004 | Persisted individual recipient; scoped unit/period eligibility (SR-32). |
| ck_utility_charge_individual_target | CHECK | utility_charge | 004 | scope, tenancy_id | - | - | INV-ALLOC-003 | CHECK ((scope = individual) = (tenancy_id IS NOT NULL)); room scope retains its separate iff room FK (SR-32). |
| fk_tenant_registration_property | FK | tenant | 003 | registration_property_id | property.property_id | D | FR-002, FR-008 | Registration has a real property scope before its first tenancy; subsequent property/self predicates remain in SQL (SR-33). |
| ck_bill_item_damage_source | CHECK | bill_item | 009 | kind, verified_charge_id | - | - | INV-DMG-002 | CHECK ((kind = damage) = (verified_charge_id IS NOT NULL)); no unverified damage-kind line can bypass the canonical charge FK. |
| uq_bill_item_allocation | UNIQUE | bill_item | 004 | allocation_id | - | - | FR-005 | A share is billed once; NULL non-utility rows remain allowed. Final-kind identity cannot copy a posted utility share. |

### Structural mechanisms

| Mechanism | Migration | Invariant | Evidence required |
|---|---|---|---|
| audit_log append-only trigger and REVOKE UPDATE/DELETE/TRUNCATE | 006 | INV-AUDIT-001 | INSERT/SELECT only; privilege and trigger probes at G2. |
| occupancy_history INSERT-only trigger/privileges | 004 | INV-HIST-002 | Corrections append; nullable tenancy permitted only for restrict/clear with a valid snapshot. |
| tenancy close guard | 003 | INV-HIST-001 | An active row closes once; later mutations cannot overwrite closed facts. |
| posted bill/item/allocation/payment immutability | 004 | INV-IMMUT-001 | No money update/delete; regular and final headers are separate kinds. |
| condition/repair/history preservation | 008-010 | INV-HIST-003 | No DELETE route; FK RESTRICT; asset retirement keeps history. |
| transfer history pairing: lintel_tenancy_effects transfer legs and the deferred check_transfer_pair constraint trigger on occupancy_history | 018 | BR-OCC-10, BR-TEN-06, INV-HIST-002 | A close of the tenancy named in lintel.transfer_from_tenancy_id records transfer_out (audit TRANSFER_OUT); an insert made while it is set records transfer_in (audit TRANSFER_IN) only when it continues that ended stay of the same tenant; at commit every transfer_out has its transfer_in and the reverse (same tenant, same recorded_at, old upper = new lower); no column added (ADR0025 D4/D5; db/tests TC-FR-002-PG16-03/04). check_transfer_pair is a trigger, not a table constraint, and the Drizzle checker lists it as SQL-owned. |
| guard_upkeep_task (lintel_guard_upkeep_task) and retain_upkeep_tasks on upkeep_task | 028 | FR-014, INV-HIST-003 | Replaces legacy maintenance_task/repair triggers (ADR0042): enforces spatial agreement with property_asset/damage_report, schedule-asset match, core identity immutability, completed damage_repair immutability, routine_maintenance reopen-to-pending with unchanged due date, and refuses DELETE/TRUNCATE. |
| guard_payment_receipt (lintel_guard_payment_receipt) on payment | 019 | FR-003 | An official_receipt_number already on a payment of the same property (through bill, tenancy and space) raises 23505 named uq_payment_official_receipt_property; a transaction advisory lock on (property, number) serializes concurrent inserts; NULL numbers never clash; the same number at another property is accepted (ADR0029 D5; db/tests TC-FR-003-PG16-07/08). It is a trigger, not a table constraint, because the property is derived, not stored on payment. Index ix_payment_official_receipt_number serves the lookup. |
| guard_cycle (lintel_guard_cycle) and check_cycle_reversal_offsets on billing_cycle | 027 | FR-006, BR-BILL-10, INV-IMMUT-001 | Replaces legacy billing_run_reversal triggers (ADR0041): locks regular bills, permits posted->reversed only with authorized staff grant, non-blank reason, and no payment/credit_use/deposit_settlement rows on regular bills; deferred constraint trigger verifies exact negating bill_item adjustment rows at commit; reversed cycles are immutable. |
| guard_credit_use (lintel_guard_credit_use) and append_credit_use on credit_use | 027 | FR-003, INV-IMMUT-001 | Locks originating payment FOR UPDATE, verifies same-tenancy lineage and SUM(credit_use.amount) <= payment.credit_forwarded_amount; refuses UPDATE/DELETE/TRUNCATE (ADR0041). |
| guard_credit_refund_lifecycle (lintel_guard_credit_refund_lifecycle) and retain_credit_refunds on credit_refund | 027 | FR-007, INV-IMMUT-001 | Enforces one-way owed->paid transition with authorized staff grant and non-blank payout fields; core identity and paid rows are immutable; refuses DELETE/TRUNCATE (ADR0041). |
| verified_charge_report guard, link and append-only triggers | 017 | FR-018, INV-IMMUT-001 | Every charged report verified tenant-caused of the inspection; position 1 = report_id; no UPDATE/DELETE (db/tests FR-018 PG16 regressions). |
| derived views, each detail source pre-aggregated | 004/009 | INV-DERIV-001 | Totals/paid/credit/balance are SUM-based; deposit_apply credited exactly once. |
| CREATE EXTENSION IF NOT EXISTS btree_gist | 001 | INV-OCC-002 | Install before tenancy EXCLUDE statements. |
| CREATE EXTENSION IF NOT EXISTS citext | 005 before app_user | FR-008 | Resolves PA-01 without changing 001; drop after app_user in the scratch down-chain. |

## 3. Index plan

Constraint-backed indexes are not authored twice. Expression/partial indexes need explicit statements.

| Table | Columns | Type | Purpose | Query supported |
|---|---|---|---|---|
| tenancy | (bed_space_id, stay) WHERE bed_space_id IS NOT NULL | GiST partial (btree_gist) | Auto-created backing index for the EXCLUDE; do not author a separate CREATE INDEX. Backs ex_no_overlap_bed; overlap rejected by the immediate exclusion | Q4b, API-OVL-1, A4 |
| tenancy | (room_id, stay) WHERE room_id IS NOT NULL | GiST partial | Auto-created backing index for the EXCLUDE; do not author a separate CREATE INDEX. Backs ex_no_overlap_room | booking overlap, cross-level probe |
| tenancy | (unit_id, stay) WHERE unit_id IS NOT NULL | GiST partial | Auto-created backing index for the EXCLUDE; do not author a separate CREATE INDEX. Backs ex_no_overlap_unit | booking overlap |
| tenancy | (tenant_id, status) | btree | One tenant's rows with the active filter; tenant-first order serves Q4a (the C02 08-family status-first listing names the same pair) | Q4a |
| tenancy | (room_id) | btree | Occupancy count per room | Q1a, Q1b |
| tenancy | (bed_space_id) | btree | Bed-path occupancy lookup | Q1a (seed uses the bed path) |
| room | (unit_id) | btree | Unit to rooms walk | Q1a, Q1b |
| room | (unit_id, room_label) | unique btree (constraint) | Natural key inside a unit | space CRUD |
| bed_space | (room_id) | btree | Room to beds walk | Q1a bed-path join |
| bed_space | (room_id, space_label) | unique btree (constraint) | Natural key inside a room | space CRUD |
| rental_unit | (property_id) | btree | Property to units walk | FR-008 property scope, seed load |
| billing_cycle | (property_id, period_start) | unique btree (constraint) | One cycle per property per period | A3 double-run guard |
| bill | (cycle_id, tenancy_id, kind) | unique btree (constraint) | One bill per cycle per tenancy | Q3, A3 |
| bill | (tenancy_id) | btree | Statements for one tenancy | v_tenant_balance, statement screen |
| bill_item | (bill_id, item_key) | unique btree (constraint) | One line per key on a bill | Q3, A3 |
| bill_item | (allocation_id) | unique btree (constraint uq_bill_item_allocation) | Trace a statement line back to its share; backing index also serves NULL-filtered lookups, no redundant index | U-A2, A2 rule-per-line |
| payment | (bill_id) | btree | Payments for one bill, the FOR UPDATE path | Q5, A3 replay |
| credit_use | (payment_id) | btree | Consumed part of one originating payment credit | ADR0041 open credit |
| credit_use | (bill_id) WHERE bill_id IS NOT NULL | btree partial | Credit applied to one bill | v_bill_paid |
| credit_use | (refund_id) WHERE refund_id IS NOT NULL | btree partial | Credit funding one refund | ADR0041 refund lineage |
| credit_use | (refund_id, payment_id) WHERE use_kind = 'refund_part' | unique btree partial | One refund-part row per (refund, payment) pair | ADR0041 refund funding |
| credit_refund | (tenancy_id) | btree | Refunds of one tenancy and the refund counter | ADR0022/0041 refund |
| credit_refund | (transaction_reference) WHERE transaction_reference IS NOT NULL | unique btree partial | Idempotent payout reference | ADR0041 payout |
| credit_refund | (status) WHERE status = 'owed' | btree partial | Pending owed refunds lookup | ADR0041 refund queue |
| verified_charge_report | (report_id) | btree | Charges a report is linked to | ADR0023 D1 |
| deposit_settlement | (tenancy_id) | btree | Settlement lookups per tenancy (move-out flow) | A5, settlement screen |
| deposit_settlement | (bill_id) WHERE bill_id IS NOT NULL | btree partial | Bill-linked settlement applications | A5, settlement screen |
| utility_charge | (cycle_id) | btree | Charge list for the billing run | Q2, billing transaction |
| utility_allocation | (charge_id, tenancy_id) | unique btree (constraint) | One share per charge per tenancy | Q3, A3 |
| utility_allocation | (tenancy_id) | btree | Shares for one tenancy | U-A2, statement build |
| occupancy_history | (tenancy_id, recorded_at) | btree | History for one tenancy in time order | Q4a, A5 move-out trail |
| audit_log | (created_at) | btree | Time-ordered audit read | Q6 |
| audit_log | (target_type, target_id) | btree | Audit rows for one target row | Q6, Q9 |
| audit_log | (actor_type, actor_id) | btree | Actor trail | audit review, FR-008 |
| audit_log | (property_id) | btree | Per-property audit slice | FR-008 RBAC scope |
| sessions | (expires_at) | btree | Expiry sweep | session cleanup |
| sessions | (user_id) WHERE revoked_at IS NULL | btree partial | Live session lookup per user | logout-everywhere probe |
| outbox | (status, next_attempt_at) | btree | Worker polls pending rows due now | INV-TX-002, UAT-09 |
| inspection | (tenancy_id) | btree | Inspections for one tenancy | A5, move-out trigger |
| condition_record | (asset_id, recorded_at) | btree | Baseline and final rows for one asset | INV-DMG-001, UAT-12 |
| damage_report | (asset_id, issue_category_id, reported_at) | btree | Recurring detection, 3+ in 6 months | Q10, PROP:129 |
| upkeep_task | (report_id) WHERE report_id IS NOT NULL | btree partial | Repairs behind one damage report | v_repair_history |
| upkeep_task | (asset_id) WHERE asset_id IS NOT NULL | btree partial | Tasks/repairs for one asset | ADR0042 asset history |
| upkeep_task | (unit_id, room_id) | btree | Spatial work-order lookup | ADR0042 upkeep screens |
| verified_charge | (inspection_id, tenancy_id) | unique btree (constraint) | One charge per inspection per tenancy | Q8 |
| property_asset | (unit_id, room_id) | btree | Assets of a space; leftmost-prefix covers unit-only scans, add a plain (unit_id) row at freeze if scans prove otherwise | Lintel Upkeep screens, baseline gate |
| maintenance_schedule | (asset_id) | btree | Schedules for one asset | maintenance screen |
| upkeep_task | (due_date) WHERE status = 'pending' | btree partial | Overdue is derived, so only pending rows matter | overdue probe, PROP:147 |
| tenant | (contact_email) WHERE contact_email IS NOT NULL | unique btree partial (authored, not auto-created) | UQ when present; ships as CREATE UNIQUE INDEX ... WHERE | OD-12 contact rule |
| app_user | (email) | unique citext btree (constraint) | Login identifier lookup | auth |
| damage_report | (baseline_condition_id) WHERE baseline_condition_id IS NOT NULL | btree partial | Baseline provenance lookup | FR-011/FR-012 |
| damage_report | (inspection_id, tenancy_id) | btree | Aggregate eligible reports for one move-out charge | FR-018/FR-021 |
| inspection | (tenancy_id, kind) | unique btree (constraint) | Idempotent inspection headers | FR-012/FR-020 |
| upkeep_task | (schedule_id, due_date) WHERE schedule_id IS NOT NULL | unique btree partial | Scheduler reruns | FR-014, ADR0042 |
| audit_log | actor_id, meta.idempotency.route, meta.idempotency.key_hash WHERE idempotency present | unique expression btree (authored) | Durable domain mutation replay | FR-024 |

## 4. Transaction gates

- Scope predicates and secondary-ID ancestry are in the read/write SQL. Out-of-scope is 404 before any capacity/restriction response.
- Lock only applicable rows in the global SR-10 order. Booking and restriction writers acquire the same unit lock; different-room/whole-unit races cannot bypass capacity or state. Transfers close then open atomically.
- Billing uses the cycle lock, integer centavos, deterministic Largest Remainder and per-charge SUM equality before commit. Positive charges with zero eligible recipients fail closed; zero/included display lines are never stored bill items.
- Performed move-in inspections cover the applicable assets at request time. Existing-damage baseline and charged tenancy/inspection/report must agree. No baseline means undetermined and no tenant-caused charge.
- Verification inserts one charge and one damage line atomically; the reverse link is derived. Closing without repair requires an authorized resolution.
- A final bill is unique by cycle/tenancy/kind and excludes already-posted regular amounts. Paid and deposit-applied aggregates are independent; carry-over is a display total. Deposit outflows cannot exceed held funds.
- Successful domain-key facts are appended to audit in the same transaction. The expression unique index arbitrates concurrent replays; retry performs current auth/scope checks before returning the original minimal result.
- Schedule-generated task uniqueness survives reruns. Overdue is due_date < now and status pending, derived on read.

## 5. Deliberate non-constraints and deferred execution

Allocation-rule matching remains fail-closed instead of a global rule_name/method UNIQUE. Session revoke_reason is free descriptive text; a sourced closed vocabulary is unavailable, so no invented CHECK is added. Field formats are validated at the HTTP boundary; the catalog never claims unsupported cross-row PostgreSQL CHECK behavior.

G2 must apply this design on a real clean PG16, run Q1-Q11 plus race/rollback/privilege probes and save the observed output. SQL Scripts (PA-09) belong to that data-build change. This document check does not satisfy a database acceptance gate.

## 6. Applied structural placement and limits

The [PG16 execution record](../07-testing/evidence/2026-10-13-pg16-foundation/README.md)
reports 195 named catalog entries present, zero FK action mismatches and the
three exclusions. All 45 index-plan rows are served by 29 explicit secondary
indexes, two partial unique indexes, and existing key/exclusion backing indexes;
not every planned access path creates a separate physical index.

| Placement | Mechanism | Native evidence |
|---|---|---|
| 003 / 011 | Ancestry, pinned rates, current capacity, tenant/cross-grain overlap and shared unit lock | FR-001/002 PG16 regressions including two different beds competing for one room slot |
| 004 | Allocation matching/recipient and post SUM gate; bill-locked payment and held-pool deposit guards | A1/A2/A6 fixture SQL, rollback, overpayment, no aggregate fanout; Q5 blocking observation |
| 005-010 | Trusted NOLOGIN app role, append-only facts, staff-grant helper, baseline completeness, actual-close/final-header effects, damage posting, task state/key | Privilege, baseline, restriction/clear, transfer, move-out, durable-key and task regressions |
| 011 | Nine finite-money CHECK refinements; current-occupancy shrink; no new charge/positive regular rent after posting | Regression-first failures and corrected native tests |
| 012-013 | Cycle then bill lock for line insert; old/new cycle locks for charge updates and posted-source preservation | Posted-cycle regression and final clean-chain/reverse results |

012 is an applied authoring checkpoint that replays prior definitions. 013
corrects the resulting posted-source guard and carries explicit DOWN-REPAIR
metadata for 012. The scratch reverse adapter honors the newer repair, leaving
applied files immutable. Reverse is never a deployment recovery strategy.

Tests exercise selected SQL guards, not every predicate or query plan. HTTP
scope/auth/CSRF, audit-body redaction, all allocation methods, scheduler/email
work and authenticated key replay remain application work. Future services must
prelock the applicable SR-10 rows before raw updates; trigger checks do not
replace caller lock ordering. Catalog/source validation alone remains a document
check, and the formal G2 gate still includes contract review/freeze.

Migration 014 grants UPDATE(bill_id) only to enable PostgreSQL bill row locking.
The append-only statement trigger still rejects every bill update, including a
no-op key update; other bill columns remain permission-denied. The positive
app-role payment and both mutation-denial paths have native regression evidence.
This avoids privileged definer functions and lets future services prelock the
bill in SR-10 order while preserving the immutable ledger behavior.
