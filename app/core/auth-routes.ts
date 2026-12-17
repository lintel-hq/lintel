// Session login, logout, self read, self change and token reset (FR-008;
// BR-AUTH-07/08/09/10/11/12/13/14; NFR-SEC-001/002/005). Auth events are single
// post-commit audit rows and use their own lifecycle, never the domain
// Idempotency-Key store (SR-27).
//
// PATCH /v1/auth/me (BR-AUTH-09): the current password is verified first; a new
// password passes the BR-AUTH-07 policy against the resulting email, then every
// live session of the user is revoked and a fresh session is issued in the same
// transaction (Set-Cookie on the response; the client re-reads csrfToken from
// GET /v1/auth/me). POST /v1/auth/password-reset consumes an admin-issued
// one-time token (BR-AUTH-10, 15-minute TTL); the target's sessions were
// already revoked when the token was issued (CK ruling 2026-10-17).
//
// ADR0020 D10: a new password equal to the current one is 400 on newPassword;
// a self password change clears any pending reset token; a wrong current
// password counts toward the BR-AUTH-08 lockout and a locked account answers
// 429 ACCOUNT_LOCKED on PATCH /v1/auth/me; using a reset token revokes every
// live session and clears failed_login_count and locked_until. Published
// buckets: POST /v1/auth/password-reset 20 per 15 minutes per client IP and
// PATCH /v1/auth/me 20 per 15 minutes per user (NFR-SEC-005).
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { writeAudit } from './audit.ts';
import { csrfTokenFor, ipFingerprint, newResetToken, sha256Hex } from './crypto.ts';
import { mount, readBody, respond, sessionTokenFrom, type Deps, type Env } from './http.ts';
import { dummyHash, hashPassword, needsRehash, verifyPassword } from './password.ts';
import { problems } from './problem.ts';
import { assertPasswordPolicy } from './password-policy.ts';
import { LOCKOUT, RATE_LIMITS, lockoutDurationMs } from './rate-limit.ts';
import { currentScope, type Role } from './scope.ts';
import { REVOKE, RESET_TOKEN_TTL_MINUTES, authenticateToken, clearedSessionCookie, issueSession, revokeSession, revokeUserSessions, sessionCookie } from './session.ts';

interface LoginBody { email: string; password: string }
interface RegisterBody { fullName: string; email: string; role: 'landlord' | 'tenant'; password: string; confirmPassword?: string }
interface ForgotPasswordBody { email: string }
interface PatchMeBody { currentPassword: string; email?: string; newPassword?: string }
interface PasswordResetBody { token: string; newPassword: string }

const FORGOT_PASSWORD_MESSAGE = 'If an account matches that email address, password reset instructions have been sent.';
const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

type UserRow = {
  id: string; email: string; password_hash: string; role: Role; tenant_id: string | null; status: string;
  failed_login_count: number; locked_seconds: number | null; created_at: string; tenant_code: string | null;
};

function userDto(u: { id: string; email: string; role: Role; status: string; tenantCode: string | null; createdAt: string }) {
  return { id: u.id, email: u.email, role: u.role, status: u.status, tenantCode: u.tenantCode, createdAt: u.createdAt };
}

