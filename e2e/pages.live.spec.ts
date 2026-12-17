/*
 * Every page of the app against the Firefly III TEST user: it loads without an error state, a console error or an
 * uncaught exception. The data the detail pages show is created through the API first and removed at the end.
 */
import { test, expect } from '@playwright/test';
import { LIVE, connectLive, watchErrors } from './helpers';
import { errorState, screenTitle, settled } from './live';
import { LiveApi, testName } from './liveApi';

test.skip(!LIVE, 'live only');

test('every page loads with live data', async ({ page }) => {
  test.setTimeout(600_000);
  const api = new LiveApi();
  await api.guard();
  const run = testName('e2e pages');
  const w = watchErrors(page);
  await api.run(run, async () => {
    const today = new Date();
    const day = today.toISOString().slice(0, 10);
    const monthStart = `${day.slice(0, 7)}-01`;
    const monthEnd = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    const tomorrow = new Date(today.getTime() + 86_400_000).toISOString().slice(0, 10);

    const group = `${run} Skupina`;
    const checking = await api.create('accounts', { name: `${run} Účet`, type: 'asset', account_role: 'defaultAsset', currency_code: 'CZK', opening_balance: '5000', opening_balance_date: day, object_group_title: group });
    const savings = await api.asset(`${run} Spoření`, '100', 'savingAsset');
    const tag = `${run} štítek`;
    const category = `${run} Kategorie`;
    const budget = await api.create('budgets', { name: `${run} Rozpočet` });
    await api.create(`budgets/${budget.id}/limits`, { start: monthStart, end: monthEnd, amount: '1000' });
    const tx = await api.create('transactions', {
      transactions: [{ type: 'withdrawal', date: today.toISOString(), amount: '42.50', description: `${run} nákup`, source_id: checking.id, destination_name: `${run} Obchod`, category_name: category, budget_id: budget.id, tags: [tag], notes: 'poznámka' }],
    });
    const split = (tx.attributes.transactions as { category_id: string; destination_id: string }[])[0];
    const tagId = (await api.list('tags')).find((t) => t.attributes.tag === tag)!.id;
    const piggy = await api.create('piggy-banks', { name: `${run} Prasátko`, accounts: [{ account_id: savings.id }], target_amount: '1000', transaction_currency_id: checking.attributes.currency_id as string, start_date: day });
    const subscription = await api.create('subscriptions', { name: `${run} Předplatné`, amount_min: '100', amount_max: '120', date: monthStart, repeat_freq: 'monthly', currency_code: 'CZK' });
    const ruleGroup = await api.create('rule-groups', { title: `${run} Pravidla` });
    const rule = await api.create('rules', {
      title: `${run} Pravidlo`,
      rule_group_id: ruleGroup.id,
      trigger: 'store-journal',
      strict: true,
      triggers: [{ type: 'description_contains', value: `${run} nákup`, active: true }],
      actions: [{ type: 'set_category', value: category, active: true }],
    });
    const recurrence = await api.create('recurrences', {
      type: 'withdrawal',
      title: `${run} Nájem`,
      first_date: tomorrow,
      nr_of_repetitions: 12,
      apply_rules: false,
      active: true,
      repetitions: [{ type: 'monthly', moment: '15' }],
      transactions: [{ description: `${run} nájem`, amount: '100', currency_code: 'CZK', source_id: checking.id, destination_id: split.destination_id }],
    });
    const groupId = (await api.list('object-groups')).find((g) => g.attributes.title === group)!.id;

    await connectLive(page);
    const pages: [string, string | null][] = [
      ['/', 'Přehled'],
      ['/transactions', 'Transakce'],
      ['/transactions/new', 'Nový výdaj'],
      ['/transactions/new?type=DEPOSIT', 'Nový příjem'],
      ['/transactions/new?type=TRANSFER', 'Nový převod'],
      [`/transactions/${tx.id}`, `${run} nákup`],
      [`/transactions/${tx.id}/edit`, null],
      ['/accounts', 'Účty'],
      ['/accounts?tab=expense', 'Účty'],
      ['/accounts/new', 'Nový účet aktiv'],
      [`/accounts/${checking.id}`, `${run} Účet`],
      [`/accounts/${checking.id}/edit`, null],
      ['/budgets', 'Rozpočty'],
      ['/budgets/new', 'Nový rozpočet'],
      [`/budgets/${budget.id}`, `${run} Rozpočet`],
      [`/budgets/${budget.id}/edit`, null],
      ['/more', null],
      ['/categories', 'Kategorie'],
      [`/categories/${split.category_id}`, category],
      ['/piggy-banks', 'Pokladničky'],
      ['/piggy-banks/new', null],
      [`/piggy-banks/${piggy.id}/edit`, null],
      ['/subscriptions', null],
      ['/subscriptions/new', null],
      [`/subscriptions/${subscription.id}/edit`, null],
      ['/tags', null],
      [`/tags/${tagId}`, tag],
      ['/groups', null],
      [`/groups/${groupId}`, group],
      ['/rules', null],
      ['/rules/new', null],
      [`/rules/${rule.id}/edit`, null],
      [`/rules/test?rule=${rule.id}`, null],
      [`/rules/test?group=${ruleGroup.id}`, null],
      ['/rules/suggestions', null],
      ['/recurrences', null],
      ['/recurrences/new', null],
      [`/recurrences/${recurrence.id}`, `${run} Nájem`],
      [`/recurrences/${recurrence.id}/edit`, null],
      ['/insights', null],
      ['/monthly', null],
      ['/monthly?view=yoy&rows=BUDGETS', null],
      ['/budget-plan', null],
      ['/cash-flow', null],
      ['/spending-calendar', null],
      ['/templates', null],
      ['/export', null],
      ['/chat', null],
      ['/settings', 'Nastavení'],
      ['/about', null],
    ];
    for (const [path, name] of pages) {
      await test.step(path, async () => {
        await page.goto(path);
        await settled(page);
        if (name) await expect.soft(screenTitle(page, name), `title of ${path}`).toBeAttached();
        else expect.soft((await screenTitle(page).first().innerText()).trim(), `title of ${path}`).not.toBe('');
        await expect.soft(errorState(page), `error state on ${path}`).toHaveCount(0);
      });
    }
    // Data from the server is on the pages.
    await page.goto('/transactions');
    await settled(page);
    await expect(page.getByRole('button', { name: `${run} nákup, Otevřít detail` })).toBeVisible();
    await page.goto(`/accounts/${checking.id}`);
    await settled(page);
    await expect(page.getByRole('main')).toContainText('4 957,50 Kč');
    await page.goto('/budgets');
    await settled(page);
    await expect(page.getByRole('main')).toContainText(`${run} Rozpočet`);
    await expect(page.getByRole('main')).toContainText('1 000,00 Kč');
    // An unknown address shows the not-found page.
    await page.goto('/no-such-page');
    await expect(page.getByRole('heading', { level: 1 })).toBeAttached();
    w.check();
  });
});
