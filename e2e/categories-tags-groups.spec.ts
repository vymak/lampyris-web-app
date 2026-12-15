/* Categories, tags and object groups: lists, details and their editors. */
import { test, expect, openDemo, go, title, snackbar } from './demo';

test.describe('categories', () => {
  test('the list switches between expenses and income', async ({ page }) => {
    await openDemo(page, '/categories');
    await expect(title(page, 'Kategorie')).toBeVisible();
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Všechny kategorie' })).toBeVisible();
    await expect(main.getByRole('button', { name: /^Potraviny .*Kč/ }).first()).toBeVisible();
    await main.getByRole('button', { name: 'Příjmy', exact: true }).click();
    await expect(page).toHaveURL(/direction=income/);
    await expect(main.getByRole('button', { name: /^Mzda .*Kč/ }).first()).toBeVisible();
    await main.getByRole('button', { name: /^Zobrazit kategorie bez pohybu/ }).click();
    await expect(main.getByRole('button', { name: /^Potraviny/ }).first()).toBeVisible();
  });

  test('a category is created, renamed and deleted', async ({ page }) => {
    await openDemo(page, '/categories');
    await page.getByRole('button', { name: 'Nová kategorie' }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByLabel('Název', { exact: true }).fill('E2E kategorie');
    await sheet.getByRole('button', { name: 'Vytvořit' }).click();
    await expect(sheet).toBeHidden();
    const main = page.getByRole('main');
    const showEmpty = main.getByRole('button', { name: /^Zobrazit kategorie bez pohybu/ });
    if (await showEmpty.isVisible()) await showEmpty.click();
    await main.getByRole('button', { name: /^E2E kategorie/ }).click();
    await expect(title(page, 'E2E kategorie')).toBeVisible();

    await page.getByRole('button', { name: 'Upravit' }).click();
    const editor = page.getByRole('dialog');
    await editor.getByLabel('Název', { exact: true }).fill('E2E kategorie 2');
    await editor.getByRole('button', { name: 'Uložit' }).click();
    await expect(title(page, 'E2E kategorie 2')).toBeVisible();

    await page.getByRole('button', { name: 'Smazat' }).click();
    const dialog = page.getByRole('dialog', { name: 'Smazat kategorii?' });
    await expect(dialog).toContainText('E2E kategorie 2');
    await dialog.getByRole('button', { name: 'Smazat' }).click();
    await expect(title(page, 'Kategorie')).toBeVisible();
    await expect(page.getByRole('main').getByRole('button', { name: /^E2E kategorie/ })).toHaveCount(0);
  });

  test('the category detail lists its transactions', async ({ page }) => {
    await openDemo(page, '/categories');
    await page.getByRole('main').getByRole('button', { name: /^Potraviny .*Kč/ }).last().click();
    await expect(title(page, 'Potraviny')).toBeVisible();
    await expect(page.getByRole('main').getByRole('heading', { name: 'Transakce' })).toBeVisible();
    await expect(page.getByRole('main').getByRole('button', { name: /, Otevřít detail$/ }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Předchozí období' }).click();
    await expect(page.getByRole('main').getByRole('button', { name: /, Otevřít detail$/ }).first()).toBeVisible();
  });
});

test.describe('tags', () => {
  test('tags are searched, created, opened and deleted', async ({ page }) => {
    await openDemo(page, '/tags');
    await expect(title(page, 'Štítky')).toBeVisible();
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: '2 štítky' })).toBeVisible();
    await main.getByRole('searchbox', { name: 'Hledat štítky' }).fill('dov');
    await expect(main.getByRole('button', { name: 'dovolená, Otevřít detail' })).toBeVisible();
    await expect(main.getByRole('button', { name: 'práce, Otevřít detail' })).toHaveCount(0);
    await main.getByRole('searchbox', { name: 'Hledat štítky' }).fill('');

    await page.getByRole('button', { name: 'Nový štítek' }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('heading', { name: 'Nový štítek' })).toBeVisible();
    await sheet.getByLabel('Název', { exact: true }).fill('e2e-štítek');
    await sheet.getByLabel('Popis (volitelné)').fill('Štítek z testu');
    await sheet.getByRole('button', { name: 'Vytvořit' }).click();
    await expect(sheet).toBeHidden();
    await expect(main.getByRole('heading', { name: '3 štítky' })).toBeVisible();
    await expect(main.getByRole('button', { name: 'e2e-štítek, Otevřít detail' })).toBeVisible();

    await main.getByRole('button', { name: 'Další možnosti štítku e2e-štítek' }).click();
    await page.getByRole('menuitem', { name: 'Upravit' }).click();
    await page.getByRole('dialog').getByLabel('Název', { exact: true }).fill('e2e-upraveno');
    await page.getByRole('dialog').getByRole('button', { name: 'Uložit' }).click();
    await expect(main.getByRole('button', { name: 'e2e-upraveno, Otevřít detail' })).toBeVisible();

    await main.getByRole('button', { name: 'Další možnosti štítku e2e-upraveno' }).click();
    await page.getByRole('menuitem', { name: 'Smazat' }).click();
    await page.getByRole('dialog', { name: 'Smazat štítek?' }).getByRole('button', { name: 'Smazat' }).click();
    await expect(snackbar(page)).toContainText('Štítek „e2e-upraveno“ byl smazán');
    await expect(main.getByRole('heading', { name: '2 štítky' })).toBeVisible();
  });

  test('the tag detail lists its transactions', async ({ page }) => {
    await openDemo(page, '/tags');
    await page.getByRole('button', { name: 'práce, Otevřít detail' }).click();
    await expect(title(page, 'práce')).toBeVisible();
    await expect(page.getByRole('main').getByRole('button', { name: 'Pracovní oběd, Otevřít detail' }).first()).toBeVisible();
  });
});

