import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { jsonSchemas } from '../zod/index.ts';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('routes.json', root), 'utf8'));
const components = jsonSchemas();
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const header = (name: string) => ({ $ref: `#/components/parameters/${name}` });
const paths: Record<string, any> = {};
const securityHeaders = {
  'Cache-Control': { description: 'no-store on /v1 responses', schema: { type: 'string', const: 'no-store' } },
  'X-Content-Type-Options': { description: 'nosniff', schema: { type: 'string', const: 'nosniff' } },
  'Referrer-Policy': { description: 'no-referrer', schema: { type: 'string', const: 'no-referrer' } },
  'X-Frame-Options': { description: 'DENY', schema: { type: 'string', const: 'DENY' } },
  'Cross-Origin-Opener-Policy': { description: 'same-origin', schema: { type: 'string', const: 'same-origin' } },
  'Content-Security-Policy': { description: 'Same-origin policy; no unsafe-inline; exact policy in security-privacy.md', schema: { type: 'string' } },
  'Strict-Transport-Security': { description: 'Production TLS only; local HTTP does not send HSTS', schema: { type: 'string' } },
};
const reusableHeaders = Object.fromEntries(Object.keys(securityHeaders).map(name => [name, { $ref: `#/components/headers/${name}` }]));
// BR-AUTH-12 renewal rotation (wire-rules.md): the first authenticated response
// after a session is 60 minutes old carries a fresh session cookie, whatever its
// status once the session, CSRF and role guards passed. 401 and 503 never do.
const rotatedCookie = { description: 'Renewal rotation (BR-AUTH-12): sent on the first authenticated response after the session is 60 minutes old. The client then re-reads its CSRF token from GET /v1/auth/me. __Host-rt_session in production; rt_session_dev locally.', schema: { type: 'string' } };
const problemResponses = Object.fromEntries([400, 401, 403, 404, 409, 422, 429, 500, 503].map(status => [`Problem${status}`, {
  description: status === 409 ? 'RFC 9457 error; no SQL/private object fields. 409 carries the current domain guard code; DUPLICATE_RESOURCE names the clashing field in detail and details[].path. Status/code/rule semantics follow wire-rules.md.' : 'RFC 9457 error; no SQL/private object fields. Status/code/rule semantics follow wire-rules.md.',
  headers: { ...reusableHeaders, ...(status === 429 ? { 'Retry-After': { schema: { type: 'string' }, description: 'Seconds until retry is permitted' } } : {}), ...(status !== 401 && status !== 503 ? { 'Set-Cookie': rotatedCookie } : {}) },
  content: { 'application/problem+json': { schema: ref('Problem') } },
}]));
for (const route of manifest.routes) {
  const parameters: any[] = [];
  for (const match of route.path.matchAll(/\{([^}]+)\}/g)) {
    const name = match[1];
    const schema = name === 'evidenceRef' ? 'EvidenceRef' : route.path.startsWith('/v1/auth/users/') && name === 'id' ? null : 'PublicCode';
    parameters.push({ name, in: 'path', required: true, description: schema === 'PublicCode' ? 'Public code of the resource, never its private BIGINT key. Scope is checked in SQL.' : 'Opaque UUID/evidence identifier; no permission is derived from it.', schema: schema ? ref(schema) : { type: 'string', format: 'uuid' } });
  }
  if (route.query) {
    const query: any = components[route.query];
    const shapes = query.anyOf || [query];
    const properties = Object.assign({}, ...shapes.map((s: any) => s.properties || {}));
    const required = new Set<string>((shapes[0].required || []).filter((name: string) => shapes.every((s: any) => s.required?.includes(name))));
    for (const [name, schema] of Object.entries(properties)) parameters.push({ name, in: 'query', required: required.has(name), schema, description: route.query === 'OccupancyQuery' && (name === 'unitCode' || name === 'roomCode') ? 'Occupancy requires unitCode or roomCode; both supplied refs must agree.' : 'Public code or typed filter; final predicate is scoped.' });
  }
  if (route.origin) parameters.push(header('Origin'));
  if (route.csrf) parameters.push(header('CsrfToken'));
  if (route.idempotent) parameters.push(header('IdempotencyKey'));
  const headers: any = { ...reusableHeaders };
  if (route.response?.endsWith('Page')) {
    headers.Link = { description: 'Pagination links, offset page/limit and stable creation/key order', schema: { type: 'string' } };
    headers['X-Total-Count'] = { description: 'Count after scope/filter predicates', schema: { type: 'integer', minimum: 0 } };
  }
  if (route.path === '/v1/auth/login' || route.path === '/v1/auth/logout') headers['Set-Cookie'] = { description: 'Set/clear __Host-rt_session in production; rt_session_dev locally. Secure/HttpOnly/SameSite=Strict as applicable.', schema: { type: 'string' } };
  else if (route.roles.length) headers['Set-Cookie'] = rotatedCookie;
  if (route.idempotent) headers['X-Idempotent-Replay'] = { description: 'true on a committed same-key/body replay; no new domain writes', schema: { type: 'string', enum: ['true', 'false'] } };
  const success = { description: 'Authorized success; business/SQL guards in the live requirement and schema design.', headers, ...(route.response ? { content: { 'application/json': { schema: ref(route.response) } } } : {}) };
  const responses: any = { [String(route.success)]: success };
  if (route.idempotent && route.success !== 200) responses['200'] = { ...success, description: 'Original committed minimal result, or existing posted cycle result, with zero new domain writes.' };
  const errors = route.roles.length ? [400, 401, 403, 404, 409, 422, 429, 500] : route.path === '/v1/auth/register' ? [400, 403, 409, 429, 500] : [400, 401, 429, 500];
  if (route.path === '/v1/health') errors.splice(0, errors.length, 503);
  for (const status of errors) responses[String(status)] = { $ref: `#/components/responses/Problem${status}` };
  const operation: any = {
    operationId: route.operationId,
    summary: `${route.method} ${route.path}`,
    description: 'Authored interface, not implemented route code. Scope, ancestry, state and rollback are checked in the operation; Zod validates wire shape only.',
    tags: [route.path.startsWith('/v1/auth') ? 'identity' : /assets|condition|inspection|damage|care|maintenance|repair|evidence|report-context/.test(route.path) ? 'upkeep' : route.path === '/v1/health' ? 'operations' : 'ledger'],
    security: route.roles.length ? [{ SessionCookie: [] }, { DevelopmentSessionCookie: [] }] : [],
    parameters,
    ...(route.body ? { requestBody: { required: true, content: { 'application/json': { schema: ref(route.body) } } } } : {}),
    responses, 'x-roles': route.roles, 'x-property-scope': route.scope, 'x-requirements': route.requirements,
    'x-idempotency': route.idempotent ? 'committed-domain-key' : 'auth-lifecycle-or-read', 'x-origin-required': route.origin,
    ...(route.query ? { 'x-query-schema': ref(route.query) } : {}),
  };
  (paths[route.path] ??= {})[route.method.toLowerCase()] = operation;
}
const document = {
  openapi: '3.1.0',
  info: { title: 'Lintel internal HTTP API', version: manifest.version, description: 'One application, one PostgreSQL schema, one UI. Initial authored review contract; G2 freeze and implementation remain pending. YAML is the review/frozen wire authority; matching Zod and route metadata may not drift.' },
  servers: [{ url: '/', description: 'Same-origin SPA/API; application server is not running in this authoring change.' }],
  'x-status': 'authored-review-pending', 'x-max-json-request-bytes': 262144,
  'x-source': 'C03 surviving 50 pairs plus existing FR care/configuration/security flows; see routes.json and endpoint-inventory.md.',
  paths,
  components: {
    schemas: components,
    headers: securityHeaders,
    responses: problemResponses,
    securitySchemes: { SessionCookie: { type: 'apiKey', in: 'cookie', name: '__Host-rt_session' }, DevelopmentSessionCookie: { type: 'apiKey', in: 'cookie', name: 'rt_session_dev' } },
    parameters: {
      IdempotencyKey: { name: 'Idempotency-Key', in: 'header', required: true, description: 'Scoped to actor and canonical route; original minimal result200 on same key/body;422 KEY_REUSE on changed body. No credential body enters the domain replay store.', schema: { type: 'string', minLength: 1 } },
      CsrfToken: { name: 'X-CSRF-Token', in: 'header', required: true, description: 'Exact token check for unsafe authenticated session requests; never logged.', schema: { type: 'string', minLength: 1 } },
      Origin: { name: 'Origin', in: 'header', required: true, description: 'Exact approved same-origin value; login/password reset require origin without an existing CSRF session.', schema: { type: 'string', minLength: 1 } },
    },
  },
};
writeFileSync(new URL('openapi.yaml', root), stringify(document, { lineWidth: 120, aliasDuplicateObjects: false }));
const inventory = ['# Lintel Endpoint Inventory', '', 'Version:1.18.0. Date:2026-10-21. Status: authored review surface; app/README.md lists the implemented routes. The original 50 method/path pairs retain their spelling. Additions expose existing care, configuration and security requirements. CSV/audit export and peer/stub endpoints are not scheduled.', '', '| Method | Path | Request schema | Response schema | Roles | Scope | Requirement |', '|---|---|---|---|---|---|---|'];
for (const r of manifest.routes) inventory.push(`| ${r.method} | ${r.path} | ${r.body || '-'} | ${r.response || 'no body'} | ${r.roles.join(', ') || 'public'} | ${r.scope} | ${r.requirements.join(', ')} |`);
inventory.push('', `Script-counted pairs: ${manifest.routes.length}; source baseline pairs: ${manifest.baselinePairs}; JSON schemas: ${Object.keys(components).length}. Actual Hono route coverage is a later implementation check; this manifest is an authored contract inventory.`, '', 'Source: [wire rules](wire-rules.md), [YAML](openapi.yaml), [Zod](zod/index.ts), PRD/use-cases and current schema/ADR design.');
writeFileSync(new URL('endpoint-inventory.md', root), inventory.join('\n') + '\n');
console.log(`Generated ${fileURLToPath(new URL('openapi.yaml', root))}: ${manifest.routes.length} method/path pairs, ${Object.keys(components).length} schemas. Initial authoring only; check never rewrites YAML.`);
