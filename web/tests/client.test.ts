// The client sends the CSRF token and Idempotency-Key and checks every
// response against the contract Zod schema.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProblem, api, request, setCsrfToken } from '../src/api/client';

function reply(status: number, body: unknown, type = 'application/json') {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': type } }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

describe('request', () => {
  it('parses a contract-valid body', async () => {
    vi.stubGlobal('fetch', reply(200, { status: 'ok', database: 'ready' }));
    await expect(api.get('/v1/health', 'Health')).resolves.toEqual({ status: 'ok', database: 'ready' });
  });
  it('refuses a body that drifts from the contract', async () => {
    vi.stubGlobal('fetch', reply(200, { status: 'ok', database: 'ready', extra: 1 }));
    await expect(api.get('/v1/health', 'Health')).rejects.toMatchObject({ code: 'CONTRACT' });
  });
  it('turns a problem document into an ApiProblem', async () => {
    vi.stubGlobal('fetch', reply(404, { type: 'about:blank', title: 'Not Found', status: 404, detail: 'The resource does not exist.', instance: '/v1/units/X', code: 'NOT_FOUND', retryable: false }, 'application/problem+json'));
    const err = await api.get('/v1/units/X', 'UnitDetail').catch(e => e);
    expect(err).toBeInstanceOf(ApiProblem);
    expect(err.code).toBe('NOT_FOUND');
  });
  it('sends the CSRF token and the Idempotency-Key on unsafe requests only', async () => {
    const fetchMock = reply(201, { resultId: 'TX-1', resource: 'payment', code: 'CREATED' });
    vi.stubGlobal('fetch', fetchMock);
    setCsrfToken('csrf-1');
    await request('POST', '/v1/payments', 'MutationResult', { body: {}, idempotencyKey: 'key-1' });
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-CSRF-Token']).toBe('csrf-1');
    expect(headers['Idempotency-Key']).toBe('key-1');
    expect(init.credentials).toBe('same-origin');
    vi.stubGlobal('fetch', reply(200, { status: 'ok', database: 'ready' }));
    await api.get('/v1/health', 'Health');
    const getInit = ((globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((getInit.headers as Record<string, string>)['X-CSRF-Token']).toBeUndefined();
  });
  it('returns the HTTP status alongside parsed data from postWithStatus', async () => {
    vi.stubGlobal('fetch', reply(200, { resultId: 'CYC-2026-10', resource: 'billing_cycle', code: 'POSTED' }));
    await expect(api.postWithStatus('/v1/billing/runs', 'MutationResult', { cycleCode: 'CYC-2026-10' }, 'key-2')).resolves.toEqual({
      data: { resultId: 'CYC-2026-10', resource: 'billing_cycle', code: 'POSTED' },
      status: 200,
    });
  });
});
