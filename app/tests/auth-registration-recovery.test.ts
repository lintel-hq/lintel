// BE-L7 & BE-L8: Public self-registration (POST /v1/auth/register) and
// self-service password recovery (POST /v1/auth/forgot-password) on real PostgreSQL 16.
// Verifies role restrictions, Argon2id hashing, concurrent email uniqueness,
// rate limiting, admin-only tenant linking & activation, LAST_ADMIN preservation,
// uniform recovery responses, 256-bit single-use reset tokens, session lifecycle,
// fake email transport delivery & failure handling, and zero credential/token leakage.
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schemas } from '../../contracts/zod/index.ts';
import { MailDeliveryError, createMailer, type Mailer, type PasswordResetEmail } from '../core/mailer.ts';
import { verifyPassword } from '../core/password.ts';
import { RATE_LIMITS, RateLimiter } from '../core/rate-limit.ts';
import {
  ORIGIN, authed, count, createUser, ensureProperty, expectProblem, get, harness, login, nextIp, post,
  type Harness, type Session,
} from './helpers.ts';

class FakeMailer implements Mailer {
  readonly configured = true;
  sent: PasswordResetEmail[] = [];
  failNext = false;

  async sendPasswordReset(message: PasswordResetEmail): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('Simulated SMTP transport outage');
    }
    this.sent.push(message);
  }
}

let h: Harness;
let mailer: FakeMailer;
let admin: Session;

const STRONG = 'synthetic long registration passphrase 99';
const STRONG_2 = 'synthetic rotated recovery passphrase 88';
let seq = 0;
const uniqEmail = (prefix: string) => `${prefix}.${process.pid}.${++seq}@example.test`;

function patch(path: string, s: Session, body: unknown): Promise<Response> {
  return Promise.resolve(h.app.request(path, {
    method: 'PATCH',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...authed(s), 'Idempotency-Key': randomUUID() },
    body: JSON.stringify(body),
  }));
}

beforeAll(async () => {
  mailer = new FakeMailer();
  h = harness({ mailer });
  await ensureProperty(h.fixtures, 'PROP-REG-A');
  admin = await login(h, (await createUser(h.fixtures, 'admin')).email);
});

afterAll(async () => { await h.close(); });
beforeEach(() => { h.ip = nextIp(); mailer.failNext = false; });

