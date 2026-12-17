// Runtime configuration from the environment template (.env.example, SR-30).
// Values are validated once at start; secrets are never logged or echoed.
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import type { MailConfig } from './mailer.ts';

export interface AppConfig {
  databaseUrl: string;
  sessionSecret: Buffer;
  ipHashSalt: string;
  appPort: number;
  appOrigin: string;
  production: boolean;
  /** Listen address (APP_HOST, ADR0026 D3). Absent means 127.0.0.1. */
  appHost?: string;
  /** Absolute directory of the built web/ bundle (APP_WEB_ROOT, ADR0026 D1). Absent means the API serves no files. */
  webRoot?: string | null;
  /** Private evidence directory (EVIDENCE_ROOT, SR-29). Required in production; never inside APP_WEB_ROOT. */
  evidenceRoot?: string | null;
  /** Optional SMTP email transport configuration for BE-L8 password recovery. */
  mail?: MailConfig;
}

export class ConfigError extends Error {}

const HEX = /^[0-9a-fA-F]+$/;

/**
 * Resolve a target path through realpathSync on its deepest existing ancestor so
 * symlinks pointing into APP_WEB_ROOT are caught even before leaf subdirectories exist.
 */
export function effectivePath(rawPath: string): string {
  const lexical = resolve(rawPath);
  const pending: string[] = [];
  let cur = lexical;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    pending.unshift(basename(cur));
    cur = parent;
  }
  const base = existsSync(cur) ? realpathSync(cur) : cur;
  return pending.length > 0 ? resolve(base, ...pending) : base;
}

function sameOrInside(parentDir: string, candidate: string): boolean {
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const rel = relative(norm(parentDir), norm(candidate));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Enforce SR-29 private storage isolation: EVIDENCE_ROOT must not be the filesystem
 * root and must not overlap APP_WEB_ROOT (either lexically or after resolving symlinks).
 */
export function assertPrivateEvidenceRoot(evidenceRoot: string, webRoot?: string | null): string {
  if (!evidenceRoot || evidenceRoot.includes('\0')) {
    throw new ConfigError('EVIDENCE_ROOT must be a valid path');
  }
  const lexEv = resolve(evidenceRoot);
  const effEv = effectivePath(evidenceRoot);
  if (dirname(lexEv) === lexEv || dirname(effEv) === effEv) {
    throw new ConfigError('EVIDENCE_ROOT must be a dedicated private directory, not the filesystem root');
  }
  if (webRoot) {
    const lexWeb = resolve(webRoot);
    const effWeb = effectivePath(webRoot);
    if (
      sameOrInside(lexWeb, lexEv) || sameOrInside(lexEv, lexWeb) ||
      sameOrInside(effWeb, effEv) || sameOrInside(effEv, effWeb)
    ) {
      throw new ConfigError('EVIDENCE_ROOT must not overlap APP_WEB_ROOT');
    }
  }
  return effEv;
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const missing = ['DATABASE_URL', 'SESSION_SECRET', 'IP_HASH_SALT', 'APP_ORIGIN'].filter(name => !env[name]);
  if (missing.length) throw new ConfigError(`Missing required environment variables: ${missing.join(', ')}`);
  const secret = env.SESSION_SECRET as string;
  // .env.example: 32 bytes minimum, generated with openssl rand -hex 32.
  if (!HEX.test(secret) || secret.length % 2 !== 0 || secret.length < 64) {
    throw new ConfigError('SESSION_SECRET must be at least 32 bytes of hex');
  }
  const port = Number(env.APP_PORT ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError('APP_PORT must be a TCP port');
  let origin: URL;
  try {
    origin = new URL(env.APP_ORIGIN as string);
  } catch {
    throw new ConfigError('APP_ORIGIN must be an absolute origin');
  }
  if (origin.origin !== env.APP_ORIGIN) throw new ConfigError('APP_ORIGIN must be an exact origin with no path');
  const production = env.NODE_ENV === 'production';
  if (production && origin.protocol !== 'https:') throw new ConfigError('Production APP_ORIGIN must use https');
  // ADR0026 D3: the default stays loopback; a container sets 0.0.0.0 explicitly.
  const host = env.APP_HOST || '127.0.0.1';
  if (!/^[A-Za-z0-9.:-]+$/.test(host)) throw new ConfigError('APP_HOST must be a host name or IP address');
  // ADR0026 D1: the built SPA directory, absolute so the working directory never changes what is served.
  const webRoot = env.APP_WEB_ROOT || null;
  if (webRoot !== null && !(webRoot.startsWith('/') || isAbsolute(webRoot))) throw new ConfigError('APP_WEB_ROOT must be an absolute path');
  const rawEvidence = env.EVIDENCE_ROOT?.trim() || null;
  if (production && rawEvidence === null) {
    throw new ConfigError('Production EVIDENCE_ROOT is required');
  }
  const evidenceRoot = rawEvidence === null ? null : assertPrivateEvidenceRoot(rawEvidence, webRoot);
  const smtpHost = env.SMTP_HOST?.trim() || null;
  const smtpPort = Number(env.SMTP_PORT ?? '587');
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
    throw new ConfigError('SMTP_PORT must be a TCP port');
  }
  const smtpSecure = env.SMTP_SECURE === 'true' || smtpPort === 465;
  const resetPath = (env.PASSWORD_RESET_PATH?.trim() || '/forgot-password');
  if (!resetPath.startsWith('/') || resetPath.startsWith('//')) {
    throw new ConfigError('PASSWORD_RESET_PATH must be a relative path starting with /');
  }
  const mail: MailConfig = {
    smtpHost,
    smtpPort,
    smtpSecure,
    smtpUser: env.SMTP_USER?.trim() || null,
    smtpPass: env.SMTP_PASS || null,
    mailFrom: env.MAIL_FROM?.trim() || null,
    resetPath,
  };
  return {
    databaseUrl: env.DATABASE_URL as string,
    sessionSecret: Buffer.from(secret, 'hex'),
    ipHashSalt: env.IP_HASH_SALT as string,
    appPort: port,
    appOrigin: origin.origin,
    production,
    appHost: host,
    webRoot,
    evidenceRoot,
    mail,
  };
}
