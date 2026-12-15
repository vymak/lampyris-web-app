#!/usr/bin/env bash
#
# Builds the production image and pushes it to the registry.
#
#   bin/release.sh            # tags it as latest
#   bin/release.sh 0.2.0      # tags it with the version and as latest
#   DRY_RUN=1 bin/release.sh  # builds and tags, pushes nothing
#
# IMAGE_NAMESPACE comes from .env (git-ignored, see .env.example) and holds the registry and the account, for example
# gitea.vymak.cz/vymak. Log in to that registry once with `docker login <registry>`.
#
# The build runs the type check and the unit tests (Dockerfile), so a broken commit never reaches the registry. The
# end-to-end tests are not part of it; run tools/e2e-docker.sh (and LIVE=1 for the test server) before a release.

set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "Missing .env: copy .env.example and fill in IMAGE_NAMESPACE." >&2; exit 1; }
# shellcheck disable=SC1091
set -a; . ./.env; set +a
: "${IMAGE_NAMESPACE:?Set IMAGE_NAMESPACE in .env, for example gitea.vymak.cz/vymak.}"

VERSION="${1:-}"
if [ -n "$VERSION" ] && ! [[ "$VERSION" =~ ^[0-9A-Za-z][0-9A-Za-z._-]{0,127}$ ]]; then
	echo "Invalid version tag: $VERSION" >&2
	exit 1
fi

# A release is exactly a commit: refuse uncommitted changes (they would end up in the image but not in git).
if [ -n "$(git status --porcelain)" ]; then
	echo "The working tree has uncommitted changes; commit or stash them first." >&2
	exit 1
fi
REVISION="$(git rev-parse --short HEAD)"
IMAGE="$IMAGE_NAMESPACE/lampyris-web-app"

TAGS=(-t "$IMAGE:latest")
[ -n "$VERSION" ] && TAGS+=(-t "$IMAGE:$VERSION")

# buildx adds attestation manifests (provenance, SBOM) in an OCI index; the Gitea registry rejects that with
# "error from registry: unknown" after uploading every layer. Without them it is a plain manifest.
NO_ATTEST=(--provenance=false --sbom=false)

# --pull: node:24-alpine is a floating tag; without it the build would reuse a stale base image from the local cache
# and the release would miss Node and Alpine security patches.
echo "==> build  $IMAGE (${VERSION:-latest}, $REVISION)"
docker build --pull "${NO_ATTEST[@]}" \
	--label "org.opencontainers.image.revision=$REVISION" \
	--label "org.opencontainers.image.version=${VERSION:-latest}" \
	"${TAGS[@]}" .

if [ "${DRY_RUN:-}" = "1" ]; then
	echo "DRY_RUN=1: built $IMAGE:latest${VERSION:+ and $IMAGE:$VERSION}, nothing pushed."
	exit 0
fi

echo "==> push"
docker push "$IMAGE:latest"
[ -n "$VERSION" ] && docker push "$IMAGE:$VERSION"

echo
echo "Done. On the server (with image: $IMAGE:${VERSION:-latest} in its compose file):"
echo "  docker compose pull"
echo "  docker compose up -d"
