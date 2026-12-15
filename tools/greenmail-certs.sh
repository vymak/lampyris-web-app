#!/usr/bin/env bash
# Test certificates for GreenMail (the IMAP server of the IMAP tests): a throwaway CA and a server certificate for the
# names the tests use (greenmail in the e2e Docker network, localhost and 127.0.0.1 with published ports), plus the
# PKCS#12 keystore GreenMail reads. The web server trusts the CA through NODE_EXTRA_CA_CERTS, so TLS is verified as in
# production (no rejectUnauthorized=false anywhere). Nothing here is a secret: test-only, regenerated when missing.
#   tools/greenmail-certs.sh [dir]   # default .greenmail/ (git-ignored)
set -euo pipefail
cd "$(dirname "$0")/.."
DIR="${1:-.greenmail}"
mkdir -p "$DIR"
if [ -f "$DIR/greenmail.p12" ] && [ -f "$DIR/ca.pem" ]; then exit 0; fi
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=Lampyris test CA" \
  -keyout "$DIR/ca.key" -out "$DIR/ca.pem" >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes -subj "/CN=greenmail" -keyout "$DIR/server.key" -out "$DIR/server.csr" >/dev/null 2>&1
printf 'subjectAltName=DNS:greenmail,DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n' >"$DIR/server.ext"
openssl x509 -req -in "$DIR/server.csr" -CA "$DIR/ca.pem" -CAkey "$DIR/ca.key" -CAcreateserial -days 3650 \
  -extfile "$DIR/server.ext" -out "$DIR/server.pem" >/dev/null 2>&1
openssl pkcs12 -export -inkey "$DIR/server.key" -in "$DIR/server.pem" -certfile "$DIR/ca.pem" -name greenmail \
  -passout pass:changeit -out "$DIR/greenmail.p12"
# GreenMail runs as uid 999 inside its container: the keystore must be readable by it.
chmod 644 "$DIR"/*.p12 "$DIR"/*.pem
