// DEF-06 (#175): Common and predictable password validation (BR-AUTH-07, NFR-SEC-001,
// ADR0020 D10) across policy checks, self-registration, admin user create, self
// password change, and token password reset on real PostgreSQL 16.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PASSWORD_POLICY, POLICY_REASONS, passwordPolicyProblem } from '../core/password-policy.ts';
import { verifyPassword } from '../core/password.ts';
import {
  ORIGIN, PASSWORD, authed, count, createUser, expectProblem, harness, login, nextIp, post, type Harness, type Session,
} from './helpers.ts';

let h: Harness;
let seq = 0;
const uniqEmail = (prefix: string) => `${prefix}.def06.${process.pid}.${++seq}@example.test`;

function send(method: string, path: string, s: Session | null, body?: unknown): Promise<Response> {
  return Promise.resolve(h.app.request(path, {
    method,
    headers: { Origin: ORIGIN, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(s ? authed(s) : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
}

beforeAll(() => { h = harness(); });
afterAll(async () => { await h.close(); });
beforeEach(() => { h.ip = nextIp(); });

describe('FR-008 DEF-06 common and predictable password policy (unit)', () => {
  it('TC-FR-008-APP-43 rejects common 12+ character passwords, case variants, leetspeak variants, sequences, and repeated patterns', () => {
    const email = 'resident@example.test';
    const rejected = [
      // Common words + predictable digits/symbols (>= 12 chars)
      'password1234',
      'Password1234',
      'PASSWORD1234',
      'Password123!',
      'qwerty123456',
      'welcome12345',
      'admin1234567',
      'letmein12345',
      '123456password',
      'iloveyou2026!',
      'P@ssw0rd1234',
      'P@ssword123!',
      // Direct SecLists 10k hits (case-folded)
      'unbelievable',
      'UNBELIEVABLE',
      // Numeric, alphabetic, and keyboard sequences
      '123456789012',
      '012345678901',
      '987654321098',
      'abcdefghijkl',
      'zyxwvutsrqpo',
      'qwertyuiopas',
      'asdfghjklzxc',
      '1q2w3e4r5t6y',
      '1qaz2wsx3edc',
      // Repeated characters and short repeated motifs
      'aaaaaaaaaaaa',
      'AAAAAAAAAAAA',
      '111111111111',
      'abababababab',
      'abcabcabcabc',
    ];

    for (const candidate of rejected) {
      const problem = passwordPolicyProblem(candidate, email, 'password');
      expect(problem, `expected rejection for "${candidate}"`).not.toBeNull();
      expect(problem?.status).toBe(400);
      expect(problem?.code).toBe('INVALID_INPUT');
      expect(problem?.options.details).toEqual([{ path: 'password', message: POLICY_REASONS.common }]);
    }
  });

  it('TC-FR-008-APP-44 accepts strong unique passwords and legitimate passphrases without false positives', () => {
    const email = 'resident@example.test';
    const accepted = [
      'correct horse battery staple',
      'Mabuhay!Sampaloc#2026Tower',
      'Purple-Giraffe-91-Telescope',
      'K9#mP2$vL8@nQ4!r',
      'my-unique-password-phrase',
      'Lintel-Demo-Only-2026',
      'tala-harana-2026',
      'a fresh synthetic passphrase',
      'X7!vR2@kN9#q',
      '  leading and trailing spaces ok  ',
      'kalayaan-baybayin-日本語-99',
    ];

    for (const candidate of accepted) {
      expect(passwordPolicyProblem(candidate, email, 'password'), `expected acceptance for "${candidate}"`).toBeNull();
    }
  });

  it('TC-FR-008-APP-45 preserves 12-to-128 length bounds and case-insensitive email rejection', () => {
    const email = 'Resident.One@Example.Test';
    expect(passwordPolicyProblem('X7!vR2@kN9#', email, 'password')?.options.details).toEqual([{ path: 'password', message: POLICY_REASONS.length }]);
    expect(passwordPolicyProblem('X7!vR2@kN9#q', email, 'password')).toBeNull();
    const maxValid = 'K9#mP2$vL8@nQ4!r'.repeat(8); // exactly 128 chars
    expect(maxValid.length).toBe(PASSWORD_POLICY.maxLength);
    expect(passwordPolicyProblem(maxValid, email, 'password')).toBeNull();
    expect(passwordPolicyProblem(`${maxValid}z`, email, 'password')?.options.details).toEqual([{ path: 'password', message: POLICY_REASONS.length }]);
    expect(passwordPolicyProblem(email.toLowerCase(), email, 'password')?.options.details).toEqual([{ path: 'password', message: POLICY_REASONS.email }]);
    expect(passwordPolicyProblem(email.toUpperCase(), email, 'password')?.options.details).toEqual([{ path: 'password', message: POLICY_REASONS.email }]);
  });
});

describe('FR-008 DEF-06 authentication entry points integration (PostgreSQL 16)', () => {
  it('TC-FR-008-APP-46 self-registration rejects predictable 12+ char passwords with zero persistence and accepts strong passwords', async () => {
    const email = uniqEmail('reg');
    for (const weak of ['password1234', 'Password123!', '123456789012', 'aaaaaaaaaaaa']) {
      const p = await expectProblem(await post(h, '/v1/auth/register', {
        fullName: 'Synthetic Resident', email, role: 'landlord', password: weak, confirmPassword: weak,
      }), 400, 'INVALID_INPUT');
      expect(p.details).toEqual([{ path: 'password', message: POLICY_REASONS.common }]);
      expect(JSON.stringify(p)).not.toContain(weak);
    }
    expect(await count(h.fixtures, 'SELECT count(*) AS n FROM app_user WHERE email = $1', [email])).toBe(0);

    const strong = 'Purple-Giraffe-91-Telescope';
    const created = await post(h, '/v1/auth/register', {
      fullName: 'Synthetic Resident', email, role: 'landlord', password: strong, confirmPassword: strong,
    });
    expect(created.status).toBe(201);
    const body = await created.json() as { userId: string };
    const [row] = (await h.fixtures.query('SELECT password_hash FROM app_user WHERE id = $1', [body.userId])).rows;
    expect(row.password_hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(await verifyPassword(row.password_hash, strong)).toBe(true);
    expect((await post(h, '/v1/auth/login', { email, password: strong })).status).toBe(200);
  });

  it('TC-FR-008-APP-47 admin user create and self password change reject predictable 12+ char passwords consistently', async () => {
    const admin = await login(h, (await createUser(h.fixtures, 'admin')).email);
    const createEmail = uniqEmail('admincreate');

    const badCreate = await expectProblem(await send('POST', '/v1/auth/users', admin, {
      email: createEmail, password: 'qwerty123456', role: 'landlord',
    }), 400, 'INVALID_INPUT');
    expect(badCreate.details).toEqual([{ path: 'password', message: POLICY_REASONS.common }]);
    expect(await count(h.fixtures, 'SELECT count(*) AS n FROM app_user WHERE email = $1', [createEmail])).toBe(0);

    const user = await createUser(h.fixtures, 'landlord');
    const session = await login(h, user.email);
    const beforeHash = (await h.fixtures.query('SELECT password_hash FROM app_user WHERE id = $1', [user.id])).rows[0].password_hash;

    for (const weak of ['Password1234', '123456789012', 'aaaaaaaaaaaa']) {
      const p = await expectProblem(await send('PATCH', '/v1/auth/me', session, {
        currentPassword: PASSWORD, newPassword: weak,
      }), 400, 'INVALID_INPUT');
      expect(p.details).toEqual([{ path: 'newPassword', message: POLICY_REASONS.common }]);
    }
    const afterHash = (await h.fixtures.query('SELECT password_hash FROM app_user WHERE id = $1', [user.id])).rows[0].password_hash;
    expect(afterHash).toBe(beforeHash);

    const nextStrong = 'Mabuhay!Sampaloc#2026Tower';
    expect((await send('PATCH', '/v1/auth/me', session, {
      currentPassword: PASSWORD, newPassword: nextStrong,
    })).status).toBe(200);
    h.ip = nextIp();
    expect((await post(h, '/v1/auth/login', { email: user.email, password: nextStrong })).status).toBe(200);
  });

  it('TC-FR-008-APP-48 password reset rejects predictable 12+ char passwords without consuming the token and accepts strong passwords', async () => {
    const admin = await login(h, (await createUser(h.fixtures, 'admin')).email);
    const user = await createUser(h.fixtures, 'tenant');
    const issued = await send('POST', `/v1/auth/users/${user.id}/password-reset`, admin);
    expect(issued.status).toBe(200);
    const { resetToken } = await issued.json() as { resetToken: string };

    for (const weak of ['password1234', 'P@ssw0rd1234', 'qwertyuiopas']) {
      const p = await expectProblem(await post(h, '/v1/auth/password-reset', {
        token: resetToken, newPassword: weak,
      }), 400, 'INVALID_INPUT');
      expect(p.details).toEqual([{ path: 'newPassword', message: POLICY_REASONS.common }]);
    }

    // Token remains valid after rejected weak passwords; strong password succeeds and hashes exact value.
    const nextStrong = 'K9#mP2$vL8@nQ4!r';
    expect((await post(h, '/v1/auth/password-reset', { token: resetToken, newPassword: nextStrong })).status).toBe(200);
    h.ip = nextIp();
    expect((await post(h, '/v1/auth/login', { email: user.email, password: nextStrong })).status).toBe(200);
  });
});
