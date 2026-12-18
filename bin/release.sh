#!/usr/bin/env bash
#
# Builds the production image and pushes it to every registry in IMAGE_NAMESPACE.
#
#   bin/release.sh            # tags it as latest
#   bin/release.sh 0.2.0      # tags it with the version and as latest
#   DRY_RUN=1 bin/release.sh  # builds and tags, pushes nothing
#
# IMAGE_NAMESPACE comes from .env (git-ignored, see .env.example) and holds one or more registries with the account,
# separated by spaces, for example "gitea.vymak.cz/vymak ghcr.io/vymak". The image is built once and pushed to each.
# Log in to every registry once with `docker login <registry>` (ghcr.io: a token with write:packages); the script
# checks that before it builds, so a release never ends up in only some of them because of a missing login.
#
# The build runs the type check and the unit tests (Dockerfile), so a broken commit never reaches the registry. The
# end-to-end tests are not part of it; run tools/e2e-docker.sh (and LIVE=1 for the test server) before a release.

set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env ] || { echo "Missing .env: copy .env.example and fill in IMAGE_NAMESPACE." >&2; exit 1; }
# shellcheck disable=SC1091
set -a; . ./.env; set +a
: "${IMAGE_NAMESPACE:?Set IMAGE_NAMESPACE in .env, for example gitea.vymak.cz/vymak.}"
read -r -a NAMESPACES <<<"${IMAGE_NAMESPACE//,/ }"
for ns in "${NAMESPACES[@]}"; do
	if ! [[ "$ns" =~ ^[a-z0-9.-]+(:[0-9]+)?(/[a-z0-9._-]+)+$ ]]; then
		echo "Invalid registry namespace in IMAGE_NAMESPACE: $ns" >&2
		exit 1
	fi
done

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

IMAGES=()
for ns in "${NAMESPACES[@]}"; do IMAGES+=("$ns/lampyris-web-app"); done

# Docker keeps every registry it has a login for as a key of "auths" (also with a credential store).
if [ "${DRY_RUN:-}" != "1" ]; then
	DOCKER_AUTH="${DOCKER_CONFIG:-$HOME/.docker}/config.json"
	for ns in "${NAMESPACES[@]}"; do
		registry="${ns%%/*}"
		if ! grep -q "\"$registry\"" "$DOCKER_AUTH" 2>/dev/null; then
			echo "Not logged in to $registry: run docker login $registry first." >&2
			exit 1
		fi
	done
fi

TAGS=()
for image in "${IMAGES[@]}"; do
	TAGS+=(-t "$image:latest")
	[ -n "$VERSION" ] && TAGS+=(-t "$image:$VERSION")
done

# buildx adds attestation manifests (provenance, SBOM) in an OCI index; the Gitea registry rejects that with
# "error from registry: unknown" after uploading every layer. Without them it is a plain manifest.
NO_ATTEST=(--provenance=false --sbom=false)

# --pull: node:24-alpine is a floating tag; without it the build would reuse a stale base image from the local cache
# and the release would miss Node and Alpine security patches.
echo "==> build  ${IMAGES[*]} (${VERSION:-latest}, $REVISION)"
docker build --pull "${NO_ATTEST[@]}" \
	--label "org.opencontainers.image.revision=$REVISION" \
	--label "org.opencontainers.image.version=${VERSION:-latest}" \
	"${TAGS[@]}" .

if [ "${DRY_RUN:-}" = "1" ]; then
	echo "DRY_RUN=1: built ${IMAGES[*]} as latest${VERSION:+ and $VERSION}, nothing pushed."
	exit 0
fi

for image in "${IMAGES[@]}"; do
	echo "==> push   $image"
	docker push "$image:latest"
	[ -n "$VERSION" ] && docker push "$image:$VERSION"
done

echo
echo "Done. On the server (with image: ${IMAGES[0]}:${VERSION:-latest} or another registry in its compose file):"
echo "  docker compose pull"
echo "  docker compose up -d"
