/*
 * HTTP client for the Firefly III REST API v1, through the web server's proxy (/proxy/api/v1/...). Android:
 * ApiClientFactory + ApiErrors. Maps every failure to FireflyError.
 *
 * Firefly III needs a JSON Accept header (otherwise errors become HTML or redirects) and a Content-Type on every
 * POST/PUT/DELETE, even without a body (otherwise 415). Writes are never retried automatically.
 */
import { FireflyError } from '@/domain/errors';
import type { Credentials } from '@/data/settings';

export type Query = Record<string, string | number | boolean | null | undefined | (string | number)[]>;

/**
 * Optional store of GET answers for offline reading (src/pwa/offlineReading.ts installs it). The client hands over
 * the server, the path with its query and the body text of every successful read, and on a network failure asks for
 * the last stored body. Nothing else (no header, no token) is passed.
 */
export interface ReadCache {
  store(server: string, pathAndQuery: string, body: string): void;
  read(server: string, pathAndQuery: string): Promise<{ body: string; at: number } | null>;
  /** A read came from the network (true) or from the store (false). */
  served(fromNetwork: boolean, at: number): void;
}

let readCache: ReadCache | null = null;

export function setReadCache(cache: ReadCache | null): void {
  readCache = cache;
}

export interface ApiConfig {
  /** The address the server must not be told (fixed by FIREFLY_URL); null = send credentials.baseUrl. */
  fixedServer: string | null;
}

function buildQuery(query?: Query): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined) continue;
    if (Array.isArray(value)) for (const v of value) params.append(key, String(v));
    else params.append(key, String(value));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

/** `{"field": ["msg"]}`, `{"field": "msg"}` or `[]`. */
function fieldErrors(errors: unknown): Record<string, string[]> {
  if (!errors || typeof errors !== 'object' || Array.isArray(errors)) return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(errors as Record<string, unknown>)) {
    const list = (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' || typeof x === 'number').map(String);
    if (list.length) out[k] = list;
  }
  return out;
}

async function errorFromResponse(response: Response): Promise<FireflyError> {
  const proxyError = response.headers.get('X-Lampyris-Error');
  const upstream = Number(response.headers.get('X-Lampyris-Upstream-Status') ?? 0);
  if (proxyError === 'network' || proxyError === 'timeout') return new FireflyError('network', proxyError);
  if (proxyError === 'redirect') return new FireflyError('notFireflyApi', 'redirect', upstream);
  if (proxyError === 'server-not-allowed') return new FireflyError('proxyForbidden', 'server not allowed', 403);
  if (proxyError === 'no-server') return new FireflyError('notConfigured', 'no server');

  const code = response.status;
  const contentType = response.headers.get('Content-Type') ?? '';
  if (contentType.toLowerCase().includes('text/html')) return new FireflyError('notFireflyApi', 'HTML instead of JSON', code);
  let parsed: { message?: string; errors?: unknown } | null = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  const message = parsed?.message?.trim() || `HTTP ${code}`;
  switch (code) {
    case 401:
      return new FireflyError('unauthorized', message, 401);
    case 403:
      return new FireflyError('forbidden', message, 403);
    case 404:
      return new FireflyError('notFound', message, 404);
    case 422:
      return FireflyError.validation(message, fieldErrors(parsed?.errors));
    default:
      return new FireflyError('server', message, code);
  }
}

/**
 * [path] under /proxy/api/v1/, refused when it would address something else than it names. Ids in paths come from the
 * address bar ("/budgets/..%2Fcategories%2F7" reaches a screen as the id "../categories/7"), and fetch() resolves ".."
 * like a browser: the budget screen would show, and delete, a category. A query belongs in the query option.
 */
