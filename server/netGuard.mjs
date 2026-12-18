/*
 * Network guards of the web server (security audit WEB-03):
 * - which clients may say through X-Forwarded-Proto / Forwarded that the browser came over HTTPS (TRUST_PROXY);
 * - which addresses the server must never connect to on a user's behalf (loopback, private, link-local …), so the
 *   e-mail sync cannot be used to probe the network around the container.
 */
import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

/** Address ranges a user-named server must not resolve to: this host, the local networks, link-local and the rest. */
const INTERNAL = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
]) {
  INTERNAL.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
  ['64:ff9b::', 96], // NAT64 can reach IPv4 inside
  ['2001:db8::', 32], // documentation
]) {
  INTERNAL.addSubnet(net, prefix, 'ipv6');
}

/** [address] without the IPv4-mapped IPv6 prefix ("::ffff:10.0.0.1" → "10.0.0.1"). */
export function plainAddress(address) {
  const a = String(address ?? '').trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
  return mapped ? mapped[1] : a;
}

/** Whether [address] (an IP literal) is internal: never a target of a user-named connection. Not an IP = internal. */
export function isInternalAddress(address) {
  const a = plainAddress(address);
  const family = isIP(a);
  if (family === 4) return INTERNAL.check(a, 'ipv4');
  if (family === 6) return INTERNAL.check(a, 'ipv6');
  return true;
}

/**
 * The public addresses of [host], resolved now; throws { code: 'internal' } when the host is an IP literal or any of
 * its addresses is internal (one internal answer is enough to refuse: DNS answers can be mixed on purpose), and
 * { code: 'unresolved' } when it has none. The caller connects to the first one, so a second lookup cannot change it.
 */
export async function publicAddresses(host, resolve = lookup) {
  if (isIP(host)) throw Object.assign(new Error('internal'), { code: 'internal' });
  let answers;
  try {
    answers = await resolve(host, { all: true, verbatim: true });
  } catch {
    throw Object.assign(new Error('unresolved'), { code: 'unresolved' });
  }
  const addresses = answers.map((a) => a.address);
  if (addresses.length === 0) throw Object.assign(new Error('unresolved'), { code: 'unresolved' });
  if (addresses.some(isInternalAddress)) throw Object.assign(new Error('internal'), { code: 'internal' });
  return addresses;
}

/**
 * TRUST_PROXY: who may forward the browser's protocol.
 *   unset    loopback and private networks (a reverse proxy on the same host or in the Docker network);
 *   false    nobody (only a direct TLS socket or a loopback client counts as HTTPS);
 *   true     everybody (the old behaviour; only behind a proxy that overwrites the headers);
 *   list     comma-separated addresses or CIDR ranges of the proxies, e.g. "172.18.0.5" or "10.0.0.0/24,::1".
 */
export function parseTrustProxy(value) {
  const raw = String(value ?? '').trim();
  if (raw === '') return { mode: 'private' };
  if (/^(false|0|no|off|none)$/i.test(raw)) return { mode: 'none' };
  if (/^(true|1|yes|on|all|any)$/i.test(raw)) return { mode: 'all' };
  const list = new BlockList();
  let entries = 0;
  for (const part of raw.split(',')) {
    const entry = part.trim();
    if (!entry) continue;
    const [address, bits] = entry.split('/');
    const family = isIP(address);
    if (!family) continue;
    const type = family === 4 ? 'ipv4' : 'ipv6';
    if (bits === undefined) list.addAddress(address, type);
    else if (/^\d{1,3}$/.test(bits) && Number(bits) <= (family === 4 ? 32 : 128)) list.addSubnet(address, Number(bits), type);
    else continue;
    entries++;
  }
  return entries > 0 ? { mode: 'list', list } : { mode: 'none' };
}

const PRIVATE_PROXIES = new BlockList();
PRIVATE_PROXIES.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE_PROXIES.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE_PROXIES.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE_PROXIES.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE_PROXIES.addAddress('::1', 'ipv6');
PRIVATE_PROXIES.addSubnet('fc00::', 7, 'ipv6');

/** Whether the client at [remoteAddress] is a proxy whose forwarded headers count ([trust] from parseTrustProxy). */
export function isTrustedProxy(trust, remoteAddress) {
  const a = plainAddress(remoteAddress);
  const family = isIP(a);
  if (!family) return false;
  const type = family === 4 ? 'ipv4' : 'ipv6';
  switch (trust.mode) {
    case 'all':
      return true;
    case 'none':
      return false;
    case 'list':
      return trust.list.check(a, type);
    default:
      return PRIVATE_PROXIES.check(a, type);
  }
}
