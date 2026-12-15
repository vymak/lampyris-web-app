/*
 * Test support: the JSON fixtures of the Android tests (app/src/test/resources/fixtures, hand-written samples modeled
 * on Firefly III v6.7.15 answers) and a fake fetch that records requests and answers from a queue or a router.
 */
import { readFileSync } from 'node:fs';
import { vi } from 'vitest';
import { ApiClient } from '@/data/api/http';

export function fixtureText(name: string): string {
  return readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
}

export function fixture(name: string): unknown {
  return JSON.parse(fixtureText(name)) as unknown;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(text, { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

export function fixtureResponse(name: string, status = 200): Response {
  return json(fixtureText(name), status);
}

export const noContent = () => new Response(null, { status: 204 });

export interface Recorded {
  method: string;
  /** Path below /api/v1/, e.g. "transactions/502". */
  path: string;
  query: URLSearchParams;
  headers: Headers;
  /** Parsed JSON body, or the raw body when it is not JSON text. */
  body: unknown;
}

type Answer = Response | ((r: Recorded) => Response | Promise<Response>);

export class FakeServer {
  readonly requests: Recorded[] = [];
  private readonly queue: Answer[] = [];
  router: ((r: Recorded) => Response | undefined) | null = null;

  enqueue(...answers: Answer[]): this {
    this.queue.push(...answers);
    return this;
  }

  take(): Recorded {
    const r = this.requests.shift();
    if (!r) throw new Error('No request was recorded');
    return r;
  }

  install(): void {
    vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
      const url = new URL(input, 'http://lampyris.test');
      const prefix = '/proxy/api/v1/';
      let body: unknown = init.body ?? null;
      if (typeof body === 'string') {
        try {
          body = JSON.parse(body);
        } catch {
          // keep the text
        }
      }
      const recorded: Recorded = {
        method: init.method ?? 'GET',
        path: url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname,
        query: url.searchParams,
        headers: new Headers(init.headers),
        body,
      };
      this.requests.push(recorded);
      const routed = this.router?.(recorded);
      if (routed) return routed;
      const next = this.queue.shift();
      if (!next) throw new TypeError(`Unexpected request ${recorded.method} ${recorded.path}`);
      return typeof next === 'function' ? next(recorded) : next;
    });
  }
}

export function testClient(): ApiClient {
  return new ApiClient({ baseUrl: 'https://firefly.test', token: 'test-token', headers: [] }, { fixedServer: null });
}
