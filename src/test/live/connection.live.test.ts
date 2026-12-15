import { describe, expect, it } from 'vitest';
import { ApiClient } from '@/data/api/http';
import { testConnection } from '@/data/remote';
import { LIVE, liveEnv } from '../live';
import { expectFireflyError, liveKit } from '../liveKit';

describe.skipIf(!LIVE)('live: connection and server info', () => {
  const kit = liveKit();

  it('tests the connection with the token and reports the server', async () => {
    const { url, token } = liveEnv();
    const info = await testConnection(new ApiClient({ baseUrl: url, token, headers: [] }, { fixedServer: url }));
    expect(info.version).toMatch(/^6\.\d+\.\d+/);
    expect(info.apiVersion).not.toBe('');
    expect(info.primaryCurrency?.code).toMatch(/^[A-Z]{3}$/);
  });

  it('refuses a wrong token as unauthorized', async () => {
    const { url } = liveEnv();
    await expectFireflyError(() => testConnection(new ApiClient({ baseUrl: url, token: 'not-a-valid-token', headers: [] }, { fixedServer: url })), 'unauthorized');
  });

  it('reads the server info, the primary currency and the currencies', async () => {
    const { f, m } = kit();
    const info = await f.serverInfo();
    expect(info.version).toMatch(/^6\.\d+\.\d+/);
    const primary = await f.primaryCurrency();
    expect(primary.code).toBe(info.primaryCurrency?.code);
    expect(primary.decimals).toBeGreaterThanOrEqual(0);
    expect(primary.symbol).not.toBe('');
    const currencies = await m.currencies();
    expect(currencies.some((c) => c.code === primary.code)).toBe(true);
    expect(currencies.some((c) => c.code === 'EUR')).toBe(true);
  });

  it('lists the seeded link types', async () => {
    const types = await kit().x.linkTypes();
    expect(types.map((t) => t.name)).toEqual(expect.arrayContaining(['Related', 'Refund', 'Paid', 'Reimbursement']));
    for (const t of types) {
      expect(t.inward).not.toBe('');
      expect(t.outward).not.toBe('');
    }
  });

  it('reads an unknown transaction as not found', async () => {
    await expectFireflyError(() => kit().f.transaction('999999999'), 'notFound');
    await expectFireflyError(() => kit().f.account('999999999'), 'notFound');
  });
});
