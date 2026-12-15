#!/usr/bin/env bash
# Runs the Playwright end-to-end tests in the official Playwright image (Chromium and its system libraries included),
# so nothing has to be installed on the host. Builds the app first.
#   tools/e2e-docker.sh                  # every page in Demo mode
#   LIVE=1 tools/e2e-docker.sh           # also against the Firefly III TEST user (test-server.env)
#   tools/e2e-docker.sh e2e/editor.spec.ts --project=mobile   # extra Playwright arguments
#   E2E_DIST=dist-demo tools/e2e-docker.sh ...   # build into (and serve) another folder, so two runs at the same
#                                                # time do not replace each other's build
#   NO_GREENMAIL=1 tools/e2e-docker.sh   # without the mail server (e2e/imap.spec.ts is then skipped)
# test-server.env: $FIREFLY_TEST_ENV, ./test-server.env, or the Android repository's copy. It is mounted read-only.
#
# The e-mail statement sync (e2e/imap.spec.ts) needs an IMAP server: GreenMail (greenmail/standalone, Apache 2.0)
# runs in its own Docker network next to the test container, reachable as "greenmail", with a certificate from a
# throwaway test CA (tools/greenmail-certs.sh) that the web server trusts through NODE_EXTRA_CA_CERTS. Both the
# container and the network are removed afterwards. Never a real mailbox.
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE="mcr.microsoft.com/playwright:v1.66.0-noble"
GREENMAIL_IMAGE="greenmail/standalone:2.1.18"
ENV_FILE="${FIREFLY_TEST_ENV:-}"
[ -z "$ENV_FILE" ] && [ -f test-server.env ] && ENV_FILE="$PWD/test-server.env"
[ -z "$ENV_FILE" ] && [ -f /mnt/c/Users/vymet/AndroidStudio/firefly-iii/test-server.env ] && ENV_FILE=/mnt/c/Users/vymet/AndroidStudio/firefly-iii/test-server.env
DIST="${E2E_DIST:-dist}"
ARGS=(--rm --ipc=host -w /app -v "$PWD:/app" -e CI=1 -e HOME=/tmp -e "DIST_DIR=/app/$DIST")
if [ "${LIVE:-}" = "1" ]; then
  [ -n "$ENV_FILE" ] || { echo "test-server.env not found" >&2; exit 1; }
  ARGS+=(-v "$ENV_FILE:/secrets/test-server.env:ro" -e FIREFLY_TEST_ENV=/secrets/test-server.env -e FIREFLY_LIVE_TESTS=1)
fi

NETWORK=""
GREENMAIL=""
cleanup() {
  if [ -n "$GREENMAIL" ]; then docker rm -f "$GREENMAIL" >/dev/null 2>&1 || true; fi
  if [ -n "$NETWORK" ]; then docker network rm "$NETWORK" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

if [ "${NO_GREENMAIL:-}" != "1" ]; then
  tools/greenmail-certs.sh .greenmail
  NETWORK="lampyris-e2e-$$"
  GREENMAIL="lampyris-greenmail-$$"
  # A fixed private subnet: an automatic one can be 192.168.0.0/20 and hide the home LAN (the live test server).
  docker network create --subnet "${E2E_SUBNET:-10.213.213.0/24}" "$NETWORK" >/dev/null
  docker run -d --rm --name "$GREENMAIL" --network "$NETWORK" --network-alias greenmail \
    -v "$PWD/.greenmail/greenmail.p12:/certs/greenmail.p12:ro" \
    -e GREENMAIL_OPTS="-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.tls.keystore.file=/certs/greenmail.p12 -Dgreenmail.tls.keystore.password=changeit -Dgreenmail.users.login=email" \
    "$GREENMAIL_IMAGE" >/dev/null
  ARGS+=(--network "$NETWORK" -e GREENMAIL_HOST=greenmail -e NODE_EXTRA_CA_CERTS=/app/.greenmail/ca.pem)
fi

status=0
docker run "${ARGS[@]}" --user "$(id -u):$(id -g)" "$IMAGE" bash -c "npx vite build --outDir '$DIST' --emptyOutDir >/dev/null && npx playwright test $*" || status=$?
exit "$status"
