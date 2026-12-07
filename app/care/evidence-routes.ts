// Lintel Upkeep scoped private evidence storage (POST /v1/evidence and
// GET /v1/evidence/{evidenceRef}; SR-29, SR-10, SR-12, FR-008 scope,
// FR-010/012/018 attachments, FR-024 replay, NFR-SEC-006 no-store).
//
// Reconciliation between Issue #144 prose and the frozen OpenAPI 1.18.0 contract
// (AGENTS.md Source of Truth #4: contracts/openapi.yaml and contracts/zod/index.ts):
// 1. Upload wire format: JSON application/json EvidenceUpload
//    ({ propertyCode, mediaType, contentBase64 }) returning 201 MutationResult
//    ({ resultId: 'EV-<uuid>', resource: 'evidence', code: 'CREATED' }), rather
//    than multipart/form-data.
// 2. Download wire format: JSON application/json EvidenceObject
//    ({ evidenceRef, mediaType, contentBase64 }) with Cache-Control: no-store,
//    rather than raw binary streaming.
// 3. Supported media types: 'image/jpeg' | 'image/png' | 'image/webp' per Zod
//    EvidenceUpload/EvidenceObject (WebP rather than PDF; application/pdf fails
//    Zod validation with 400 INVALID_INPUT, while disguised non-image bytes such
//    as %PDF- under an image mediaType fail magic-byte verification with 422
//    UNPROCESSABLE rule FR-012).
// 4. Effective upload-size limit: governed by the contract-wide JSON body cap
//    MAX_JSON_BYTES = 262,144 bytes (256 KiB) in app/core/http.ts (answering 400
//    INVALID_INPUT when exceeded). Accounting for the ~65-90 byte JSON envelope
//    and 4/3 Base64 encoding overhead, the effective maximum raw binary image
//    payload is ~196,500 bytes (~192 KiB), rather than 5 MB. Raising this cap
//    requires a coordinated contract and HTTP-core PR.
// 5. Out-of-scope authorization code: 404 NOT_FOUND (no-oracle rule per
//    BR-AUTH-04, SR-10, SR-29 and security-privacy.md) for unknown or
//    ungranted properties and foreign evidence refs; 403 is reserved for
//    CSRF/Origin and role-guard refusals, and 401 for invalid sessions.
//
// Storage and fallback invariants:
// - EVIDENCE_ROOT must be private (mode 0700), writable, disjoint from
//   APP_WEB_ROOT (including symlink resolution), and explicitly configured in
//   production (NODE_ENV=production never falls back to temporary storage).
// - Synthetic 1x1 PNG fallback applies strictly in non-production environments
//   to legitimate DB-seeded fixture refs (refs present in domain tables with NO
//   EVIDENCE_CREATE audit row, such as db/seeds/003_move_out.sql). Real uploaded
//   evidence (recorded in audit_log action EVIDENCE_CREATE) never returns
//   synthetic content if its underlying disk file is missing.
import { randomUUID } from 'node:crypto';
import { accessSync, chmodSync, constants, lstatSync, mkdirSync, readdirSync, realpathSync, type Stats } from 'node:fs';
import { chmod, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { ConfigError, assertPrivateEvidenceRoot } from '../core/config.ts';
import type { Executor } from '../core/db.ts';
import { mount, readBody, respond, type Deps, type Env } from '../core/http.ts';
import { runIdempotent, type MutationOutcome } from '../core/idempotency.ts';
import { problems } from '../core/problem.ts';
import { staffPropertyPredicate, type Actor } from '../core/scope.ts';
import { TENANCY_SPACE } from '../rent/tenancy-routes.ts';
import { guardProblem } from './care-common.ts';

type MediaType = 'image/jpeg' | 'image/png' | 'image/webp';
type EvidenceSource = 'uploaded' | 'seeded';

interface EvidenceUploadBody {
  propertyCode: string;
  mediaType: MediaType;
  contentBase64: string;
}

const EVIDENCE_REF_RE = /^EV-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const PROPERTY_ID_RE = /^\d+$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SYNTHETIC_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

function staysInsideRoot(rootPath: string, candidatePath: string): boolean {
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = relative(norm(rootPath), norm(candidatePath));
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
}

export interface DirPermissionOpsSync {
  platform?: NodeJS.Platform;
  lstatFn?: (path: string) => Pick<Stats, 'mode' | 'isDirectory' | 'isSymbolicLink'>;
  chmodFn?: (path: string, mode: number) => void;
}

export interface DirPermissionOpsAsync {
  platform?: NodeJS.Platform;
  lstatFn?: (path: string) => Promise<Pick<Stats, 'mode' | 'isDirectory' | 'isSymbolicLink'>>;
  chmodFn?: (path: string, mode: number) => Promise<void>;
}

/**
 * Enforce and validate private 0700 permissions on an existing evidence directory.
 * mkdir(..., { mode: 0o700 }) does not tighten pre-existing directories; on POSIX,
 * group/world bits (0o077) are cleared via chmod(0o700) and re-verified via lstat.
 */
export function enforcePrivateDirSync(dirPath: string, label: string, ops: DirPermissionOpsSync = {}): void {
  const platform = ops.platform ?? process.platform;
  const statFn = ops.lstatFn ?? lstatSync;
  const chmodFn = ops.chmodFn ?? chmodSync;
  const info = statFn(dirPath);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new ConfigError(`${label} must be a real directory, not a symlink`);
  }
  if (platform === 'win32') return;
  if ((info.mode & 0o077) !== 0 || (info.mode & 0o700) !== 0o700) {
    try {
      chmodFn(dirPath, 0o700);
    } catch {
      throw new ConfigError(`${label} has non-private permissions and could not be restricted to 0700`);
    }
  }
  const verified = statFn(dirPath);
  if (verified.isSymbolicLink() || !verified.isDirectory() || (verified.mode & 0o077) !== 0 || (verified.mode & 0o700) !== 0o700) {
    throw new ConfigError(`${label} must have private 0700 permissions`);
  }
}

