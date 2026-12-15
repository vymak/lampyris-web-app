/*
 * A withdrawal through the UI against the Firefly III TEST user: created in the editor (new expense account and
 * category by name), listed, edited and deleted; every step is checked on the server.
 */
import { test, expect } from '@playwright/test';
import { LIVE, connectLive, watchErrors } from './helpers';
import { pickAccount, screenTitle, settled } from './live';
import { LiveApi, testName } from './liveApi';

test.skip(!LIVE, 'live only');

test('a withdrawal is created, edited and deleted', async ({ page }) => {
  test.setTimeout(180_000);
  const api = new LiveApi();
  await api.guard();
  const run = testName('e2e withdrawal');
  const w = watchErrors(page);
  await api.run(run, async () => {
    const account = await api.asset(`${run} Účet`, '1000');
    const accountName = account.attributes.name as string;
    const description = `${run} nákup`;
    const shop = `${run} Obchod`;
    const category = `${run} Kategorie`;

    await connectLive(page);
    await page.goto('/transactions/new');
    await expect(screenTitle(page, 'Nový výdaj')).toBeVisible();
    await page.getByLabel('Částka').fill('123,45');
    await page.getByRole('combobox', { name: 'Popis' }).fill(description);
    await pickAccount(page, 'Z účtu', accountName);
    await page.getByRole('combobox', { name: 'Komu' }).fill(shop);
    await page.getByRole('combobox', { name: 'Kategorie' }).fill(category);
    await page.getByRole('textbox', { name: 'Poznámky' }).fill('řádek 1');
    await page.getByRole('button', { name: 'Uložit' }).click();
    await expect(page).not.toHaveURL(/\/transactions\/new/, { timeout: 20_000 });

    await expect.poll(async () => (await api.transactionsNamed(description)).length).toBe(1);
    const [group] = await api.transactionsNamed(description);
    const split = (group.attributes.transactions as Record<string, string>[])[0];
    expect(split.type).toBe('withdrawal');
    expect(Number(split.amount)).toBe(123.45);
    expect(split.source_id).toBe(account.id);
    expect(split.destination_name).toBe(shop);
    expect(split.category_name).toBe(category);
    expect(split.notes).toBe('řádek 1');
    expect(await api.balance(account.id)).toBe(876.55);

    // Listed in the app.
    await page.goto('/transactions');
    await settled(page);
    await expect(page.getByRole('button', { name: `${description}, Otevřít detail` })).toBeVisible();

    // Edited: amount and description.
    const edited = `${run} nákup upravený`;
    await page.goto(`/transactions/${group.id}/edit`);
    await settled(page);
    await expect(page.getByLabel('Částka')).toHaveValue(/123,45/);
    await page.getByLabel('Částka').fill('200');
    await page.getByRole('combobox', { name: 'Popis' }).fill(edited);
    await page.getByRole('button', { name: 'Uložit' }).click();
    await expect(page).not.toHaveURL(/\/edit$/, { timeout: 20_000 });
    await expect.poll(async () => ((await api.get(`transactions/${group.id}`)).attributes.transactions as Record<string, string>[])[0].description).toBe(edited);
    const after = ((await api.get(`transactions/${group.id}`)).attributes.transactions as Record<string, string>[])[0];
    expect(Number(after.amount)).toBe(200);
    expect(after.category_name).toBe(category);
    expect(after.destination_name).toBe(shop);
    expect(await api.balance(account.id)).toBe(800);

    // Deleted through the detail screen.
    await page.goto(`/transactions/${group.id}`);
    await settled(page);
    await expect(page.getByRole('main')).toContainText('200,00 Kč');
    // On desktop the list and the detail both have a top bar with this menu: use the detail's (the last one).
    await page.getByRole('banner').last().getByRole('button', { name: 'Další možnosti' }).click();
    await page.getByRole('menuitem', { name: 'Smazat' }).click();
    await page.getByRole('dialog', { name: 'Smazat transakci?' }).getByRole('button', { name: 'Smazat' }).click();
    await expect.poll(async () => (await api.request('GET', `transactions/${group.id}`)).status).toBe(404);
    expect(await api.balance(account.id)).toBe(1000);
    w.check();
  });
});
