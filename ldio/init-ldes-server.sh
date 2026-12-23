#!/bin/sh
# Creates the event streams of feed A and feed B, each with a paginated view, on the LDES Server (admin API), after
# waiting until the server answers. An event stream or view that already exists (HTTP 400 "already exists") is fine.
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

# Feed A: CloudEvent streams as an LDES
post /admin/api/v1/eventstreams "$here/eventstream/adres-events.ttl"
post /admin/api/v1/eventstreams/adres-events/views "$here/eventstream/adres-events-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/gemeente-events.ttl"
post /admin/api/v1/eventstreams/gemeente-events/views "$here/eventstream/gemeente-events-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/straatnaam-events.ttl"
post /admin/api/v1/eventstreams/straatnaam-events/views "$here/eventstream/straatnaam-events-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/postinfo-events.ttl"
post /admin/api/v1/eventstreams/postinfo-events/views "$here/eventstream/postinfo-events-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/perceel-events.ttl"
post /admin/api/v1/eventstreams/perceel-events/views "$here/eventstream/perceel-events-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/gebouw-events.ttl"
post /admin/api/v1/eventstreams/gebouw-events/views "$here/eventstream/gebouw-events-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/gebouweenheid-events.ttl"
post /admin/api/v1/eventstreams/gebouweenheid-events/views "$here/eventstream/gebouweenheid-events-view.ttl"

# Feed B: Versioned object streams as an LDES
post /admin/api/v1/eventstreams "$here/eventstream/adres-versions.ttl"
post /admin/api/v1/eventstreams/adres-versions/views "$here/eventstream/adres-versions-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/gemeente-versions.ttl"
post /admin/api/v1/eventstreams/gemeente-versions/views "$here/eventstream/gemeente-versions-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/straatnaam-versions.ttl"
post /admin/api/v1/eventstreams/straatnaam-versions/views "$here/eventstream/straatnaam-versions-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/postinfo-versions.ttl"
post /admin/api/v1/eventstreams/postinfo-versions/views "$here/eventstream/postinfo-versions-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/perceel-versions.ttl"
post /admin/api/v1/eventstreams/perceel-versions/views "$here/eventstream/perceel-versions-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/gebouw-versions.ttl"
post /admin/api/v1/eventstreams/gebouw-versions/views "$here/eventstream/gebouw-versions-view.ttl"
post /admin/api/v1/eventstreams "$here/eventstream/gebouweenheid-versions.ttl"
post /admin/api/v1/eventstreams/gebouweenheid-versions/views "$here/eventstream/gebouweenheid-versions-view.ttl"
