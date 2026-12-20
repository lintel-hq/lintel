// Typed fetch wrapper for the Lintel API (contracts/openapi.yaml 1.2.0).
// Session: the HttpOnly cookie rides on same-origin requests; the CSRF token
// comes from GET /v1/auth/me or the login result and is held in memory only
// (security-privacy.md). Every 2xx body is parsed with the contract Zod schema,
// so a drifted response fails loudly instead of rendering wrong numbers.
import { schemas } from '../../../contracts/zod/index.ts';
import type { Problem, ProblemCode, Schemas } from './types';

export class ApiProblem extends Error {
  readonly status: number;
  readonly code: ProblemCode | 'NETWORK' | 'CONTRACT';
  readonly detail: string;
  readonly details: { path: string; message: string }[];
  readonly rule?: string;
  readonly retryAfter?: string;

  constructor(status: number, code: ApiProblem['code'], detail: string, extra: Partial<Problem> & { retryAfter?: string } = {}) {
    super(detail);
    this.name = 'ApiProblem';
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.details = extra.details ?? [];
    this.rule = extra.rule;
    this.retryAfter = extra.retryAfter;
  }
}

type SchemaName = keyof Schemas & string;
type Query = Record<string, string | number | undefined>;

interface RequestOptions {
  query?: Query;
  body?: unknown;
  idempotencyKey?: string;
}

let csrfToken: string | null = null;
let onSessionInvalid: (() => void) | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function setSessionInvalidHandler(handler: (() => void) | null): void {
  onSessionInvalid = handler;
}

function buildUrl(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

async function toProblem(res: Response): Promise<ApiProblem> {
  const retryAfter = res.headers.get('Retry-After') ?? undefined;
  try {
    const body = (await res.json()) as Partial<Problem>;
    if (body && typeof body.code === 'string' && typeof body.detail === 'string') {
      return new ApiProblem(res.status, body.code, body.detail, { ...body, retryAfter });
    }
  } catch {
    // Not a problem document; fall through to a generic problem.
  }
  return new ApiProblem(res.status, 'INTERNAL', `The server answered ${res.status} without a problem document.`, { retryAfter });
}

async function requestWithMeta<N extends SchemaName>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  response: N | null,
  options: RequestOptions = {},
): Promise<{ data: Schemas[N]; status: number }> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(buildUrl(path, options.query), {
      method,
      headers,
      credentials: 'same-origin',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiProblem(0, 'NETWORK', 'The Lintel server could not be reached.');
  }

  if (!res.ok) {
    const problem = await toProblem(res);
    if (problem.code === 'SESSION_INVALID') onSessionInvalid?.();
    throw problem;
  }
  if (response === null || res.status === 204) return { data: undefined as unknown as Schemas[N], status: res.status };

  const json: unknown = await res.json();
  const schema = schemas[response];
  const parsed = schema ? schema.safeParse(json) : { success: false as const };
  if (!parsed.success) {
    throw new ApiProblem(res.status, 'CONTRACT', `The ${response} response did not match the API contract.`);
  }
  return { data: parsed.data as Schemas[N], status: res.status };
}

export async function request<N extends SchemaName>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  response: N | null,
  options: RequestOptions = {},
): Promise<Schemas[N]> {
  const { data } = await requestWithMeta(method, path, response, options);
  return data;
}

export const api = {
  get: <N extends SchemaName>(path: string, response: N, query?: Query) => request('GET', path, response, { query }),
  post: <N extends SchemaName>(path: string, response: N | null, body?: unknown, idempotencyKey?: string) =>
    request('POST', path, response, { body, idempotencyKey }),
  postWithStatus: <N extends SchemaName>(path: string, response: N | null, body?: unknown, idempotencyKey?: string) =>
    requestWithMeta('POST', path, response, { body, idempotencyKey }),
  patch: <N extends SchemaName>(path: string, response: N | null, body?: unknown, idempotencyKey?: string) =>
    request('PATCH', path, response, { body, idempotencyKey }),
  delete: <N extends SchemaName>(path: string, response: N | null, idempotencyKey?: string) =>
    request('DELETE', path, response, { idempotencyKey }),
};

/** A fresh Idempotency-Key per user intent (wire-rules.md). */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
