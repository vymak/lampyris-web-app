/*
 * Whether this page may encrypt secrets. Browsers offer WebCrypto (crypto.subtle) only in a secure context: HTTPS or
 * localhost. Opened over plain http on a LAN address (http://192.168.0.107:30106) there is no crypto.subtle, so the
 * Firefly III token and the AI key are then stored unencrypted, the UI says so, and HTTPS is recommended.
 */

export function canEncrypt(): boolean {
  return typeof globalThis.crypto?.subtle?.generateKey === 'function';
}

/** The marker of an unencrypted payload: { plain: <base64 of the UTF-8 text> }. */
export function wrapPlain(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return JSON.stringify({ plain: btoa(binary) });
}

/** The text of a payload written by wrapPlain, or null for an encrypted one. */
export function unwrapPlain(stored: string): string | null {
  try {
    const parsed = JSON.parse(stored) as { plain?: unknown };
    if (typeof parsed.plain !== 'string') return null;
    return new TextDecoder().decode(Uint8Array.from(atob(parsed.plain), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}
