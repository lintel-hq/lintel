# BE-L6 (Issue #151): Final System Integration and Pre-Release Verification Report

Date: 2026-12-07. Task ID: BE-L6. Issue: `lintel-hq/lintel#151`. Assignee: Ma. Kristina M. Espina (`@Martina22O`), Backend Lead. Branch: `test/km-system-integration`. Base commit: `01b5ca19be43917b8bf5acb0d3a899629b86df60` (`feat(care): implement scoped private evidence storage (BE-A3) (#163)`). Working tree changes are limited to `app/tests/system-integration.test.ts` and this report; no database schema, migration, trigger, constraint, Drizzle mirror, API contract, or application production code is modified.

## Runtime Environment

- Host OS: Windows (PowerShell)
- Node.js: `v24.16.0`
- Python: `3.14.2`
- Docker: `29.10.1`
- PostgreSQL: `PostgreSQL 16.15 (Debian 16.15-1.pgdg13+2)` via pinned CI image `postgres@sha256:ca0bd484cb98bf4b24eb1010e73fb3fcbd6714d240fbc1a10eea5b7dbecb641d`
- Test Runner: Vitest `3.2.4`, TypeScript `5.9.3`, Python `unittest`

All verification runs execute against disposable PostgreSQL 16 containers backed by `tmpfs` and temporary private evidence directories, all of which are removed after execution. The live demo database is never modified.

## Schema Terminology Reconciliation (`payment_use`)

Issue #151 Acceptance Criterion 2 references `payment_use`, `credit_use`, and `upkeep_task`. Direct inspection of `db/migrations/*.sql`, `db/schema.ts`, and live PostgreSQL 16 catalog metadata (`to_regclass('public.payment_use') IS NULL`) confirms that `payment_use` does not exist in the approved 32-table foundation (PR #147, Migration 027 `027_consolidate_financial_core.sql`, and Migration 028 `028_consolidate_upkeep_task.sql`). In the authoritative schema, payment-to-credit and credit-application relationships are modeled via:

- `payment.bill_id` and `payment.credit_forwarded_amount`
- `credit_use` with discriminator `use_kind IN ('bill_apply', 'refund_part')` referencing `payment_id`, `bill_id` (when `bill_apply`), or `refund_id` (when `refund_part`)
- `credit_refund` and `v_credit_refund`
- `upkeep_task` with discriminator `task_type IN ('damage_repair', 'routine_maintenance')`

No `payment_use` table is added; the approved 32-table foundation is preserved unchanged.

## Implemented Cross-Domain Scenarios (`app/tests/system-integration.test.ts`)

