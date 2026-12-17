/*
 * The API paths of the client (http.ts): an id from the address bar cannot turn a request to another resource.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FireflyError } from '@/domain/errors';
import { ApiClient, apiPath } from './http';

describe('apiPath', () => {
  it('keeps ordinary paths, encoded names included', () => {
    expect(apiPath('transactions/12')).toBe('transactions/12');
    expect(apiPath('/accounts/7/transactions')).toBe('accounts/7/transactions');
    expect(apiPath('tags/a%2Fb%3Fc')).toBe('tags/a%2Fb%3Fc');
    expect(apiPath('data/export/transactions')).toBe('data/export/transactions');
  });

  it('refuses a path that would resolve to another resource', () => {
    for (const path of ['budgets/../categories/7', 'budgets/..', 'budgets/./7', 'budgets/%2e%2e/categories/7', 'budgets/..\\categories', 'budgets/7?force=1', 'budgets/7#x', 'budgets/%zz']) {
      expect(() => apiPath(path), path).toThrowError(FireflyError);
    }
  });
});

describe('ApiClient', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends nothing for a refused path (regression: "/budgets/..%2Fcategories%2F7" deleted a category)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const client = new ApiClient({ baseUrl: 'https://money.example.com', token: 't', headers: [] }, { fixedServer: null });
    await expect(client.request('DELETE', 'budgets/../categories/7')).rejects.toMatchObject({ kind: 'notFound' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
