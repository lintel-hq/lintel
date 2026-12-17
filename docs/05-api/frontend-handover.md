# Frontend API Integration Handover (BE-L7, BE-L8, BE-L9)

Contract version: `1.19.0` (`contracts/openapi.yaml`, `contracts/routes.json`, `contracts/zod/index.ts`).

To regenerate frontend contract types in `web/` (frontend team action; `web/` is untouched by this backend branch):

```bash
npm --prefix web run contract:generate
npm --prefix web run contract:check
```

## Shared Wire Rules

- **Base URL:** Same-origin `/v1/...`
- **Authentication:** `HttpOnly`, `SameSite=Strict` session cookie (`rt_session_dev` locally, `__Host-rt_session` in production).
- **Required headers on mutations (`POST`, `PATCH`, `DELETE`):**
  - `Origin`: exact `APP_ORIGIN` (required on all mutating routes, including public auth mutations).
  - `X-CSRF-Token`: required on authenticated mutations (obtained from `POST /v1/auth/login` or `GET /v1/auth/me`; re-read from `GET /v1/auth/me` after 60-minute session renewal rotation).
  - `Idempotency-Key`: required on domain mutations marked `Idempotent: yes` below (unique UUID per logical action; same key + same body replays `200 DUPLICATE_IGNORED`, same key + changed body returns `422 KEY_REUSE`).
- **Errors:** RFC 9457 `application/problem+json` (`{ type, title, status, detail, instance, code, retryable, rule?, details?: [{ path, message }] }`).
- **Pagination:** Offset `page` (default `1`, min `1`) and `limit` (default `20`, `1..100`). Responses return `{ items, page, limit, total }` plus `Link` and `X-Total-Count` headers.

---

## 1. Sign Up (BE-L7)

### `POST /v1/auth/register`

- **Roles:** Public (no session cookie, no `X-CSRF-Token`, no `Idempotency-Key`; requires `Origin`).
- **Rate limit:** `10` requests / `15` minutes per client IP (`429 RATE_LIMITED` with `Retry-After`).
- **Request (`RegisterUser`, strict object):**
  ```json
  {
    "fullName": "Maria Clara",
    "email": "maria.clara@example.test",
    "role": "tenant",
    "password": "minimum-12-char-passphrase",
    "confirmPassword": "minimum-12-char-passphrase"
  }
  ```
- **Validation rules:**
  - `fullName`: required, `1..160` chars, non-blank after trim.
  - `email`: valid email, normalized lowercase; unique across `app_user` (`citext`).
  - `role`: `"landlord"` or `"tenant"` only (`"admin"` is rejected with `400 INVALID_INPUT`).
  - `password`: `12..128` chars, must pass `BR-AUTH-07` policy (not equal to email, not in SecLists top-10,000 common passwords).
  - `confirmPassword`: optional; if sent, must equal `password`.
  - Unknown fields (`status`, `tenantCode`, `propertyCodes`, etc.) are rejected with `400 INVALID_INPUT`.
- **Success (`201 RegisterResult`):**
  ```json
  {
    "userId": "uuid",
    "role": "tenant",
    "status": "disabled",
    "activationRequired": true,
    "message": "Account created. An administrator must link your tenant record and activate your account before sign-in."
  }
  ```
- **Activation & Linking Policy:**
  - **Landlord (`status: "active"`, `activationRequired: false`):** Can sign in immediately via `POST /v1/auth/login`, starts with `propertyScope: { kind: "properties", propertyCodes: [] }`, and sees zero properties until an admin grants access via `POST /v1/auth/users/{id}/property-grants`.
  - **Tenant (`status: "disabled"`, `activationRequired: true`):** Cannot sign in yet (`401 INVALID_CREDENTIALS`). No `tenant` row is auto-created or claimed. An admin must link an existing `tenantCode` and activate the account in one call: `PATCH /v1/auth/users/{id}` with `{ "role": "tenant", "tenantCode": "T-0001", "status": "active" }`.
- **Error codes:** `400 INVALID_INPUT`, `403 CSRF_ORIGIN`, `409 DUPLICATE_RESOURCE` (`details: [{ path: "email", message: "Already exists" }]`), `429 RATE_LIMITED`.

---

## 2. Forgot Password and Password Reset (BE-L8)

### `POST /v1/auth/forgot-password`