1. **Scenario A (Property, Tenancy, Inspection, Billing, and Rental Payment)**: Provisions two properties (`PROP-SI-A`, `PROP-SI-B`), units, rooms, bed spaces, assets, issue categories, rental rates, landlord grants, tenants, and active tenancies through the supported HTTP API; verifies unit availability transitions (`vacant` -> `occupied`), `occupancy_history`, and move-in inspection completion; posts an allocation rule, billing cycle, utility charge, and billing run; submits a partial payment (`200000` centavos against `500000` centavos billed) and reconciles API responses against raw tables, `v_bill_paid`, and `GET /v1/statements/{billNumber}`.
2. **Scenario B (Multi-Period Financial and Credit Integration)**: Submits an overpayment (`450000` centavos on remaining `300000` centavos) generating `150000` centavos `credit_forwarded_amount`; verifies idempotent replay (`200 DUPLICATE_IGNORED` with zero duplicate writes) and payload-mismatch refusal (`422 KEY_REUSE`); posts Cycle 2 (`450000` centavos) and verifies automatic `credit_use` (`use_kind = 'bill_apply'`, `150000` centavos); submits a Cycle 2 overpayment (`350000` centavos against `300000` centavos remaining) leaving `50000` centavos open credit; reconciles every centavo in `BigInt`.
3. **Scenario C (Care, Scoped Private Evidence, Damage Lifecycle, and Upkeep Dispatch)**: Uploads valid PNG evidence via `POST /v1/evidence`, verifies `GET /v1/evidence/{id}` returns `EvidenceObject` with `Cache-Control: no-store`; submits a damage report with `attachmentRefs`; drives `REPORTED -> VERIFIED -> FOR_REPAIR -> REPAIRED -> CLOSED`; dispatches both a `damage_repair` task (`POST /v1/damage-reports/{code}/repairs`) and a `routine_maintenance` task (`POST /v1/maintenance-tasks`); verifies `v_repair_history` and `GET /v1/assets/{code}/repair-history` include `damage_repair` and exclude `routine_maintenance`.
4. **Scenario D (Cross-Domain Move-Out, Verified Charge, Deposit Settlement, and Credit Refund Payout)**: Holds a `500000` centavo deposit, closes `TEN-SI-A1` (`POST /v1/tenancies/TEN-SI-A1/close`) generating `INSP-OUT-TEN-SI-A1` and `FINAL-CYC-SI-A-2026-03-TEN-SI-A1`, uploads move-out evidence, completes move-out condition records and inspection, verifies a `tenant_caused` damage report against the move-in baseline, posts a `200000` centavo verified charge (`POST /v1/inspections/INSP-OUT-TEN-SI-A1/verified-charge`) auto-applying the `50000` centavo open credit, applies `150000` centavos from deposit, refunds `350000` centavos deposit, records a `25000` centavo final overpayment, settles the deposit pool, verifies `v_credit_refund` emits `REFUND-TEN-SI-A1-1` (`250.00`, `owed`), and completes payout (`POST /v1/credit-refunds/REFUND-TEN-SI-A1-1/payout`).
5. **Scenario E (Authorization, Property Isolation, Evidence Scoping, and Idempotency Auth Enforcement)**: Verifies no-oracle `404 NOT_FOUND` across properties for landlords and across tenancies for tenants, rejects foreign-property evidence references with zero DB writes, verifies tenant-scoped evidence read access, verifies idempotency replay does not bypass current authorization across users, and confirms admin cross-property read access.

## High-Concurrency Methodology and Observed Results

All concurrency tests run against real PostgreSQL 16 connections using the application pool (`lintel_app` role) and superuser lock-barrier helper (`pg_stat_activity` `wait_event_type = 'Lock'` verification where noted):

| Case | Workflow Tested | Concurrency / Operations | Synchronization | Expected Outcome | Observed Outcome |
|---|---|---|---|---|---|
| C1 | Exclusive bed space tenancy assignment | 4 concurrent `POST /v1/tenancies` on 1 bed space | Parallel `Promise.all` across independent requests | 1 `201 CREATED`, 3 conflict/refusal (`409`/`422`), 1 active stay | 1 `201`, 3 refusals, 0 5xx, exactly 1 active tenancy |
| C2 | Rental payments on same bill | 5 concurrent `POST /v1/payments` (`150000c` each on `500000c` bill) | `SELECT 1 FROM bill ... FOR UPDATE` barrier; confirmed `>= 5` lock waiters in `pg_stat_activity` | All 5 `201`, exact `750000c` paid, `250000c` forwarded credit, `0c` balance | All 5 `201`, `>= 5` waiters observed, exact `0c` discrepancy |
| C3 | Credit consumption across competing bills | 4 concurrent `POST /v1/bills/{bn}/adjustments` (`60000c` each) competing for `100000c` open credit | `SELECT 1 FROM tenancy ... FOR UPDATE` barrier | All 4 `201`, total `credit_use` exactly `100000c`, `lintel_credit_open >= 0` | All 4 `201`, `100000c` consumed, `0c` over-consumption, `140000c` tenant balance |
| C4 | Idempotent payment replay race | 5 concurrent `POST /v1/payments` with identical `Idempotency-Key` and payload | Parallel `Promise.all` | 1 `201`, 4 `200 DUPLICATE_IGNORED`, 1 payment row | `[200, 200, 200, 200, 201]`, exactly 1 payment row |
| C5 | Damage reports and upkeep task dispatch | 4 concurrent damage reports + 4 concurrent damage repairs + 4 concurrent maintenance tasks (12 ops) | Parallel `Promise.all` | All 12 `201`, collision-safe `task_code` allocation, 4 `damage_repair` rows | All 12 `201`, 4 `damage_repair` rows persisted cleanly |
| C6 | Mixed cross-domain concurrent workload | 10 simultaneous ops: 2 lease creations, 2 payments, 2 credit-consuming adjustments, 2 damage reports, 2 upkeep dispatches | Parallel `Promise.all` over prepared domain fixtures | All 10 `201`, exact bill and credit reconciliation, zero deadlocks | All 10 `201`, exact `0c` reconciliation on payment and credit bills |

