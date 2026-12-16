/* The financial overview of a period as a PDF (see reportData.ts for the figures, lib/pdf for the layout). */
import { periodLabel, type Period } from '@/domain/period';
import { formatDate, formatDateShort, formatMonthShort, formatPeriod } from '@/format/date';
import { formatMoney, formatMoneyCompact, formatMoneyList, formatPercent } from '@/format/money';
import { language, t } from '@/i18n/i18n';
import { dateOf, today } from '@/lib/dates';
import { ZERO, type Big } from '@/lib/decimal';
import { COLORS, PdfDocument, type PdfAssets } from '@/lib/pdf/pdfDocument';
import { niceTicks } from '@/ui/charts/chartMath';
import type { Figure, Ranked, Report } from './reportData';

export const PDF_MIME_TYPE = 'application/pdf';

export const reportFileName = (p: Period) => `lampyris-${language() === 'cs' ? 'prehled' : 'overview'}-${p.start}-${p.end}.pdf`;

/** "o 12 % víc než minule"; null without a figure to compare with. */
export function comparison(f: Figure): string | null {
  if (f.before === null || f.before.lte(0) || f.amount.lt(0)) return null;
  const change = Number(f.amount.minus(f.before).div(f.before).times(100).toFixed(0));
  if (change === 0) return t('web_report_same');
  return t(change > 0 ? 'web_report_more' : 'web_report_less', formatPercent(Math.abs(change)));
}

export function reportPdf(assets: PdfAssets, r: Report): Blob {
  const money = (amount: Big, plus = false) => formatMoney(amount, r.currency, plus);
  const pdf = new PdfDocument(assets, t('web_report_title'), periodLabel(r.period), language());
  pdf.titleBand([formatPeriod(r.period.start, r.period.end), t('web_pdf_created', formatDate(today()))]);

  const sub = (f: Figure) => comparison(f) ?? (f.others.length > 0 ? formatMoneyList(f.others) : null);
  const saved = r.income.amount.gt(0) ? Number(r.balance.amount.div(r.income.amount).times(100).toFixed(0)) : null;
  pdf.figures([
    { label: t('common_income'), value: money(r.income.amount), sub: sub(r.income), color: COLORS.income },
    { label: t('common_expenses'), value: money(r.expenses.amount), sub: sub(r.expenses), color: COLORS.expense },
    { label: t('web_report_balance'), value: money(r.balance.amount, true), sub: saved !== null && saved > 0 ? t('web_report_saved', formatPercent(saved)) : null, color: r.balance.amount.lt(0) ? COLORS.expense : COLORS.income },
    { label: t('common_net_worth'), value: money(r.netWorth.amount), sub: [t('web_report_as_of', formatDate(r.balancesAt)), r.netWorth.others.length > 0 ? `+ ${formatMoneyList(r.netWorth.others)}` : null].filter(Boolean).join(' · ') },
  ]);
  const notes = [
    r.income.others.length + r.expenses.others.length > 0 ? t('web_report_other_currencies', formatMoneyList(r.income.others) || '–', formatMoneyList(r.expenses.others) || '–') : null,
    r.mixed ? t('web_report_mixed') : null,
    r.balancesAt < r.period.end ? t('web_report_running_period') : null,
  ].filter((n) => n !== null);
  if (notes.length > 0) {
    pdf.y -= 12;
    for (const note of notes) {
      pdf.text(note, pdf.left, pdf.y, { size: 8, color: COLORS.dim, max: pdf.inner });
      pdf.y += 12;
    }
    pdf.y += 10;
  }

  if (r.flow.some((f) => f.income.gt(0) || f.expenses.gt(0))) flowChart(pdf, r);
  rankings(pdf, r, money);
  if (r.budgets.length > 0) budgets(pdf, r);

  if (r.accounts.length > 0) {
    pdf.section(t('common_accounts'), 60, t('web_report_balances_at', formatDate(r.balancesAt)));
    pdf.table(
      [
        { title: t('common_account'), width: 40 },
        { title: t('web_report_col_start'), width: 20, align: 'right' },
        { title: t('web_report_col_change'), width: 20, align: 'right' },
        { title: t('web_report_col_end'), width: 20, align: 'right' },
      ],
      r.accounts.map(({ account, start, end }) => {
        const change = end.minus(start);
        return [
          { text: account.name, weight: 'medium' },
          { text: formatMoney(start, account.currency), color: COLORS.dim },
          { text: formatMoney(change, account.currency, true), color: change.eq(0) ? COLORS.dim : change.lt(0) ? COLORS.expense : COLORS.income },
          { text: formatMoney(end, account.currency), weight: 'bold' },
        ];
      }),
    );
  }

  if (r.transactions) {
    pdf.newPage();
    pdf.section(t('common_transactions'), 60, t('web_report_count', r.transactions.length));
    pdf.table(
      [
        { title: t('common_date'), width: 12 },
        { title: t('common_description'), width: 32 },
        { title: t('common_category'), width: 20 },
        { title: t('common_account'), width: 18 },
        { title: t('common_amount'), width: 18, align: 'right' },
      ],
      r.transactions.map((s) => {
        const deposit = s.type === 'DEPOSIT';
        const withdrawal = s.type === 'WITHDRAWAL';
        const party = deposit ? s.sourceName : s.destinationName;
        return [
          { text: formatDate(dateOf(s.date)), color: COLORS.dim },
          { text: s.description, sub: party && party !== s.description ? party : null },
          { text: s.categoryName ?? '–', color: s.categoryName ? COLORS.ink : COLORS.dim },
          { text: (deposit ? s.destinationName : s.sourceName) ?? '–', color: COLORS.dim },
          {
            text: formatMoney(withdrawal ? s.amount.abs().neg() : s.amount.abs(), s.currency, deposit),
            color: withdrawal ? COLORS.expense : deposit ? COLORS.income : COLORS.ink,
            weight: 'medium',
          },
        ];
      }),
    );
    if (r.truncated) {
      pdf.ensure(12);
      pdf.text(t('web_report_truncated'), pdf.left, pdf.y, { size: 8, color: COLORS.warning });
    }
  }
  return pdf.finish();
}

