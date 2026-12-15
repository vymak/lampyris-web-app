/*
 * Management writes through the UI against the Firefly III TEST user: accounts (create, edit, delete), a budget with
 * a limit, and money added to and removed from a piggy bank. Every step is checked on the server; everything is
 * removed again.
 */
import { test, expect } from '@playwright/test';
import { LIVE, connectLive, watchErrors } from './helpers';
import { screenTitle, settled } from './live';
import { LiveApi, testName } from './liveApi';

test.skip(!LIVE, 'live only');

test('accounts are created, edited and deleted', async ({ page }) => {
  test.setTimeout(180_000);
  const api = new LiveApi();
  await api.guard();
  const run = testName('e2e accounts');
  const w = watchErrors(page);
  await api.run(run, async () => {
    const name = `${run} Běžný`;
    const findAccount = async (n: string) => (await api.list('accounts?type=all')).find((a) => a.attributes.name === n);

    await connectLive(page);
    await page.goto('/accounts/new');
    await expect(screenTitle(page, 'Nový účet aktiv')).toBeVisible();
    await page.getByRole('textbox', { name: 'Název' }).fill(name);
    await page.getByRole('textbox', { name: 'Počáteční zůstatek' }).fill('2500,50');
    await page.getByRole('button', { name: 'Uložit' }).click();
    await expect(page).not.toHaveURL(/\/accounts\/new/, { timeout: 20_000 });
    await expect.poll(async () => (await findAccount(name))?.id ?? null).not.toBeNull();
    const account = (await findAccount(name))!;
    expect(account.attributes.type).toBe('asset');
    expect(account.attributes.account_role).toBe('defaultAsset');
    expect(account.attributes.currency_code).toBe('CZK');
    expect(Number(account.attributes.current_balance)).toBe(2500.5);

    // Shown in the list with its balance.
    await page.goto('/accounts');
    await settled(page);
    await expect(page.getByRole('button', { name: new RegExp(`^${name} .*2 500,50 Kč`) })).toBeVisible();

    // Edited: name and notes.
    const renamed = `${run} Přejmenovaný`;
    await page.goto(`/accounts/${account.id}/edit`);
    await settled(page);
    await expect(page.getByRole('textbox', { name: 'Název' })).toHaveValue(name);
    await page.getByRole('textbox', { name: 'Název' }).fill(renamed);
    await page.getByRole('textbox', { name: 'Poznámky' }).fill('poznámka z e2e');
    await page.getByRole('button', { name: 'Uložit' }).click();
    await expect(page).not.toHaveURL(/\/edit$/, { timeout: 20_000 });
    await expect.poll(async () => (await api.get(`accounts/${account.id}`)).attributes.name).toBe(renamed);
    const edited = await api.get(`accounts/${account.id}`);
    expect(edited.attributes.notes).toBe('poznámka z e2e');
    expect(Number(edited.attributes.current_balance)).toBe(2500.5);

    // An expense account.
    const shop = `${run} Obchod`;
    await page.goto('/accounts/new');
    await page.getByRole('button', { name: 'Výdajový účet' }).click();
    await page.getByRole('textbox', { name: 'Název' }).fill(shop);
    await page.getByRole('button', { name: 'Uložit' }).click();
    await expect.poll(async () => (await findAccount(shop))?.attributes.type ?? null).toBe('expense');

    // Deleted from the editor.
    await page.goto(`/accounts/${account.id}/edit`);
    await settled(page);
    await page.getByRole('button', { name: 'Smazat účet' }).click();
    await page.getByRole('dialog', { name: `Smazat účet „${renamed}“?` }).getByRole('button', { name: 'Smazat účet' }).click();
    await expect.poll(async () => (await api.request('GET', `accounts/${account.id}`)).status).toBe(404);
    w.check();
  });
});