export async function enforcePrivateDir(dirPath: string, label: string, ops: DirPermissionOpsAsync = {}): Promise<void> {
  const platform = ops.platform ?? process.platform;
  const statFn = ops.lstatFn ?? lstat;
  const chmodFn = ops.chmodFn ?? chmod;
  const info = await statFn(dirPath);
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`${label} must be a real directory, not a symlink`);
  }
  if (platform === 'win32') return;
  if ((info.mode & 0o077) !== 0 || (info.mode & 0o700) !== 0o700) {
    try {
      await chmodFn(dirPath, 0o700);
    } catch {
      throw new Error(`${label} has non-private permissions and could not be restricted to 0700`);
    }
  }
  const verified = await statFn(dirPath);
  if (verified.isSymbolicLink() || !verified.isDirectory() || (verified.mode & 0o077) !== 0 || (verified.mode & 0o700) !== 0o700) {
    throw new Error(`${label} must have private 0700 permissions`);
  }
}

export interface AtomicWriteOps {
  platform?: NodeJS.Platform;
  writeFileFn?: (path: string, data: Buffer, options: { mode: number }) => Promise<void>;
  chmodFn?: (path: string, mode: number) => Promise<void>;
  renameFn?: (oldPath: string, newPath: string) => Promise<void>;
  rmFn?: (path: string, options: { force: boolean }) => Promise<void>;
}

/**
 * Write an evidence file via a sibling temporary file and atomic rename, ensuring
 * the temporary file is always unlinked if writeFile, chmod, or rename fails.
 */
