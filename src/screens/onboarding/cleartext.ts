/*
 * Whether the address of the Firefly III server is plain http, and where (Android: ServerUrl.isCleartext and
 * isLocalHost in the onboarding). On a local network that is usual; anywhere else the token and every figure would
 * travel readable between this installation and the server.
 */

/** A host of a local network: a private address, a name without a dot, or a name of a home network. */
export function isPrivateHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?|[^.]+$|.*\.local$|.*\.lan$|.*\.home\.arpa$)/i.test(host);
  } catch {
    return false;
  }
}

export type CleartextKind = 'none' | 'local' | 'public';

/** [normalized] is a normalized server address or null. */
export function cleartextKind(normalized: string | null): CleartextKind {
  if (!normalized?.startsWith('http://')) return 'none';
  return isPrivateHost(normalized) ? 'local' : 'public';
}

/**
 * Whether connecting asks once more: plain http outside a local network, typed by the user. Not for an address the
 * installation fixes ([fixed]): its operator chose it, and the user cannot type another.
 */
export function asksBeforeCleartext(fixed: string | null, normalized: string | null): boolean {
  return !fixed && cleartextKind(normalized) === 'public';
}
