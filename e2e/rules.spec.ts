/* Rules: the list, search, groups, the editor, test and apply. */
import { test, expect, openDemo, title, snackbar } from './demo';

const ruleButton = (page: import('@playwright/test').Page, name: string) =>
  page.getByRole('main').getByRole('button', { name: new RegExp(`^${name} Když`) });

test('the list shows both rule groups with their rules', async ({ page }) => {
  await openDemo(page, '/rules');
  await expect(title(page, 'Pravidla')).toBeVisible();
  const main = page.getByRole('main');
  const defaults = main.getByRole('region', { name: 'Výchozí pravidla' });
  const shopping = main.getByRole('region', { name: 'Nákupy' });
  await expect(defaults).toContainText('4 pravidla');
  await expect(shopping).toContainText('3 pravidla');
  for (const name of ['Výplata mzdy', 'Mobilní tarif', 'Posilovna', 'Drobné nákupy bez kategorie']) await expect(defaults.getByRole('button', { name: new RegExp(`^${name} Když`) })).toBeVisible();
  for (const name of ['Supermarket', 'Pekárna', 'Tankování mimo dovolenou']) await expect(shopping.getByRole('button', { name: new RegExp(`^${name} Když`) })).toBeVisible();

  // A rule is switched off and on in place.
  const toggle = main.getByRole('switch', { name: 'Aktivní pravidlo Pekárna' });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
});

test('search filters rules by name', async ({ page }) => {
  await openDemo(page, '/rules');
  await page.getByRole('button', { name: 'Hledat pravidla' }).click();
  await page.getByRole('searchbox', { name: 'Hledat podle názvu pravidla' }).fill('Pekár');
  await expect(ruleButton(page, 'Pekárna')).toBeVisible();
  await expect(ruleButton(page, 'Supermarket')).toHaveCount(0);
  await page.getByRole('button', { name: 'Zavřít hledání' }).click();
  await expect(ruleButton(page, 'Supermarket')).toBeVisible();
});