test('a budget is created, gets a monthly limit and is deleted', async ({ page }) => {
  test.setTimeout(180_000);
  const api = new LiveApi();
  await api.guard();
  const run = testName('e2e budget');
  const w = watchErrors(page);
  await api.run(run, async () => {
    const name = `${run} Jídlo`;
    const findBudget = async () => (await api.list('budgets')).find((b) => b.attributes.name === name);

    await connectLive(page);
    await page.goto('/budgets/new');
    await expect(screenTitle(page, 'Nový rozpočet')).toBeVisible();
    await page.getByRole('textbox', { name: 'Název' }).fill(name);
    await page.getByRole('button', { name: 'Uložit' }).click();
    await expect(page).not.toHaveURL(/\/budgets\/new/, { timeout: 20_000 });
    await expect.poll(async () => (await findBudget())?.id ?? null).not.toBeNull();
    const budget = (await findBudget())!;
    expect(budget.attributes.active).toBe(true);

    // The limit of this month from the budget list.
    await page.goto('/budgets');
    await settled(page);
    await page.getByRole('button', { name: `Nastavit limit rozpočtu ${name}`, exact: true }).click();
    const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Limit rozpočtu' }) });
    await dialog.getByRole('textbox', { name: 'Částka limitu' }).fill('1500');
    await dialog.getByRole('button', { name: 'Uložit' }).click();
    await expect(dialog).toBeHidden();
    const day = new Date();
    const monthStart = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-01`;
    await expect
      .poll(async () => (await api.list(`budgets/${budget.id}/limits`)).map((l) => [String(l.attributes.start).slice(0, 10), Number(l.attributes.amount)]))
      .toEqual([[monthStart, 1500]]);
    await expect(page.getByRole('main')).toContainText('1 500,00 Kč');

    // Deleted from the editor.
    await page.goto(`/budgets/${budget.id}/edit`);
    await settled(page);
    await page.getByRole('button', { name: /Smazat/ }).first().click();
    await page.getByRole('dialog', { name: 'Smazat rozpočet?' }).getByRole('button', { name: 'Smazat' }).click();
    await expect.poll(async () => (await api.request('GET', `budgets/${budget.id}`)).status).toBe(404);
    w.check();
  });
});

test('money is added to a piggy bank and removed again', async ({ page }) => {
  test.setTimeout(180_000);
  const api = new LiveApi();
  await api.guard();
  const run = testName('e2e piggy');
  const w = watchErrors(page);
  await api.run(run, async () => {
    const savings = await api.asset(`${run} Spoření`, '5000', 'savingAsset');
    const name = `${run} Dovolená`;
    const piggy = await api.create('piggy-banks', {
      name,
      accounts: [{ account_id: savings.id }],
      target_amount: '1000',
      transaction_currency_id: savings.attributes.currency_id as string,
      start_date: new Date().toISOString().slice(0, 10),
    });
    const saved = async () => Number((await api.get(`piggy-banks/${piggy.id}`)).attributes.current_amount);

    await connectLive(page);
    await page.goto('/piggy-banks');
    await settled(page);
    await page.getByRole('button', { name: `Přidat do pokladničky ${name}` }).click();
    const add = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Přidat do pokladničky' }) });
    await add.getByRole('textbox', { name: 'Částka' }).fill('300');
    await add.getByRole('button', { name: 'Přidat', exact: true }).click();
    await expect(add).toBeHidden();
    await expect.poll(saved).toBe(300);
    await expect(page.getByRole('main')).toContainText('300,00 Kč z 1 000,00 Kč');

    await page.getByRole('button', { name: `Vybrat z pokladničky ${name}` }).click();
    const remove = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Vybrat z pokladničky' }) });
    await remove.getByRole('textbox', { name: 'Částka' }).fill('100');
    await remove.getByRole('button', { name: 'Vybrat', exact: true }).click();
    await expect(remove).toBeHidden();
    await expect.poll(saved).toBe(200);
    await expect(page.getByRole('main')).toContainText('200,00 Kč z 1 000,00 Kč');
    // A piggy bank never moves money.
    expect(await api.balance(savings.id)).toBe(5000);
    w.check();
  });
});