- **Roles:** Public (requires `Origin`, no CSRF/Idempotency).
- **Rate limits:** `10` requests / `15` min per client IP (`429 RATE_LIMITED`); `3` emails / `15` min per normalized email (silently suppressed to prevent account enumeration).
- **Request (`ForgotPassword`):** `{ "email": "user@example.test" }`
- **Success (`200 ForgotPasswordResult`, uniform for existing, disabled, and nonexistent accounts):**
  ```json
  {
    "accepted": true,
    "message": "If an account matches that email address, password reset instructions have been sent."
  }
  ```
- **Behavior:** Generates a 256-bit single-use token (15-minute TTL, SHA-256 stored, overwrites any previous unused token), emails `${APP_ORIGIN}${PASSWORD_RESET_PATH}?token=<rawToken>` via SMTP, never exposes the raw token in the HTTP response or logs, and does **not** revoke existing sessions until reset completes.

### `POST /v1/auth/password-reset`

- **Roles:** Public (requires `Origin`). Rate limit: `20` / `15` min per client IP.
- **Frontend flow:** Extract the `token` query parameter from the reset URL (`${APP_ORIGIN}${PASSWORD_RESET_PATH}?token=<token>`), collect `newPassword` from the user, and submit both to `POST /v1/auth/password-reset`.
- **Request (`PasswordReset`):** `{ "token": "<token-from-email-or-admin>", "newPassword": "new-12-char-passphrase" }`
- **Success (`200 MutationResult`):** `{ "resultId": "<userId>", "resource": "user", "code": "UPDATED" }`
- **Behavior:** Single-use atomic token consumption, enforces `BR-AUTH-07` password policy, clears lockout (`failed_login_count = 0`, `locked_until = NULL`), and revokes all live sessions (`revoke_reason = "password_reset"`).
- **Error codes:** `400 INVALID_INPUT`, `401 INVALID_CREDENTIALS` (invalid, expired, superseded, or already-used token), `429 RATE_LIMITED`.

### Email Configuration (Operations / Deployment)

