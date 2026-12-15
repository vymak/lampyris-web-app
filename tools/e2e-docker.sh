#!/usr/bin/env bash
# Runs the Playwright end-to-end tests in the official Playwright image (Chromium and its system libraries included),
# so nothing has to be installed on the host. Builds the app first.
#   tools/e2e-docker.sh                  # every page in Demo mode
#   LIVE=1 tools/e2e-docker.sh           # also against the Firefly III TEST user (test-server.env)
#   tools/e2e-docker.sh e2e/editor.spec.ts --project=mobile   # extra Playwright arguments
#   E2E_DIST=dist-demo tools/e2e-docker.sh ...   # build into (and serve) another folder, so two runs at the same
#                                                # time do not replace each other's build
# test-server.env: $FIREFLY_TEST_ENV, ./test-server.env, or the Android repository's copy. It is mounted read-only.
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE="mcr.microsoft.com/playwright:v1.66.0-noble"
ENV_FILE="${FIREFLY_TEST_ENV:-}"
[ -z "$ENV_FILE" ] && [ -f test-server.env ] && ENV_FILE="$PWD/test-server.env"
[ -z "$ENV_FILE" ] && [ -f /mnt/c/Users/vymet/AndroidStudio/firefly-iii/test-server.env ] && ENV_FILE=/mnt/c/Users/vymet/AndroidStudio/firefly-iii/test-server.env
DIST="${E2E_DIST:-dist}"
ARGS=(--rm --ipc=host -w /app -v "$PWD:/app" -e CI=1 -e HOME=/tmp -e "DIST_DIR=/app/$DIST")
if [ "${LIVE:-}" = "1" ]; then
  [ -n "$ENV_FILE" ] || { echo "test-server.env not found" >&2; exit 1; }
  ARGS+=(-v "$ENV_FILE:/secrets/test-server.env:ro" -e FIREFLY_TEST_ENV=/secrets/test-server.env -e FIREFLY_LIVE_TESTS=1)
fi
exec docker run "${ARGS[@]}" --user "$(id -u):$(id -g)" "$IMAGE" bash -c "npx vite build --outDir '$DIST' --emptyOutDir >/dev/null && npx playwright test $*"
