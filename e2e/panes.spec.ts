/*
 * One rule for every list on desktop (≥ 1100 px, web only): each detail and each editor of an object opens in the pane
 * beside its list, "Nový …" included, and closes with the pane's X or Esc. After a save the pane shows the saved
 * object's detail (or clears when the object has none), after a delete it clears. Phones and tablets keep the
 * Android presentation (bottom sheets, dialogs, separate screens), checked at the end.
 */
import type { Page } from '@playwright/test';
import { test, expect, openDemo, title, snackbar, topBar, isDesktop } from './demo';

const list = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const save = (page: Page) => topBar(page).getByRole('button', { name: 'Uložit' });
const close = (page: Page) => topBar(page).getByRole('button', { name: 'Zavřít' });
const field = (page: Page, label: string) => page.getByRole('main').getByLabel(label, { exact: true });
/** The ranked row "Potraviny 4 319,60 Kč 15 %" (not the chart legend's "Potraviny 15 % …"). */
const POTRAVINY = /^Potraviny \d[\d\s]*,\d\d\sKč/;

test.describe('desktop', () => {
  test.beforeEach(({ page: _page }, info) => {
    test.skip(!isDesktop(info), 'desktop layout only');
  });

  test('categories: detail, editor and a new category open beside the list', async ({ page }, info) => {
    await openDemo(page, '/categories');
    await expect(page.getByText('Vyberte kategorii')).toBeVisible();
    await page.screenshot({ path: info.outputPath('desktop-categories-empty.png') });

    // Nový: the editor in the pane, not a sheet; the URL says so.
    await page.getByRole('button', { name: 'Nová kategorie' }).click();
    await expect(page).toHaveURL(/\/categories\/new$/);
    await expect(title(page, 'Nová kategorie')).toBeVisible();
    await expect(list(page, 'Kategorie')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await field(page, 'Název').fill('E2E panel kategorie');
    await page.screenshot({ path: info.outputPath('desktop-category-new.png') });
    await save(page).click();
    // Saved: the pane shows the new category, which the list highlights.
    await expect(page).toHaveURL(/\/categories\/\d+$/);
    await expect(title(page, 'E2E panel kategorie')).toBeVisible();
    await expect(snackbar(page)).toContainText('E2E panel kategorie');
    const categories = list(page, 'Kategorie');
    const showEmpty = categories.getByRole('button', { name: /^Zobrazit kategorie bez pohybu/ });
    if (await showEmpty.isVisible()) await showEmpty.click();
    await expect(categories.getByRole('button', { name: /^E2E panel kategorie/ })).toHaveAttribute('aria-current', 'true');

    // Upravit: in the pane too; a row of the list while the form has changes asks first.
    await topBar(page).getByRole('button', { name: 'Upravit' }).click();
    await expect(page).toHaveURL(/\/categories\/\d+\/edit$/);
    await expect(title(page, 'Upravit kategorii')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await field(page, 'Název').fill('E2E panel kategorie 2');
    await page.screenshot({ path: info.outputPath('desktop-category-edit.png') });
    await categories.getByRole('button', { name: POTRAVINY }).click();
    const discard = page.getByRole('dialog', { name: 'Zahodit změny?' });
    await discard.getByRole('button', { name: 'Pokračovat v úpravách' }).click();
    await expect(field(page, 'Název')).toHaveValue('E2E panel kategorie 2');
    await save(page).click();
    // Back to the detail it was opened from.
    await expect(title(page, 'E2E panel kategorie 2')).toBeVisible();
    await expect(page).toHaveURL(/\/categories\/\d+$/);

    // Esc closes an unchanged editor like its X.
    await topBar(page).getByRole('button', { name: 'Upravit' }).click();
    await expect(title(page, 'Upravit kategorii')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(title(page, 'E2E panel kategorie 2')).toBeVisible();

    // Deleting clears the pane.
    await topBar(page).getByRole('button', { name: 'Smazat' }).click();
    await page.getByRole('dialog', { name: 'Smazat kategorii?' }).getByRole('button', { name: 'Smazat' }).click();
    await expect(page).toHaveURL(/\/categories$/);
    await expect(page.getByText('Vyberte kategorii')).toBeVisible();
    await expect(page.getByRole('main').getByRole('button', { name: /^E2E panel kategorie/ })).toHaveCount(0);

    // A detail closes with the X at the end of its top bar.
    await page.getByRole('main').getByRole('button', { name: POTRAVINY }).click();
    await expect(title(page, 'Potraviny')).toBeVisible();
    await page.screenshot({ path: info.outputPath('desktop-category-detail.png') });
    await close(page).click();
    await expect(page).toHaveURL(/\/categories$/);
    await expect(page.getByText('Vyberte kategorii')).toBeVisible();
  });

  test('tags: new, edit from the list, delete', async ({ page }, info) => {
    await openDemo(page, '/tags');
    await expect(page.getByText('Vyberte štítek')).toBeVisible();

    await page.getByRole('button', { name: 'Nový štítek' }).click();
    await expect(page).toHaveURL(/\/tags\/new$/);
    await expect(title(page, 'Nový štítek')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await field(page, 'Název').fill('e2e-panel');
    await save(page).click();
    await expect(page).toHaveURL(/\/tags\/\d+$/);
    await expect(title(page, 'e2e-panel')).toBeVisible();
    const tags = list(page, 'Štítky');
    await expect(tags.getByRole('button', { name: 'e2e-panel, Otevřít detail' })).toHaveAttribute('aria-current', 'true');

    // The row's menu edits in the pane; saving shows the tag's detail.
    await tags.getByRole('button', { name: 'Další možnosti štítku práce' }).click();
    await page.getByRole('menuitem', { name: 'Upravit' }).click();
    await expect(page).toHaveURL(/\/tags\/\d+\/edit$/);
    await expect(title(page, 'Upravit štítek')).toBeVisible();
    await expect(tags.getByRole('button', { name: 'práce, Otevřít detail' })).toHaveAttribute('aria-current', 'true');
    await page.screenshot({ path: info.outputPath('desktop-tag-edit.png') });
    // Opened from the list, the X clears the pane.
    await close(page).click();
    await expect(page.getByText('Vyberte štítek')).toBeVisible();

    await page.getByRole('main').getByRole('button', { name: 'e2e-panel, Otevřít detail' }).click();
    await topBar(page).getByRole('button', { name: 'Upravit' }).click();
    await field(page, 'Název').fill('e2e-panel-2');
    await save(page).click();
    await expect(title(page, 'e2e-panel-2')).toBeVisible();
    await expect(page).toHaveURL(/\/tags\/\d+$/);

    await topBar(page).getByRole('button', { name: 'Smazat' }).click();
    await page.getByRole('dialog', { name: 'Smazat štítek?' }).getByRole('button', { name: 'Smazat' }).click();
    await expect(page).toHaveURL(/\/tags$/);
    await expect(page.getByText('Vyberte štítek')).toBeVisible();
    await expect(page.getByRole('main').getByRole('button', { name: /^e2e-panel/ })).toHaveCount(0);
  });

  test('object groups: the rename opens in the pane', async ({ page }, info) => {
    await openDemo(page, '/groups');
    await expect(page.getByText('Vyberte skupinu')).toBeVisible();
    await page.getByRole('main').getByRole('button', { name: 'Domácnost, Otevřít detail' }).click();
    await expect(title(page, 'Domácnost')).toBeVisible();
    const groups = list(page, 'Skupiny');
    await expect(groups.getByRole('button', { name: 'Domácnost, Otevřít detail' })).toHaveAttribute('aria-current', 'true');

    await topBar(page).getByRole('button', { name: 'Přejmenovat' }).click();
    await expect(page).toHaveURL(/\/groups\/\d+\/edit$/);
    await expect(title(page, 'Přejmenovat skupinu')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await field(page, 'Název').fill('Domácnost E2E');
    await page.screenshot({ path: info.outputPath('desktop-group-rename.png') });
    await save(page).click();
    await expect(title(page, 'Domácnost E2E')).toBeVisible();
    await expect(groups.getByRole('button', { name: 'Domácnost E2E, Otevřít detail' })).toHaveAttribute('aria-current', 'true');

    // From the row's menu; Esc closes it and clears the pane.
    await groups.getByRole('button', { name: 'Další možnosti skupiny Spoření' }).click();
    await page.getByRole('menuitem', { name: 'Přejmenovat' }).click();
    await expect(title(page, 'Přejmenovat skupinu')).toBeVisible();
    await page.keyboard.press('Escape');
    // The field has the focus: the first Esc leaves it, the second closes.
    await page.keyboard.press('Escape');
    await expect(page.getByText('Vyberte skupinu')).toBeVisible();

    // Deleting from the detail clears the pane.
    await page.getByRole('main').getByRole('button', { name: 'Spoření, Otevřít detail' }).click();
    await topBar(page).getByRole('button', { name: 'Smazat skupinu' }).click();
    await page.getByRole('dialog', { name: 'Smazat skupinu?' }).getByRole('button', { name: 'Smazat', exact: true }).click();
    await expect(page).toHaveURL(/\/groups$/);
    await expect(page.getByText('Vyberte skupinu')).toBeVisible();
  });

  test('piggy banks: a card opens its editor, its money actions stay dialogs', async ({ page }, info) => {
    await openDemo(page, '/piggy-banks');
    await expect(page.getByText('Vyberte pokladničku')).toBeVisible();

    // A click on the card opens its editor beside the list.
    await page.getByRole('main').getByText('Rezerva', { exact: true }).click();
    await expect(page).toHaveURL(/\/piggy-banks\/\d+\/edit$/);
    await expect(title(page, 'Upravit pokladničku')).toBeVisible();
    await expect(field(page, 'Název')).toHaveValue('Rezerva');
    const piggyBanks = list(page, 'Pokladničky');
    await expect(piggyBanks.locator('[aria-current="true"]')).toHaveCount(1);
    await expect(piggyBanks.locator('[aria-current="true"]')).toContainText('Rezerva');
    await page.screenshot({ path: info.outputPath('desktop-piggy-bank-edit.png') });

    // Adding money stays a dialog and keeps the editor open.
    await piggyBanks.getByRole('button', { name: 'Přidat do pokladničky Rezerva', exact: true }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('heading', { name: 'Přidat do pokladničky' })).toBeVisible();
    await sheet.getByLabel('Částka', { exact: true }).fill('100');
    await sheet.getByRole('button', { name: 'Přidat', exact: true }).click();
    await expect(snackbar(page)).toContainText('Rezerva');
    await expect(title(page, 'Upravit pokladničku')).toBeVisible();
    await close(page).click();
    await expect(page.getByText('Vyberte pokladničku')).toBeVisible();

    // Nová: in the pane; a piggy bank has no detail, so saving clears the pane.
    await page.getByRole('link', { name: 'Nová pokladnička' }).click();
    await expect(page).toHaveURL(/\/piggy-banks\/new$/);
    await expect(title(page, 'Nová pokladnička')).toBeVisible();
    await expect(list(page, 'Pokladničky')).toBeVisible();
    await field(page, 'Název').fill('E2E panel kasička');
    await page.getByRole('button', { name: 'Spořicí účet · CZK' }).click();
    await page.getByRole('main').getByLabel('Cílová částka', { exact: true }).and(page.getByRole('textbox')).fill('5000');
    await save(page).click();
    await expect(page).toHaveURL(/\/piggy-banks$/);
    await expect(page.getByText('Vyberte pokladničku')).toBeVisible();
    await expect(page.getByRole('main').getByText('E2E panel kasička', { exact: true })).toBeVisible();

    // Deleting from the editor clears the pane as well.
    await page.getByRole('main').getByText('E2E panel kasička', { exact: true }).click();
    await page.getByRole('button', { name: 'Smazat pokladničku' }).click();
    await page.getByRole('dialog', { name: 'Smazat pokladničku?' }).getByRole('button', { name: 'Smazat' }).click();
    await expect(page).toHaveURL(/\/piggy-banks$/);
    await expect(page.getByText('Vyberte pokladničku')).toBeVisible();
    await expect(page.getByRole('main').getByText('E2E panel kasička', { exact: true })).toHaveCount(0);
  });

  test('subscriptions: a row opens its editor and shows its payments', async ({ page }, info) => {
    await openDemo(page, '/subscriptions');
    await expect(page.getByText('Vyberte pravidelnou platbu')).toBeVisible();

    await page.getByRole('main').getByRole('button', { name: 'Posilovna, Rozbalit' }).click();
    await expect(page).toHaveURL(/\/subscriptions\/\d+\/edit$/);
    await expect(title(page, 'Upravit pravidelnou platbu')).toBeVisible();
    await expect(field(page, 'Název')).toHaveValue('Posilovna');
    const subscriptions = list(page, 'Pravidelné platby');
    const row = subscriptions.getByRole('button', { name: 'Posilovna, Sbalit' });
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(subscriptions.locator('[aria-current="true"]')).toContainText('Posilovna');
    await expect(subscriptions).toContainText('Další platba');
    await page.screenshot({ path: info.outputPath('desktop-subscription-edit.png') });
    // A second click on the open row only collapses it.
    await row.click();
    await expect(subscriptions.getByRole('button', { name: 'Posilovna, Rozbalit' })).toHaveAttribute('aria-expanded', 'false');
    await expect(title(page, 'Upravit pravidelnou platbu')).toBeVisible();
    await close(page).click();
    await expect(page.getByText('Vyberte pravidelnou platbu')).toBeVisible();

    // Nová: in the pane; saving clears it (a subscription has no detail), deleting too.
    await page.getByRole('button', { name: 'Nová platba' }).click();
    await expect(page).toHaveURL(/\/subscriptions\/new$/);
    await expect(list(page, 'Pravidelné platby')).toBeVisible();
    await field(page, 'Název').fill('E2E panel platba');
    await field(page, 'Částka').fill('199');
    await save(page).click();
    await expect(page).toHaveURL(/\/subscriptions$/);
    await expect(page.getByText('Vyberte pravidelnou platbu')).toBeVisible();
    await page.getByRole('main').getByRole('button', { name: 'E2E panel platba, Rozbalit' }).click();
    await expect(title(page, 'Upravit pravidelnou platbu')).toBeVisible();
    await page.getByRole('main').getByRole('button', { name: /^Smazat/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Smazat' }).click();
    await expect(page).toHaveURL(/\/subscriptions$/);
    await expect(page.getByText('Vyberte pravidelnou platbu')).toBeVisible();
    await expect(page.getByRole('main').getByRole('button', { name: /^E2E panel platba/ })).toHaveCount(0);
  });

  test('recurrences: the detail and the editor open beside the list', async ({ page }, info) => {
    await openDemo(page, '/recurrences');
    await expect(page.getByText('Vyberte opakovanou transakci')).toBeVisible();
    await page.getByRole('main').getByRole('button', { name: 'Kapesné, Otevřít detail' }).click();
    await expect(page).toHaveURL(/\/recurrences\/\d+$/);
    await expect(title(page, 'Kapesné')).toBeVisible();
    const recurrences = list(page, 'Opakované transakce');
    await expect(recurrences.getByRole('button', { name: 'Kapesné, Otevřít detail' })).toHaveAttribute('aria-current', 'true');
    await page.screenshot({ path: info.outputPath('desktop-recurrence-detail.png') });

    await topBar(page).getByRole('button', { name: 'Upravit' }).click();
    await expect(page).toHaveURL(/\/recurrences\/\d+\/edit$/);
    await expect(title(page, 'Upravit opakovanou transakci')).toBeVisible();
    await expect(recurrences).toBeVisible();
    // Opened from the detail, the editor's X returns to it.
    await close(page).click();
    await expect(title(page, 'Kapesné')).toBeVisible();
    await close(page).click();
    await expect(page.getByText('Vyberte opakovanou transakci')).toBeVisible();

    await page.getByRole('button', { name: 'Nová opakovaná' }).click();
    await expect(page).toHaveURL(/\/recurrences\/new$/);
    await expect(title(page, 'Nová opakovaná transakce')).toBeVisible();
    await expect(list(page, 'Opakované transakce')).toBeVisible();
    await close(page).click();
    await expect(page.getByText('Vyberte opakovanou transakci')).toBeVisible();
  });
});

test('phones and tablets keep the bottom sheets and dialogs', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page, '/categories');
  await page.getByRole('button', { name: 'Nová kategorie' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByLabel('Název', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/categories$/);
  await expect(page.getByText('Vyberte kategorii')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('phone-category-sheet.png') });
  await sheet.getByRole('button', { name: 'Zrušit' }).click();
  await expect(sheet).toHaveCount(0);

  // A category's detail is a screen of its own, its edit a sheet again.
  await page.getByRole('main').getByRole('button', { name: POTRAVINY }).click();
  await expect(title(page, 'Potraviny')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Kategorie' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Upravit' }).click();
  await expect(page.getByRole('dialog').getByLabel('Název', { exact: true })).toHaveValue('Potraviny');
  await expect(page).toHaveURL(/\/categories\/\d+$/);

  // A tablet (rail) as well: the tag editor is a sheet, the group rename a dialog.
  await page.setViewportSize({ width: 800, height: 1000 });
  await openDemo(page, '/tags');
  await page.getByRole('button', { name: 'Nový štítek' }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Nový štítek' })).toBeVisible();
  await expect(page).toHaveURL(/\/tags$/);
  await openDemo(page, '/groups');
  await page.getByRole('main').getByRole('button', { name: 'Další možnosti skupiny Spoření' }).click();
  await page.getByRole('menuitem', { name: 'Přejmenovat' }).click();
  await expect(page.getByRole('dialog', { name: 'Přejmenovat skupinu' })).toBeVisible();
  await expect(page).toHaveURL(/\/groups$/);
});
