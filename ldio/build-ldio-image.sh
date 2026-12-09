#!/usr/bin/env bash
# Builds the LDIO image ldio-local:dev from the local LDI monorepo (../Linked-Data-Interactions, or $LDI_DIR).
#
# The working tree is copied (without .git and target/) to a build directory outside the source tree
# ($LDIO_BUILD_DIR, default ~/.cache/ldio-local-build): a repo under a cloud-synced folder (e.g. iCloud
# "Documents") makes the jar plugin fail with "Resource deadlock avoided" on the bind mount. This also leaves the
# monorepo's own target/ folders untouched.
#
# Maven runs in Docker. The image copies ldio-application.jar plus every connector jar listed in
# .github/ldio.Dockerfile (connectors are loaded from lib/), so the whole repo is packaged.
# Never pushes the image.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
ldi="$(cd "${LDI_DIR:-$here/../../Linked-Data-Interactions}" && pwd)"
build="${LDIO_BUILD_DIR:-$HOME/.cache/ldio-local-build}"

echo "LDI monorepo: $ldi ($(git -C "$ldi" rev-parse --abbrev-ref HEAD) @ $(git -C "$ldi" rev-parse --short HEAD))"
case "$build" in
  ""|/|"$HOME"|"$HOME/"|"$ldi"|"$ldi/"|"$here"*) echo "Refusing build directory: $build" >&2; exit 1 ;;
esac
mkdir -p "$build"
# rsync --delete only ever writes inside $build.
rsync -a --delete --exclude .git/ --exclude target/ --exclude node_modules/ "$ldi/" "$build/"

docker run --rm -v "$build":/src -v "$HOME/.m2":/root/.m2 -w /src maven:3.9-eclipse-temurin-21 \
  mvn -B -q -DskipTests package

docker build -f "$build/.github/ldio.Dockerfile" -t ldio-local:dev "$build"
docker images ldio-local:dev
