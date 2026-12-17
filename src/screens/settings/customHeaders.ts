/*
 * Extra HTTP headers for a server behind a proxy that checks them (Cloudflare Access service tokens:
 * CF-Access-Client-Id and CF-Access-Client-Secret; a Proxy-Authorization header). Pure; Android:
 * data/settings/CustomHeaders.kt. On the web the headers travel to this app's server as X-Lampyris-Fwd-<name>, so
 * the X-Lampyris- prefix is reserved too.
 */
import type { HttpHeader } from '@/data/settings';

/** At most this many headers. */
export const MAX_HEADERS = 5;
export const MAX_NAME_LENGTH = 100;
export const MAX_VALUE_LENGTH = 4096;

/**
 * Headers Lampyris sets itself or that only the browser may set: a custom one would break the connection
 * (Authorization carries the token) or the request framing.
 */
const RESERVED = new Set([
  'authorization', 'host', 'accept', 'content-type', 'content-length', 'user-agent', 'connection', 'cookie',
  'transfer-encoding', 'te', 'upgrade', 'keep-alive', 'accept-encoding', 'expect',
  // Believed by a server only from its own reverse proxy; the web server drops them (server/server.mjs).
  'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-real-ip',
]);

/** RFC 9110 token characters (a header name). */
const TOKEN = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/;

/** What is wrong with one row of the form. */
export type HeaderProblem =
  | 'NAME_MISSING' | 'NAME_INVALID' | 'NAME_RESERVED' | 'NAME_DUPLICATE' | 'VALUE_MISSING' | 'VALUE_INVALID' | 'TOO_MANY';

/**
 * Checks the rows the user typed (untrimmed text). Fully blank rows are ignored. Returns the problem of each row by
 * index (empty = all fine).
 */
export function headerProblems(rows: HttpHeader[]): Map<number, HeaderProblem> {
  const result = new Map<number, HeaderProblem>();
  const seen = new Set<string>();
  let count = 0;
  rows.forEach((row, index) => {
    const name = row.name.trim();
    const value = row.value.trim();
    if (!name && !value) return;
    count++;
    const lower = name.toLowerCase();
    let problem: HeaderProblem | null = null;
    if (count > MAX_HEADERS) problem = 'TOO_MANY';
    else if (!name) problem = 'NAME_MISSING';
    else if (name.length > MAX_NAME_LENGTH || !TOKEN.test(name)) problem = 'NAME_INVALID';
    else if (RESERVED.has(lower) || lower.startsWith('x-lampyris-')) problem = 'NAME_RESERVED';
    else if (seen.has(lower)) problem = 'NAME_DUPLICATE';
    else {
      seen.add(lower);
      if (!value) problem = 'VALUE_MISSING';
      // Only tab and printable ASCII: CR and LF could split the request, and fetch refuses anything else.
      else if (value.length > MAX_VALUE_LENGTH || /[^\t\x20-\x7e]/.test(value)) problem = 'VALUE_INVALID';
    }
    if (problem) result.set(index, problem);
  });
  return result;
}

/** The rows worth sending: trimmed, without blank rows. Call only when headerProblems is empty. */
export function cleanHeaders(rows: HttpHeader[]): HttpHeader[] {
  return rows.map((r) => ({ name: r.name.trim(), value: r.value.trim() })).filter((r) => r.name || r.value);
}
