// BE-A3 (#144): Scoped private evidence storage on real PostgreSQL 16 (SR-29,
// SR-10, SR-12, FR-008 scope, FR-010/012/018 attachments, FR-024 replay,
// NFR-SEC-006 no-store headers).
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { writeFile as writeFileAsync } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schemas } from '../../contracts/zod/index.ts';
import { createApp } from '../core/app.ts';
import { ConfigError, loadConfig } from '../core/config.ts';
import { MAX_JSON_BYTES } from '../core/http.ts';
import {
  enforcePrivateDir, enforcePrivateDirSync, resolveSafeEvidenceFile, writeEvidenceBlobAtomically,
} from '../care/evidence-routes.ts';
import {
  ORIGIN, authed, count, createUser, ensureProperty, expectProblem, get, harness, login, nextIp, post, testConfig,
  type Harness, type Session, type TestUser,
} from './helpers.ts';

// Minimal valid binary headers for JPEG, PNG (1x1 transparent) and WebP.
const JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
);
const WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c,
  0x07, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

let evidenceDir: string;
let h: Harness;
let admin: Session;
let landlordA: Session; // PROP-EV-A only
let landlordAUser: TestUser;
let landlordB: Session; // PROP-EV-B only
let tenant1: Session; // T-EV-1 active stay on PROP-EV-A / R-EV-A1-1-B1
let tenant1User: TestUser;
let tenant2: Session; // T-EV-2 active stay on PROP-EV-A / R-EV-A1-1-B2
let homelessTenant: Session; // T-EV-3, no active stay

async function q<T extends Record<string, unknown> = Record<string, unknown>>(sqlText: string, params: unknown[] = []): Promise<T[]> {
  return (await h.fixtures.query<T>(sqlText, params)).rows;
}

const idem = (s: Session, k = randomUUID()) => authed(s, { 'Idempotency-Key': k });

beforeAll(async () => {
  evidenceDir = mkdtempSync(join(tmpdir(), 'lintel-ev-test-'));
  h = harness({ config: testConfig({ evidenceRoot: evidenceDir }) });

  for (const code of ['PROP-EV-A', 'PROP-EV-B']) await ensureProperty(h.fixtures, code);
  for (const [unit, prop] of [['U-EV-A1', 'PROP-EV-A'], ['U-EV-B1', 'PROP-EV-B']]) {
    await q(`INSERT INTO rental_unit(property_id,unit_code) SELECT property_id,$1 FROM property WHERE property_code=$2`, [unit, prop]);
  }
  for (const [room, unit] of [['R-EV-A1-1', 'U-EV-A1'], ['R-EV-B1-1', 'U-EV-B1']]) {
    await q(`INSERT INTO room(unit_id,room_code,room_label,room_kind,capacity) SELECT unit_id,$1,$1,'bedroom',2 FROM rental_unit WHERE unit_code=$2`, [room, unit]);
    await q(`INSERT INTO bed_space(room_id,space_code,space_label) SELECT room_id,$1||'-B'||n,'B'||n FROM room, generate_series(1,2) n WHERE room_code=$1`, [room]);
  }
  await q(`INSERT INTO property_asset(asset_code,unit_id,room_id,bed_space_id,asset_type,description,created_at)
    SELECT 'ASSET-EV-BED1',r.unit_id,r.room_id,b.bed_space_id,'bed','Synthetic bed 1',now()-interval '30 days'
    FROM bed_space b JOIN room r USING(room_id) WHERE b.space_code='R-EV-A1-1-B1'`);
  await q(`INSERT INTO issue_category(category_code,name) VALUES ('CAT-EV-GEN','general') ON CONFLICT DO NOTHING`);

  for (const [tCode, bed] of [['T-EV-1', 'R-EV-A1-1-B1'], ['T-EV-2', 'R-EV-A1-1-B2']]) {
    await q(`INSERT INTO tenant(tenant_code,registration_property_id,full_name)
      SELECT $1,property_id,'Synthetic Evidence Tenant' FROM property WHERE property_code='PROP-EV-A'`, [tCode]);
    await q(`INSERT INTO rental_rate(rate_code,property_id,bed_space_id,monthly_rent)
      SELECT 'RATE-'||$1,u.property_id,b.bed_space_id,4200
      FROM bed_space b JOIN room r USING(room_id) JOIN rental_unit u USING(unit_id) WHERE b.space_code=$1`, [bed]);
    await q(`INSERT INTO tenancy(tenancy_code,tenant_id,rate_id,bed_space_id,stay)
      SELECT 'TEN-'||$1,tn.tenant_id,rr.rate_id,rr.bed_space_id,daterange(current_date-15,NULL,'[)')
      FROM tenant tn, rental_rate rr WHERE tn.tenant_code=$1 AND rr.rate_code='RATE-'||$2`, [tCode, bed]);
  }
  await q(`INSERT INTO tenant(tenant_code,registration_property_id,full_name)
    SELECT 'T-EV-3',property_id,'Homeless Evidence Tenant' FROM property WHERE property_code='PROP-EV-A'`);

  const adminUser = await createUser(h.fixtures, 'admin');
  landlordAUser = await createUser(h.fixtures, 'landlord', { grants: ['PROP-EV-A'] });
  const landlordBUser = await createUser(h.fixtures, 'landlord', { grants: ['PROP-EV-B'] });
  tenant1User = await createUser(h.fixtures, 'tenant', { tenantCode: 'T-EV-1' });
  const tenant2User = await createUser(h.fixtures, 'tenant', { tenantCode: 'T-EV-2' });
  const homelessUser = await createUser(h.fixtures, 'tenant', { tenantCode: 'T-EV-3' });

  admin = await login(h, adminUser.email);
  h.ip = nextIp();
  landlordA = await login(h, landlordAUser.email);
  h.ip = nextIp();
  landlordB = await login(h, landlordBUser.email);
  h.ip = nextIp();
  tenant1 = await login(h, tenant1User.email);
  h.ip = nextIp();
  tenant2 = await login(h, tenant2User.email);
  h.ip = nextIp();
  homelessTenant = await login(h, homelessUser.email);
});