export function apiPath(path: string): string {
  const clean = path.replace(/^\//, '');
  if (/[?#\\]/.test(clean)) throw FireflyError.notFound('bad path');
  for (const segment of clean.split('/')) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw FireflyError.notFound('bad path');
    }
    if (decoded === '.' || decoded === '..') throw FireflyError.notFound('bad path');
  }
  return clean;
}

export class ApiClient {
  constructor(
    private readonly credentials: Credentials,
    private readonly config: ApiConfig,
  ) {}

  private headers(method: string, contentType: string | null): Headers {
    const h = new Headers();
    // Extra headers first, so the app's own always win (the server refuses reserved names anyway).
    for (const { name, value } of this.credentials.headers) h.set(`X-Lampyris-Fwd-${name}`, value);
    h.set('Authorization', `Bearer ${this.credentials.token}`);
    h.set('Accept', 'application/json');
    if (!this.config.fixedServer) h.set('X-Lampyris-Server', this.credentials.baseUrl);
    if (method !== 'GET') h.set('Content-Type', contentType ?? 'application/json');
    return h;
  }

  /** A raw request; throws FireflyError for anything but 2xx. */
  async request(
    method: string,
    path: string,
    options: { query?: Query; body?: BodyInit | null; contentType?: string | null; signal?: AbortSignal; accept?: string } = {},
  ): Promise<Response> {
    const url = `/proxy/api/v1/${apiPath(path)}${buildQuery(options.query)}`;
    const headers = this.headers(method, options.contentType ?? null);
    if (options.accept) headers.set('Accept', options.accept);
    let response: Response;
    try {
      response = await fetch(url, { method, headers, body: options.body ?? undefined, signal: options.signal, redirect: 'error', credentials: 'omit' });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      throw FireflyError.network(e);
    }
    if (!response.ok) throw await errorFromResponse(response);
    return response;
  }

  private async json<T>(response: Response): Promise<T> {
    if (response.status === 204) return undefined as T;
    return this.parse<T>(await response.text(), response.status);
  }

  private parse<T>(text: string, status: number): T {
    if (!text.trim()) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch (e) {
      if (/^\s*</.test(text)) throw new FireflyError('notFireflyApi', 'HTML instead of JSON', status);
      throw new FireflyError('server', `Unexpected response from the server: ${(e as Error).message}`, 0);
    }
  }

  /**
   * A GET's status, body text and Date header. With a read store (offline reading), a JSON body is handed to it, and
   * on a network failure the last stored body is returned instead (status 200, no Date header).
   */
  async getText(path: string, query?: Query, signal?: AbortSignal): Promise<{ status: number; text: string; date: string | null }> {
    const cache = readCache;
    const key = `${path.replace(/^\//, '')}${buildQuery(query)}`;
    let response: Response;
    try {
      response = await this.request('GET', path, { query, signal });
    } catch (e) {
      // No connection (or Firefly III unreachable from the web server): the last stored answer, when there is one.
      if (cache && e instanceof FireflyError && e.kind === 'network') {
        const stored = await cache.read(this.credentials.baseUrl, key);
        if (stored) {
          cache.served(false, stored.at);
          return { status: 200, text: stored.body, date: null };
        }
      }
      throw e;
    }
    const text = response.status === 204 ? '' : await response.text();
    if (cache) {
      cache.served(true, Date.now());
      if (/^\s*[[{]/.test(text)) cache.store(this.credentials.baseUrl, key, text);
    }
    return { status: response.status, text, date: response.headers.get('Date') };
  }

  async get<T>(path: string, query?: Query, signal?: AbortSignal): Promise<T> {
    const { status, text } = await this.getText(path, query, signal);
    if (status === 204) return undefined as T;
    return this.parse<T>(text, status);
  }

  async post<T>(path: string, body?: unknown, query?: Query): Promise<T> {
    return this.json<T>(await this.request('POST', path, { query, body: body === undefined ? null : JSON.stringify(body) }));
  }

  async put<T>(path: string, body?: unknown, query?: Query): Promise<T> {
    return this.json<T>(await this.request('PUT', path, { query, body: body === undefined ? null : JSON.stringify(body) }));
  }

  async delete(path: string, query?: Query): Promise<void> {
    await this.request('DELETE', path, { query });
  }

  /** The body of a GET as a Blob (attachments, CSV export). */
  async blob(path: string, query?: Query, accept = '*/*'): Promise<Blob> {
    return (await this.request('GET', path, { query, accept })).blob();
  }
}

/** /config.json of the web server: whether the Firefly III address is fixed, the demo and the e-mail sync are on. */
export async function fetchServerConfig(): Promise<ApiConfig & { version: string; demo: boolean; demoOnly: boolean; imap: boolean }> {
  try {
    const r = await fetch('/config.json', { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    const c = await r.json();
    const demoOnly = c.demoOnly === true;
    return { fixedServer: demoOnly ? null : (c.fixedServer ?? null), version: c.version ?? 'dev', demo: demoOnly || c.demo !== false, demoOnly, imap: !demoOnly && c.imap === true };
  } catch {
    return { fixedServer: null, version: 'dev', demo: true, demoOnly: false, imap: false };
  }
}
