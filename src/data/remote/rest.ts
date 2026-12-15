/*
 * Thin layer over ApiClient shared by the remote repositories: JSON calls that also learn the server clock from the
 * `Date` header (Android: ServerClock), paging by `meta.pagination` (never `links.next`: it drops filters and may
 * point to an internal host) and the error guard that lets only FireflyError escape (Android: ApiErrors.call).
 */
import { FireflyError, isAbort, isFireflyError } from '@/domain/errors';
import type { ChangeEmitter } from '@/domain/repository';
import type { ApiClient, Query } from '@/data/api/http';
import { listResponse, unexpected, type ListResponse, type Resource } from './dto';

/** Page size of every list request (`limit`). */
export const PAGE_SIZE = 50;
/** Number of autocomplete suggestions requested. */
export const AUTOCOMPLETE_LIMIT = 20;
/** Safety stop for paging loops (10 000 items at 50 per page). */
export const MAX_PAGES = 200;

/**
 * Offset between the browser clock and the server clock, learned from the `Date` header of every response (the
 * proxy passes it on). Firefly III computes `current_balance` at the server's "now" and leaves out transactions dated
 * later, so a "now" transaction from a browser whose clock runs ahead would be missing from balances.
 */
export class ServerClock {
  private offsetMs = 0;

  update(dateHeader: string | null, receivedAtMs = Date.now()): void {
    if (!dateHeader) return;
    const server = Date.parse(dateHeader);
    if (!Number.isNaN(server)) this.offsetMs = server - receivedAtMs;
  }

  /** The server's current time (epoch milliseconds) as far as we know. */
  now(): number {
    return Date.now() + this.offsetMs;
  }
}

export class Rest {
  readonly clock = new ServerClock();

  constructor(readonly client: ApiClient) {}

  /** A raw request (throws FireflyError for anything but 2xx). */
  async raw(
    method: string,
    path: string,
    options: { query?: Query; body?: BodyInit | null; contentType?: string | null; accept?: string } = {},
  ): Promise<Response> {
    const response = await this.client.request(method, path, options);
    this.clock.update(response.headers.get('Date'));
    return response;
  }

  async json(method: string, path: string, query?: Query, body?: unknown): Promise<unknown> {
    let status: number;
    let text: string;
    if (method === 'GET' && body === undefined) {
      // Reads go through getText, which also serves offline reading (src/pwa/offlineCache.ts).
      const answer = await this.client.getText(path, query);
      this.clock.update(answer.date);
      ({ status, text } = answer);
    } else {
      const response = await this.raw(method, path, { query, body: body === undefined ? null : JSON.stringify(body) });
      status = response.status;
      text = status === 204 ? '' : await response.text();
    }
    if (status === 204) return undefined;
    if (!text.trim()) return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch (e) {
      if (/^\s*</.test(text)) throw new FireflyError('notFireflyApi', 'HTML instead of JSON', status);
      throw unexpected((e as Error).message);
    }
  }

  get(path: string, query?: Query): Promise<unknown> {
    return this.json('GET', path, query);
  }

  /** POST answers 200 (not 201) with the stored object. Without [body] no body is sent (the Content-Type still is). */
  post(path: string, body?: unknown, query?: Query): Promise<unknown> {
    return this.json('POST', path, query, body);
  }

  put(path: string, body: unknown, query?: Query): Promise<unknown> {
    return this.json('PUT', path, query, body);
  }

  /** DELETE answers 204 with an empty body. */
  async del(path: string, query?: Query): Promise<void> {
    await this.raw('DELETE', path, { query });
  }

  async list(path: string, query?: Query): Promise<ListResponse> {
    return listResponse(await this.get(path, query));
  }

  /** Every page of a list endpoint, duplicate ids dropped (items can shift between pages while paging). */
  async allPages(path: string, query: Query = {}, limit = PAGE_SIZE): Promise<Resource[]> {
    const items: Resource[] = [];
    for (let page = 1; ; page++) {
      const response = await this.list(path, { ...query, page, limit });
      items.push(...response.data);
      if (response.data.length === 0 || page >= response.pagination.totalPages || page >= MAX_PAGES) break;
    }
    return distinctById(items);
  }

  /**
   * Like [allPages], but once page 1 tells the page count, pages 2..N are loaded in parallel (at most [concurrency]
   * at a time). For long lists whose pages are expensive for the server (accounts with balances).
   */
  async allPagesParallel(path: string, query: Query = {}, concurrency = 4): Promise<Resource[]> {
    const first = await this.list(path, { ...query, page: 1, limit: PAGE_SIZE });
    const totalPages = Math.min(first.pagination.totalPages, MAX_PAGES);
    if (first.data.length === 0 || totalPages <= 1) return distinctById(first.data);
    const pages = Array.from({ length: totalPages - 1 }, (_, i) => i + 2);
    const rest = await mapLimit(pages, concurrency, async (page) => (await this.list(path, { ...query, page, limit: PAGE_SIZE })).data);
    return distinctById([...first.data, ...rest.flat()]);
  }
}

function distinctById(items: Resource[]): Resource[] {
  const seen = new Set<string>();
  return items.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
}

/** Maps [items] with at most [limit] calls of [fn] running at once; results keep the input order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}

/** Anything thrown by a repository call as FireflyError; aborts pass through unchanged. */
export function toFireflyError(e: unknown): unknown {
  if (isFireflyError(e) || isAbort(e)) return e;
  return unexpected(e instanceof Error ? e.message : String(e));
}

/**
 * Wraps every method of [target] so that only FireflyError (or an abort) escapes, like ApiErrors.call on Android:
 * a mapper failing on a malformed answer becomes a "server" error instead of a TypeError.
 */
export function guarded<T extends object>(target: T): T {
  return new Proxy(target, {
    get(t, key, receiver) {
      const value = Reflect.get(t, key, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        try {
          const result = (value as (...a: unknown[]) => unknown).apply(t, args);
          return result instanceof Promise ? result.catch((e) => Promise.reject(toFireflyError(e))) : result;
        } catch (e) {
          throw toFireflyError(e);
        }
      };
    },
  });
}

/** Emits a change; a failing listener must not turn a successful write into an error. */
export function notify(changes: ChangeEmitter): void {
  try {
    changes.emit();
  } catch (e) {
    console.error('Change listener failed', e);
  }
}

/** A follow-up read after a successful write: its failure must not hide that the write succeeded. */
export async function readOrNull<T>(block: () => Promise<T>): Promise<T | null> {
  try {
    return await block();
  } catch (e) {
    if (isAbort(e)) throw e;
    return null;
  }
}
