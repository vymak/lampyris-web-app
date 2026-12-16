/* CSV export: presets, the finished file and its download. */
import { readFileSync } from 'node:fs';
import { test, expect, openDemo, title } from './demo';

test('this month is exported and downloaded as CSV', async ({ page }) => {
  await openDemo(page, '/export');
  await expect(title(page, 'Export')).toBeVisible();
  // The whole label fits, also on a phone.
  const label = page.getByRole('button', { name: 'Transakce (CSV)' }).locator('span').last();
  expect(await label.evaluate((s) => s.scrollWidth > s.clientWidth)).toBe(false);
  const periods = page.getByRole('radiogroup', { name: 'Období' });
  await expect(periods.getByRole('radio', { name: /^Tento měsíc/ })).toBeChecked();
  await page.getByRole('button', { name: 'Exportovat' }).click();

  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Export je hotový' })).toBeVisible();
  await expect(main).toContainText(/lampyris-transakce-\d{4}-\d{2}-01-\d{4}-\d{2}-\d{2}\.csv/);
  const downloadPromise = page.waitForEvent('download');
  await main.getByRole('link', { name: 'Uložit do zařízení' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^lampyris-transakce-.*\.csv$/);
  const csv = readFileSync((await download.path())!, 'utf8');
  const lines = csv.trim().split(/\r?\n/);
  expect(lines.length).toBeGreaterThan(5);
  expect(lines[0].length).toBeGreaterThan(20);

  await main.getByRole('button', { name: 'Jiné období' }).click();
  await expect(periods).toBeVisible();
});

test('a custom range is chosen in a dialog', async ({ page }) => {
  await openDemo(page, '/export');
  const periods = page.getByRole('radiogroup', { name: 'Období' });
  await periods.getByRole('radio', { name: /^Minulý měsíc/ }).check();
  await expect(periods.getByRole('radio', { name: /^Minulý měsíc/ })).toBeChecked();
  await periods.getByRole('radio', { name: /^Vlastní rozsah/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Vyberte období' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(dialog).toBeHidden();
  await expect(periods.getByRole('radio', { name: /^Vlastní rozsah/ })).toBeChecked();
  await page.getByRole('button', { name: 'Exportovat' }).click();
  await expect(page.getByRole('heading', { name: 'Export je hotový' })).toBeVisible();
});
