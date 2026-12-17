# Lintel Security and Privacy

Date: 2026-10-13. Status: authored controls; the 2026-10-17 application foundation (main c173982) implements and tests the session, CSRF, header, lockout, login/all-route IP bucket, redaction and replay-store subset (see Implementation status). No penetration test or full role matrix is claimed. Authority: FR-008/FR-024, NFR-SEC/NFR-PRIV, ADR0004/0014 and SR-10/11/12/14/16/27/29.

## Identity and sessions

Keep landlord/admin/tenant only. Maintenance is work performed by landlord/admin. Argon2id PHC v19 uses m=65536 KiB, t=3, p=1, random 16-byte salt, 32-byte tag and at most two in-flight hashes. Password policy is 12-128 characters with the source offline breached-list/email-equality checks. Benchmark without lowering locked parameters.

Store only SHA256 of a 256-bit session token and hashed CSRF counterpart. Production cookie __Host-rt_session is HttpOnly/Secure/SameSite=Strict; local rt_session_dev omits Secure. Idle expiry 30 minutes, absolute 8 hours, maximum five live sessions and 60-second rotation grace follow C03. Role/scope/password changes revoke or rotate sessions. Every invalid session returns 401 SESSION_INVALID; login lockout and Retry-After use the source granular limits.

## Capability and scope matrix

| Operation | Admin | Landlord | Tenant |
|---|---|---|---|
| Read statements/balance | All properties | Granted properties | Own tenancy only |
| Configure spaces/rates/rules; tenancy/billing/payment | All properties | Granted properties | Denied |
| Register assets/conditions; inspect/verify/repair | All properties | Granted properties | Denied |
| File a damage report | In scope | Granted property | Own active tenancy/space; reporter and attribution server-derived |
| Read reports | In scope | Granted property | Own submissions only |
| Restrict/clear; maintenance configuration | All properties, same guards | Granted properties, same guards | Denied |
| Users/property grants; audit | Admin only, LAST_ADMIN guard | Denied | Denied |
| Own profile/password/session lifecycle | Own account | Own account | Own account |

Authorize capability before object lookup; an allowed capability performs property/self predicates in the same SQL as its read/write. An out-of-scope object is 404 without fields, before any restriction/capacity response. Scope also covers every secondary body ID, baseline and evidence ref. Session snapshots are not authority to bypass current grants. A generic PATCH cannot clear care state; admin uses the audited canonical clearance operation and the same evidence/repair-or-resolution guard.

## Browser, replay, and audit controls

ADR0039 narrows the database credit-engine boundary: lintel_app can read internal credit/refund facts but cannot INSERT payment_credit, credit_application, credit_refund or credit_refund_part, or execute the apply/refund/settle mutators. Four existing entry triggers execute as the isolated NOLOGIN lintel_ledger_writer with a fixed public,pg_temp search path and only the necessary read/write/sequence grants. The four trigger functions also reject a noncanonical trigger table and their EXECUTE privilege is removed from PUBLIC/lintel_app to prevent foreign attachments. This is an internal SQL owner, not a fourth application role, and it is not granted to the app. Payout remains a scoped staff insert. Stable space/property parent legs and bill ancestry guards protect retained scope; reversal checks hold bill locks and require the canonical offsets at commit. Existing audit, money and history append-only controls remain.

Unsafe session requests require exact Origin and X-CSRF-Token; login has exact Origin without a pre-existing token. No wildcard CORS. JSON request bodies are strict and capped at 256 KiB; file refs do not allow remote URL fetching. Offset page/limit (maximum 100), stable ordering and response headers follow the contract. CSP restricts resources to the approved origin with no unsafe-inline; nosniff, no-referrer, same-origin COOP, X-Frame-Options DENY, no-store on /v1 and HSTS at TLS follow C03.

Audit app privileges are INSERT/SELECT only, with UPDATE/DELETE trigger and TRUNCATE revoked. Redact passwords, credential hashes, raw session/CSRF tokens, cookies and full personal-data bodies. Domain replay facts contain route/key/request fingerprints and original minimal result IDs only; auth/session/password bodies do not use that store. Its unique index conflict rolls back all business writes. Replays run current authorization first, and failed auth/validation is not a successful cached mutation.

ADR0040/migration 026 narrows allocation_rule writes to SELECT/INSERT and UPDATE of rule_name, method, params, is_active and updated_at. DELETE and identity/scope UPDATE fail at privilege checking before a row lock can conflict with billing's configuration lock and allocation foreign key. Rule row-locking callers still acquire the configuration lock first. The migration owner is privileged and follows the same protocol for controlled corrections.

## Threat and verification map

| Threat / OWASP area | Control | Required evidence |
|---|---|---|
| Spoofing / A07 identity | Fixed password/session lifecycle, dummy unknown-user hash and limits | Policy, lockout, cookie/session tests |
| Tampering / A01 access | Scope in SQL, strict secondary-ID/evidence checks | Four cases per role plus SQL zero-change probe |
| Repudiation / A09 logging | Atomic append-only redacted audit | Trigger/privilege and rollback outputs |
| Information disclosure / A01/A02 | Out-of-scope404, private refs, no-store/TLS, secret containment | Cross-scope HTTP/SQL/blob tests and bundle/log inspection |
| Denial / A04/A05 | Source rate buckets and capped hashes/body size | RATE_LIMITED plus Retry-After; no writes on429 |
| Elevation / A01 | Tenant filing allowlist, admin-only user/audit, LAST_ADMIN | Escalation matrix and last-admin 409 |
| Injection / A03 | Parameterized Drizzle/SQL; escaped React output; no HTML injection | Binding review and malicious input/output cases |
| Dependencies / A06/A08 | Pinned tooling, reviewed updates and reproducible lockfiles | Install/check evidence; no bumps48h before defense |
| Forged remote fetch / A10 | Opaque locally resolved evidence refs, no arbitrary URL fetch | URL/path traversal rejected with no private data |

