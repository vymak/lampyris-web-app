/*
 * A transfer between two own accounts through the UI against the Firefly III TEST user: created in the editor,
 * checked on the server and in the app, edited and deleted through the detail screen. Regression: every write through the web
 * server's proxy failed, so the user's transfer could not be saved.
 */
import { test, expect } from '@playwright/test';
import { LIVE, connectLive, watchErrors } from './helpers';
import { pickAccount, screenTitle, settled } from './live';
import { LiveApi, testName } from './liveApi';

test.skip(!LIVE, 'live only');

test('a transfer between own accounts is saved, shown, edited and deleted', async ({ page }) => {
  test.setTimeout(180_000);
  const api = new LiveApi();
  await api.guard();
  const run = testName('e2e transfer');
  const w = watchErrors(page);
  await api.run(run, async () => {
    const from = await api.asset(`${run} Z`, '1000');
    const to = await api.asset(`${run} Na`, '0', 'savingAsset');
    const fromName = from.attributes.name as string;
    const toName = to.attributes.name as string;
    const description = `${run} převod`;

    await connectLive(page);
    await page.goto('/transactions/new?type=TRANSFER');
    await expect(screenTitle(page, 'Nový převod')).toBeVisible();
    await page.getByLabel('Částka').fill('7,50');
    await page.getByRole('combobox', { name: 'Popis' }).fill(description);
    await pickAccount(page, 'Z účtu', fromName);
    await pickAccount(page, 'Na účet', toName);
    await page.getByRole('button', { name: 'Uložit' }).click();
    await expect(page).not.toHaveURL(/\/transactions\/new/, { timeout: 20_000 });

    // Stored on the server exactly as entered.
    await expect.poll(async () => (await api.transactionsNamed(description)).length).toBe(1);
    const [group] = await api.transactionsNamed(description);
    const split = (group.attributes.transactions as Record<string, string>[])[0];
    expect(split.type).toBe('transfer');
    expect(Number(split.amount)).toBe(7.5);
    expect(split.source_id).toBe(from.id);
    expect(split.destination_id).toBe(to.id);
    expect(await api.balance(from.id)).toBe(992.5);
    expect(await api.balance(to.id)).toBe(7.5);

    // Shown in the app.
    await page.goto(`/transactions/${group.id}`);
    await settled(page);
    await expect(screenTitle(page, description)).toBeAttached();
    await expect(page.getByRole('main')).toContainText('7,50 Kč');
    await expect(page.getByRole('button', { name: new RegExp(fromName) })).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(toName) })).toBeVisible();

    // Edited: a new amount through the edit button of the detail screen.
    await page.getByRole('button', { name: 'Upravit', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/transactions/${group.id}/edit$`));
    await expect(page.getByLabel('Částka')).toHaveValue(/7,5/);
    await page.getByLabel('Částka').fill('10');
    await page.getByRole('button', { name: 'Uložit' }).click();
    await expect.poll(async () => Number(((await api.get(`transactions/${group.id}`)).attributes.transactions as Record<string, string>[])[0].amount)).toBe(10);
    const edited = ((await api.get(`transactions/${group.id}`)).attributes.transactions as Record<string, string>[])[0];
    expect([edited.type, edited.source_id, edited.destination_id, edited.description]).toEqual(['transfer', from.id, to.id, description]);
    expect(await api.balance(from.id)).toBe(990);
    expect(await api.balance(to.id)).toBe(10);
    await page.goto(`/transactions/${group.id}`);
    await settled(page);
    await expect(page.getByRole('main')).toContainText('10,00 Kč');

    // Deleted through the detail screen.
    // On desktop the list and the detail both have a top bar with this menu: use the detail's (the last one).
    await page.getByRole('banner').last().getByRole('button', { name: 'Další možnosti' }).click();
    await page.getByRole('menuitem', { name: 'Smazat' }).click();
    await page.getByRole('dialog', { name: 'Smazat transakci?' }).getByRole('button', { name: 'Smazat' }).click();
    await expect.poll(async () => (await api.request('GET', `transactions/${group.id}`)).status).toBe(404);
    expect(await api.balance(from.id)).toBe(1000);
    expect(await api.balance(to.id)).toBe(0);
    w.check();
  });
});
