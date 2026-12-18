/*
 * Piggy banks: the overview, adding and withdrawing money, the editor and the detail (web only). On desktop a card
 * opens its detail beside the list and a save shows the saved piggy bank's detail there, so the list is found with
 * listOf() and its title by any heading level.
 */
import { test, expect, openDemo, go, title, topBar, listOf, isDesktop, snackbar, czkIn } from './demo';

const listTitle = (page: import('@playwright/test').Page) => page.getByRole('heading', { name: 'Pokladničky', exact: true });
const card = (page: import('@playwright/test').Page, name: string) =>
  listOf(page, 'Pokladničky').locator('div').filter({ has: page.getByRole('button', { name: `Upravit pokladničku ${name}`, exact: true }) }).filter({ has: page.getByRole('button', { name: `Přidat do pokladničky ${name}`, exact: true }) }).last();

test('the overview shows totals and every piggy bank', async ({ page }) => {
  await openDemo(page, '/piggy-banks');
  await expect(title(page, 'Pokladničky')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('Naspořeno celkem');
  await expect(main.getByRole('progressbar', { name: /^Naspořeno \d+ % z cílových částek$/ })).toBeVisible();
  for (const group of ['Spoření', 'Domácnost']) await expect(main.getByRole('heading', { name: group })).toBeVisible();
  for (const name of ['Dovolená u moře', 'Rezerva', 'Nový notebook']) await expect(card(page, name)).toBeVisible();
});

test('money is added to and withdrawn from a piggy bank', async ({ page }) => {
  await openDemo(page, '/piggy-banks');
  const before = await czkIn(card(page, 'Rezerva').getByText(/Kč/).first());

  await page.getByRole('button', { name: 'Přidat do pokladničky Rezerva', exact: true }).click();
  let sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Přidat do pokladničky' })).toBeVisible();
  await sheet.getByLabel('Částka', { exact: true }).fill('1000');
  await sheet.getByRole('button', { name: 'Přidat', exact: true }).click();
  await expect(snackbar(page)).toContainText('Do pokladničky „Rezerva“ přibylo 1 000,00 Kč');
  await expect(sheet).toBeHidden();
  await expect.poll(() => czkIn(card(page, 'Rezerva').getByText(/Kč/).first())).toBe(before + 1000);

  await page.getByRole('button', { name: 'Vybrat z pokladničky Rezerva', exact: true }).click();
  sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Vybrat z pokladničky' })).toBeVisible();
  await sheet.getByLabel('Částka', { exact: true }).fill('300+200');
  await sheet.getByRole('button', { name: 'Vybrat', exact: true }).click();
  await expect(snackbar(page)).toContainText('Z pokladničky „Rezerva“ jste vybrali 500,00 Kč');
  await expect.poll(() => czkIn(card(page, 'Rezerva').getByText(/Kč/).first())).toBe(before + 500);
});

test('a piggy bank is created, edited and deleted', async ({ page }) => {
  await openDemo(page, '/piggy-banks');
  await page.getByRole('link', { name: 'Nová pokladnička' }).click();
  await expect(title(page, 'Nová pokladnička')).toBeVisible();
  const save = page.getByRole('banner').getByRole('button', { name: 'Uložit' });
  await page.getByLabel('Název', { exact: true }).fill('E2E kolo');
  await page.getByRole('button', { name: 'Spořicí účet · CZK' }).click();
  await expect(page.getByRole('button', { name: 'Spořicí účet · CZK' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Cílová částka', { exact: true }).and(page.getByRole('textbox')).fill('20000');
  await save.click();
  await expect(listTitle(page)).toBeVisible();
  await expect(card(page, 'E2E kolo')).toContainText('z 20 000,00 Kč');

  await page.getByRole('button', { name: 'Upravit pokladničku E2E kolo', exact: true }).click();
  await expect(title(page, 'Upravit pokladničku')).toBeVisible();
  await page.getByLabel('Název', { exact: true }).fill('E2E kolo 2');
  await save.click();
  await expect(card(page, 'E2E kolo 2')).toBeVisible();

  await page.getByRole('button', { name: 'Upravit pokladničku E2E kolo 2', exact: true }).click();
  await page.getByRole('button', { name: 'Smazat pokladničku' }).click();
  const dialog = page.getByRole('dialog', { name: 'Smazat pokladničku?' });
  await expect(dialog).toContainText('E2E kolo 2');
  await dialog.getByRole('button', { name: 'Smazat' }).click();
  await expect(title(page, 'Pokladničky')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Upravit pokladničku E2E kolo 2', exact: true })).toHaveCount(0);
});

test('on desktop a card opens its detail beside the list', async ({ page }, info) => {
  test.skip(!isDesktop(info), 'desktop layout only');
  await openDemo(page, '/piggy-banks');
  await expect(page.getByText('Vyberte pokladničku')).toBeVisible();

  await page.getByRole('button', { name: 'Dovolená u moře, Otevřít detail', exact: true }).click();
  await expect(page).toHaveURL(/\/piggy-banks\/[\w-]+$/);
  await expect(title(page, 'Dovolená u moře')).toBeAttached();
  const detail = page.getByRole('main');
  for (const text of ['Cílová částka', 'Zbývá naspořit', 'Cílové datum', 'Léto u moře pro celou rodinu.', 'Spoření']) await expect(detail).toContainText(text);
  await expect(detail.getByRole('link', { name: /^Spořicí účet/ })).toBeVisible();
  await expect(listOf(page, 'Pokladničky').locator('[aria-current="true"]')).toContainText('Dovolená u moře');
  await page.screenshot({ path: info.outputPath('desktop-piggy-bank-detail.png') });

  // Adding money is the same dialog as on the card.
  await detail.getByRole('button', { name: 'Přidat do pokladničky Dovolená u moře', exact: true }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('heading', { name: 'Přidat do pokladničky' })).toBeVisible();
  await sheet.getByLabel('Částka', { exact: true }).fill('1000');
  await sheet.getByRole('button', { name: 'Přidat', exact: true }).click();
  await expect(snackbar(page)).toContainText('Dovolená u moře');
  await expect(sheet).toBeHidden();

  // The editor opened from the detail returns to it.
  const url = page.url();
  await topBar(page).getByRole('button', { name: 'Upravit', exact: true }).click();
  await expect(page).toHaveURL(/\/piggy-banks\/[\w-]+\/edit$/);
  await expect(title(page, 'Upravit pokladničku')).toBeVisible();
  await topBar(page).getByRole('button', { name: 'Zavřít', exact: true }).click();
  await expect(page).toHaveURL(url);
  await expect(title(page, 'Dovolená u moře')).toBeAttached();

  // Deleting from the detail clears the pane.
  await topBar(page).getByRole('button', { name: 'Smazat pokladničku', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Smazat pokladničku?' });
  await expect(dialog).toContainText('Dovolená u moře');
  await dialog.getByRole('button', { name: 'Smazat', exact: true }).click();
  await expect(page).toHaveURL(/\/piggy-banks$/);
  await expect(page.getByText('Vyberte pokladničku')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dovolená u moře, Otevřít detail', exact: true })).toHaveCount(0);
});

test('the detail of a piggy bank also opens as a page of its own', async ({ page }) => {
  await openDemo(page, '/piggy-banks');
  // Its id from the editor's address (phones have no way to the detail but a link, e.g. from the command palette).
  await page.getByRole('button', { name: 'Upravit pokladničku Rezerva', exact: true }).click();
  await expect(page).toHaveURL(/\/piggy-banks\/[\w-]+\/edit$/);
  const id = new URL(page.url()).pathname.split('/')[2];
  await go(page, `/piggy-banks/${id}`);
  await expect(title(page, 'Rezerva')).toBeAttached();
  const detail = page.getByRole('main');
  await expect(detail).toContainText('Bez cílové částky');
  await expect(detail).toContainText('Finanční polštář na nečekané výdaje.');
  await expect(detail.getByRole('button', { name: 'Vybrat z pokladničky Rezerva', exact: true })).toBeVisible();
});

test('an unknown piggy bank is not found', async ({ page }) => {
  await openDemo(page, '/piggy-banks/999999');
  await expect(page.getByText('Nenalezeno')).toBeVisible();
});
