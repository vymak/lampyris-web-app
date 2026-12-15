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
    const url = `/proxy/api/v1/${path.replace(/^\//, '')}${buildQuery(options.query)}`;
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
    const text = await response.text();
    if (!text.trim()) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch (e) {
      if (/^\s*</.test(text)) throw new FireflyError('notFireflyApi', 'HTML instead of JSON', response.status);
      throw new FireflyError('server', `Unexpected response from the server: ${(e as Error).message}`, 0);
    }
  }

  async get<T>(path: string, query?: Query, signal?: AbortSignal): Promise<T> {
    return this.json<T>(await this.request('GET', path, { query, signal }));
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
export async function fetchServerConfig(): Promise<ApiConfig & { version: string; demo: boolean; imap: boolean }> {
  try {
    const r = await fetch('/config.json', { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    const c = await r.json();
    return { fixedServer: c.fixedServer ?? null, version: c.version ?? 'dev', demo: c.demo !== false, imap: c.imap === true };
  } catch {
    return { fixedServer: null, version: 'dev', demo: true, imap: false };
  }
}
