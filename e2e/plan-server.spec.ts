/*
 * Budget planning and the monthly comparison against a small fake Firefly III, for what the demo cannot show: refused
 * limits, auto-budgets, last year's months and how many requests are made. (Not demo.ts: refused requests are errors
 * in the console.)
 */
import { expect, test, type Page } from '@playwright/test';
import { isMobile } from './demo';

const limits = (page: Page, budget: string) => page.getByRole('textbox', { name: new RegExp(`^${budget}, limit na `) });
const unsaved = (page: Page) => page.getByRole('main').getByText(/^Neuložené změny: /);

/** Signed in to a server that only exists in page.route(). */
async function signIn(page: Page) {
  await page.addInitScript((secret) => {
    localStorage.setItem('lampyris.settings', JSON.stringify({ connectionMode: 'server', serverUrl: 'http://firefly.invalid' }));
    localStorage.setItem('lampyris.secret', JSON.stringify({ plain: secret }));
  }, Buffer.from(JSON.stringify({ token: 'fake-token-for-tests', headers: [] })).toString('base64'));
}

test('a server: what is written, and a limit that fails stays typed in', async ({ page }, info) => {
  const CZK = { currency_id: '1', currency_code: 'CZK', currency_symbol: 'Kč', currency_decimal_places: 2 };
  const stored: { id: string; budget: string; start: string; end: string; amount: string }[] = [];
  const written: string[] = [];
  let refuse = true;
  let reads = 0;
  await page.route('**/proxy/api/v1/**', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace('/proxy/api/v1/', '');
    const method = request.headers()['x-http-method-override'] ?? request.method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const list = (data: unknown[]) => json({ data, meta: { pagination: { total: data.length, count: data.length, per_page: 50, current_page: 1, total_pages: 1 } } });
    const budget = (id: string, name: string, auto: boolean) => ({
      type: 'budgets', id,
      attributes: { name, active: true, order: Number(id), spent: [{ ...CZK, sum: '-1234.00' }], auto_budget_type: auto ? 'reset' : null, auto_budget_period: auto ? 'monthly' : null, auto_budget_amount: auto ? '800' : null },
    });
    const limit = (l: (typeof stored)[number]) => ({ type: 'budget_limits', id: l.id, attributes: { ...CZK, budget_id: l.budget, start: `${l.start}T00:00:00+01:00`, end: `${l.end}T23:59:59+01:00`, amount: l.amount, spent: [] } });
    const ofBudget = /^budgets\/(\d+)\/limits$/.exec(path)?.[1];
    if (ofBudget && method === 'POST') {
      const body = request.postDataJSON() as { start: string; end: string; amount: string; currency_code?: string };
      written.push(`${ofBudget} ${body.start.slice(-2)}-${body.end.slice(-2)} ${body.amount} ${body.currency_code}`);
      if (ofBudget === '2' && refuse) return json({ message: 'The amount is refused.', errors: { amount: ['The amount is refused.'] } }, 422);
      const made = { id: String(stored.length + 10), budget: ofBudget, start: body.start, end: body.end, amount: body.amount };
      stored.push(made);
      return json({ data: limit(made) });
    }
    if (ofBudget) return list(stored.filter((l) => l.budget === ofBudget).map(limit));
    switch (path) {
      case 'currencies/primary': return json({ data: { type: 'currencies', id: '1', attributes: { code: 'CZK', symbol: 'Kč', decimal_places: 2, name: 'Czech koruna' } } });
      case 'budgets': reads++; return list([budget('1', 'Jídlo', false), budget('2', 'Doprava', false), budget('3', 'Auto', true)]);
      case 'budget-limits': return list(stored.map(limit));
      case 'insight/income/total': return json([{ id: '', name: '', difference: '30000', ...CZK }]);
      case 'insight/expense/total': return json([]);
      default: return list([]);
    }
  });
  await signIn(page);

  await page.goto('/budget-plan');
  const main = page.getByRole('main');
  await expect(main.getByRole('textbox', { name: 'Očekávaný příjem za měsíc' })).toHaveValue(/^30\s000$/);
  // The auto-budget's amount is announced and counted.
  await expect(limits(page, 'Auto').first()).toHaveAttribute('placeholder', 'auto 800');
  await expect(main).toContainText('tento limit nastaví Firefly III sám');
  await limits(page, 'Jídlo').first().fill('5000,50');
  await limits(page, 'Doprava').first().fill('700');
  // Someone else sets a limit for January meanwhile: nothing is written over it unseen.
  const january = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1);
  const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  stored.push({ id: '99', budget: '2', start: day(january), end: day(new Date(january.getFullYear(), january.getMonth() + 1, 0)), amount: '650' });
  await main.getByRole('button', { name: 'Uložit limity' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Uložit (2)' }).click();
  await expect(main).toContainText('Nic se neuložilo');
  expect(written).toEqual([]);
  // What was typed is still there, now against the new limit.
  await expect(limits(page, 'Doprava').first()).toHaveValue('700');
  stored.length = 0;
  await main.getByRole('button', { name: 'Uložit limity' }).click();
  await expect(page.getByRole('dialog')).toContainText(/650,00\sKč → /);
  await page.getByRole('dialog').getByRole('button', { name: 'Uložit (2)' }).click();
  await expect(main).toContainText('Nic se neuložilo');
  await main.getByRole('button', { name: 'Uložit limity' }).click();
  await expect(page.getByRole('dialog')).not.toContainText('650,00');
  await page.getByRole('dialog').getByRole('button', { name: 'Zrušit' }).click();

  const readsBefore = reads;
  await main.getByRole('button', { name: 'Uložit limity' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Uložit (2)' }).click();

  await expect(main).toContainText('Neuložené limity: 1');
  await expect(main).toContainText(/Doprava, [\s\S]+The amount is refused\./);
  await expect(unsaved(page)).toHaveText('Neuložené změny: 1');
  await expect(limits(page, 'Doprava').first()).toHaveValue('700');
  // January to January, in the budget's currency; read again once, not after every limit.
  expect(written).toEqual([expect.stringMatching(/^1 01-\d\d 5000\.5 CZK$/), expect.stringMatching(/^2 01-\d\d 700 CZK$/)]);
  // The check before saving and one reload of the five ranges.
  expect(reads - readsBefore).toBeLessThanOrEqual(6);

  refuse = false;
  await main.getByRole('button', { name: 'Uložit limity' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Uložit (1)' }).click();
  await expect(unsaved(page)).toHaveCount(0);
  await expect(limits(page, 'Doprava').first()).toHaveValue('700');
  expect(written).toHaveLength(3);
  // 30 000 − 5 000,50 − 700 − 800.
  await expect(main).toContainText(isMobile(info) ? /Zbývá rozdělit\s*23\s499,50/ : /Zbývá rozdělit\s*23\s500/);
});

test('a server with last year: changes, an unreachable month and the number of requests', async ({ page }, info) => {
  const now = new Date();
  const year = now.getFullYear();
  const asked: string[] = [];
  let down = false;
  const CZK = { currency_id: '1', currency_code: 'CZK' };
  await page.route('**/proxy/api/v1/**', (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/proxy/api/v1/', '');
    const start = url.searchParams.get('start') ?? '';
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    // This window of months cost 150 in food each, the one a year before 100; the clothes are new, the car is gone.
    const old = new Date(start) < new Date(year - 1, now.getMonth() + 1, 1);
    const row = (id: string, name: string, amount: number) => ({ id, name, difference: String(amount), difference_float: amount, ...CZK });
    switch (path) {
      case 'currencies/primary': return json({ data: { type: 'currencies', id: '1', attributes: { code: 'CZK', symbol: 'Kč', decimal_places: 2, name: 'Czech koruna' } } });
      case 'insight/expense/category':
        asked.push(start);
        if (down) return json({ message: 'Server Error' }, 500);
        return json(old ? [row('1', 'Jídlo', -100), row('3', 'Auto', -50)] : [row('1', 'Jídlo', -150), row('2', 'Oblečení', -30)]);
      case 'insight/expense/total': return json([row('', '', old ? -150 : -180)]);
      case 'insight/income/total': return json([row('', '', old ? 1000 : 1100)]);
      case 'insight/expense/no-category': return json([]);
      default: return json({ data: [], meta: { pagination: { total: 0, count: 0, per_page: 50, current_page: 1, total_pages: 1 } } });
    }
  });
  await signIn(page);

  await page.goto('/monthly?months=6');
  const main = page.getByRole('main');
  const row = (name: string) => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) });
  await expect(row('Jídlo').getByRole('cell').first()).toHaveText('150');
  // The car of a year ago is not in the amounts, and last year is not asked for before it is needed.
  await expect(row('Auto')).toHaveCount(0);
  expect(asked).toHaveLength(6);
  // Half of a year is known already.
  await main.getByRole('button', { name: '12 měsíců' }).click();
  await expect(page.getByRole('columnheader')).toHaveCount(isMobile(info) ? 14 : 15);
  expect(asked).toHaveLength(12);
  await main.getByRole('button', { name: '6 měsíců' }).click();
  await expect(page.getByRole('columnheader')).toHaveCount(isMobile(info) ? 8 : 9);
  asked.length = 0;

  await main.getByRole('button', { name: 'Meziročně' }).click();
  await expect(row('Jídlo').getByRole('cell').last()).toHaveText(/^\+50\s%$/);
  await expect(row('Oblečení').getByRole('cell').first()).toHaveText('nové');
  await expect(row('Auto').getByRole('cell').first()).toHaveText(/^-100\s%$/);
  await expect(row('Příjmy').getByRole('cell').first()).toHaveText(/^\+10\s%$/);
  // The running month is not compared.
  await expect(row('Jídlo').getByRole('cell').nth(5)).toHaveText('–');
  expect(asked).toHaveLength(6);

  await row('Jídlo').getByRole('button').first().click();
  await expect(page.getByRole('region', { name: 'Vybraná částka' })).toContainText(/Před rokem 100,00\sKč · \+50\s%/);
  if (!isMobile(info)) await page.screenshot({ path: 'test-results/shots/yoy-server.png' });

  // Moving keeps what is known; a failure says so and the retry works.
  down = true;
  await main.getByRole('button', { name: 'Částky' }).click();
  // Both halves before this one have been asked for already (the year, and the comparison).
  for (let i = 0; i < 2; i++) {
    await main.getByRole('button', { name: 'Předchozí období' }).click();
    await expect(row('Jídlo').getByRole('cell').first()).toBeVisible();
  }
  await main.getByRole('button', { name: 'Předchozí období' }).click();
  await expect(main.getByRole('button', { name: 'Zkusit znovu' })).toBeVisible();
  down = false;
  await main.getByRole('button', { name: 'Zkusit znovu' }).click();
  await expect(row('Jídlo').getByRole('cell').first()).toBeVisible();
});