test('a rule group is created and deleted', async ({ page }) => {
  await openDemo(page, '/rules');
  await page.getByRole('button', { name: 'Nová skupina' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nová skupina pravidel' });
  await dialog.getByLabel('Název skupiny').fill('E2E skupina');
  await dialog.getByRole('button', { name: 'Vytvořit' }).click();
  await expect(dialog).toBeHidden();
  const region = page.getByRole('main').getByRole('region', { name: 'E2E skupina' });
  await expect(region).toBeVisible();

  await region.getByRole('button', { name: 'Možnosti skupiny E2E skupina' }).click();
  await page.getByRole('menuitem', { name: 'Smazat skupinu' }).click();
  const confirm = page.getByRole('dialog', { name: 'Smazat skupinu „E2E skupina“?' });
  await confirm.getByRole('button').last().click();
  await expect(snackbar(page)).toContainText('Skupina „E2E skupina“ smazána');
  await expect(region).toHaveCount(0);
});

test('a rule is created, edited and deleted', async ({ page }) => {
  await openDemo(page, '/rules');
  await page.getByRole('button', { name: 'Nové pravidlo' }).click();
  await expect(title(page, 'Nové pravidlo')).toBeVisible();
  const save = page.getByRole('banner').getByRole('button', { name: 'Uložit' });
  await page.getByLabel('Název pravidla').fill('E2E kavárna');
  await page.getByRole('combobox', { name: 'Skupina' }).selectOption({ label: 'Nákupy' });
  await page.getByLabel('Hodnota').fill('Káva');
  await page.getByRole('combobox', { name: 'Kategorie' }).fill('Restaurace a kavárny');
  await page.getByRole('combobox', { name: 'Kategorie' }).press('Tab');
  await save.click();

  await expect(title(page, 'Pravidla')).toBeVisible();
  const shopping = page.getByRole('main').getByRole('region', { name: 'Nákupy' });
  await expect(shopping).toContainText('4 pravidla');
  await expect(ruleButton(page, 'E2E kavárna')).toContainText('Když popis obsahuje „Káva“');

  await ruleButton(page, 'E2E kavárna').click();
  await expect(title(page, 'Upravit pravidlo')).toBeVisible();
  await page.getByLabel('Název pravidla').fill('E2E kavárna 2');
  await page.getByRole('radio', { name: /^Jen ručně/ }).check();
  await save.click();
  await expect(ruleButton(page, 'E2E kavárna 2')).toContainText('Jen ručně');

  await ruleButton(page, 'E2E kavárna 2').click();
  await page.getByRole('button', { name: 'Další možnosti' }).click();
  await page.getByRole('menuitem', { name: 'Smazat pravidlo' }).click();
  await page.getByRole('dialog', { name: 'Smazat pravidlo „E2E kavárna 2“?' }).getByRole('button', { name: 'Smazat' }).click();
  await expect(title(page, 'Pravidla')).toBeVisible();
  await expect(ruleButton(page, 'E2E kavárna 2')).toHaveCount(0);
});

test('the editor adds and removes conditions and actions', async ({ page }) => {
  await openDemo(page, '/rules/new');
  await page.getByRole('button', { name: 'Přidat podmínku' }).click();
  const picker = page.getByRole('dialog');
  await picker.getByRole('searchbox').fill('Částka je nejvýše');
  await picker.getByRole('option', { name: /^Částka je nejvýše/ }).or(picker.getByRole('button', { name: /^Částka je nejvýše/ })).first().click();
  await expect(page.getByRole('button', { name: 'Částka je nejvýše', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Možnosti: Částka je nejvýše' }).click();
  await page.getByRole('menuitem', { name: /Odebrat/ }).click();
  await expect(page.getByRole('button', { name: 'Částka je nejvýše', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Přidat akci' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('a rule group is tested and applied to existing transactions', async ({ page }) => {
  await openDemo(page, '/rules');
  await page.getByRole('button', { name: 'Možnosti skupiny Výchozí pravidla' }).click();
  await page.getByRole('menuitem', { name: 'Otestovat skupinu' }).click();
  await expect(title(page, 'Test skupiny pravidel')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('Jen náhled, nic se nezměnilo.');
  await expect(main).toContainText(/\d+ odpovídajících transakc/);
  await expect(main.getByRole('button', { name: /, Otevřít detail$/ }).first()).toBeVisible();

  await main.getByRole('button', { name: 'Použít na tyto transakce' }).click();
  const confirm = page.getByRole('dialog', { name: 'Použít skupinu na existující transakce?' });
  await expect(confirm).toContainText('Transakce se trvale změní.');
  await confirm.getByRole('button', { name: 'Změnit transakce' }).click();
  await expect(snackbar(page)).toContainText('Hotovo.');
});

test('a single rule is tested and applied from its editor', async ({ page }) => {
  await openDemo(page, '/rules');
  await ruleButton(page, 'Drobné nákupy bez kategorie').click();
  await expect(title(page, 'Upravit pravidlo')).toBeVisible();
  await page.getByRole('button', { name: 'Další možnosti' }).click();
  await page.getByRole('menuitem', { name: 'Otestovat' }).click();
  await expect(title(page, 'Test pravidla')).toBeVisible();
  await expect(page.getByRole('main')).toContainText(/Jen náhled|Žádná transakce neodpovídá/);
  await page.getByRole('button', { name: 'Zpět' }).click();

  await page.getByRole('button', { name: 'Další možnosti' }).click();
  await page.getByRole('menuitem', { name: 'Použít na existující transakce' }).click();
  await page.getByRole('dialog', { name: 'Vyberte období' }).getByRole('button', { name: 'OK' }).click();
  const confirm = page.getByRole('dialog', { name: 'Použít pravidlo na existující transakce?' }).or(page.getByRole('dialog', { name: 'Nic ke změně' }));
  await expect(confirm).toBeVisible();
  const change = confirm.getByRole('button', { name: 'Změnit transakce' });
  if (await change.isVisible()) {
    await change.click();
    await expect(snackbar(page)).toContainText('Hotovo.');
  } else {
    await confirm.getByRole('button').last().click();
  }
});
