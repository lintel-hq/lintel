# Lintel Role Visibility

Date: 2026-10-13. Status: authored. The security capability matrix is authoritative.

Admin sees administrative and operational pages. Landlord sees operational pages only for granted properties. Tenant sees own statements/balance, own payments and their acknowledgement receipts (ADR0034), own report filing and own report history. Maintenance is a responsibility inside landlord/admin; no fourth-role navigation. The internal worker has no interactive account or page.

Hiding an action is not authorization. Server SQL scopes every request/secondary ID and evidence read. Admin still uses the canonical repair/resolution/clearance guards; generic space editing cannot lift restrictions. Exports or future views cannot widen scope just because they are a different screen.

## Built screens (web/, 2026-10-21)

| Screen | Admin | Landlord | Tenant |
|---|---|---|---|
| Dashboard (`/dashboard`, the staff start page) | any property | granted properties | not shown; the route answers "Not available" |
| Dashboard billing figures (money still owed, overdue bills, latest billing run; ADR0030) | any property | granted properties | never shown: property-wide money is staff only (the summary read answers a tenant 403) |
| Stays (`/stays`, staff nav; ADR0037) | any stay, with a property column when more than one property can appear | stays of granted properties | not shown; the route answers "Not available" |
| Stay page (`/stays/:tenancyCode`, read-only; ADR0037 D6) | any stay: tenant name and code, bills, inspections, deposit link, the stay it was transferred from or to | stays of granted properties; a transfer link only to a stay in the same property (ADR0037 D5) | not shown; the route answers "Not available" |
| Deposit entry (`/stays/:tenancyCode/deposit`, under Stays below its stay; ADR0037 D8) | any stay | stays of granted properties | not shown |
| Post adjustment (dialog on `/bills/:billNumber`) | yes | granted properties | not shown |
| Printable statement | `/bills/:billNumber/print` | `/bills/:billNumber/print` | own statements at `/statements/:billNumber/print` |
| Acknowledgement receipt (`/bills/:billNumber/receipts/:reference` for staff, `/payments/:billNumber/receipts/:reference` for a tenant; ADR0034 D7, D9) | yes | granted properties | own payments only, from `/payments`; the same document staff print, titled "Acknowledgement receipt" and saying it is not a BIR official receipt or invoice |
| Payments (`/payments`, tenant nav; ADR0034 D9) | not shown (staff read payments on `/bills/:billNumber`) | not shown | own payments on every bill of its stays, newest first, with method, OR number on file and a Receipt link; no recording control |
| Payment method and OR number (Record payment dialog and the payment list on `/bills/:billNumber`, the receipt; ADR0029) | yes | granted properties | read only, own payments on `/payments` and its receipt (GET /v1/payments answers a tenant with its own bills only, contract 1.14.0); recording stays staff only (ADR0034 D5) |
| Property name on a statement (`/bills/:billNumber`, `/statements/:billNumber`, both print views; ADR0029 D13) | any bill | bills of granted properties | own statements only; on `/statements` only when the tenant's stays span more than one property |
| Tenant name on a statement (ADR0029 D13, D14) | on `/bills/:billNumber` and its print view | the same, granted properties | own name on the printed statement only (`/statements/:billNumber/print`); not repeated on the tenant's own screens |
| Property address and space of the stay on a statement (`/bills/:billNumber`, `/statements/:billNumber`, both print views; ADR0033) | any bill, with the code of the finest level under the words on `/bills/:billNumber` | bills of granted properties, the same | own statements only, in words (no space code); the space is the bill's own stay, never another tenancy's |
| Unused credit of a stay (ADR0038 D5, contract 1.18.0) | on the stay page always ("None" at zero) and on `/bills/:billNumber` above zero, apart from the totals | the same, stays of granted properties | own statements only, on `/statements/:billNumber` above zero; never on a Tenancy read (403). Not on any list or print view for any role |
| Change password (on `/account`) | own account | own account | own account |
| Maintenance tasks (`/maintenance`, Complete) | any property | granted properties | not shown; the route answers "Not available" |
| Maintenance schedules (`/maintenance/schedules`, New schedule, Edit, Generate task) | any property | granted properties | not shown; the route answers "Not available" |

| Damage reports (`/damage-reports`) | scoped staff history | granted properties | own report history and filing only |
| Damage report detail (`/damage-reports/:reportCode`) | verify, transition, record repair | granted properties | not available |
| Room/bed restriction and clearance (`/units/:unitCode`) | canonical actions | granted properties | not available |

The dashboard figures, deposit entries, receipts, the statement names, the statement address and space and the unused credit come from the scoped reads (a tenant's GET /v1/statements returns only its own bills, so it never reads another tenant's name; its GET /v1/payments returns only the payments of its own bills, and another bill or reference is the same 404); an ungranted code is the server's 404 and the page says nothing is in the caller's properties. The print views render outside the app shell but behind the same session and role guard.

Sources: [security matrix](../03-architecture/security-privacy.md); [PRD](../01-requirements/prd.md); [page map](page-map.md).