test.describe('groups', () => {
  test('the group detail lists its members', async ({ page }) => {
    await openDemo(page, '/groups');
    await expect(title(page, 'Skupiny')).toBeVisible();
    await expect(page.getByRole('main').getByRole('heading', { name: '2 skupiny' })).toBeVisible();
    await page.getByRole('button', { name: 'Domácnost, Otevřít detail' }).click();
    await expect(title(page, 'Domácnost')).toBeVisible();
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Účty (3)' })).toBeVisible();
    await expect(main.getByRole('heading', { name: /^Kategorie/ })).toBeVisible();
    await expect(main.getByRole('heading', { name: /^Pokladničky/ })).toBeVisible();
    await expect(main.getByRole('heading', { name: /^Pravidelné platby/ })).toBeVisible();
    await main.getByRole('button', { name: /^Běžný účet/ }).click();
    await expect(title(page, 'Běžný účet')).toBeVisible();
  });

  test('groups are reordered and renamed', async ({ page }) => {
    await openDemo(page, '/groups');
    const main = page.getByRole('main');
    const savings = main.getByRole('button', { name: 'Spoření, Otevřít detail' });
    await expect(savings.getByRole('img', { name: 'Pořadí 2' })).toBeVisible();
    await page.getByRole('button', { name: 'Změnit pořadí' }).click();
    await main.getByRole('button', { name: 'Posunout skupinu Spoření výš' }).click();
    await page.getByRole('button', { name: 'Hotovo' }).click();
    await expect(savings.getByRole('img', { name: 'Pořadí 1' })).toBeVisible();

    await main.getByRole('button', { name: 'Další možnosti skupiny Spoření' }).click();
    await page.getByRole('menuitem', { name: 'Přejmenovat' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').first().fill('Spoření E2E');
    await dialog.getByRole('button', { name: 'Uložit' }).click();
    await expect(main.getByRole('button', { name: 'Spoření E2E, Otevřít detail' })).toBeVisible();
    // The new name shows where the group is used.
    await go(page, '/piggy-banks');
    await expect(page.getByRole('main').getByRole('heading', { name: 'Spoření E2E' })).toBeVisible();
  });

  test('a group is deleted from its detail', async ({ page }) => {
    await openDemo(page, '/groups');
    await page.getByRole('button', { name: 'Spoření, Otevřít detail' }).click();
    await page.getByRole('button', { name: 'Smazat skupinu' }).click();
    const dialog = page.getByRole('dialog', { name: 'Smazat skupinu?' });
    await expect(dialog).toContainText('Spoření');
    await dialog.getByRole('button', { name: 'Smazat', exact: true }).click();
    await expect(title(page, 'Skupiny')).toBeVisible();
    await expect(page.getByRole('main').getByRole('heading', { name: '1 skupina' })).toBeVisible();
  });
});
