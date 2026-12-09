#!/bin/sh
# Creates the adresversies event stream and a paginated view on the LDES Server (admin API), after waiting until
# the server answers. An event stream or view that already exists (HTTP 400 "already exists") is fine.
# Runs as the ldes-init service of docker-compose.yml (before LDIO starts), or by hand:
#   sh ldio/init-ldes-server.sh [server url, default http://localhost:8080]
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
server="${1:-http://localhost:8080}"

i=0
until curl -fsS -o /dev/null "$server/admin/api/v1/eventstreams" 2>/dev/null; do
  i=$((i + 1))
  [ "$i" -le 90 ] || { echo "LDES Server at $server does not answer" >&2; exit 1; }
  sleep 2
done

post() {
  body="$(curl -sS -w '\n%{http_code}' -X POST -H 'Content-Type: text/turtle' --data-binary "@$2" "$server$1")"
  code="$(printf '%s' "$body" | tail -n 1)"
  echo "POST $1: HTTP $code"
  case "$code" in
    2*) ;;
    400) printf '%s' "$body" | grep -q 'already exists' || { printf '%s\n' "$body" >&2; exit 1; } ;;
    *) printf '%s\n' "$body" >&2; exit 1 ;;
  esac
}

post /admin/api/v1/eventstreams "$here/eventstream/adresversies.ttl"
post /admin/api/v1/eventstreams/adresversies/views "$here/eventstream/adresversies-view.ttl"