Note: Full-schema integrity verification covers all 32 tables and 79 foreign keys via catalog inspection, Drizzle comparison, and native database suites; the concurrency scenarios above specifically exercise the high-contention domain write paths (tenancy, payment, credit application, idempotency, damage report, and upkeep dispatch) rather than concurrent writes on every individual table.

## Zero-Orphan and Financial Reconciliation Results

Executed in `app/tests/system-integration.test.ts` (Tests I1 and A/B/D/C2/C3/C6) after all cross-domain and concurrency workloads:

- Explicit domain invariant checks (12 SQL probes covering `payment`, `credit_use`, `credit_refund`, `v_bill_paid`, `upkeep_task`, `verified_charge`, `verified_charge_report`, and `bill_item`): **0 violations**.
- Dynamic PostgreSQL catalog foreign-key orphan sweep across all **79** foreign keys in `public` (MATCH SIMPLE semantics handling nullable and composite keys): **0 orphan rows**.
- Exact `BigInt` centavo reconciliation across raw non-fanout table aggregates, `v_bill_paid`, `v_tenant_balance`, `v_credit_refund`, and `GET /v1/statements/{billNumber}`: **0 centavo discrepancy** across every tested bill and tenancy (including `TEN-SI-A1` final totals: `1150000c` billed, `1025000c` paid, `150000c` deposit applied, `0c` balance, `0c` open credit, `25000c` credit refund paid out).

## Complete 32-Table Schema and Catalog Verification

Captured from PostgreSQL 16.15 before and after the entire integration and concurrency workload, and cross-checked with `npm --prefix db run check` and `scripts/check_baseline.py`:

- Base tables in `public`: **32** (27 domain tables + 5 infrastructure tables)
- SQL views in `public`: **4** (`v_bill_paid`, `v_credit_refund`, `v_repair_history`, `v_tenant_balance`)
- Table columns: **323**
- Constraints (`pg_constraint` in `public`): **225** total (`32` primary keys `p`, `79` foreign keys `f`, `74` check constraints `c`, `3` exclusion constraints `x`, `35` unique constraints `u`, and `2` SQL-owned constraint triggers `t`)
- Counting methodology reconciliation (`225` vs `228`): `scripts/check_baseline.py` reports `catalog_rows: 228` from `docs/02-data/constraints-index.md` (`32 PK + 79 FK + 74 CHECK + 3 EXCLUDE + 37 UNIQUE + 2 UNIQUE INDEX (partial) + 1 UNIQUE INDEX (partial expression) = 228`). PostgreSQL `pg_constraint` reports `225` because standalone `CREATE UNIQUE INDEX` objects (including partial and expression unique indexes) live in `pg_index` rather than `pg_constraint`, while `pg_constraint` additionally records the `2` SQL-owned deferred constraint triggers (`contype = 't'`). Both counts describe the exact same unmodified 32-table schema.
- User triggers: **53**
- Explicit indexes reported by Drizzle check: **43**
- Before-workload vs after-workload catalog parity: **identical** (0 drift)
- Drizzle mirror vs native PostgreSQL 16 (`npm --prefix db run check`): **0 mismatches**
- Migration checksum manifest and database verification (`scripts/verify_migration_checksums.py --check-db`): **28 / 28 PASSED**

## Exact Commands Executed and Observed Results