Configure in environment (placeholders in `.env.example`, never commit real credentials):
- `SMTP_HOST`, `SMTP_PORT` (default `587`), `SMTP_SECURE` (`true` for implicit TLS on `465`; `false` requires `STARTTLS` upgrade with certificate validation `rejectUnauthorized: true`), `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `PASSWORD_RESET_PATH` (default `/forgot-password`, joined with trusted `APP_ORIGIN`). Delivery enforces a bounded `10s` connection/total timeout and never logs credentials or reset tokens.

---

## 3. Stay Management (BE-L9)

| Endpoint | Roles | Headers | Query / Request | Success | Key Error Codes |
|---|---|---|---|---|---|
| `GET /v1/tenancies` | `admin`, `landlord` | Session | `TenancyQuery`: `page`, `limit`, `propertyCode?`, `unitCode?`, `status?` (`active`\|`ended`\|`cancelled`) | `200 TenancyPage` | `400`, `401`, `403` |
| `GET /v1/tenancies/{id}` | `admin`, `landlord` | Session | Path `id` = `tenancyCode` (`PublicCode`) | `200 Tenancy` | `401`, `403`, `404` |
| `POST /v1/tenancies` | `admin`, `landlord` | `Origin`, `X-CSRF-Token`, `Idempotency-Key` | `CreateTenancy`: `tenancyCode`, `tenantCode`, `rateCode`, `space` (`SpaceRef`), `moveIn`, `expectedMoveOut?`, `depositAmountCentavos`, `currency: "PHP"` | `201 MutationResult` | `400`, `404`, `409` (`DUPLICATE_RESOURCE`, `CAPACITY_EXCEEDED`, `OVERLAP_REJECTED`, `SPACE_RESTRICTED`), `422` |
| `POST /v1/tenancies/{id}/transfer` | `admin`, `landlord` | `Origin`, `X-CSRF-Token`, `Idempotency-Key` | `TransferTenancy`: `newTenancyCode`, `rateCode`, `space` (`SpaceRef`), `transferDate`, `expectedMoveOut?`, `depositAmountCentavos?`, `currency?` | `201 MutationResult` | `400`, `404`, `409` (`ALREADY_ENDED`, `CAPACITY_EXCEEDED`, `OVERLAP_REJECTED`, `SPACE_RESTRICTED`, `DUPLICATE_RESOURCE`), `422` |
| `POST /v1/tenancies/{id}/close` | `admin`, `landlord` | `Origin`, `X-CSRF-Token`, `Idempotency-Key` | `CloseTenancy`: `moveOut`, `billingCycleCode` | `200 MutationResult` | `400`, `404`, `409` (`ALREADY_ENDED`), `422` |
| `GET /v1/tenancies/{id}/history` | `admin`, `landlord` | Session | `HistoryQuery`: `page`, `limit`, `from?`, `to?` (`DateTime`) | `200 OccupancyHistoryPage` | `400`, `401`, `403`, `404` |

Note: `AssignStayDialog` currently captures `tenantName` and `email`; in the backend contract, register the tenant first via `POST /v1/tenants` (returning `tenantCode`) and pass `tenancyCode`, `tenantCode`, `rateCode`, `space`, `moveIn`, `depositAmountCentavos`, and `currency: "PHP"` to `POST /v1/tenancies`.

---

## 4. Billing Runs (BE-L9)

| Endpoint | Roles | Headers | Query / Request | Success | Key Error Codes |
|---|---|---|---|---|---|
| `GET /v1/billing/cycles` | `admin`, `landlord` | Session | `CycleQuery`: `page`, `limit`, `propertyCode?`, `status?` (`open`\|`posted`\|`reversed`) | `200 BillingCyclePage` | `400`, `401`, `403` |
| `GET /v1/billing/runs` | `admin`, `landlord` | Session | `RunQuery`: `page`, `limit`, `propertyCode?` | `200 BillingRunPage` | `400`, `401`, `403` |
| `GET /v1/billing/runs/{id}` | `admin`, `landlord` | Session | Path `id` = `cycleCode` | `200 BillingRun` | `401`, `403`, `404` |
| `POST /v1/billing/runs` | `admin`, `landlord` | `Origin`, `X-CSRF-Token`, `Idempotency-Key` | `PostBillingRun`: `{ "cycleCode": "CYC-..." }` (rate limit: `5/min`) | `201 MutationResult` (or `200` on replay) | `400`, `404`, `409`, `422` (`UNPROCESSABLE`), `429` |
| `POST /v1/billing/runs/{id}/reversal` | `admin`, `landlord` | `Origin`, `X-CSRF-Token`, `Idempotency-Key` | `BillingRunReversal`: `{ "reason": "..." }` | `200 MutationResult` | `400`, `404`, `409` (`ALREADY_PAID`), `422` |

---

## 5. Admin Users, Property Grants, and Audit Log (BE-L9)

All endpoints below are **`admin` only** (`403 FORBIDDEN_ROLE` for `landlord`/`tenant`). Rate limit: `20/min` per admin for user/grant routes.

| Endpoint | Headers | Query / Request | Success | Key Error Codes |
|---|---|---|---|---|
| `GET /v1/auth/users` | Session | `PageQuery`: `page`, `limit` | `200 UserPage` | `400`, `401`, `403`, `429` |
| `POST /v1/auth/users` | `Origin`, `X-CSRF-Token` | `CreateUser`: `{ email, password, role: "admin"\|"landlord" }` or `{ email, password, role: "tenant", tenantCode }` | `201 MutationResult` | `400`, `404`, `409` (`DUPLICATE_RESOURCE`), `429` |
| `PATCH /v1/auth/users/{id}` | `Origin`, `X-CSRF-Token`, `Idempotency-Key` | `PatchUser`: `{ status }` or `{ role: "admin"\|"landlord", status? }` or `{ role: "tenant", tenantCode, status? }` | `200 MutationResult` | `400`, `404`, `409` (`LAST_ADMIN`), `422`, `429` |
| `POST /v1/auth/users/{id}/password-reset` | `Origin`, `X-CSRF-Token` | No body; revokes target's live sessions immediately | `200 PasswordResetResult` (`{ userId, resetToken, expiresAt }`) | `400`, `404`, `429` |
| `GET /v1/auth/users/{id}/property-grants` | Session | `PageQuery`: `page`, `limit` | `200 PropertyGrantPage` | `400`, `404`, `429` |
| `POST /v1/auth/users/{id}/property-grants` | `Origin`, `X-CSRF-Token`, `Idempotency-Key` | `GrantProperty`: `{ "propertyCode": "PROP-..." }` (revokes target sessions) | `201 MutationResult` | `400`, `404`, `409` (`DUPLICATE_RESOURCE`), `429` |
| `DELETE /v1/auth/users/{id}/property-grants/{propertyCode}` | `Origin`, `X-CSRF-Token`, `Idempotency-Key` | No body (revokes target sessions) | `200 MutationResult` | `400`, `404`, `429` |
| `GET /v1/audit-log` | Session | `AuditQuery`: `page`, `limit`, `from?` (`DateTime`), `to?` (`DateTime`), `actorId?` (`UUID`) | `200 AuditPage` | `400`, `401`, `403` |
