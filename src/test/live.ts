/*
 * Live tests against a Firefly III TEST user (the Android app's LiveServerWriteTest rules):
 * - run only with FIREFLY_LIVE_TESTS=1, credentials from test-server.env (FIREFLY_TEST_URL, FIREFLY_TEST_TOKEN): the
 *   file next to this repository, $FIREFLY_TEST_ENV, or the Android repository's copy;
 * - refuse to run as the instance owner (role "owner") or on an account with more than 200 transactions, unless
 *   FIREFLY_TEST_ALLOW_OWNER=yes (a throwaway test instance);
 * - every test cleans up what it created.
 * The token is never printed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApiClient } from '@/data/api/http';
import { createRemoteDataSource } from '@/data/remote';
import type { DataSource } from '@/domain/repository';
import { TEST_MARK } from './leftovers';

export const LIVE = process.env.FIREFLY_LIVE_TESTS === '1';

const CANDIDATES = [
  process.env.FIREFLY_TEST_ENV,
  join(process.cwd(), 'test-server.env'),
  '/mnt/c/Users/vymet/AndroidStudio/firefly-iii/test-server.env',
].filter((p): p is string => !!p);

export function liveEnv(): { url: string; token: string } {
  const file = CANDIDATES.find((p) => existsSync(p));
  const vars: Record<string, string> = {};
  if (file) {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
      if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  const url = (process.env.FIREFLY_TEST_URL ?? vars.FIREFLY_TEST_URL ?? '').replace(/\/+$/, '');
  const token = process.env.FIREFLY_TEST_TOKEN ?? vars.FIREFLY_TEST_TOKEN ?? '';
  if (!url || !token) throw new Error('FIREFLY_TEST_URL / FIREFLY_TEST_TOKEN missing (test-server.env)');
  return { url, token };
}

let realFetch: typeof fetch | null = null;

/**
 * Points the app's relative /proxy/api/v1 calls straight at the test server (the proxy is not needed in Node).
 * Absolute URLs pass unchanged (proxy.live.test.ts sends them to a running server/server.mjs).
 */
function installFetch(url: string) {
  if (realFetch) return;
  realFetch = globalThis.fetch;
  const original = realFetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!raw.startsWith('/proxy/api/v1/')) return original(input, init);
    const target = `${url}/api/v1/${raw.slice('/proxy/api/v1/'.length)}`;
    const headers = new Headers(init?.headers);
    headers.delete('X-Lampyris-Server');
    return original(target, { ...init, headers, redirect: 'manual' });
  }) as typeof fetch;
}

/** The remote data source as the test user, after the safety checks. */
export async function liveSource(): Promise<{ source: DataSource; client: ApiClient }> {
  const { url, token } = liveEnv();
  installFetch(url);
  const client = new ApiClient({ baseUrl: url, token, headers: [] }, { fixedServer: url });
  const user = await client.get<{ data: { attributes: { role?: string | null } } }>('about/user');
  const allowOwner = process.env.FIREFLY_TEST_ALLOW_OWNER === 'yes';
  if (user.data.attributes.role === 'owner' && !allowOwner) throw new Error('Refusing to run live tests as the instance owner');
  const tx = await client.get<{ meta: { pagination: { total: number } } }>('transactions', { limit: 1 });
  if (tx.meta.pagination.total > 200 && !allowOwner) throw new Error('Refusing to run live tests on an account with more than 200 transactions');
  return { source: createRemoteDataSource(client), client };
}

let counter = 0;

/** A name that marks test data (TEST_MARK), unique within the run, so leftovers are easy to find. */
export const testName = (what: string) => `${TEST_MARK} ${what} ${Date.now().toString(36)}${(counter++).toString(36)}`;
