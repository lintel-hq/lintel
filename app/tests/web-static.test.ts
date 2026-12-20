// ADR0026 D1/D2: the built SPA served by the Hono app on the API origin
// (NFR-SEC-006: SPA same-origin with the API in production). The bundle here
// is a synthetic stand-in written to a temporary directory; the real bundle is
// built and smoke-tested in the CI Docker job.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, ConfigError } from '../core/config.ts';
import { createApp } from '../core/app.ts';
import { CONTENT_SECURITY_POLICY } from '../core/headers.ts';
import { HASHED_ASSET_CACHE, REVALIDATE_CACHE } from '../core/static.ts';
import { ORIGIN, expectProblem, get, harness, nextIp, testConfig, type Harness } from './helpers.ts';

const INDEX = '<!doctype html><html><head><script type="module" src="/assets/index-AbC123.js"></script></head><body><div id="root"></div></body></html>';
let root: string;
let h: Harness;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'lintel-web-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), INDEX);
  writeFileSync(join(root, 'assets', 'index-AbC123.js'), 'console.log("lintel")');
  writeFileSync(join(root, 'mark.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  h = harness({ config: testConfig({ webRoot: root }) });
});
afterAll(async () => {
  await h.close();
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => { h.ip = nextIp(); });

describe('ADR0026 production serving of the web bundle', () => {
  it('TC-NFR-SEC-006-APP-03 the root serves index.html with revalidation and the hardening headers', async () => {
    const res = await get(h, '/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe(REVALIDATE_CACHE);
    expect(res.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
    expect(res.headers.get('content-security-policy')).toContain("img-src 'self' blob:");
    expect(res.headers.get('content-security-policy')).not.toContain('data:');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(await res.text()).toBe(INDEX);
  });

  it('TC-NFR-SEC-006-APP-04 hashed assets are long-lived and immutable; unhashed public files revalidate', async () => {
    const js = await get(h, '/assets/index-AbC123.js');
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(js.headers.get('cache-control')).toBe(HASHED_ASSET_CACHE);
    const svg = await get(h, '/mark.svg');
    expect(svg.status).toBe(200);
    expect(svg.headers.get('content-type')).toBe('image/svg+xml');
    expect(svg.headers.get('cache-control')).toBe(REVALIDATE_CACHE);
    const head = await Promise.resolve(h.app.request('/assets/index-AbC123.js', { method: 'HEAD' }));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it('TC-NFR-SEC-006-APP-05 client routes fall back to index.html; a missing hashed asset is 404', async () => {
    for (const path of ['/properties', '/bills/BILL-2026-07-TEN-SMP-01', '/inspections/INSP-IN-TEN-SMP-01?x=1']) {
      const res = await get(h, path);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe(REVALIDATE_CACHE);
      expect(await res.text()).toBe(INDEX);
    }
    await expectProblem(await get(h, '/assets/index-Gone99.js'), 404, 'NOT_FOUND');
  });

  it('TC-NFR-SEC-006-APP-06 the API under /v1 is unchanged: health answers, unknown paths stay problems, writes never reach the SPA', async () => {
    const health = await get(h, '/v1/health');
    expect(health.status).toBe(200);
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(await health.json()).toEqual({ status: 'ok', database: 'ready' });
    await expectProblem(await get(h, '/v1/does-not-exist'), 404, 'NOT_FOUND');
    await expectProblem(await get(h, '/v1'), 404, 'NOT_FOUND');
    await expectProblem(await Promise.resolve(h.app.request('/properties', { method: 'POST', headers: { Origin: ORIGIN } })), 404, 'NOT_FOUND');
  });

  it('TC-NFR-SEC-006-APP-07 paths that leave the bundle directory never read outside it', async () => {
    for (const path of ['/../../etc/passwd', '/%2e%2e/%2e%2e/etc/passwd', '/assets/..%2f..%2fpackage.json', '/%00']) {
      const res = await get(h, path);
      const text = await res.text();
      expect(text).not.toContain('root:');
      expect(text).not.toContain('"name"');
      if (res.status === 200) expect(text).toBe(INDEX);
    }
  });

  it('TC-NFR-SEC-006-APP-08 APP_WEB_ROOT and APP_HOST are validated; a root without index.html refuses to start', async () => {
    const base = { DATABASE_URL: 'postgresql://x@127.0.0.1/x', SESSION_SECRET: 'ab'.repeat(32), IP_HASH_SALT: 'salt', APP_ORIGIN: ORIGIN };
    expect(loadConfig(base).appHost).toBe('127.0.0.1');
    expect(loadConfig(base).webRoot).toBeNull();
    expect(loadConfig({ ...base, APP_HOST: '0.0.0.0', APP_WEB_ROOT: root })).toMatchObject({ appHost: '0.0.0.0', webRoot: root });
    expect(() => loadConfig({ ...base, APP_WEB_ROOT: 'web/dist' })).toThrow(/absolute/);
    expect(() => loadConfig({ ...base, APP_HOST: 'bad host!' })).toThrow(ConfigError);
    const empty = mkdtempSync(join(tmpdir(), 'lintel-empty-'));
    try {
      expect(() => createApp({ config: testConfig({ webRoot: empty }), database: h.database })).toThrow(/index\.html/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('TC-NFR-SEC-006-APP-09 without APP_WEB_ROOT the app serves no files (API-only, as before)', async () => {
    const api = harness();
    try {
      await expectProblem(await get(api, '/'), 404, 'NOT_FOUND');
      await expectProblem(await get(api, '/properties'), 404, 'NOT_FOUND');
    } finally {
      await api.close();
    }
  });
});
