/*
 * Reconciliation against a small fake Firefly III, for what the demo cannot show: the virtual balance of an account,
 * a connection lost after the data was stored, stopping, and the server's time zone.
 */
import { expect, test, type Page, type Route } from '@playwright/test';

const CZK = { currency_id: '1', currency_code: 'CZK', currency_symbol: 'Kč', currency_decimal_places: 2 };
const VIRTUAL = 50_000;

interface Stored { id: string; date: string; amount: number; type: string; reconciled: boolean }

/** Account 1 had 1000 before November and made eight payments of 100 in it. */
class FakeServer {
  transactions: Stored[] = Array.from({ length: 8 }, (_, i) => ({ id: `${i + 1}`, date: `2026-11-${10 + i}T10:00:00+05:00`, amount: -100, type: 'withdrawal', reconciled: false }));
  created: Record<string, unknown>[] = [];
  offline = false;
  offlineAfterCreate = false;
  putDelay = 0;

  async install(page: Page) {
    await page.route('**/proxy/api/v1/**', (route) => this.answer(route));
    await page.addInitScript((secret) => {
      localStorage.setItem('lampyris.settings', JSON.stringify({ connectionMode: 'server', serverUrl: 'http://firefly.invalid' }));
      localStorage.setItem('lampyris.secret', JSON.stringify({ plain: secret }));
    }, Buffer.from(JSON.stringify({ token: 'fake-token-for-tests', headers: [] })).toString('base64'));
  }

  private balance(day: string) {
    return VIRTUAL + 1000 + this.transactions.filter((x) => x.date.slice(0, 10) <= day).reduce((sum, x) => sum + x.amount, 0);
  }

  private group(x: Stored) {
    const own = { id: '1', name: 'Karta', type: 'Asset account' };
    const shop = { id: '9', name: 'Obchod', type: x.amount < 0 ? 'Expense account' : 'Revenue account' };
    const [source, destination] = x.amount < 0 ? [own, shop] : [shop, own];
    return {
      type: 'transactions', id: x.id,
      attributes: { group_title: null, transactions: [{
        ...CZK, transaction_journal_id: `j${x.id}`, type: x.type, date: x.date, amount: String(Math.abs(x.amount)), description: `Nákup ${x.id}`, reconciled: x.reconciled, tags: [], order: 0,
        source_id: source.id, source_name: source.name, source_type: source.type, destination_id: destination.id, destination_name: destination.name, destination_type: destination.type,
      }] },
    };
  }

  private async answer(route: Route) {
    if (this.offline) return route.abort('connectionfailed');
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/proxy/api/v1/', '');
    const method = request.method() === 'POST' && request.headers()['x-http-method-override'] ? request.headers()['x-http-method-override'] : request.method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const list = (data: unknown[]) => json({ data, meta: { pagination: { total: data.length, count: data.length, per_page: 50, current_page: 1, total_pages: 1 } } });
    const account = { type: 'accounts', id: '1', attributes: { ...CZK, name: 'Karta', type: 'asset', account_role: 'ccAsset', active: true, current_balance: String(this.balance('9999')), virtual_balance: String(VIRTUAL) } };

    const id = /^transactions\/(\d+)$/.exec(path)?.[1];
    if (id) {
      const found = this.transactions.find((x) => x.id === id)!;
      if (method === 'PUT') {
        await new Promise((r) => setTimeout(r, this.putDelay));
        const [split] = (request.postDataJSON() as { transactions: { reconciled?: boolean }[] }).transactions;
        if (split.reconciled !== undefined) found.reconciled = split.reconciled;
      }
      return json({ data: this.group(found) });
    }
    if (path === 'transactions' && method === 'POST') {
      const [split] = (request.postDataJSON() as { transactions: Record<string, string>[] }).transactions;
      this.created.push(split);
      const stored: Stored = { id: '99', date: split.date, amount: Number(split.amount) * (split.type === 'deposit' ? 1 : -1), type: split.type, reconciled: true };
      this.transactions.push(stored);
      await json({ data: this.group(stored) });
      if (this.offlineAfterCreate) this.offline = true;
      return;
    }
    switch (path) {
      case 'about': return json({ data: { version: '6.7.18', api_version: '6.7.18' } });
      case 'about/user': return json({ data: { type: 'users', id: '1', attributes: { email: 'test@example.invalid', role: null } } });
      case 'currencies/primary': return json({ data: { type: 'currencies', id: '1', attributes: { code: 'CZK', symbol: 'Kč', decimal_places: 2, name: 'Czech koruna' } } });
      case 'accounts/1': return json({ data: account });
      case 'accounts': return list(url.searchParams.get('type') === 'asset' ? [account] : []);
      case 'accounts/1/transactions': return list(this.transactions.map((x) => this.group(x)));
      case 'chart/account/overview': {
        const day = url.searchParams.get('end')!;
        return json([{ ...CZK, label: 'Karta', entries: { [`${day}T00:00:00+05:00`]: String(this.balance(day)) } }]);
      }
      default: return list([]);
    }
  }
}