## Personal data and retention

| Element | Storage / purpose | Prototype handling |
|---|---|---|
| Tenant name/contact | tenant, occupancy and billing identity | Synthetic fixtures; optional contacts; scoped DTOs |
| User email/credential | app_user, login and role | Synthetic accounts; password hash never in DTO/audit |
| Session and IP fingerprint | sessions/audit, auth and abuse controls | Token hashes only; IP_HASH_SALT in ignored env |
| Money tied to tenant | immutable bill/payment/deposit history | Scoped statements; synthetic values |
| Condition/photo evidence | care rows and private EVIDENCE_ROOT | Optional synthetic refs; current scope on reads/attachments |
| Audit and replay metadata | audit_log, transaction accountability | Redacted snapshots and minimal replay facts |

Course/prototype purpose is the basis for synthetic fixture processing; no claim of consent or legal basis for actual rental data is invented. Retain grading evidence/history through grade and project closure, then remove synthetic private blobs/backups through the close procedure. A real deployment's retention and lawful-basis policy is a separate decision. RA10173 notes are a course security/privacy mapping, not a claim of legal certification.

Leak procedure: stop the affected access path, revoke impacted sessions/credentials as applicable, preserve the redacted evidence, record scope and timeline with Carl, and follow actual instructor/institution directions. No peer-switch/HMAC rotation exists. Secrets remain env-only; .env.example has placeholders. Planned controls are verified in G2-G4; this document alone proves none of them.

## Public registration and recovery policy (BE-L7 and BE-L8; proposed review pending)

Public self-registration (`POST /v1/auth/register`) and self-service password recovery (`POST /v1/auth/forgot-password`) extend the original admin-provisioned account policy and require reviewer and project-lead approval before production lock:

- Only `landlord` and `tenant` roles may self-register; `admin` registration is prohibited publicly and remains restricted to existing administrators via `POST /v1/auth/users` and `PATCH /v1/auth/users/{id}`. `LAST_ADMIN` protection and session revocation on role/status/grant changes remain intact.
- Self-registered landlords start `active` with zero `user_property_access` grants and cannot read or modify any property until an administrator grants access.
- Self-registered tenants start `disabled` with `tenant_id = NULL` (`ck_app_user_tenant_scope`, migration 029). No `tenant` row is created or claimed automatically; an administrator must link an existing `tenantCode` and activate the account via `PATCH /v1/auth/users/{id}`. Active tenant accounts continue to require `tenant_id IS NOT NULL` at the database level.
- `POST /v1/auth/forgot-password` returns a uniform `200` response for active, disabled, and nonexistent emails, enforces per-IP and per-email rate limits, stores only the SHA-256 hash of a 256-bit 15-minute single-use token (overwriting superseded tokens), never logs or returns raw tokens, and leaves existing live sessions intact until `POST /v1/auth/password-reset` succeeds and revokes all sessions.

## Implementation status

The shared core in app/core (README there) implements: argon2id with the locked parameters and two in-flight hashes; login with dummy-hash verification, uniform INVALID_CREDENTIALS, lockout with Retry-After and rehash; hashed session and CSRF storage; dev/production cookie names and attributes; idle/absolute expiry, five live sessions with audited eviction, carried-cookie rotation with the 60-second grace and uniform SESSION_INVALID; exact Origin and CSRF checks; role guards from contracts/routes.json; current grant scope and a same-statement staff predicate; the header set; the 262144-byte cap; redacted append-only audit as lintel_app; and the SR-27 replay store. Values the vendored sources do not state (exact CSP text, HSTS max-age, revoke_reason values, the CSRF derivation and the lockout window source) are recorded as reviewable choices in app/README.md. Admin user/grant routes (core/admin-routes.ts) add the LAST_ADMIN guard with locked active-admin rows, session revocation on role/status/grant change and the users/grants bucket. The worker (app/worker.ts) runs the five-minute session cleanup in batches of 500 with an audit row per non-empty batch. User, grant and property creation answer a duplicate unique key with 409 DUPLICATE_RESOURCE naming only the field, and user creation enforces the BR-AUTH-07 policy against the bundled SecLists top-10,000 list (core/password-policy.ts; contract 1.1.0). Password change logs out everywhere and issues a fresh session (BR-AUTH-09); the admin reset issues a hashed 256-bit one-time token with a 15-minute TTL and revokes the target's sessions when it is issued, and the token reset is single use (BR-AUTH-10; CK ruling 2026-10-17). Renewal rotation after 60 minutes sends a fresh cookie on the next authenticated response without extending the absolute lifetime, and the client re-reads the CSRF token from GET /v1/auth/me (CK ruling 2026-10-17). The remaining route buckets, the four-case role matrix and evidence storage remain pending.

Sources: frozen C03 section4.2 and C06 section7; live [NFR register](../01-requirements/nfr.md), [rulings](../02-data/schema-rulings.md), [RACI](../00-pm/raci.md), and [test plan](../07-testing/test-plan.md).
