/*
 * Statement import against the Firefly III TEST user: two own test accounts with account numbers, a ČSOB CSV with a
 * card payment, a transfer between them and an incoming payment is uploaded and imported through the UI; the server
 * then has the three transactions with their external ids, and a second upload finds them all. Everything carries
 * the run's TEST_MARK and is deleted afterwards.
 */
import { test, expect } from '@playwright/test';
import { LIVE, connectLive, watchErrors } from './helpers';
import { screenTitle, settled } from './live';
import { LiveApi, testName } from './liveApi';
import { csobCsv, encodeCp1250 } from '../src/screens/import/testStatements';

test.skip(!LIVE, 'live only');

test('a statement is imported into the test user and found again', async ({ page }) => {
  test.setTimeout(180_000);
  const api = new LiveApi();
  await api.guard();
  const run = testName('e2e import');
  const w = watchErrors(page);
  await api.run(run, async () => {
    const stamp = String(Date.now()).slice(-9);
    const number = `19-${stamp}/0800`;
    const savingsNumber = `${stamp}/0300`;
    const today = new Date().toISOString().slice(0, 10);
    const account = await api.create('accounts', {
      name: `${run} Účet`, type: 'asset', account_role: 'defaultAsset', currency_code: 'CZK', account_number: number,
      opening_balance: '1000', opening_balance_date: today,
    });
    api.later(`accounts/${account.id}`);
    const savings = await api.create('accounts', { name: `${run} Spoření`, type: 'asset', account_role: 'savingAsset', currency_code: 'CZK', account_number: savingsNumber });
    api.later(`accounts/${savings.id}`);
    const shop = `${run} Obchod`;
    const payer = `${run} Plátce`;
    const csv = csobCsv({
      account: number,
      rows: [
        { date: today, amount: '-123.40', counterpartyName: shop, id: `${stamp}-1`, operation: 'Platba kartou' },
        { date: today, amount: '-300.00', counterpartyAccount: savingsNumber, counterpartyName: `${run} převod`, id: `${stamp}-2`, operation: 'Odchozí úhrada' },
        { date: today, amount: '50.00', counterpartyAccount: '2001234567/2010', counterpartyName: payer, id: `${stamp}-3`, operation: 'Příchozí úhrada' },
      ],
    });
    const file = { name: 'vypis.csv', mimeType: 'text/csv', buffer: Buffer.from(encodeCp1250(csv)) };

    await connectLive(page);
    await page.goto('/import');
    await expect(screenTitle(page, 'Import výpisu')).toBeVisible();
    await page.getByLabel('Soubor výpisu').setInputFiles(file);
    await expect(page.getByLabel('Cílový účet ve Firefly III').locator('option:checked')).toHaveText(new RegExp(`^${run} Účet`));
    await expect(page.getByText('Nové: 3')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(`Převod na ${run} Spoření`)).toBeVisible();
    await page.getByRole('button', { name: 'Importovat vybrané (3)' }).click();
    await page.getByRole('dialog', { name: 'Importovat transakce?' }).getByRole('button', { name: 'Importovat', exact: true }).click();
    await expect(page.getByText('Importováno: 3.')).toBeVisible({ timeout: 60_000 });

    // The test account's opening balance carries the run name too; only the imported rows count.
    const stored = await api.transactionsNamed(run);
    const splits = stored
      .map((g) => (g.attributes.transactions as Record<string, string>[])[0])
      .filter((s) => s.type !== 'opening balance');
    expect(splits.map((s) => s.external_id).sort()).toEqual([`${stamp}-1`, `${stamp}-2`, `${stamp}-3`]);
    const transfer = splits.find((s) => s.external_id === `${stamp}-2`)!;
    expect(transfer.type).toBe('transfer');
    expect(transfer.destination_id).toBe(savings.id);
    expect(await api.balance(account.id)).toBe(626.6);
    expect(await api.balance(savings.id)).toBe(300);

    await page.goto('/import');
    await settled(page);
    await page.getByLabel('Soubor výpisu').setInputFiles(file);
    await expect(page.getByText('Už ve Firefly III: 3')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Importovat vybrané (0)' })).toBeDisabled();
  });
  await api.expectNoLeftovers();
  w.check();
});
