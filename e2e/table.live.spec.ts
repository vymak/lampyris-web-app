/*
 * The desktop transaction table against the Firefly III TEST user: an own test account with two withdrawals (made
 * through the API), an inline category edit, bulk "Přidat štítky" on the two rows and a bulk delete, each checked on
 * the server. Rows are picked one by one (never "select all", the test user may have other data). Everything carries
 * the run's TEST_MARK and is deleted afterwards.
 */
import { test, expect, type Page } from '@playwright/test';
import { LIVE, connectLive, watchErrors } from './helpers';
import { LiveApi, testName } from './liveApi';

test.skip(!LIVE, 'live only');

const table = (page: Page) => page.getByRole('table', { name: 'Transakce' });
const txButton = (page: Page, name: string) => page.getByRole('button', { name: `${name}, Otevřít detail`, exact: true });
const row = (page: Page, name: string) => table(page).getByRole('row').filter({ has: txButton(page, name) });
const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'Hromadné úpravy' });

test('inline edit, bulk tags and bulk delete on the test user', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the table is desktop only');
  test.setTimeout(180_000);
  const api = new LiveApi();
  await api.guard();
  const run = testName('e2e table');
  const w = watchErrors(page);
  await api.run(run, async () => {
    const today = new Date().toISOString().slice(0, 10);
    const account = await api.asset('table', '1000');
    const make = async (suffix: string, amount: string) => {
      const group = await api.create('transactions', {
        transactions: [{ type: 'withdrawal', date: today, amount, description: `${run} ${suffix}`, source_id: account.id, destination_name: `${run} Obchod` }],
      });
      api.later(`transactions/${group.id}`);
      return group;
    };
    const a = await make('A', '100');
    const b = await make('B', '50');
    expect(await api.balance(account.id)).toBe(850);

    await connectLive(page);
    await page.goto('/transactions');
    await expect(row(page, `${run} A`)).toHaveCount(1, { timeout: 30_000 });
    await expect(row(page, `${run} B`)).toHaveCount(1);

    // Inline category: a new category, created by the server.
    const category = `${run} Kat`;
    await row(page, `${run} A`).getByRole('button', { name: /^Kategorie: / }).click();
    const popover = page.getByRole('dialog', { name: 'Upravit kategorii' });
    await popover.getByRole('combobox', { name: 'Kategorie' }).fill(category);
    await popover.getByRole('combobox', { name: 'Kategorie' }).press('Enter');
    await expect(row(page, `${run} A`).getByRole('button', { name: `Kategorie: ${category}`, exact: true })).toBeVisible();
    await expect
      .poll(async () => ((await api.get(`transactions/${a.id}`)).attributes.transactions as Record<string, unknown>[])[0].category_name, { timeout: 20_000 })
      .toBe(category);

    // Bulk: add a tag to both rows (picked one by one).
    await page.getByRole('checkbox', { name: `Vybrat: ${run} A` }).click();
    await page.getByRole('checkbox', { name: `Vybrat: ${run} B` }).click();
    await expect(toolbar(page)).toContainText('Vybráno: 2');
    await toolbar(page).getByRole('button', { name: 'Přidat štítky', exact: true }).click();
    let dialog = page.getByRole('dialog', { name: 'Přidat štítky' });
    const tag = `${run} tag`;
    await dialog.getByRole('combobox', { name: 'Přidat štítek' }).fill(tag);
    await dialog.getByRole('combobox', { name: 'Přidat štítek' }).press('Enter');
    await expect(dialog.getByRole('button', { name: `Odebrat štítek ${tag}` })).toBeVisible();
    await dialog.getByRole('button', { name: 'Použít' }).click();
    dialog = page.getByRole('dialog', { name: 'Výsledek hromadné úpravy' });
    await expect(dialog.getByText('Upraveno: 2')).toBeVisible({ timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Zavřít' }).click();
    for (const id of [a.id, b.id]) {
      const tags = ((await api.get(`transactions/${id}`)).attributes.transactions as Record<string, unknown>[])[0].tags as string[];
      expect(tags).toContain(tag);
    }
    // The category stayed (a tag change touches only the tags).
    expect(((await api.get(`transactions/${a.id}`)).attributes.transactions as Record<string, unknown>[])[0].category_name).toBe(category);

    // Bulk delete of both: confirmed, then gone on the server and the balance is back.
    await expect(row(page, `${run} A`).getByRole('button', { name: new RegExp(`^Štítky: .*${tag}`) })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('checkbox', { name: `Vybrat: ${run} A` }).click();
    await page.getByRole('checkbox', { name: `Vybrat: ${run} B` }).click();
    await toolbar(page).getByRole('button', { name: 'Smazat', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Smazat vybrané transakce (2)?' });
    await dialog.getByRole('button', { name: 'Smazat' }).click();
    dialog = page.getByRole('dialog', { name: 'Výsledek mazání' });
    await expect(dialog.getByText('Smazáno: 2')).toBeVisible({ timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Zavřít' }).click();
    await expect(row(page, `${run} A`)).toHaveCount(0);
    await expect(row(page, `${run} B`)).toHaveCount(0);
    for (const id of [a.id, b.id]) expect((await api.request('GET', `transactions/${id}`)).status).toBe(404);
    expect(await api.balance(account.id)).toBe(1000);
  });
  await api.expectNoLeftovers();
  w.check();
});