export function mountAuthRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps.database;
  const { production, sessionSecret, ipHashSalt } = deps.config;

  mount(app, deps, 'POST', '/v1/auth/login', async c => {
    const ip = deps.clientIp(c);
    const ipHash = ipFingerprint(ip, ipHashSalt);
    const bucket = deps.limiter.hit('loginIp', ipHash ?? 'unknown', RATE_LIMITS.loginIp);
    if (!bucket.ok) throw problems.rateLimited(bucket.retryAfterSeconds);
    const body = await readBody<LoginBody>(c);

    const found = await db.execute<UserRow>(sql`
      SELECT u.id, u.email::text AS email, u.password_hash, u.role, u.tenant_id::text AS tenant_id, u.status, u.failed_login_count,
             CASE WHEN u.locked_until > now() THEN ceil(extract(epoch FROM u.locked_until - now()))::int END AS locked_seconds,
             to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at, t.tenant_code
      FROM app_user u LEFT JOIN tenant t ON t.tenant_id = u.tenant_id
      WHERE u.email = ${body.email}`);
    const user = found.rows[0];
    if (user?.locked_seconds) throw problems.accountLocked(user.locked_seconds);

    const ok = await verifyPassword(user?.password_hash ?? await dummyHash(), body.password);
    if (!user || !ok || user.status !== 'active') {
      if (user) await recordFailure(user.id, ipHash);
      throw problems.invalidCredentials();
    }

    const carriedToken = sessionTokenFrom(c, production);
    const carried = carriedToken ? await authenticateToken(db, carriedToken) : null;
    const tenantId = user.tenant_id === null ? null : BigInt(user.tenant_id);
    const scope = await currentScope(db, { id: user.id, role: user.role, tenantId });
    const rehash = needsRehash(user.password_hash) ? await hashPassword(body.password) : null;

    const issued = await db.transaction(async tx => {
      if (carried?.live) await revokeSession(tx, carried.sessionId, REVOKE.rotated);
      await tx.execute(sql`
        UPDATE app_user SET failed_login_count = 0, locked_until = NULL, last_login_at = now(), updated_at = now()
          ${rehash ? sql`, password_hash = ${rehash}` : sql``}
        WHERE id = ${user.id}`);
      return issueSession(tx, sessionSecret, {
        userId: user.id, role: user.role, scope, userAgent: c.req.header('User-Agent')?.slice(0, 512) ?? null, ipHash,
        rotatedFrom: carried?.live && carried.userId === user.id ? carried.sessionId : null,
      });
    });
    // Post-commit single auth rows (BR-AUTH-16).
    await writeAudit(db, { actorType: 'user', actorId: user.id, actorRole: user.role, sessionId: issued.id, action: 'LOGIN',
      targetType: 'app_user', targetId: user.id, ipHash, meta: { rotated: Boolean(carried?.live), rehashed: rehash !== null } });
    for (const evicted of issued.evicted) {
      await writeAudit(db, { actorType: 'system', actorId: null, action: 'SESSION_EVICTED', targetType: 'sessions', targetId: evicted,
        meta: { reason: REVOKE.evicted, userId: user.id } });
    }

    return respond(c, {
      user: userDto({ id: user.id, email: user.email, role: user.role, status: user.status, tenantCode: user.tenant_code, createdAt: user.created_at }),
      propertyScope: scope,
      csrfToken: issued.csrfToken,
    }, 200, { 'Set-Cookie': sessionCookie(production, issued.token) });
  });

  // BE-L7: Public self-registration for landlord and tenant accounts only.
  // Admin registration is rejected by strict Zod schema (role IN ('landlord','tenant')).
  // Landlords activate immediately with zero property grants (admin grants access later).
  // Tenants register as disabled with tenant_id = NULL until an admin links their
  // existing tenant record and activates them via PATCH /v1/auth/users/{id}.
  mount(app, deps, 'POST', '/v1/auth/register', async c => {
    const ipHash = ipFingerprint(deps.clientIp(c), ipHashSalt);
    const bucket = deps.limiter.hit('registerIp', ipHash ?? 'unknown', RATE_LIMITS.registerIp);
    if (!bucket.ok) throw problems.rateLimited(bucket.retryAfterSeconds);
    const body = await readBody<RegisterBody>(c);
    const fullName = body.fullName.trim();
    if (!fullName) {
      throw problems.invalidInput('Full name must not be blank.', [{ path: 'fullName', message: 'Must not be blank' }]);
    }
    const normalizedEmail = body.email.trim().toLowerCase();
    if (body.confirmPassword !== undefined && body.confirmPassword !== body.password) {
      throw problems.invalidInput('Passwords do not match.', [{ path: 'confirmPassword', message: 'Passwords do not match' }]);
    }
    assertPasswordPolicy(body.password, normalizedEmail, 'password');

    const passwordHash = await hashPassword(body.password);
    const id = randomUUID();
    const status: 'active' | 'disabled' = body.role === 'landlord' ? 'active' : 'disabled';
    const activationRequired = status === 'disabled';

    await db.transaction(async tx => {
      const inserted = await tx.execute<{ id: string }>(sql`
        INSERT INTO app_user (id, full_name, email, password_hash, role, tenant_id, status)
        VALUES (${id}, ${fullName}, ${normalizedEmail}, ${passwordHash}, ${body.role}, NULL, ${status})
        ON CONFLICT (email) DO NOTHING
        RETURNING id`);
      if (!inserted.rows.length) {
        throw problems.duplicate('email', 'A user with this email already exists.');
      }
      await writeAudit(tx, {
        actorType: 'user',
        actorId: id,
        actorRole: body.role,
        action: 'USER_REGISTER',
        targetType: 'app_user',
        targetId: id,
        ipHash,
        before: null,
        after: { role: body.role, status },
        meta: { activationRequired },
      });
    });

    const message = activationRequired
      ? 'Account created. An administrator must link your tenant record and activate your account before sign-in.'
      : 'Account created. You can sign in now; an administrator must grant property access before property data is visible.';
    return respond(c, { userId: id, role: body.role, status, activationRequired, message }, 201);
  });

  // BE-L8: Public password recovery request. Returns a uniform 200 response for
  // existing active, disabled, and nonexistent emails to prevent account enumeration.
  // Does not revoke existing sessions before the reset token is actually consumed.
  mount(app, deps, 'POST', '/v1/auth/forgot-password', async c => {
    const ipHash = ipFingerprint(deps.clientIp(c), ipHashSalt);
    const ipBucket = deps.limiter.hit('forgotPasswordIp', ipHash ?? 'unknown', RATE_LIMITS.forgotPasswordIp);
    if (!ipBucket.ok) throw problems.rateLimited(ipBucket.retryAfterSeconds);
    const body = await readBody<ForgotPasswordBody>(c);
    const normalizedEmail = body.email.trim().toLowerCase();

    const emailBucket = deps.limiter.hit('forgotPasswordEmail', normalizedEmail, RATE_LIMITS.forgotPasswordEmail);
    if (emailBucket.ok) {
      const found = await db.execute<{ id: string; email: string; role: Role; status: string }>(sql`
        SELECT id, email::text AS email, role, status
        FROM app_user WHERE email = ${normalizedEmail}`);
      const user = found.rows[0];
      if (user && user.status === 'active') {
        const token = newResetToken();
        const updated = await db.execute<{ expires_at: string }>(sql`
          UPDATE app_user
          SET reset_token_hash = ${sha256Hex(token)},
              reset_expires_at = now() + make_interval(mins => ${RESET_TOKEN_TTL_MINUTES}),
              updated_at = now()
          WHERE id = ${user.id} AND status = 'active'
          RETURNING to_char(reset_expires_at AT TIME ZONE 'UTC', ${sql.raw(ISO)}) AS expires_at`);
        const expiresAt = updated.rows[0]?.expires_at;
        if (expiresAt) {
          const resetPath = deps.config.mail?.resetPath ?? '/forgot-password';
          const resetUrl = `${deps.config.appOrigin}${resetPath}?token=${encodeURIComponent(token)}`;
          let delivered = false;
          try {
            await deps.mailer.sendPasswordReset({ to: user.email, resetUrl, expiresAt });
            delivered = true;
          } catch {
            // Never log raw token, credentials or email PII; still return uniform 200.
            delivered = false;
          }
          await writeAudit(db, {
            actorType: 'user',
            actorId: user.id,
            actorRole: user.role,
            action: 'PASSWORD_RESET_REQUEST',
            targetType: 'app_user',
            targetId: user.id,
            ipHash,
            meta: { delivered, ttlMinutes: RESET_TOKEN_TTL_MINUTES },
          });
        }
      }
    }

    return respond(c, { accepted: true, message: FORGOT_PASSWORD_MESSAGE }, 200);
  });

  mount(app, deps, 'POST', '/v1/auth/logout', async c => {
    const actor = c.get('actor');
    const user = c.get('sessionUser');
    if (user.live) await revokeSession(db, actor.sessionId, REVOKE.logout);
    await writeAudit(db, { actorType: 'user', actorId: actor.userId, actorRole: actor.role, sessionId: actor.sessionId, action: 'LOGOUT',
      targetType: 'sessions', targetId: actor.sessionId, ipHash: ipFingerprint(deps.clientIp(c), ipHashSalt) });
    return new Response(null, { status: 204, headers: { 'Set-Cookie': clearedSessionCookie(production) } });
  });

  mount(app, deps, 'GET', '/v1/auth/me', async c => {
    const actor = c.get('actor');
    const user = c.get('sessionUser');
    const scope = await currentScope(db, { id: actor.userId, role: actor.role, tenantId: actor.tenantId });
    const tenantCode = scope.kind === 'self' ? scope.tenantCode : null;
    return respond(c, {
      user: userDto({ id: user.userId, email: user.email, role: user.role, status: user.status, tenantCode, createdAt: user.createdAt }),
      propertyScope: scope,
      csrfToken: csrfTokenFor(c.get('sessionToken'), sessionSecret),
    });
  });

  mount(app, deps, 'PATCH', '/v1/auth/me', async c => {
    const actor = c.get('actor');
    const bucket = deps.limiter.hit('selfChange', actor.userId, RATE_LIMITS.selfChange);
    if (!bucket.ok) throw problems.rateLimited(bucket.retryAfterSeconds);
    const body = await readBody<PatchMeBody>(c);
    const ipHash = ipFingerprint(deps.clientIp(c), ipHashSalt);
    const stored = await db.execute<{ email: string; password_hash: string; locked_seconds: number | null }>(sql`
      SELECT email::text AS email, password_hash,
             CASE WHEN locked_until > now() THEN ceil(extract(epoch FROM locked_until - now()))::int END AS locked_seconds
      FROM app_user WHERE id = ${actor.userId}`);
    const current = stored.rows[0];
    if (!current) throw problems.sessionInvalid();
    if (current.locked_seconds) throw problems.accountLocked(current.locked_seconds);
    if (!await verifyPassword(current.password_hash, body.currentPassword)) {
      await recordFailure(actor.userId, ipHash, { action: 'CURRENT_PASSWORD_FAILURE', actorId: actor.userId, actorRole: actor.role, sessionId: actor.sessionId });
      throw problems.invalidCredentials();
    }
    const emailChanges = body.email !== undefined && body.email.toLowerCase() !== current.email.toLowerCase();
    if (!emailChanges && body.newPassword === undefined) {
      // wire-rules.md: a patch with no meaningful change fails validation.
      throw problems.invalidInput('The patch does not change the account.');
    }
    if (body.newPassword !== undefined && body.newPassword === body.currentPassword) {
      // ADR0020 D10: the current password was verified above, so equality with it is equality with the stored password.
      throw problems.invalidInput('The new password must differ from the current password.', [
        { path: 'newPassword', message: 'New password must differ from the current password.' }]);
    }
    const resultingEmail = emailChanges ? body.email as string : current.email;
    if (body.newPassword !== undefined) assertPasswordPolicy(body.newPassword, resultingEmail, 'newPassword');
    const newHash = body.newPassword === undefined ? null : await hashPassword(body.newPassword);

    const issued = await db.transaction(async tx => {
      if (emailChanges) {
        const clash = await tx.execute(sql`SELECT 1 FROM app_user WHERE email = ${resultingEmail} AND id <> ${actor.userId}`);
        if (clash.rows.length) throw problems.duplicate('email', 'A user with this email already exists.');
      }
      try {
        await tx.execute(sql`
          UPDATE app_user SET email = ${resultingEmail}, updated_at = now()
            ${newHash ? sql`, password_hash = ${newHash}, reset_token_hash = NULL, reset_expires_at = NULL` : sql``}
          WHERE id = ${actor.userId}`);
      } catch (error) {
        // A concurrent writer took the email between the check and the update.
        if (uniqueViolation(error, 'uq_app_user_email')) throw problems.duplicate('email', 'A user with this email already exists.');
        throw error;
      }
      if (!newHash) return null;
      // BR-AUTH-09: log out everywhere, then issue a fresh session.
      const revoked = await revokeUserSessions(tx, actor.userId, REVOKE.passwordChanged);
      const scope = await currentScope(tx, { id: actor.userId, role: actor.role, tenantId: actor.tenantId });
      const session = await issueSession(tx, sessionSecret, {
        userId: actor.userId, role: actor.role, scope, userAgent: c.req.header('User-Agent')?.slice(0, 512) ?? null, ipHash, rotatedFrom: null,
      });
      return { session, revoked };
    });
    // Post-commit single auth row (BR-AUTH-16); no email or credential is stored.
    await writeAudit(db, { actorType: 'user', actorId: actor.userId, actorRole: actor.role, sessionId: issued?.session.id ?? actor.sessionId,
      action: newHash ? 'PASSWORD_CHANGE' : 'EMAIL_CHANGE', targetType: 'app_user', targetId: actor.userId, ipHash,
      meta: { changed: [...(emailChanges ? ['email'] : []), ...(newHash ? ['password'] : [])], revokedSessions: issued?.revoked ?? 0 } });
    return respond(c, { resultId: actor.userId, resource: 'user', code: 'UPDATED' }, 200,
      issued ? { 'Set-Cookie': sessionCookie(production, issued.session.token) } : {});
  });

  mount(app, deps, 'POST', '/v1/auth/password-reset', async c => {
    const ipHash = ipFingerprint(deps.clientIp(c), ipHashSalt);
    const bucket = deps.limiter.hit('passwordResetIp', ipHash ?? 'unknown', RATE_LIMITS.passwordResetIp);
    if (!bucket.ok) throw problems.rateLimited(bucket.retryAfterSeconds);
    const body = await readBody<PasswordResetBody>(c);
    const tokenHash = sha256Hex(body.token);
    const peek = await db.execute<{ id: string; email: string }>(sql`
      SELECT id, email::text AS email FROM app_user
      WHERE reset_token_hash = ${tokenHash} AND reset_expires_at > now() AND status = 'active'`);
    const target = peek.rows[0];
    if (!target) throw problems.invalidCredentials();
    assertPasswordPolicy(body.newPassword, target.email, 'newPassword');
    const newHash = await hashPassword(body.newPassword);
    const { userId, revoked } = await db.transaction(async tx => {
      // Single use: the token is cleared in the same statement that sets the new
      // hash; a concurrent second use finds no row. ADR0020 D10: the same
      // statement clears the lockout, and every live session is revoked.
      const updated = await tx.execute<{ id: string }>(sql`
        UPDATE app_user SET password_hash = ${newHash}, reset_token_hash = NULL, reset_expires_at = NULL,
          failed_login_count = 0, locked_until = NULL, updated_at = now()
        WHERE id = ${target.id} AND reset_token_hash = ${tokenHash} AND reset_expires_at > now() AND status = 'active'
        RETURNING id`);
      if (!updated.rows[0]) throw problems.invalidCredentials();
      const closed = await revokeUserSessions(tx, updated.rows[0].id, REVOKE.passwordReset);
      return { userId: updated.rows[0].id, revoked: closed };
    });
    await writeAudit(db, { actorType: 'user', actorId: userId, action: 'PASSWORD_RESET_COMPLETE', targetType: 'app_user', targetId: userId, ipHash,
      meta: { revokedSessions: revoked } });
    return respond(c, { resultId: userId, resource: 'user', code: 'UPDATED' });
  });

  type FailureSource = { action: 'LOGIN_FAILURE' | 'CURRENT_PASSWORD_FAILURE'; actorId: string | null; actorRole?: Role; sessionId?: string };

  async function recordFailure(userId: string, ipHash: string | null,
    source: FailureSource = { action: 'LOGIN_FAILURE', actorId: null }): Promise<void> {
    await db.transaction(async tx => {
      const counted = await tx.execute<{ failed_login_count: number }>(sql`
        UPDATE app_user SET failed_login_count = failed_login_count + 1, updated_at = now()
        WHERE id = ${userId} RETURNING failed_login_count`);
      await writeAudit(tx, { actorType: 'user', actorId: source.actorId, actorRole: source.actorRole, sessionId: source.sessionId,
        action: source.action, targetType: 'app_user', targetId: userId, ipHash });
      // BR-AUTH-08 counts login failures and, per ADR0020 D10, wrong current passwords on PATCH /v1/auth/me.
      const recent = await tx.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM audit_log
        WHERE target_type = 'app_user' AND target_id = ${userId} AND action IN ('LOGIN_FAILURE', 'CURRENT_PASSWORD_FAILURE')
          AND created_at > now() - make_interval(secs => ${LOCKOUT.windowMs / 1000})`);
      if (recent.rows[0].n >= LOCKOUT.failures) {
        const ms = lockoutDurationMs(counted.rows[0].failed_login_count);
        await tx.execute(sql`UPDATE app_user SET locked_until = now() + make_interval(secs => ${ms / 1000}) WHERE id = ${userId}`);
      }
    });
  }
}

function uniqueViolation(error: unknown, constraint: string): boolean {
  for (let e: unknown = error; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    const pg = e as { code?: string; constraint?: string };
    if (pg.code === '23505' && pg.constraint === constraint) return true;
  }
  return false;
}