async function open(page: Page, closing: string): Promise<FakeServer> {
  const server = new FakeServer();
  await server.install(page);
  await page.goto('/accounts/1/reconcile');
  await page.getByLabel('Začátek výpisu').fill('2026-11-01');
  await page.getByLabel('Konec výpisu').fill('2026-11-30');
  await expect(page.getByLabel('Počáteční zůstatek')).toHaveValue('1000');
  await page.getByLabel('Konečný zůstatek na výpisu').fill(closing);
  return server;
}

async function confirm(page: Page, correct: boolean) {
  await page.getByRole('button', { name: /^Odsouhlasit \(8\)/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Odsouhlasit účet?' });
  if (correct) await dialog.getByRole('radio', { name: /Vyrovnat rozdíl/ }).check();
  await dialog.getByRole('button', { name: 'Odsouhlasit', exact: true }).click();
}

test('the virtual balance of an account is not money of the statement', async ({ page }) => {
  await open(page, '200');
  await expect(page.getByText('Sedí přesně. Stačí potvrdit.')).toBeVisible();
  await expect(page.getByText(/^Ve Firefly III: 200,00/)).toBeVisible();
  await expect(page.getByText(/bez virtuálního zůstatku účtu \(50\s000,00\sKč\)/)).toBeVisible();
});

test('a connection lost after saving says what is stored and can be retried', async ({ page }, info) => {
  const server = await open(page, '210');
  server.offlineAfterCreate = true;
  await confirm(page, true);
  await expect(page.getByText(/^Zapsáno\. Seznam se ale nepodařilo znovu načíst/)).toBeVisible({ timeout: 30_000 });
  // The old difference is not offered for another correction. The label depends on whether the list was read again
  // after the marks, before the connection was lost.
  await expect(page.getByRole('button', { name: /^(Vyrovnat rozdíl|Odsouhlasit \(\d+\))$/ })).toBeDisabled();
  await expect(page.getByText(/^Na výpisu je o /)).toHaveCount(0);
  // Midnight of the last day on the server, not in the browser.
  expect(server.created).toHaveLength(1);
  expect(server.created[0]).toMatchObject({ type: 'deposit', amount: '10', date: '2026-11-30T00:00:00+05:00', reconciled: true });
  await page.screenshot({ path: info.outputPath('reconcile-offline.png') });

  server.offline = false;
  await page.getByRole('button', { name: 'Zkusit znovu' }).click();
  await expect(page.getByText(/^Účet je odsouhlasený k /)).toBeVisible();
  await expect(page.getByText(/^Zapsáno\./)).toHaveCount(0);
});

test('marking can be stopped, and then nothing is corrected', async ({ page }, info) => {
  const server = await open(page, '210');
  server.putDelay = 1500;
  await confirm(page, true);
  await expect(page.getByText(/Zpracováno \d z 8/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('reconcile-progress.png') });
  await page.getByRole('button', { name: 'Zastavit' }).click();
  await expect(page.getByText(/^Zastaveno\. Zbývá označit transakce: 4\./)).toBeVisible({ timeout: 30_000 });
  expect(server.created).toEqual([]);
  expect(server.transactions.filter((x) => x.reconciled)).toHaveLength(4);
  await expect(page.getByRole('button', { name: /^Odsouhlasit \(4\)/ })).toBeVisible();
});

test('a correction the server refuses is told apart from the marks', async ({ page }) => {
  const server = await open(page, '210');
  await page.route('**/proxy/api/v1/transactions', (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"x"}' }) : route.fallback()));
  await confirm(page, true);
  await expect(page.getByText(/^Transakce jsou označené, vyrovnání rozdílu se ale nepodařilo zapsat/)).toBeVisible({ timeout: 30_000 });
  expect(server.transactions.every((x) => x.reconciled)).toBe(true);
  await expect(page.getByRole('button', { name: 'Vyrovnat rozdíl' })).toBeVisible();
});