| Verification Step | Command | Result |
|---|---|---|
| New system integration suite | `npx --prefix app vitest run tests/system-integration.test.ts` | 1/1 file, **13/13 passed**, 0 failed, 0 skipped |
| Application TypeScript check | `npm --prefix app run typecheck` | **PASSED** (0 errors) |
| Full backend regression suite (PG16) | `npm --prefix app test` | **53/53 files, 383/383 passed**, 0 failed, 0 skipped |
| Migration checksum verification | `python -X utf8 scripts/verify_migration_checksums.py --check-db` | **PASSED** (Manifest 28/28, DB 28/28) |
| Database core stage verify | `python -X utf8 db/cli.py verify --stage core` | **PASSED** (14/14 probes ok, 0 mismatches) |
| Database care stage verify | `python -X utf8 db/cli.py verify --stage care` | **PASSED** (26/26 probes ok, 0 mismatches) |
| Drizzle typecheck and catalog check | `npm --prefix db run typecheck` and `npm --prefix db run check` | **PASSED** (32 tables, 323 cols, 4 views, 79 FKs, 0 mismatches) |
| Native DB contract + checksum + URL tests | `python -X utf8 -m unittest discover -s db/tests -v` (contract/checksum/adapter) | 17 passed, 1 skipped (`DATABASE_URL_UNPOOLED` live URL test) |
| Native DB behavior suite (`g2-foundation` isolated container) | `python -X utf8 -m unittest discover -s db/tests -p "test_database.py" -v` | 44/45 passed on parallel run + 1 transient 30s subprocess timeout (`test_FR_002_PG16_02_transfer_retains_two_nonoverlapping_stays`) confirmed **PASSED** in 2.334s on isolated rerun (**45/45 passed**) |
| Native DB integrity suite (`g2-foundation` isolated container) | `python -X utf8 -m unittest discover -s db/tests -p "test_integrity.py" -v` | **19/19 passed**, 0 failed, 0 skipped |
| API contract checks and regressions | `npm --prefix contracts run check`, `test`, `typecheck` | **PASSED** (0 errors, **56/56 tests passed**) |
| Canonical baseline validator | `python -X utf8 -m unittest discover -s scripts -v` and `python -X utf8 scripts/check_baseline.py` | **PASSED** (**10/10 tests passed**, `errors: []`, `passed: true`) |
| Whitespace and patch hygiene | `git diff --check` | **PASSED** (0 issues) |

## Test-Order Sensitivity Check

Previously disclosed test-order sensitivities (`reminder-worker.test.ts` session-cleanup counts and `tenancy-reads.test.ts` pagination fixture counts) did not reproduce on base commit `01b5ca19be43917b8bf5acb0d3a899629b86df60` during the full 53-file, 383-test `npm --prefix app test` execution. `app/tests/system-integration.test.ts` also uses its own isolated cloned database (`lintel_app_test_sysint_*`) so it introduces zero cross-file state interference.

## Acceptance-Criteria Traceability

| AC | Requirement Summary | Verification Evidence | Status |
|---|---|---|---|
| AC1 | Cross-domain regression suite exercising simultaneous lease creation, rental payment, credit application, damage claim submission, and upkeep task dispatch | `app/tests/system-integration.test.ts` (Scenarios A-E and Concurrency C1-C6; 13/13 passed) | Met |
| AC2 | Invariant verification ensuring zero orphan records across payment, `credit_use`, and `upkeep_task` (reconciling outdated `payment_use` wording) | `app/tests/system-integration.test.ts` Test I1 (12 domain invariants + 79 catalog FK checks = 0 orphans) + `db/cli.py verify --stage core/care` (0 mismatches) | Met |
| AC3 | Verification that all 32 tables maintain schema integrity and constraint fidelity under high-concurrency simulation | `app/tests/system-integration.test.ts` Test I2 (32 tables, 4 views, 323 columns, 225 constraints, 53 triggers before/after parity) + `npm --prefix db run check` + `test_database.py` (45/45) + `test_integrity.py` (19/19) | Met |
| AC4 | Final pre-release test execution report demonstrating zero unresolved backend regressions before final sign-off | This report + full backend suite 383/383 passed, 0 failed, 0 skipped | Met |

## Limitations and Readiness Assessment

- **Local vs GitHub CI**: All results above are observed local executions on Windows with PostgreSQL 16.15 via Docker. GitHub Actions CI has not yet run because this branch is not yet pushed.
- **Docker Compose full-stack smoke**: Not executed locally in this pass because no `Dockerfile`, `docker-compose.yml`, or `docker/` scripts were modified, and an unrelated pre-existing `lintel-app-1` container is present on local port `3000`.
- **Shared team-owned artifacts**: `docs/01-requirements/rtm.md`, `CHANGELOG.md`, and `docs/07-testing/test-cases.md` are intentionally left untouched for coordinated updates with their designated owners.
- **Final Backend Readiness**: **READY FOR PR / REVIEW**. Zero unresolved backend regressions, zero orphan records, zero centavo discrepancies, and exact 32-table schema integrity verified on real PostgreSQL 16.
