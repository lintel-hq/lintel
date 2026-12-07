#!/usr/bin/env bash
# Smoke test of a running Lintel container (ADR0026 D6), used by CI after
# docker compose up. Checks: /v1/health, the SPA index and one hashed asset with
# their cache headers, a client-route fallback, an unknown /v1 path staying a
# problem document, and one signed-in API call against the demo seed.
# Usage: docker/smoke.sh [base-url]   (default http://localhost:3000)
# LINTEL_DEMO_PASSWORD overrides the documented demo-only password.
set -euo pipefail
BASE="${1:-http://localhost:3000}"
PASSWORD="${LINTEL_DEMO_PASSWORD:-Lintel-Demo-Only-2026}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }

echo "== GET /v1/health"
code=$(curl -sS -o "$TMP/health" -w '%{http_code}' "$BASE/v1/health")
cat "$TMP/health"; echo
[ "$code" = 200 ] || fail "health answered $code"
grep -q '"status":"ok"' "$TMP/health" || fail "health body"

echo "== GET / (SPA index)"
code=$(curl -sS -D "$TMP/index.h" -o "$TMP/index" -w '%{http_code}' "$BASE/")
[ "$code" = 200 ] || fail "index answered $code"
grep -qi '^content-type: text/html' "$TMP/index.h" || fail "index content type"
grep -qi '^cache-control: no-cache' "$TMP/index.h" || fail "index cache-control"
grep -qi "^content-security-policy: default-src 'self'" "$TMP/index.h" || fail "index CSP"
grep -q '<div id="root"></div>' "$TMP/index" || fail "index body"
asset=$(grep -o '/assets/index-[A-Za-z0-9_-]*\.js' "$TMP/index" | head -n1)
[ -n "$asset" ] || fail "no hashed script in index"
echo "index ok; script $asset"

echo "== GET $asset"
code=$(curl -sS -D "$TMP/asset.h" -o /dev/null -w '%{http_code}' "$BASE$asset")
[ "$code" = 200 ] || fail "asset answered $code"
grep -qi '^cache-control: public, max-age=31536000, immutable' "$TMP/asset.h" || fail "asset cache-control"
grep -qi '^content-type: text/javascript' "$TMP/asset.h" || fail "asset content type"
echo "asset ok"

echo "== GET /bills/BILL-2026-09-TEN-DEMO-07 (client route fallback)"
code=$(curl -sS -o "$TMP/deep" -w '%{http_code}' "$BASE/bills/BILL-2026-09-TEN-DEMO-07")
[ "$code" = 200 ] || fail "deep link answered $code"
cmp -s "$TMP/deep" "$TMP/index" || fail "deep link is not the index"
echo "fallback ok"

echo "== GET /v1/does-not-exist (problem, not the SPA)"
code=$(curl -sS -D "$TMP/nf.h" -o "$TMP/nf" -w '%{http_code}' "$BASE/v1/does-not-exist")
[ "$code" = 404 ] || fail "unknown /v1 answered $code"
grep -qi '^content-type: application/problem+json' "$TMP/nf.h" || fail "unknown /v1 is not a problem document"
echo "problem ok"

echo "== POST /v1/auth/login as the demo landlord, then GET /v1/properties"
ORIGIN="$BASE"
code=$(curl -sS -c "$TMP/jar" -o "$TMP/login" -w '%{http_code}' -H 'Content-Type: application/json' -H "Origin: $ORIGIN" \
  --data "{\"email\":\"demo.landlord@example.test\",\"password\":\"$PASSWORD\"}" "$BASE/v1/auth/login")
[ "$code" = 200 ] || { cat "$TMP/login"; fail "login answered $code"; }
code=$(curl -sS -b "$TMP/jar" -o "$TMP/props" -w '%{http_code}' -H "Origin: $ORIGIN" "$BASE/v1/properties")
[ "$code" = 200 ] || fail "properties answered $code"
python3 - "$TMP/props" <<'PY'
import json, sys
body = json.load(open(sys.argv[1]))
codes = sorted(p['propertyCode'] for p in body['items'])
print('properties:', codes)
assert codes == ['PROP-DEMO-KTP', 'PROP-DEMO-SMP'], codes
PY

echo "== POST /v1/evidence and GET /v1/evidence/{ref} (private volume)"
CSRF=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['csrfToken'])" "$TMP/login")
IDEM=$(python3 -c "import uuid; print(uuid.uuid4())")
PNG_B64="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="
code=$(curl -sS -b "$TMP/jar" -o "$TMP/ev_up" -w '%{http_code}' \
  -H 'Content-Type: application/json' -H "Origin: $ORIGIN" -H "X-CSRF-Token: $CSRF" -H "Idempotency-Key: $IDEM" \
  --data "{\"propertyCode\":\"PROP-DEMO-SMP\",\"mediaType\":\"image/png\",\"contentBase64\":\"$PNG_B64\"}" \
  "$BASE/v1/evidence")
[ "$code" = 201 ] || { cat "$TMP/ev_up"; fail "evidence upload answered $code"; }
EV_REF=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['resultId'])" "$TMP/ev_up")
code=$(curl -sS -b "$TMP/jar" -D "$TMP/ev_get.h" -o "$TMP/ev_get" -w '%{http_code}' "$BASE/v1/evidence/$EV_REF")
[ "$code" = 200 ] || { cat "$TMP/ev_get"; fail "evidence get answered $code"; }
grep -qi '^cache-control: no-store' "$TMP/ev_get.h" || fail "evidence cache-control"
python3 - "$TMP/ev_get" "$EV_REF" "$PNG_B64" <<'PY'
import json, sys
obj = json.load(open(sys.argv[1]))
assert obj == {'evidenceRef': sys.argv[2], 'mediaType': 'image/png', 'contentBase64': sys.argv[3]}, obj
PY
echo "evidence ok ($EV_REF)"

echo "SMOKE OK"