function flowChart(pdf: PdfDocument, r: Report) {
  const h = 120;
  const title = r.flowUnit === 'day' ? t('web_report_flow_days') : r.flowUnit === 'week' ? t('web_report_flow_weeks') : r.flowMonths === 1 ? t('web_report_flow_months') : t('web_report_flow_long', r.flowMonths);
  pdf.section(title, h + 24);
  // The legend beside the title.
  let x = pdf.right;
  for (const [label, color] of [[t('common_expenses'), COLORS.expense], [t('common_income'), COLORS.income]] as const) {
    x -= pdf.text(label, x, pdf.y - 22, { size: 8, color: COLORS.dim, align: 'right' }) + 11;
    pdf.box(x, pdf.y - 21, 7, 7, { fill: color, radius: 2 });
    x -= 12;
  }
  const values = r.flow.flatMap((f) => [Number(f.income), Number(f.expenses)]);
  const ticks = niceTicks(0, Math.max(...values), 5);
  const top = Math.max(ticks[ticks.length - 1], ...values);
  const labels = ticks.map((v) => formatMoneyCompact(v));
  const axis = Math.max(...labels.map((l) => pdf.measure(l, 7.5))) + 8;
  const bottom = pdf.y + h;
  const yOf = (v: number) => bottom - (v / top) * h;
  ticks.forEach((v, i) => {
    pdf.line(pdf.left + axis, yOf(v), pdf.right, yOf(v), COLORS.line, 0.5);
    pdf.text(labels[i], pdf.left + axis - 6, yOf(v) - 4, { size: 7.5, color: COLORS.dim, align: 'right' });
  });
  const slot = (pdf.right - pdf.left - axis) / r.flow.length;
  const bar = Math.min(16, slot * 0.36);
  // "led" alone would stand there twice.
  const years = r.period.start.slice(0, 4) !== r.period.end.slice(0, 4);
  const label = (date: string) => (r.flowUnit === 'month' ? formatMonthShort(date, years) : formatDateShort(date));
  const stride = Math.ceil((Math.max(...r.flow.map((f) => pdf.measure(label(f.date), 7.5))) + 6) / slot);
  r.flow.forEach((f, i) => {
    const center = pdf.left + axis + slot * (i + 0.5);
    for (const [value, left, color] of [[f.income, center - bar - 1, COLORS.income], [f.expenses, center + 1, COLORS.expense]] as const) {
      const y = yOf(Number(value));
      if (bottom - y > 0.5) pdf.box(left, y, bar, bottom - y, { fill: color, radius: 2 });
    }
    if (i % stride === 0) pdf.text(label(f.date), center, bottom + 5, { size: 7.5, color: COLORS.dim, align: 'center' });
  });
  pdf.y = bottom + 34;
}

