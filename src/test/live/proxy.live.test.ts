/*
 * The same data layer through the REAL web server (server/server.mjs) and its /proxy/api/v1 forwarding, in the mode
 * the onboarding uses (the address in X-Lampyris-Server): JSON writes (POST, PUT, DELETE with 204), binary upload and
 * download, the CSV export and the error answers must all pass through unchanged. Every write through the proxy
 * failed once (the request body was cut off), so this stays covered.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClient } from '@/data/api/http';
import { createRemoteDataSource, testConnection } from '@/data/remote';
import { csvRecords } from '@/data/remote/exportCsv';
import { dateOf } from '@/lib/dates';
import { Big } from '@/lib/decimal';
import { LIVE, liveEnv, liveSource } from '../live';
import { expectAmount, expectFireflyError, Kit } from '../liveKit';
import { tinyPng } from '../liveFiles';

describe.skipIf(!LIVE)('live: through the web server proxy', () => {
  let server: ChildProcess | null = null;
  let previousFetch: typeof fetch | null = null;
  let kit: Kit | null = null;
  const port = 18_000 + Math.floor(Math.random() * 1000);

  beforeAll(async () => {
    const { client } = await liveSource(); // safety checks first
    server = spawn(process.execPath, ['server/server.mjs'], { env: { ...process.env, PORT: String(port), FIREFLY_URL: '', ALLOW_ANY_SERVER: 'true' }, stdio: 'ignore' });
    for (let i = 0; i < 100; i++) {
      const ok = await fetch(`http://localhost:${port}/healthz`).then((r) => r.ok, () => false);
      if (ok) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    previousFetch = globalThis.fetch;
    const inner = previousFetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return inner(raw.startsWith('/proxy/') ? `http://localhost:${port}${raw}` : input, init);
    }) as typeof fetch;
    const { url, token } = liveEnv();
    // No fixed server: the address goes in X-Lampyris-Server, like after the onboarding.
    kit = new Kit(createRemoteDataSource(new ApiClient({ baseUrl: url, token, headers: [] }, { fixedServer: null })), client);
  });

  afterAll(async () => {
    try {
      if (kit) await kit.cleanup.run();
    } finally {
      if (previousFetch) globalThis.fetch = previousFetch;
      server?.kill();
    }
  });

  it('tests the connection and reads through the proxy', async () => {
    const { url, token } = liveEnv();
    const info = await testConnection(new ApiClient({ baseUrl: url, token, headers: [] }, { fixedServer: null }));
    expect(info.version).toMatch(/^6\./);
    await expectFireflyError(() => testConnection(new ApiClient({ baseUrl: url, token: 'wrong', headers: [] }, { fixedServer: null })), 'unauthorized');
    expect((await kit!.f.accounts('asset')).length).toBeGreaterThan(0);
  });

  it('writes, uploads, downloads and exports through the proxy', async () => {
    const k = kit!;
    const checking = await k.asset('Proxy čeština ěščřžýáíé', '1000');
    const savings = await k.asset('Proxy savings', '0', 'savingAsset');
    const description = k.name('proxy nákup s diakritikou ěščřžýáíé');
    const tx = await k.withdrawal(checking, '12.34', description, { notes: 'řádek 1\nřádek 2', tags: [k.name('proxy štítek')] });
    expect(tx.splits[0].description).toBe(description);
    expect(tx.splits[0].notes).toBe('řádek 1\nřádek 2');
    const transfer = await k.create({
      type: 'TRANSFER',
      splits: [{ date: k.now(), amount: new Big('7'), description: k.name('proxy transfer'), sourceId: checking.id, destinationId: savings.id }],
    });
    expectAmount((await k.f.account(checking.id)).balance, '980.66', 'balance after both writes');

    const s = tx.splits[0];
    const updated = await k.f.updateTransaction(tx.id, {
      type: 'WITHDRAWAL',
      splits: [{ journalId: s.journalId, date: s.date, amount: new Big('20'), description: s.description, sourceId: s.sourceId, destinationId: s.destinationId, tags: s.tags, notes: s.notes }],
    });
    expectAmount(updated.splits[0].amount, '20', 'updated through the proxy');

    const png = tinyPng();
    const attachment = await k.att.upload(s.journalId, new Blob([png]), `${k.name('proxy účtenka')}.png`);
    k.later(`attachment ${attachment.id}`, () => k.att.delete(attachment.id));
    expect(attachment.size).toBe(png.length);
    const downloaded = Buffer.from(await (await k.att.download(attachment.id)).arrayBuffer());
    expect(downloaded.equals(png)).toBe(true);
    await k.att.delete(attachment.id);

    const day = dateOf(s.date);
    const csv = await (await k.x.exportTransactionsCsv(day, day)).text();
    const header = [...csvRecords(csv)][0].fields;
    expect(csv).toContain(description);
    expect(header).toContain('journal_id');

    // Errors keep their status and JSON body.
    await expectFireflyError(
      () => k.create({ type: 'TRANSFER', splits: [{ date: k.now(), amount: new Big('1'), description: k.name('error'), sourceId: checking.id, destinationId: checking.id }] }),
      'validation',
    );
    await expectFireflyError(() => k.f.transaction('999999999'), 'notFound');

    await k.f.deleteTransaction(transfer.id);
    await expectFireflyError(() => k.f.transaction(transfer.id), 'notFound');
    expectAmount((await k.f.account(checking.id)).balance, '980', 'after deleting the transfer');
  });
});
