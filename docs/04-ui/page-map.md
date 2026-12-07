# Lintel Page Map

Date: 2026-10-13. Status: authored target; web/ builds the routes listed under Built routes. One shell serves Ledger and Upkeep, with the locked Lintel brand.

| Page | Goal | Visible roles | Requirements |
|---|---|---|---|
| Sign-in / own profile | Start and manage own session | All account roles | FR-008 |
| Property / occupancy | Configure spaces and assign/transfer/close a stay | Landlord scoped; admin | FR-001/002/006 |
| Billing cycle / allocation detail | Run cycle and explain charge shares | Landlord scoped; admin | FR-003/004/025 |
| Statements / payment / deposit | Read exact totals and record authorized money actions | Staff writes; tenant own reads | FR-003/005/007 |
| Assets / inspections | Capture baseline/final conditions and evidence | Landlord scoped; admin | FR-009/012 |
| Damage reports / repair history | File own report or verify/repair/resolve a case | Tenant filing only; staff privileged actions | FR-010/011/015/017/018 |
| Restrictions / maintenance | Manage explicit state and schedule tasks | Landlord scoped; admin | FR-013/014/019/022/023 |
| Reports | View scoped occupancy, billing result and care history | Staff scoped; tenant own submissions | FR-016 |
| Users / property grants / audit | Administer access and review protected trail | Admin only | FR-008 |

## Built routes for the screens above (web/, 2026-10-21)

| Route | Page | Roles | Requirements |
|---|---|---|---|
| /dashboard | Property dashboard: one sentence (places free, money still owed), the overdue bills, inspections and maintenance tasks waiting, then tables (latest billing run, inspections to perform, maintenance tasks, occupancy by unit) | Landlord scoped; admin | FR-016 |
| /stays | Stays list: property choice (All properties or one), Current, Ended and All tabs, each stay with tenant, space in words, move-in and move-out; read-only (ADR0037) | Landlord scoped; admin | FR-002 |
| /stays/:tenancyCode | Stay page: the stay in words, its unused credit ("None" at zero; ADR0038 D5), its bills and inspections with links, the deposit link and the stay it was transferred from or to; read-only (ADR0037 D6) | Landlord scoped; admin | FR-002, FR-005, FR-007, FR-012 |
| /stays/:tenancyCode/deposit | Deposit entries of a stay, still held, Post deposit entry (hold, apply to the final bill, refund, settle) | Landlord scoped; admin | FR-007, FR-002 |
| /bills/:billNumber, /statements/:billNumber (unused credit) | The statement view shows the unused credit of the bill's own stay only above zero, apart from the lines and totals; not on the print views (ADR0038 D5) | Staff scoped; tenant own | FR-003, FR-005 |
| /bills/:billNumber (Post adjustment dialog) | Signed bill adjustment with a reason, appended as a new line | Landlord scoped; admin | FR-006 |
| /bills/:billNumber/print, /statements/:billNumber/print | Printable A4 statement, with the property address and the space of the bill's own stay (ADR0033) | Staff scoped; tenant own | FR-005 |
| /bills/:billNumber/receipts/:reference | Printable acknowledgement receipt (not a BIR official receipt or invoice; ADR0034 D7), 80 mm roll or A4 | Landlord scoped; admin | FR-003 |
| /payments | Own payments, newest first: received, bill, method, OR number on file, amount, Receipt link (ADR0034 D9) | Tenant own | FR-003, FR-005 |
| /payments/:billNumber/receipts/:reference | Own printable acknowledgement receipt, A4 by default or the 80 mm roll; the same document staff print | Tenant own | FR-003, FR-005 |
| /account (Change password) | Own password change | All account roles | FR-008 |
| /maintenance | Maintenance tasks by property and asset, pending first, Complete on a pending task | Landlord scoped; admin | FR-014 |
| /maintenance/schedules | Maintenance schedules: New schedule, Edit (interval, next due date, active), Generate task | Landlord scoped; admin | FR-014 |
| /damage-reports | Damage report history and tenant filing dialog with optional photo evidence | Staff scoped; tenant own | FR-010/011 |
| /damage-reports/:reportCode | Staff report detail, verify, transition, record repair and repair history | Landlord scoped; admin | FR-010/011/015 |
| /units/:unitCode (Restrict / Clear restriction dialogs) | Room and bed restriction and clearance with reason and associated report | Landlord scoped; admin | FR-019/022/023 |

Read/write scope comes from the server, not visible navigation. The empty/blocked/error and offline states are part of each flow. Follow brand-guide.md for palette/type/voice; no UI screenshot or deployed behavior is claimed.

Frontend presentation follows the [November 11 usability batch](usability-batch.md):
names and direct record links, compact bill cards, filter resets, tenant issued-month
headings, closed technical references and keyboard-accessible scroll areas.
Existing roles, routes and printed documents retain their scope and content.