/** Categories and merchants side by side. */
function rankings(pdf: PdfDocument, r: Report, money: (a: Big) => string) {
  const lists: [string, Ranked[]][] = [[t('web_report_categories'), r.categories], [t('web_report_merchants'), r.merchants]];
  const shown = lists.filter(([, items]) => items.length > 0);
  if (shown.length === 0) return;
  const row = 25;
  const h = 26 + Math.max(...shown.map(([, items]) => items.length)) * row;
  pdf.ensure(h);
  const gap = 28;
  const w = (pdf.inner - gap) / 2;
  shown.forEach(([title, items], column) => {
    const x = pdf.left + column * (w + gap);
    pdf.box(x, pdf.y + 1, 3, 13, { fill: COLORS.cyan, radius: 1.5 });
    pdf.text(title, x + 10, pdf.y, { size: 13, weight: 'bold', max: w - 10 });
    const largest = items.reduce((m, i) => (i.amount.gt(m) ? i.amount : m), ZERO);
    items.forEach((item, i) => {
      const y = pdf.y + 26 + i * row;
      const value = `${money(item.amount)}  ·  ${formatPercent(Math.round(item.share * 100))}`;
      const used = pdf.text(value, x + w, y, { size: 8, weight: 'medium', align: 'right', color: COLORS.dim });
      pdf.text(item.name, x, y, { size: 8.5, weight: 'medium', max: w - used - 10 });
      pdf.bar(x, y + 13, w, 5, Number(item.amount.div(largest)), item.other ? COLORS.other : column === 0 ? COLORS.chart[i % COLORS.chart.length] : COLORS.primary);
    });
  });
  pdf.y += h + 16;
}

function budgets(pdf: PdfDocument, r: Report) {
  // Together on one page unless there are too many of them.
  pdf.section(t('common_budgets'), Math.min(r.budgets.length * 25, 400));
  for (const b of r.budgets) {
    const money = (amount: Big) => formatMoney(amount, b.currency);
    pdf.ensure(26);
    const fraction = b.limit && b.limit.gt(0) ? Number(b.spent.div(b.limit)) : null;
    const value = b.limit ? t('web_report_of', money(b.spent), money(b.limit)) : money(b.spent);
    const over = fraction !== null && fraction > 1;
    const used = pdf.text(fraction === null ? value : `${value}  ·  ${formatPercent(Math.round(fraction * 100))}`, pdf.right, pdf.y, { size: 8, weight: 'medium', align: 'right', color: over ? COLORS.expense : COLORS.dim });
    pdf.text(b.name, pdf.left, pdf.y, { size: 8.5, weight: 'medium', max: pdf.inner - used - 12 });
    if (fraction !== null) pdf.bar(pdf.left, pdf.y + 13, pdf.inner, 5, fraction, over ? COLORS.expense : fraction >= 0.8 ? COLORS.warning : COLORS.primary);
    pdf.y += 25;
  }
  pdf.y += 14;
}