export async function writeEvidenceBlobAtomically(
  targetFile: string,
  bytes: Buffer,
  ops: AtomicWriteOps = {},
): Promise<void> {
  const platform = ops.platform ?? process.platform;
  const writeFn = ops.writeFileFn ?? writeFile;
  const chmodFn = ops.chmodFn ?? chmod;
  const renameFn = ops.renameFn ?? rename;
  const rmFn = ops.rmFn ?? rm;
  const tmpFile = `${targetFile}.tmp-${randomUUID()}`;
  try {
    await writeFn(tmpFile, bytes, { mode: 0o600 });
    if (platform !== 'win32') {
      await chmodFn(tmpFile, 0o600);
    }
    await renameFn(tmpFile, targetFile);
  } catch (error) {
    await rmFn(tmpFile, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * Resolve an evidence binary path strictly inside rootDir/<propertyId>/<evidenceRef>.bin.
 * Rejects malformed identifiers, null bytes, symlinked property directories, and any path escaping rootDir.
 */
export function resolveSafeEvidenceFile(rootDir: string, propertyId: string, evidenceRef: string): string {
  if (!rootDir || rootDir.includes('\0')) throw new Error('Invalid evidence root directory');
  if (!PROPERTY_ID_RE.test(propertyId)) throw new Error('Invalid property identifier');
  if (!EVIDENCE_REF_RE.test(evidenceRef)) throw new Error('Invalid evidence reference');
  const resolvedRoot = resolve(rootDir);
  const target = resolve(resolvedRoot, propertyId, `${evidenceRef}.bin`);
  if (!staysInsideRoot(resolvedRoot, target)) {
    throw new Error('Evidence path escapes root directory');
  }
  const propDir = dirname(target);
  try {
    const dirStat = lstatSync(propDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new Error('Evidence property directory must not be a symlink');
    }
    const realRoot = realpathSync(resolvedRoot);
    const realPropDir = realpathSync(propDir);
    if (!staysInsideRoot(realRoot, realPropDir)) {
      throw new Error('Resolved evidence directory escapes root directory');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }
  return target;
}

async function ensureSafePropertyDir(storageRoot: string, propDir: string): Promise<void> {
  await mkdir(propDir, { recursive: true, mode: 0o700 });
  await enforcePrivateDir(propDir, 'Evidence property directory');
  const [realRoot, realDir] = await Promise.all([realpath(storageRoot), realpath(propDir)]);
  if (!staysInsideRoot(realRoot, realDir)) {
    throw new Error('Evidence property directory escapes storage root');
  }
}

function validateImageMagic(mediaType: MediaType, bytes: Buffer): void {
  let valid = false;
  if (mediaType === 'image/jpeg') {
    valid = bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  } else if (mediaType === 'image/png') {
    valid = bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_MAGIC);
  } else if (mediaType === 'image/webp') {
    valid = bytes.length >= 12
      && bytes.subarray(0, 4).toString('ascii') === 'RIFF'
      && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  if (!valid) {
    throw guardProblem('FR-012', 'The decoded payload does not match the declared image mediaType.');
  }
}

async function resolveUploadProperty(executor: Executor, actor: Actor, propertyCode: string): Promise<{ property_id: string }> {
  if (actor.role === 'tenant') {
    if (actor.tenantId === null) throw problems.notFound();
    const rows = await executor.execute<{ property_id: string }>(sql`
      SELECT p.property_id::text AS property_id
      FROM tenancy t ${TENANCY_SPACE}
      WHERE t.tenant_id = ${actor.tenantId}
        AND t.status = 'active' AND t.stay @> current_date
        AND p.property_code = ${propertyCode}
      LIMIT 1`);
    if (!rows.rows[0]) throw problems.notFound();
    return rows.rows[0];
  }
  const rows = await executor.execute<{ property_id: string }>(sql`
    SELECT p.property_id::text AS property_id FROM property p
    WHERE p.property_code = ${propertyCode} AND ${staffPropertyPredicate(actor, sql`p.property_id`)}`);
  if (!rows.rows[0]) throw problems.notFound();
  return rows.rows[0];
}

async function resolveEvidenceAccess(
  executor: Executor,
  actor: Actor,
  evidenceRef: string,
): Promise<{ propertyId: string; mediaType: MediaType; source: EvidenceSource }> {
  // Check whether this ref originated from a real upload (audit_log EVIDENCE_CREATE).
  const uploadMeta = await executor.execute<{ property_id: string; actor_id: string | null; media_type: MediaType | null }>(sql`
    SELECT property_id::text AS property_id, actor_id, after_row->>'mediaType' AS media_type
    FROM audit_log
    WHERE action = 'EVIDENCE_CREATE' AND target_type = 'evidence' AND target_id = ${evidenceRef}
    ORDER BY id DESC LIMIT 1`);
  const uploaded = uploadMeta.rows[0] ?? null;

  if (actor.role === 'tenant') {
    if (actor.tenantId === null) throw problems.notFound();
    if (uploaded && uploaded.actor_id === actor.userId) {
      return {
        propertyId: uploaded.property_id,
        mediaType: uploaded.media_type ?? 'image/png',
        source: 'uploaded',
      };
    }

    const linked = await executor.execute<{ property_id: string }>(sql`
      SELECT u.property_id::text AS property_id
      FROM damage_report d JOIN rental_unit u ON u.unit_id = d.unit_id
      WHERE d.reported_by = ${actor.userId} AND ${evidenceRef} = ANY(d.attachment_refs)
      UNION ALL
      SELECT p.property_id::text AS property_id
      FROM verified_charge vc JOIN tenancy t ON t.tenancy_id = vc.tenancy_id ${TENANCY_SPACE}
      WHERE t.tenant_id = ${actor.tenantId} AND ${evidenceRef} = ANY(vc.evidence_refs)
      LIMIT 1`);
    if (!linked.rows[0]) throw problems.notFound();
    return {
      propertyId: uploaded?.property_id ?? linked.rows[0].property_id,
      mediaType: uploaded?.media_type ?? 'image/png',
      source: uploaded ? 'uploaded' : 'seeded',
    };
  }

  if (uploaded) {
    const allowed = await executor.execute(sql`
      SELECT 1 FROM property p
      WHERE p.property_id = ${uploaded.property_id}::bigint AND ${staffPropertyPredicate(actor, sql`p.property_id`)}`);
    if (!allowed.rows[0]) throw problems.notFound();
    return {
      propertyId: uploaded.property_id,
      mediaType: uploaded.media_type ?? 'image/png',
      source: 'uploaded',
    };
  }

  // No EVIDENCE_CREATE row exists: only legitimate DB-seeded fixture refs may resolve here.
  const seeded = await executor.execute<{ property_id: string }>(sql`
    SELECT u.property_id::text AS property_id
    FROM damage_report d JOIN rental_unit u ON u.unit_id = d.unit_id
    WHERE ${evidenceRef} = ANY(d.attachment_refs) AND ${staffPropertyPredicate(actor, sql`u.property_id`)}
    UNION ALL
    SELECT u.property_id::text AS property_id
    FROM condition_record cr JOIN property_asset pa ON pa.asset_id = cr.asset_id JOIN rental_unit u ON u.unit_id = pa.unit_id
    WHERE ${evidenceRef} = ANY(cr.attachment_refs) AND ${staffPropertyPredicate(actor, sql`u.property_id`)}
    UNION ALL
    SELECT p.property_id::text AS property_id
    FROM verified_charge vc JOIN tenancy t ON t.tenancy_id = vc.tenancy_id ${TENANCY_SPACE}
    WHERE ${evidenceRef} = ANY(vc.evidence_refs) AND ${staffPropertyPredicate(actor, sql`p.property_id`)}
    LIMIT 1`);
  if (!seeded.rows[0]) throw problems.notFound();
  return { propertyId: seeded.rows[0].property_id, mediaType: 'image/png', source: 'seeded' };
}

function initStorageRoot(deps: Deps): string | null {
  const { production, webRoot, evidenceRoot } = deps.config;
  if (evidenceRoot === null && production) {
    throw new ConfigError('Production EVIDENCE_ROOT is required');
  }
  if (typeof evidenceRoot === 'string') {
    const safeRoot = assertPrivateEvidenceRoot(evidenceRoot, webRoot);
    mkdirSync(safeRoot, { recursive: true, mode: 0o700 });
    enforcePrivateDirSync(safeRoot, 'EVIDENCE_ROOT');
    try {
      accessSync(safeRoot, constants.R_OK | constants.W_OK);
    } catch {
      throw new ConfigError('EVIDENCE_ROOT must be a readable and writable directory');
    }
    for (const entry of readdirSync(safeRoot, { withFileTypes: true })) {
      if (PROPERTY_ID_RE.test(entry.name)) {
        enforcePrivateDirSync(join(safeRoot, entry.name), `EVIDENCE_ROOT property directory ${entry.name}`);
      }
    }
    return safeRoot;
  }
  if (production) {
    // Programmatic production config without evidenceRoot (for example HSTS-only test harnesses):
    // never silently allocate temporary storage in production.
    return null;
  }
  const fallbackRoot = join(tmpdir(), 'lintel-evidence-fallback');
  mkdirSync(fallbackRoot, { recursive: true, mode: 0o700 });
  enforcePrivateDirSync(fallbackRoot, 'EVIDENCE_ROOT fallback');
  return assertPrivateEvidenceRoot(fallbackRoot, webRoot);
}

export function mountEvidenceRoutes(app: Hono<Env>, deps: Deps): void {
  const { db } = deps.database;
  const storageRoot = initStorageRoot(deps);

  const requireStorageRoot = (): string => {
    if (storageRoot === null) {
      throw new Error('Evidence storage root is not configured');
    }
    return storageRoot;
  };

  mount(app, deps, 'POST', '/v1/evidence', async c => {
    const activeRoot = requireStorageRoot();
    const body = await readBody<EvidenceUploadBody>(c);
    const actor = c.get('actor');
    // wire-rules.md: re-check current scope before any Idempotency-Key replay.
    await resolveUploadProperty(db, actor, body.propertyCode);
    const bytes = Buffer.from(body.contentBase64, 'base64');
    validateImageMagic(body.mediaType, bytes);

    let pendingTmpFile: string | null = null;
    let writtenFile: string | null = null;
    try {
      const out = await runIdempotent(deps.database, {
        actor, method: c.req.method, path: c.req.path, key: c.get('idempotencyKey'), body,
        execute: async tx => {
          const prop = await resolveUploadProperty(tx, actor, body.propertyCode);
          const evidenceRef = `EV-${randomUUID()}`;
          const targetFile = resolveSafeEvidenceFile(activeRoot, prop.property_id, evidenceRef);
          await ensureSafePropertyDir(activeRoot, dirname(targetFile));
          await writeEvidenceBlobAtomically(targetFile, bytes, {
            writeFileFn: async (tmpPath, data, opts) => {
              pendingTmpFile = tmpPath;
              await writeFile(tmpPath, data, opts);
            },
          });
          writtenFile = targetFile;
          pendingTmpFile = null;
          return {
            result: { resultId: evidenceRef, resource: 'evidence', code: 'CREATED' },
            status: 201,
            audit: {
              action: 'EVIDENCE_CREATE',
              targetType: 'evidence',
              targetId: evidenceRef,
              propertyId: BigInt(prop.property_id),
              before: null,
              after: {
                evidenceRef,
                propertyCode: body.propertyCode,
                mediaType: body.mediaType,
                byteLength: bytes.length,
              },
            },
          } satisfies MutationOutcome;
        },
      });
      return respond(c, out.body, out.status);
    } catch (error) {
      if (pendingTmpFile !== null) {
        await rm(pendingTmpFile, { force: true }).catch(() => {});
      }
      if (writtenFile !== null) {
        await rm(writtenFile, { force: true }).catch(() => {});
      }
      throw error;
    }
  });

  mount(app, deps, 'GET', '/v1/evidence/{evidenceRef}', async c => {
    const activeRoot = requireStorageRoot();
    const rawRef = c.req.param('evidenceRef') ?? '';
    if (!EVIDENCE_REF_RE.test(rawRef)) {
      throw problems.invalidInput('Invalid parameter: evidenceRef', [{ path: 'evidenceRef', message: 'Invalid evidenceRef' }]);
    }
    const actor = c.get('actor');
    const access = await resolveEvidenceAccess(db, actor, rawRef);
    const filePath = resolveSafeEvidenceFile(activeRoot, access.propertyId, rawRef);
    try {
      await enforcePrivateDir(dirname(filePath), 'Evidence property directory');
      const info = await lstat(filePath);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw problems.notFound();
      }
      const [realRoot, realTarget] = await Promise.all([realpath(activeRoot), realpath(filePath)]);
      if (!staysInsideRoot(realRoot, realTarget)) {
        throw problems.notFound();
      }
      const bytes = await readFile(realTarget);
      return respond(
        c,
        { evidenceRef: rawRef, mediaType: access.mediaType, contentBase64: bytes.toString('base64') },
        200,
        { 'Cache-Control': 'no-store' },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        // Synthetic fallback is strictly restricted to DB-seeded fixture references
        // (no EVIDENCE_CREATE row in audit_log) in non-production environments.
        if (access.source === 'seeded' && !deps.config.production) {
          return respond(
            c,
            { evidenceRef: rawRef, mediaType: 'image/png', contentBase64: SYNTHETIC_PNG_BASE64 },
            200,
            { 'Cache-Control': 'no-store' },
          );
        }
        throw problems.notFound();
      }
      throw error;
    }
  });
}