afterAll(async () => {
  await h.close();
  if (evidenceDir && existsSync(evidenceDir)) {
    rmSync(evidenceDir, { recursive: true, force: true });
  }
});

beforeEach(() => { h.ip = nextIp(); });

describe('BE-A3 scoped private evidence storage (SR-29)', () => {
  it('TC-FR-012-APP-39 uploads JPEG, PNG and WebP to private storage, replays idempotently, serves with Cache-Control no-store, and links onto condition_record and damage_report', async () => {
    const kJpeg = randomUUID();
    const upJpeg = await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/jpeg', contentBase64: JPEG_BYTES.toString('base64'),
    }, idem(landlordA, kJpeg));
    expect(upJpeg.status).toBe(201);
    const jpegRes = await upJpeg.json() as { resultId: string; resource: string; code: string };
    expect(schemas.MutationResult.safeParse(jpegRes).success).toBe(true);
    expect(jpegRes).toMatchObject({ resource: 'evidence', code: 'CREATED' });
    expect(jpegRes.resultId).toMatch(/^EV-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    // Same Idempotency-Key + same body returns 200 DUPLICATE_IGNORED with identical resultId; changed body returns 422 KEY_REUSE.
    const replay = await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/jpeg', contentBase64: JPEG_BYTES.toString('base64'),
    }, idem(landlordA, kJpeg));
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ resultId: jpegRes.resultId, resource: 'evidence', code: 'DUPLICATE_IGNORED' });
    await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/png', contentBase64: PNG_BYTES.toString('base64'),
    }, idem(landlordA, kJpeg)), 422, 'KEY_REUSE');

    // Verify private disk file exists inside evidenceDir/<property_id>/.
    const [propA] = await q<{ property_id: string }>(`SELECT property_id::text AS property_id FROM property WHERE property_code='PROP-EV-A'`);
    const diskFile = resolveSafeEvidenceFile(evidenceDir, propA.property_id, jpegRes.resultId);
    expect(existsSync(diskFile)).toBe(true);

    // Upload PNG (admin on PROP-EV-B) and WebP (tenant1 on own stay property PROP-EV-A).
    const upPng = await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-B', mediaType: 'image/png', contentBase64: PNG_BYTES.toString('base64'),
    }, idem(admin));
    expect(upPng.status).toBe(201);
    const pngRef = ((await upPng.json()) as { resultId: string }).resultId;

    const upWebp = await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/webp', contentBase64: WEBP_BYTES.toString('base64'),
    }, idem(tenant1));
    expect(upWebp.status).toBe(201);
    const webpRef = ((await upWebp.json()) as { resultId: string }).resultId;

    // GET /v1/evidence/{evidenceRef} returns EvidenceObject with Cache-Control: no-store.
    const readJpeg = await get(h, `/v1/evidence/${jpegRes.resultId}`, { Cookie: landlordA.cookie });
    expect(readJpeg.status).toBe(200);
    expect(readJpeg.headers.get('cache-control')).toBe('no-store');
    const obj = await readJpeg.json();
    expect(schemas.EvidenceObject.safeParse(obj).success).toBe(true);
    expect(obj).toEqual({
      evidenceRef: jpegRes.resultId,
      mediaType: 'image/jpeg',
      contentBase64: JPEG_BYTES.toString('base64'),
    });

    // Attach landlordA's JPEG to a condition_record and tenant1's WebP to tenant1's damage_report; cross-property pngRef on PROP-EV-A returns 404.
    await expectProblem(await post(h, '/v1/condition-records', {
      conditionCode: 'COND-EV-CROSS', assetCode: 'ASSET-EV-BED1', conditionState: 'good', attachmentRefs: [pngRef],
    }, idem(landlordA)), 404, 'NOT_FOUND');

    expect((await post(h, '/v1/condition-records', {
      conditionCode: 'COND-EV-1', assetCode: 'ASSET-EV-BED1', conditionState: 'good', attachmentRefs: [jpegRes.resultId],
    }, idem(landlordA))).status).toBe(201);
    const condRead = await (await get(h, '/v1/condition-records/COND-EV-1', { Cookie: landlordA.cookie })).json() as { attachmentRefs: string[] };
    expect(condRead.attachmentRefs).toEqual([jpegRes.resultId]);

    expect((await post(h, '/v1/damage-reports', {
      reportCode: 'RPT-EV-TEN1', unitCode: 'U-EV-A1', roomCode: 'R-EV-A1-1', spaceCode: 'R-EV-A1-1-B1',
      assetCode: 'ASSET-EV-BED1', issueCategoryCode: 'CAT-EV-GEN', description: 'Torn mattress seam', attachmentRefs: [webpRef],
    }, idem(tenant1))).status).toBe(201);
    const rptRead = await (await get(h, '/v1/damage-reports/RPT-EV-TEN1', { Cookie: tenant1.cookie })).json() as { attachmentRefs: string[] };
    expect(rptRead.attachmentRefs).toEqual([webpRef]);
  });

  it('TC-FR-008-APP-42 enforces strict no-oracle 404 scoping across landlords, tenants, and revoked grants on upload, replay and download', async () => {
    const upA = await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/png', contentBase64: PNG_BYTES.toString('base64'),
    }, idem(landlordA));
    expect(upA.status).toBe(201);
    const staffOnlyRef = ((await upA.json()) as { resultId: string }).resultId;

    const upTen1 = await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/png', contentBase64: PNG_BYTES.toString('base64'),
    }, idem(tenant1));
    expect(upTen1.status).toBe(201);
    const ten1Ref = ((await upTen1.json()) as { resultId: string }).resultId;

    // Upload scope refusals: landlordA on PROP-EV-B -> 404; tenant1 on PROP-EV-B -> 404; homelessTenant on PROP-EV-A -> 404.
    await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-B', mediaType: 'image/png', contentBase64: PNG_BYTES.toString('base64'),
    }, idem(landlordA)), 404, 'NOT_FOUND');
    await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-B', mediaType: 'image/png', contentBase64: PNG_BYTES.toString('base64'),
    }, idem(tenant1)), 404, 'NOT_FOUND');
    await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/png', contentBase64: PNG_BYTES.toString('base64'),
    }, idem(homelessTenant)), 404, 'NOT_FOUND');

    // Download scope: admin & landlordA read both; landlordB gets 404; tenant1 reads own ten1Ref (200) but gets 404 on staffOnlyRef; tenant2 gets 404 on ten1Ref.
    expect((await get(h, `/v1/evidence/${staffOnlyRef}`, { Cookie: admin.cookie })).status).toBe(200);
    expect((await get(h, `/v1/evidence/${ten1Ref}`, { Cookie: landlordA.cookie })).status).toBe(200);
    expect((await get(h, `/v1/evidence/${ten1Ref}`, { Cookie: tenant1.cookie })).status).toBe(200);
    await expectProblem(await get(h, `/v1/evidence/${staffOnlyRef}`, { Cookie: landlordB.cookie }), 404, 'NOT_FOUND');
    await expectProblem(await get(h, `/v1/evidence/${staffOnlyRef}`, { Cookie: tenant1.cookie }), 404, 'NOT_FOUND');
    await expectProblem(await get(h, `/v1/evidence/${ten1Ref}`, { Cookie: tenant2.cookie }), 404, 'NOT_FOUND');
    await expectProblem(await get(h, `/v1/evidence/EV-${randomUUID()}`, { Cookie: admin.cookie }), 404, 'NOT_FOUND');

    // Tenant cannot attach staffOnlyRef onto a tenant-filed damage report (404).
    await expectProblem(await post(h, '/v1/damage-reports', {
      reportCode: 'RPT-EV-SPOOF', unitCode: 'U-EV-A1', roomCode: 'R-EV-A1-1', spaceCode: 'R-EV-A1-1-B1',
      issueCategoryCode: 'CAT-EV-GEN', description: 'Attempted foreign ref', attachmentRefs: [staffOnlyRef],
    }, idem(tenant1)), 404, 'NOT_FOUND');

    // Revoking landlordA's property grant causes both GET and committed Idempotency-Key upload replay to return 404 NOT_FOUND.
    const kRevoke = randomUUID();
    const revokeBody = { propertyCode: 'PROP-EV-A', mediaType: 'image/jpeg', contentBase64: JPEG_BYTES.toString('base64') };
    expect((await post(h, '/v1/evidence', revokeBody, idem(landlordA, kRevoke))).status).toBe(201);
    await q(`DELETE FROM user_property_access WHERE user_id = $1`, [landlordAUser.id]);
    try {
      await expectProblem(await post(h, '/v1/evidence', revokeBody, idem(landlordA, kRevoke)), 404, 'NOT_FOUND');
      await expectProblem(await get(h, `/v1/evidence/${staffOnlyRef}`, { Cookie: landlordA.cookie }), 404, 'NOT_FOUND');
    } finally {
      await q(`INSERT INTO user_property_access(user_id,property_id) SELECT $1,property_id FROM property WHERE property_code='PROP-EV-A'`, [landlordAUser.id]);
    }
    void tenant1User;
  });

  it('TC-FR-012-APP-40 rejects disguised magic bytes (422 FR-012), unsupported media types, oversize payloads, path traversal, and unauthenticated/CSRF violations', async () => {
    const beforeAudit = await count(h.fixtures, `SELECT count(*) AS n FROM audit_log WHERE action = 'EVIDENCE_CREATE'`);

    // Disguised PDF (%PDF-1.5) declared as image/jpeg -> 422 UNPROCESSABLE rule FR-012.
    const pdfBytes = Buffer.from('%PDF-1.5\n1 0 obj\n<<>>\nendobj\n', 'utf8');
    const badPdf = await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/jpeg', contentBase64: pdfBytes.toString('base64'),
    }, idem(landlordA)), 422, 'UNPROCESSABLE');
    expect(badPdf.rule).toBe('FR-012');

    // PNG bytes declared as image/jpeg -> 422 UNPROCESSABLE rule FR-012.
    const mismatch = await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/jpeg', contentBase64: PNG_BYTES.toString('base64'),
    }, idem(landlordA)), 422, 'UNPROCESSABLE');
    expect(mismatch.rule).toBe('FR-012');

    // Truncated RIFF without WEBP signature -> 422 UNPROCESSABLE rule FR-012.
    const badWebp = await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/webp', contentBase64: Buffer.from('RIFF1234WAVEfmt ').toString('base64'),
    }, idem(landlordA)), 422, 'UNPROCESSABLE');
    expect(badWebp.rule).toBe('FR-012');

    // Unsupported mediaType (application/pdf) and invalid base64 -> 400 INVALID_INPUT.
    await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'application/pdf', contentBase64: pdfBytes.toString('base64'),
    }, idem(landlordA)), 400, 'INVALID_INPUT');
    await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/png', contentBase64: 'not-valid-base64!!!',
    }, idem(landlordA)), 400, 'INVALID_INPUT');

    // Oversize JSON body (> MAX_JSON_BYTES = 262144) -> 400 INVALID_INPUT.
    const hugeBase64 = Buffer.alloc(210_000, 0xff).toString('base64');
    expect(hugeBase64.length).toBeGreaterThan(MAX_JSON_BYTES);
    await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/jpeg', contentBase64: hugeBase64,
    }, idem(landlordA)), 400, 'INVALID_INPUT');

    // Auth / CSRF / Origin guards.
    await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/png', contentBase64: PNG_BYTES.toString('base64'),
    }, { 'Idempotency-Key': randomUUID() }), 401, 'SESSION_INVALID');
    await expectProblem(await get(h, `/v1/evidence/EV-${randomUUID()}`), 401, 'SESSION_INVALID');
    await expectProblem(await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/png', contentBase64: PNG_BYTES.toString('base64'),
    }, { Cookie: landlordA.cookie, 'Idempotency-Key': randomUUID() }), 403, 'CSRF_TOKEN');
    await expectProblem(await Promise.resolve(h.app.request('/v1/evidence', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json', ...idem(landlordA) },
      body: JSON.stringify({ propertyCode: 'PROP-EV-A', mediaType: 'image/png', contentBase64: PNG_BYTES.toString('base64') }),
    })), 403, 'CSRF_ORIGIN');

    // Path traversal attempts via HTTP and direct helper call never escape evidenceDir.
    await expectProblem(await get(h, '/v1/evidence/..%2F..%2F.env', { Cookie: admin.cookie }), 400, 'INVALID_INPUT');
    await expectProblem(await get(h, '/v1/evidence/EV-..%2Fsecret', { Cookie: admin.cookie }), 400, 'INVALID_INPUT');
    expect(() => resolveSafeEvidenceFile(evidenceDir, '../etc', `EV-${randomUUID()}`)).toThrow();
    expect(() => resolveSafeEvidenceFile(evidenceDir, '1', 'EV-../../.env')).toThrow();

    expect(await count(h.fixtures, `SELECT count(*) AS n FROM audit_log WHERE action = 'EVIDENCE_CREATE'`)).toBe(beforeAudit);
  });

  it('TC-FR-018-APP-31 restricts synthetic PNG fallback strictly to legitimate DB-seeded fixtures and never substitutes synthetic content for missing real uploaded files', async () => {
    const seededRef = `EV-${randomUUID()}`;
    await q(`INSERT INTO damage_report(report_code,unit_id,room_id,bed_space_id,tenancy_id,asset_id,issue_category_id,description,reported_by,attachment_refs)
      SELECT 'RPT-EV-SEEDED',u.unit_id,r.room_id,b.bed_space_id,t.tenancy_id,pa.asset_id,ic.issue_category_id,
             'Seeded fixture report with synthetic ref',$1,ARRAY[$2]
      FROM tenancy t JOIN bed_space b ON b.bed_space_id=t.bed_space_id JOIN room r ON r.room_id=b.room_id
      JOIN rental_unit u ON u.unit_id=r.unit_id JOIN property_asset pa ON pa.bed_space_id=b.bed_space_id
      CROSS JOIN issue_category ic WHERE t.tenancy_code='TEN-T-EV-1' AND ic.category_code='CAT-EV-GEN'`, [tenant1User.id, seededRef]);

    const fallbackHarness = harness({ config: testConfig({ evidenceRoot: null }) });
    try {
      const fAdmin = await login(fallbackHarness, (await createUser(fallbackHarness.fixtures, 'admin')).email);
      fallbackHarness.ip = nextIp();
      const fTen1 = await login(fallbackHarness, tenant1User.email);
      fallbackHarness.ip = nextIp();
      const fLandlordB = await login(fallbackHarness, (await createUser(fallbackHarness.fixtures, 'landlord', { grants: ['PROP-EV-B'] })).email);

      const okAdmin = await get(fallbackHarness, `/v1/evidence/${seededRef}`, { Cookie: fAdmin.cookie });
      expect(okAdmin.status).toBe(200);
      const body = await okAdmin.json();
      expect(schemas.EvidenceObject.safeParse(body).success).toBe(true);
      expect(body).toMatchObject({ evidenceRef: seededRef, mediaType: 'image/png' });

      // Submitting tenant1 can also read own report's seeded ref; out-of-scope landlordB and unknown refs still get 404.
      expect((await get(fallbackHarness, `/v1/evidence/${seededRef}`, { Cookie: fTen1.cookie })).status).toBe(200);
      await expectProblem(await get(fallbackHarness, `/v1/evidence/${seededRef}`, { Cookie: fLandlordB.cookie }), 404, 'NOT_FOUND');
      await expectProblem(await get(fallbackHarness, `/v1/evidence/EV-${randomUUID()}`, { Cookie: fAdmin.cookie }), 404, 'NOT_FOUND');

      // Real uploaded file in fallback mode (recorded in audit_log EVIDENCE_CREATE): if its file disappears, it must 404 and NEVER return synthetic PNG.
      const upReal = await post(fallbackHarness, '/v1/evidence', {
        propertyCode: 'PROP-EV-A', mediaType: 'image/jpeg', contentBase64: JPEG_BYTES.toString('base64'),
      }, idem(fTen1));
      expect(upReal.status).toBe(201);
      const realRef = ((await upReal.json()) as { resultId: string }).resultId;
      expect((await post(fallbackHarness, '/v1/damage-reports', {
        reportCode: 'RPT-EV-REAL-MISSING', unitCode: 'U-EV-A1', roomCode: 'R-EV-A1-1', spaceCode: 'R-EV-A1-1-B1',
        issueCategoryCode: 'CAT-EV-GEN', description: 'Report with real upload whose blob is deleted', attachmentRefs: [realRef],
      }, idem(fTen1))).status).toBe(201);

      const [propA] = await q<{ property_id: string }>(`SELECT property_id::text AS property_id FROM property WHERE property_code='PROP-EV-A'`);
      const fallbackFile = resolveSafeEvidenceFile(join(tmpdir(), 'lintel-evidence-fallback'), propA.property_id, realRef);
      rmSync(fallbackFile, { force: true });

      await expectProblem(await get(fallbackHarness, `/v1/evidence/${realRef}`, { Cookie: fAdmin.cookie }), 404, 'NOT_FOUND');
      await expectProblem(await get(fallbackHarness, `/v1/evidence/${realRef}`, { Cookie: fTen1.cookie }), 404, 'NOT_FOUND');
    } finally {
      await fallbackHarness.close();
    }

    // In production mode, even DB-seeded refs never synthesize placeholder images.
    const prodDir = mkdtempSync(join(tmpdir(), 'lintel-ev-prod-'));
    const prodHarness = harness({ config: testConfig({ production: true, appOrigin: 'https://lintel.example', evidenceRoot: prodDir }) });
    try {
      const pAdmin = await post(prodHarness, '/v1/auth/login', {
        email: (await createUser(prodHarness.fixtures, 'admin')).email,
        password: 'correct horse battery staple',
      }, { Origin: 'https://lintel.example' });
      const cookie = (pAdmin.headers.get('Set-Cookie') ?? '').split(';')[0];
      await expectProblem(await get(prodHarness, `/v1/evidence/${seededRef}`, { Cookie: cookie }), 404, 'NOT_FOUND');
    } finally {
      await prodHarness.close();
      rmSync(prodDir, { recursive: true, force: true });
    }
  });

  it('TC-FR-018-APP-32 validates scoped evidenceRefs on verified-charge writes (rejecting nonexistent and foreign-property refs) and preserves final billing and tenant retrieval', async () => {
    await q(`INSERT INTO property_asset(asset_code,unit_id,room_id,bed_space_id,asset_type,description,created_at)
      SELECT 'ASSET-EV-BED2',r.unit_id,r.room_id,b.bed_space_id,'bed','Synthetic bed 2',now()-interval '30 days'
      FROM bed_space b JOIN room r USING(room_id) WHERE b.space_code='R-EV-A1-1-B2'`);
    await q(`INSERT INTO billing_cycle(cycle_code,property_id,period_start,period_end,billing_date,due_date)
      SELECT 'CYC-EV-2026-10',property_id,current_date-20,current_date+5,current_date,current_date+10 FROM property WHERE property_code='PROP-EV-A'`);

    // Complete move-in baseline for TEN-T-EV-2 on ASSET-EV-BED2.
    await q(`INSERT INTO condition_record(condition_code,asset_id,inspection_id,tenancy_id,condition_state,recorded_by)
      SELECT 'COND-EV-2-IN',pa.asset_id,i.inspection_id,t.tenancy_id,'good',$1
      FROM property_asset pa, tenancy t JOIN inspection i ON i.tenancy_id=t.tenancy_id AND i.kind='move_in'
      WHERE pa.asset_code='ASSET-EV-BED2' AND t.tenancy_code='TEN-T-EV-2'`, [landlordAUser.id]);
    await q(`UPDATE inspection SET status='performed',performed_at=now(),performed_by=$1 WHERE inspection_code='INSP-IN-TEN-T-EV-2'`, [landlordAUser.id]);

    const moveOutDate = (await q<{ d: string }>(`SELECT (current_date - 1)::text AS d`))[0].d;
    expect((await post(h, '/v1/tenancies/TEN-T-EV-2/close', {
      moveOut: moveOutDate, billingCycleCode: 'CYC-EV-2026-10',
    }, idem(landlordA))).status).toBe(200);

    expect((await post(h, '/v1/condition-records', {
      conditionCode: 'COND-EV-2-OUT', assetCode: 'ASSET-EV-BED2',
      inspectionCode: 'INSP-OUT-TEN-T-EV-2', tenancyCode: 'TEN-T-EV-2', conditionState: 'damaged',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/inspections/INSP-OUT-TEN-T-EV-2/complete', {
      conditionCodes: ['COND-EV-2-OUT'],
    }, idem(landlordA))).status).toBe(200);

    expect((await post(h, '/v1/damage-reports', {
      reportCode: 'RPT-EV-VC-2', unitCode: 'U-EV-A1', roomCode: 'R-EV-A1-1', spaceCode: 'R-EV-A1-1-B2',
      tenancyCode: 'TEN-T-EV-2', assetCode: 'ASSET-EV-BED2', issueCategoryCode: 'CAT-EV-GEN', description: 'Broken bed frame at move-out',
    }, idem(landlordA))).status).toBe(201);
    expect((await post(h, '/v1/damage-reports/RPT-EV-VC-2/verify', {
      classification: 'tenant_caused', tenancyCode: 'TEN-T-EV-2',
      inspectionCode: 'INSP-OUT-TEN-T-EV-2', baselineConditionCode: 'COND-EV-2-IN',
    }, idem(landlordA))).status).toBe(200);

    // Upload one valid photo on PROP-EV-A and one foreign photo on PROP-EV-B.
    const upA = await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-A', mediaType: 'image/jpeg', contentBase64: JPEG_BYTES.toString('base64'),
    }, idem(landlordA));
    const chargeRefA = ((await upA.json()) as { resultId: string }).resultId;
    const upB = await post(h, '/v1/evidence', {
      propertyCode: 'PROP-EV-B', mediaType: 'image/png', contentBase64: PNG_BYTES.toString('base64'),
    }, idem(admin));
    const foreignRefB = ((await upB.json()) as { resultId: string }).resultId;

    // Nonexistent and foreign-property evidenceRefs are rejected with 404 and zero verified_charge rows.
    await expectProblem(await post(h, '/v1/inspections/INSP-OUT-TEN-T-EV-2/verified-charge', {
      tenancyCode: 'TEN-T-EV-2', amountCentavos: 120000, currency: 'PHP',
      evidenceRefs: [`EV-${randomUUID()}`], reportCodes: ['RPT-EV-VC-2'],
    }, idem(admin)), 404, 'NOT_FOUND');
    await expectProblem(await post(h, '/v1/inspections/INSP-OUT-TEN-T-EV-2/verified-charge', {
      tenancyCode: 'TEN-T-EV-2', amountCentavos: 120000, currency: 'PHP',
      evidenceRefs: [foreignRefB], reportCodes: ['RPT-EV-VC-2'],
    }, idem(admin)), 404, 'NOT_FOUND');
    expect(await count(h.fixtures, `SELECT count(*) AS n FROM verified_charge WHERE tenancy_id=(SELECT tenancy_id FROM tenancy WHERE tenancy_code='TEN-T-EV-2')`)).toBe(0);

    // Valid PROP-EV-A evidenceRef succeeds, posts the final damage line, and unlocks tenant2 retrieval of chargeRefA.
    const okCharge = await post(h, '/v1/inspections/INSP-OUT-TEN-T-EV-2/verified-charge', {
      tenancyCode: 'TEN-T-EV-2', amountCentavos: 120000, currency: 'PHP',
      evidenceRefs: [chargeRefA], reportCodes: ['RPT-EV-VC-2'],
    }, idem(landlordA));
    expect(okCharge.status).toBe(201);

    const stmtRes = await get(h, '/v1/statements/FINAL-CYC-EV-2026-10-TEN-T-EV-2', { Cookie: tenant2.cookie });
    expect(stmtRes.status).toBe(200);
    const stmt = await stmtRes.json() as { items: Array<{ kind: string; amountCentavos: number; evidenceRefs?: string[] }> };
    expect(stmt.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'damage', amountCentavos: 120000, evidenceRefs: [chargeRefA] }),
    ]));

    expect((await get(h, `/v1/evidence/${chargeRefA}`, { Cookie: tenant2.cookie })).status).toBe(200);
    await expectProblem(await get(h, `/v1/evidence/${chargeRefA}`, { Cookie: tenant1.cookie }), 404, 'NOT_FOUND');
  });

  it('TC-NFR-SEC-006-APP-10 forbids EVIDENCE_ROOT overlap or symlink into APP_WEB_ROOT, requires EVIDENCE_ROOT in production, and persists blobs across app recreation', async () => {
    const tmpSandbox = mkdtempSync(join(tmpdir(), 'lintel-ev-cfg-'));
    try {
      const fakeWeb = join(tmpSandbox, 'web-dist');
      const nestedEv = join(fakeWeb, 'private-evidence');
      const parentEv = tmpSandbox;
      const linkDir = join(tmpSandbox, 'symlink-into-web');
      mkdirSync(fakeWeb, { recursive: true });
      writeFileSync(join(fakeWeb, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>');
      let symlinkCreated = false;
      try {
        symlinkSync(fakeWeb, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
        symlinkCreated = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'EPERM' || process.platform !== 'win32') throw err;
      }

      const baseEnv = {
        DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/x',
        SESSION_SECRET: 'ab'.repeat(32),
        IP_HASH_SALT: 'salt',
        APP_ORIGIN: ORIGIN,
        APP_WEB_ROOT: fakeWeb,
      };

      // Equal, nested inside APP_WEB_ROOT, parent of APP_WEB_ROOT, and symlink/junction into APP_WEB_ROOT all throw ConfigError.
      expect(() => loadConfig({ ...baseEnv, EVIDENCE_ROOT: fakeWeb })).toThrow(ConfigError);
      expect(() => loadConfig({ ...baseEnv, EVIDENCE_ROOT: nestedEv })).toThrow(/APP_WEB_ROOT/);
      expect(() => loadConfig({ ...baseEnv, EVIDENCE_ROOT: parentEv })).toThrow(/APP_WEB_ROOT/);
      if (symlinkCreated) {
        expect(() => loadConfig({ ...baseEnv, EVIDENCE_ROOT: join(linkDir, 'blobs') })).toThrow(/APP_WEB_ROOT/);
      }

      // Production requires explicit EVIDENCE_ROOT and refuses temporary fallback.
      expect(() => loadConfig({
        ...baseEnv,
        NODE_ENV: 'production',
        APP_ORIGIN: 'https://lintel.example',
      })).toThrow(/Production EVIDENCE_ROOT is required/);
      expect(() => createApp({
        config: testConfig({ production: true, appOrigin: 'https://lintel.example', evidenceRoot: null }),
        database: h.database,
      })).toThrow(/Production EVIDENCE_ROOT is required/);

      // Persistence across application recreation on the same private directory.
      const persistentDir = join(tmpSandbox, 'persistent-evidence');
      const app1 = harness({ config: testConfig({ evidenceRoot: persistentDir }) });
      let persistedRef = '';
      try {
        const s1 = await login(app1, landlordAUser.email);
        const up = await post(app1, '/v1/evidence', {
          propertyCode: 'PROP-EV-A', mediaType: 'image/webp', contentBase64: WEBP_BYTES.toString('base64'),
        }, idem(s1));
        expect(up.status).toBe(201);
        persistedRef = ((await up.json()) as { resultId: string }).resultId;
      } finally {
        await app1.close();
      }

      const app2 = harness({ config: testConfig({ evidenceRoot: persistentDir }) });
      try {
        const s2 = await login(app2, landlordAUser.email);
        const fetched = await get(app2, `/v1/evidence/${persistedRef}`, { Cookie: s2.cookie });
        expect(fetched.status).toBe(200);
        expect(await fetched.json()).toEqual({
          evidenceRef: persistedRef,
          mediaType: 'image/webp',
          contentBase64: WEBP_BYTES.toString('base64'),
        });
      } finally {
        await app2.close();
      }
    } finally {
      rmSync(tmpSandbox, { recursive: true, force: true });
    }
  });

  it('TC-NFR-SEC-006-APP-11 tightens or rejects permissive pre-existing root/property directories and cleans up temporary files when write or rename fails', async () => {
    const [propA] = await q<{ property_id: string }>(`SELECT property_id::text AS property_id FROM property WHERE property_code='PROP-EV-A'`);
    const permSandbox = mkdtempSync(join(tmpdir(), 'lintel-ev-perm-'));
    try {
      // 1. Pre-existing permissive (0777) EVIDENCE_ROOT and property subdirectory are tightened to 0700 at production startup and runtime.
      const permissiveRoot = join(permSandbox, 'preexisting-root');
      const permissivePropDir = join(permissiveRoot, propA.property_id);
      mkdirSync(permissivePropDir, { recursive: true, mode: 0o777 });
      chmodSync(permissiveRoot, 0o777);
      chmodSync(permissivePropDir, 0o777);

      const prodApp = harness({
        config: testConfig({ production: true, appOrigin: 'https://lintel.example', evidenceRoot: permissiveRoot }),
      });
      try {
        if (process.platform !== 'win32') {
          expect(lstatSync(permissiveRoot).mode & 0o777).toBe(0o700);
          expect(lstatSync(permissivePropDir).mode & 0o777).toBe(0o700);
        }

        // Loosen property directory again at runtime and verify upload re-enforces 0700 on directory and 0600 on blob.
        chmodSync(permissivePropDir, 0o755);
        const loginRes = await post(prodApp, '/v1/auth/login', {
          email: landlordAUser.email,
          password: 'correct horse battery staple',
        }, { Origin: 'https://lintel.example' });
        expect(loginRes.status).toBe(200);
        const cookie = (loginRes.headers.get('Set-Cookie') ?? '').split(';')[0];
        const csrf = ((await loginRes.json()) as { csrfToken: string }).csrfToken;

        const upRes = await Promise.resolve(prodApp.app.request('/v1/evidence', {
          method: 'POST',
          headers: {
            Origin: 'https://lintel.example',
            'Content-Type': 'application/json',
            Cookie: cookie,
            'X-CSRF-Token': csrf,
            'Idempotency-Key': randomUUID(),
          },
          body: JSON.stringify({
            propertyCode: 'PROP-EV-A',
            mediaType: 'image/png',
            contentBase64: PNG_BYTES.toString('base64'),
          }),
        }));
        expect(upRes.status).toBe(201);
        const uploadedRef = ((await upRes.json()) as { resultId: string }).resultId;
        const uploadedPath = resolveSafeEvidenceFile(permissiveRoot, propA.property_id, uploadedRef);
        if (process.platform !== 'win32') {
          expect(lstatSync(permissivePropDir).mode & 0o777).toBe(0o700);
          expect(lstatSync(uploadedPath).mode & 0o777).toBe(0o600);
        }
      } finally {
        await prodApp.close();
      }

      // 2. Platform-independent verification of POSIX mode enforcement and fail-closed refusal when chmod fails or mount ignores 0700.
      let simulatedMode = 0o40755;
      enforcePrivateDirSync('/virtual/evidence', 'EVIDENCE_ROOT', {
        platform: 'linux',
        lstatFn: () => ({ mode: simulatedMode, isDirectory: () => true, isSymbolicLink: () => false }),
        chmodFn: (_p, mode) => { simulatedMode = 0o40000 | mode; },
      });
      expect(simulatedMode & 0o777).toBe(0o700);

      expect(() => enforcePrivateDirSync('/virtual/ro-evidence', 'EVIDENCE_ROOT', {
        platform: 'linux',
        lstatFn: () => ({ mode: 0o40755, isDirectory: () => true, isSymbolicLink: () => false }),
        chmodFn: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
      })).toThrow(ConfigError);

      expect(() => enforcePrivateDirSync('/virtual/ignoring-mount', 'EVIDENCE_ROOT', {
        platform: 'linux',
        lstatFn: () => ({ mode: 0o40777, isDirectory: () => true, isSymbolicLink: () => false }),
        chmodFn: () => { /* mount ignores chmod and stays 0777 */ },
      })).toThrow(/0700/);

      await expect(enforcePrivateDir('/virtual/prop', 'Evidence property directory', {
        platform: 'linux',
        lstatFn: async () => ({ mode: 0o40750, isDirectory: () => true, isSymbolicLink: () => false }),
        chmodFn: async () => { /* retains group rx */ },
      })).rejects.toThrow(/0700/);

      // 3. Temporary file cleanup when writeFile fails mid-write or rename fails before final registration.
      const atomicDir = join(permSandbox, 'atomic-cleanup');
      mkdirSync(atomicDir, { recursive: true });
      const targetBlob = join(atomicDir, `EV-${randomUUID()}.bin`);

      await expect(writeEvidenceBlobAtomically(targetBlob, PNG_BYTES, {
        writeFileFn: async (tmpPath, data) => {
          await writeFileAsync(tmpPath, data.subarray(0, 4));
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        },
      })).rejects.toThrow(/ENOSPC/);
      expect(readdirSync(atomicDir)).toEqual([]);

      await expect(writeEvidenceBlobAtomically(targetBlob, PNG_BYTES, {
        renameFn: async () => {
          throw Object.assign(new Error('EIO: rename failed'), { code: 'EIO' });
        },
      })).rejects.toThrow(/EIO/);
      expect(readdirSync(atomicDir)).toEqual([]);
      expect(existsSync(targetBlob)).toBe(false);
    } finally {
      rmSync(permSandbox, { recursive: true, force: true });
    }
  });
});