describe('BE-L7 public self-registration (POST /v1/auth/register)', () => {
  it('registers a landlord as active with Argon2id hash, zero property grants, and safe audit log; can sign in but sees no properties until admin grants', async () => {
    const email = uniqEmail('reg.landlord');
    const res = await post(h, '/v1/auth/register', {
      fullName: 'Maria Clara',
      email: email.toUpperCase(),
      role: 'landlord',
      password: STRONG,
      confirmPassword: STRONG,
    });
    expect(res.status).toBe(201);
    const body = await res.json() as { userId: string; role: string; status: string; activationRequired: boolean; message: string };
    expect(schemas.RegisterResult.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({ role: 'landlord', status: 'active', activationRequired: false });

    const [row] = (await h.fixtures.query(
      'SELECT full_name, email::text AS email, role, status, tenant_id, password_hash FROM app_user WHERE id = $1',
      [body.userId],
    )).rows;
    expect(row).toMatchObject({ full_name: 'Maria Clara', email, role: 'landlord', status: 'active', tenant_id: null });
    expect(row.password_hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(await verifyPassword(row.password_hash, STRONG)).toBe(true);

    // Zero automatic property grants
    expect(await count(h.fixtures, 'SELECT count(*) AS n FROM user_property_access WHERE user_id = $1', [body.userId])).toBe(0);

    // Safe audit row: no password or email PII
    const audits = (await h.fixtures.query(`SELECT action, after_row, meta FROM audit_log WHERE action = 'USER_REGISTER' AND target_id = $1`, [body.userId])).rows;
    expect(audits).toHaveLength(1);
    expect(audits[0].after_row).toEqual({ role: 'landlord', status: 'active' });
    expect(JSON.stringify(audits[0])).not.toContain(STRONG);
    expect(JSON.stringify(audits[0])).not.toContain(email);

    // Can sign in immediately with empty property scope; cannot read existing properties
    const session = await login(h, email, STRONG);
    expect(session.body.propertyScope).toEqual({ kind: 'properties', propertyCodes: [] });
    await expectProblem(await get(h, '/v1/properties/PROP-REG-A/units', { Cookie: session.cookie }), 404, 'NOT_FOUND');

    // Admin grants access -> landlord re-authenticates and sees PROP-REG-A
    const granted = await post(h, `/v1/auth/users/${body.userId}/property-grants`, { propertyCode: 'PROP-REG-A' }, authed(admin, { 'Idempotency-Key': randomUUID() }));
    expect(granted.status).toBe(201);
    const session2 = await login(h, email, STRONG);
    expect(session2.body.propertyScope).toEqual({ kind: 'properties', propertyCodes: ['PROP-REG-A'] });
  });

  it('registers a tenant as disabled with tenant_id NULL (no duplicate tenant row), blocks login until admin links tenantCode and activates', async () => {
    const email = uniqEmail('reg.tenant');
    const tenantsBefore = await count(h.fixtures, 'SELECT count(*) AS n FROM tenant');

    const res = await post(h, '/v1/auth/register', {
      fullName: 'Juan Dela Cruz',
      email,
      role: 'tenant',
      password: STRONG,
      confirmPassword: STRONG,
    });
    expect(res.status).toBe(201);
    const body = await res.json() as { userId: string; role: string; status: string; activationRequired: boolean };
    expect(schemas.RegisterResult.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({ role: 'tenant', status: 'disabled', activationRequired: true });

    // No tenant row created or auto-claimed
    expect(await count(h.fixtures, 'SELECT count(*) AS n FROM tenant')).toBe(tenantsBefore);
    const [row] = (await h.fixtures.query('SELECT role, status, tenant_id, full_name FROM app_user WHERE id = $1', [body.userId])).rows;
    expect(row).toEqual({ role: 'tenant', status: 'disabled', tenant_id: null, full_name: 'Juan Dela Cruz' });

    // Cannot sign in while disabled / unlinked
    await expectProblem(await post(h, '/v1/auth/login', { email, password: STRONG }), 401, 'INVALID_CREDENTIALS');

    // Admin cannot activate tenant without linking a tenantCode
    await expectProblem(await patch(`/v1/auth/users/${body.userId}`, admin, { status: 'active' }), 400, 'INVALID_INPUT');

    // Admin links existing tenant record T-0001 and activates in one atomic PATCH
    const linked = await patch(`/v1/auth/users/${body.userId}`, admin, { role: 'tenant', tenantCode: 'T-0001', status: 'active' });
    expect(linked.status).toBe(200);

    // Now tenant can sign in with self scope on T-0001
    const session = await login(h, email, STRONG);
    expect(session.body.propertyScope).toEqual({ kind: 'self', tenantCode: 'T-0001' });
  });

  it('rejects public admin registration, extra privilege fields, weak/mismatched passwords, blank name, and duplicate emails', async () => {
    const beforeUsers = await count(h.fixtures, 'SELECT count(*) AS n FROM app_user');

    // Public admin registration prohibited
    await expectProblem(await post(h, '/v1/auth/register', {
      fullName: 'Rogue Admin', email: uniqEmail('rogue.admin'), role: 'admin', password: STRONG,
    }), 400, 'INVALID_INPUT');

    // Extra privilege / status / tenantCode fields rejected by strict schema
    for (const extra of [{ status: 'active' }, { tenantCode: 'T-0001' }, { propertyCodes: ['PROP-REG-A'] }, { isAdmin: true }]) {
      await expectProblem(await post(h, '/v1/auth/register', {
        fullName: 'Sneaky User', email: uniqEmail('sneaky'), role: 'tenant', password: STRONG, ...extra,
      }), 400, 'INVALID_INPUT');
    }

    // Blank fullName, weak password, password == email, mismatched confirmPassword
    await expectProblem(await post(h, '/v1/auth/register', {
      fullName: '   ', email: uniqEmail('blank'), role: 'landlord', password: STRONG,
    }), 400, 'INVALID_INPUT');
    await expectProblem(await post(h, '/v1/auth/register', {
      fullName: 'Short Pass', email: uniqEmail('short'), role: 'landlord', password: 'too short',
    }), 400, 'INVALID_INPUT');
    const sameEmail = uniqEmail('samepass');
    await expectProblem(await post(h, '/v1/auth/register', {
      fullName: 'Same Pass', email: sameEmail, role: 'landlord', password: sameEmail,
    }), 400, 'INVALID_INPUT');
    await expectProblem(await post(h, '/v1/auth/register', {
      fullName: 'Mismatch', email: uniqEmail('mismatch'), role: 'landlord', password: STRONG, confirmPassword: STRONG_2,
    }), 400, 'INVALID_INPUT');

    expect(await count(h.fixtures, 'SELECT count(*) AS n FROM app_user')).toBe(beforeUsers);

    // Rotate IP before duplicate-email check so the 10/15min registerIp bucket is fresh
    h.ip = nextIp();

    // Duplicate email (case-insensitive via citext) -> 409 DUPLICATE_RESOURCE
    const dupEmail = uniqEmail('dup.user');
    expect((await post(h, '/v1/auth/register', {
      fullName: 'First', email: dupEmail, role: 'landlord', password: STRONG,
    })).status).toBe(201);
    const dup = await expectProblem(await post(h, '/v1/auth/register', {
      fullName: 'Second', email: dupEmail.toUpperCase(), role: 'tenant', password: STRONG_2,
    }), 409, 'DUPLICATE_RESOURCE');
    expect(dup.details).toEqual([{ path: 'email', message: 'Already exists' }]);
  });

  it('enforces concurrent registration email uniqueness (N=4 -> 1 created, 3 conflict) and per-IP rate limiting', async () => {
    const raceEmail = uniqEmail('race.reg');
    const results = await Promise.all(Array.from({ length: 4 }, (_, i) =>
      post(h, '/v1/auth/register', {
        fullName: `Racer ${i + 1}`, email: raceEmail, role: 'landlord', password: STRONG,
      }),
    ));
    expect(results.map(r => r.status).sort((a, b) => a - b)).toEqual([201, 409, 409, 409]);
    expect(await count(h.fixtures, 'SELECT count(*) AS n FROM app_user WHERE email = $1', [raceEmail])).toBe(1);

    // Rate limit on fresh harness with isolated IP
    const rlHarness = harness({ limiter: new RateLimiter(), mailer });
    try {
      for (let i = 0; i < RATE_LIMITS.registerIp.max; i += 1) {
        const r = await post(rlHarness, '/v1/auth/register', {
          fullName: `RL User ${i}`, email: uniqEmail(`rl.${i}`), role: 'landlord', password: STRONG,
        });
        expect(r.status).toBe(201);
      }
      const blocked = await expectProblem(await post(rlHarness, '/v1/auth/register', {
        fullName: 'Blocked', email: uniqEmail('rl.blocked'), role: 'landlord', password: STRONG,
      }), 429, 'RATE_LIMITED');
      expect(blocked.retryable).toBe(true);
    } finally {
      await rlHarness.close();
    }
  });
});

describe('BE-L8 forgot password and account recovery (POST /v1/auth/forgot-password + /v1/auth/password-reset)', () => {
  it('returns uniform 200 for existing, disabled, and nonexistent emails; delivers 256-bit token via fake transport without revoking live sessions; completes single-use reset and revokes sessions', async () => {
    // Create active landlord and sign in to establish a live session
    const activeEmail = uniqEmail('rec.active');
    const regActive = await post(h, '/v1/auth/register', {
      fullName: 'Recoverable Landlord', email: activeEmail, role: 'landlord', password: STRONG,
    });
    expect(regActive.status).toBe(201);
    const { userId: activeId } = await regActive.json() as { userId: string };
    const liveSession = await login(h, activeEmail, STRONG);

    // Create disabled tenant
    const disabledEmail = uniqEmail('rec.disabled');
    expect((await post(h, '/v1/auth/register', {
      fullName: 'Disabled Tenant', email: disabledEmail, role: 'tenant', password: STRONG,
    })).status).toBe(201);

    mailer.sent = [];

    // 1. Nonexistent email -> uniform 200, no email sent
    const rGhost = await post(h, '/v1/auth/forgot-password', { email: uniqEmail('rec.ghost') });
    expect(rGhost.status).toBe(200);
    const ghostBody = await rGhost.json();
    expect(schemas.ForgotPasswordResult.safeParse(ghostBody).success).toBe(true);
    expect(mailer.sent).toHaveLength(0);

    // 2. Disabled account -> identical uniform 200, no email sent
    const rDisabled = await post(h, '/v1/auth/forgot-password', { email: disabledEmail });
    expect(rDisabled.status).toBe(200);
    expect(await rDisabled.json()).toEqual(ghostBody);
    expect(mailer.sent).toHaveLength(0);

    // 3. Active account -> identical uniform 200, email sent with trusted origin & 256-bit token, no raw token in response or audit
    const rActive = await post(h, '/v1/auth/forgot-password', { email: activeEmail });
    expect(rActive.status).toBe(200);
    const activeBody = await rActive.json();
    expect(activeBody).toEqual(ghostBody);
    expect(mailer.sent).toHaveLength(1);
    const sent1 = mailer.sent[0];
    expect(sent1.to).toBe(activeEmail);
    expect(sent1.resetUrl.startsWith(`${ORIGIN}/forgot-password?token=`)).toBe(true);
    const token1 = new URL(sent1.resetUrl).searchParams.get('token') ?? '';
    expect(token1.length).toBeGreaterThanOrEqual(40);
    expect(JSON.stringify(activeBody)).not.toContain(token1);

    // Verify stored token is hashed (never plaintext) and existing session is STILL live before reset
    const [stored1] = (await h.fixtures.query('SELECT reset_token_hash, reset_expires_at FROM app_user WHERE id = $1', [activeId])).rows;
    expect(stored1.reset_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored1.reset_token_hash).not.toBe(token1);
    expect((await get(h, '/v1/auth/me', { Cookie: liveSession.cookie })).status).toBe(200);

    // Verify audit log never contains raw token or email
    const reqAudits = (await h.fixtures.query(`SELECT action, meta FROM audit_log WHERE action = 'PASSWORD_RESET_REQUEST' AND target_id = $1`, [activeId])).rows;
    expect(reqAudits).toHaveLength(1);
    expect(reqAudits[0].meta).toMatchObject({ delivered: true, ttlMinutes: 15 });
    expect(JSON.stringify(reqAudits[0])).not.toContain(token1);
    expect(JSON.stringify(reqAudits[0])).not.toContain(activeEmail);

    // 4. Issuing a second recovery request supersedes token1
    expect((await post(h, '/v1/auth/forgot-password', { email: activeEmail })).status).toBe(200);
    expect(mailer.sent).toHaveLength(2);
    const token2 = new URL(mailer.sent[1].resetUrl).searchParams.get('token') ?? '';
    expect(token2).not.toBe(token1);
    // Superseded token1 fails
    await expectProblem(await post(h, '/v1/auth/password-reset', { token: token1, newPassword: STRONG_2 }), 401, 'INVALID_CREDENTIALS');

    // 5. Concurrent consumption of token2 (N=4) succeeds exactly once
    const raceReset = await Promise.all(Array.from({ length: 4 }, () =>
      post(h, '/v1/auth/password-reset', { token: token2, newPassword: STRONG_2 }),
    ));
    expect(raceReset.map(r => r.status).sort((a, b) => a - b)).toEqual([200, 401, 401, 401]);

    // 6. After reset: existing live session is revoked, old password fails, new password works
    await expectProblem(await get(h, '/v1/auth/me', { Cookie: liveSession.cookie }), 401, 'SESSION_INVALID');
    await expectProblem(await post(h, '/v1/auth/login', { email: activeEmail, password: STRONG }), 401, 'INVALID_CREDENTIALS');
    const newSession = await login(h, activeEmail, STRONG_2);
    expect(newSession.body.user).toMatchObject({ id: activeId, email: activeEmail });
  });

  it('handles email delivery failure safely, rejects expired tokens, enforces IP rate limit, and preserves admin-issued resets', async () => {
    const email = uniqEmail('rec.fail');
    const reg = await post(h, '/v1/auth/register', {
      fullName: 'Delivery Fail User', email, role: 'landlord', password: STRONG,
    });
    expect(reg.status).toBe(201);
    const { userId } = await reg.json() as { userId: string };

    // Simulated transport failure still returns uniform 200 and records delivered: false in audit
    mailer.failNext = true;
    const res = await post(h, '/v1/auth/forgot-password', { email });
    expect(res.status).toBe(200);
    const audits = (await h.fixtures.query(`SELECT meta FROM audit_log WHERE action = 'PASSWORD_RESET_REQUEST' AND target_id = $1`, [userId])).rows;
    expect(audits[0].meta).toMatchObject({ delivered: false });

    // Expired token is rejected
    mailer.sent = [];
    expect((await post(h, '/v1/auth/forgot-password', { email })).status).toBe(200);
    const expiredToken = new URL(mailer.sent[0].resetUrl).searchParams.get('token') ?? '';
    await h.fixtures.query(`UPDATE app_user SET reset_expires_at = now() - interval '1 second' WHERE id = $1`, [userId]);
    await expectProblem(await post(h, '/v1/auth/password-reset', { token: expiredToken, newPassword: STRONG_2 }), 401, 'INVALID_CREDENTIALS');

    // Admin-initiated password reset still works and revokes sessions immediately
    const live = await login(h, email, STRONG);
    const adminReset = await post(h, `/v1/auth/users/${userId}/password-reset`, undefined, authed(admin));
    expect(adminReset.status).toBe(200);
    const { resetToken } = await adminReset.json() as { resetToken: string };
    await expectProblem(await get(h, '/v1/auth/me', { Cookie: live.cookie }), 401, 'SESSION_INVALID');
    expect((await post(h, '/v1/auth/password-reset', { token: resetToken, newPassword: STRONG_2 })).status).toBe(200);

    // Per-IP rate limit on forgot-password
    const rlHarness = harness({ limiter: new RateLimiter(), mailer });
    try {
      for (let i = 0; i < RATE_LIMITS.forgotPasswordIp.max; i += 1) {
        expect((await post(rlHarness, '/v1/auth/forgot-password', { email: uniqEmail(`fp.${i}`) })).status).toBe(200);
      }
      await expectProblem(await post(rlHarness, '/v1/auth/forgot-password', { email: uniqEmail('fp.over') }), 429, 'RATE_LIMITED');
    } finally {
      await rlHarness.close();
    }
  });

  it('enforces per-email throttling under concurrent recovery bursts and invalidates superseded tokens', async () => {
    const email = uniqEmail('rec.burst');
    expect((await post(h, '/v1/auth/register', {
      fullName: 'Burst User', email, role: 'landlord', password: STRONG,
    })).status).toBe(201);

    mailer.sent = [];
    // Fire 5 simultaneous recovery requests for the same email; per-email limit is 3/15min
    const burst = await Promise.all(
      Array.from({ length: 5 }, () => post(h, '/v1/auth/forgot-password', { email })),
    );
    expect(burst.every(r => r.status === 200)).toBe(true);
    expect(mailer.sent.length).toBeLessThanOrEqual(RATE_LIMITS.forgotPasswordEmail.max);
    expect(mailer.sent.length).toBeGreaterThanOrEqual(1);

    // Extract all issued tokens; at most 1 (the last stored hash) can succeed on password-reset
    const tokens = mailer.sent.map(m => new URL(m.resetUrl).searchParams.get('token') ?? '');
    const resetOutcomes = await Promise.all(
      tokens.map(token => post(h, '/v1/auth/password-reset', { token, newPassword: STRONG_2 })),
    );
    expect(resetOutcomes.filter(r => r.status === 200).length).toBe(1);
    expect(resetOutcomes.filter(r => r.status === 401).length).toBe(tokens.length - 1);
  });

  it('verifies SMTP transport protocol delivery, TLS enforcement, bounded timeout, and non-leakage via a local test SMTP server', async () => {
    const received: string[] = [];
    let hangMode = false;
    let rejectStartTls = false;

    const server = net.createServer(socket => {
      if (hangMode) return; // Simulate hung SMTP peer to test bounded timeout
      socket.write('220 localhost ESMTP test\r\n');
      let inData = false;
      let dataBuf = '';
      socket.on('data', chunk => {
        const text = chunk.toString('utf8');
        if (inData) {
          dataBuf += text;
          if (dataBuf.includes('\r\n.\r\n')) {
            received.push(dataBuf.split('\r\n.\r\n')[0]);
            inData = false;
            dataBuf = '';
            socket.write('250 2.0.0 OK\r\n');
          }
          return;
        }
        for (const line of text.split('\r\n').filter(Boolean)) {
          if (line.startsWith('EHLO')) socket.write('250-localhost\r\n250 OK\r\n');
          else if (line.startsWith('STARTTLS')) {
            socket.write(rejectStartTls ? '454 TLS unavailable\r\n' : '220 Ready\r\n');
          } else if (line.startsWith('MAIL FROM')) socket.write('250 OK\r\n');
          else if (line.startsWith('RCPT TO')) socket.write('250 OK\r\n');
          else if (line === 'DATA') { inData = true; socket.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
          else if (line === 'QUIT') { socket.write('221 Bye\r\n'); socket.end(); }
          else socket.write('250 OK\r\n');
        }
      });
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as net.AddressInfo).port;

    try {
      // 1. Default requireTls=true rejects plaintext server that declines STARTTLS, without leaking secrets or tokens
      rejectStartTls = true;
      const secretPass = 'super-secret-smtp-password-xyz';
      const secretToken = 'raw-reset-token-never-leaked-123';
      const strictMailer = createMailer({
        smtpHost: '127.0.0.1', smtpPort: port, smtpSecure: false,
        smtpUser: 'smtp-user', smtpPass: secretPass,
        mailFrom: 'no-reply@lintel.example.test', resetPath: '/forgot-password',
        requireTls: true, timeoutMs: 2000,
      });
      let caughtErr: unknown = null;
      try {
        await strictMailer.sendPasswordReset({
          to: 'user@example.test',
          resetUrl: `${ORIGIN}/forgot-password?token=${secretToken}`,
          expiresAt: '2026-12-17T15:00:00.000Z',
        });
      } catch (err) {
        caughtErr = err;
      }
      expect(caughtErr).toBeInstanceOf(MailDeliveryError);
      const errMsg = (caughtErr as Error).message;
      expect(errMsg).not.toContain(secretPass);
      expect(errMsg).not.toContain(secretToken);

      // 2. Bounded delivery timeout aborts hung SMTP server promptly
      hangMode = true;
      const timeoutMailer = createMailer({
        smtpHost: '127.0.0.1', smtpPort: port, smtpSecure: false,
        smtpUser: null, smtpPass: null,
        mailFrom: 'no-reply@lintel.example.test', resetPath: '/forgot-password',
        requireTls: false, timeoutMs: 250,
      });
      const t0 = Date.now();
      await expect(timeoutMailer.sendPasswordReset({
        to: 'user@example.test',
        resetUrl: `${ORIGIN}/forgot-password?token=${secretToken}`,
        expiresAt: '2026-12-17T15:00:00.000Z',
      })).rejects.toThrow(MailDeliveryError);
      expect(Date.now() - t0).toBeLessThan(2000);

      // 3. Full SMTP protocol delivery against local test server with explicit test-only requireTls=false
      hangMode = false;
      const testSmtpMailer = createMailer({
        smtpHost: '127.0.0.1', smtpPort: port, smtpSecure: false,
        smtpUser: null, smtpPass: null,
        mailFrom: 'no-reply@lintel.example.test', resetPath: '/forgot-password',
        requireTls: false, timeoutMs: 2000,
      });
      await testSmtpMailer.sendPasswordReset({
        to: 'recipient@example.test',
        resetUrl: `${ORIGIN}/forgot-password?token=smtp-delivered-token`,
        expiresAt: '2026-12-17T15:00:00.000Z',
      });
      expect(received).toHaveLength(1);
      expect(received[0]).toContain('To: recipient@example.test');
      expect(received[0]).toContain(`${ORIGIN}/forgot-password?token=smtp-delivered-token`);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
