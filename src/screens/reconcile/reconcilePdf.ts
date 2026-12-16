/* The protocol of a reconciliation as a PDF: the balances, the reconciled transactions and what stayed open. */
import { periodLabel } from '@/domain/period';
import { formatDate, formatPeriod } from '@/format/date';
import { formatMoney } from '@/format/money';
import { language, t } from '@/i18n/i18n';
import { today } from '@/lib/dates';
import { ZERO, type Big } from '@/lib/decimal';
import { COLORS, PdfDocument, type PdfAssets, type PdfCell } from '@/lib/pdf/pdfDocument';
import { transactionTypeLabel } from '@/ui/components/labels';
import type { ReconcileReport, ReconcileRow } from './reconcileLogic';

export const reconcileFileName = (r: ReconcileReport) => `lampyris-${language() === 'cs' ? 'odsouhlaseni' : 'reconciliation'}-${r.period.start}-${r.period.end}.pdf`;

export function reconcilePdf(assets: PdfAssets, r: ReconcileReport): Blob {
  const currency = r.account.currency;
  const money = (amount: Big, plus = false) => formatMoney(amount, currency, plus);
  const tone = (amount: Big) => (amount.lt(0) ? COLORS.expense : COLORS.income);
  const pdf = new PdfDocument(assets, t('web_reconcile_pdf_title'), `${r.account.name} · ${periodLabel(r.period)}`, language());
  pdf.titleBand([r.account.iban ?? r.account.accountNumber ?? '', t('web_pdf_created', formatDate(today()))].filter(Boolean));

  const fits = r.difference.eq(0);
  const clean = fits && r.gap.eq(0);
  pdf.box(pdf.left, pdf.y, pdf.inner, 30, { fill: clean ? '#e3f6ee' : '#fdeceb', radius: 8 });
  pdf.text(!fits ? t('web_reconcile_pdf_differs', money(r.difference, true)) : clean ? t('web_reconcile_pdf_fits', formatDate(r.period.end)) : t('web_reconcile_pdf_gap', money(r.gap, true)), pdf.left + 12, pdf.y + 9, {
    size: 10.5, weight: 'bold', color: clean ? COLORS.income : COLORS.expense, max: pdf.inner - 24,
  });
  pdf.y += 42;

  const moved = r.rows.reduce((s, x) => s.plus(x.amount), ZERO);
  pdf.figures([
    { label: t('web_reconcile_opening'), value: money(r.opening) },
    { label: t('web_reconcile_pdf_moves'), value: money(moved, true), sub: t('web_reconcile_pdf_count', r.rows.length) },
    { label: t('web_reconcile_closing'), value: money(r.closing) },
    { label: t('web_reconcile_difference'), value: money(r.difference, !fits), color: fits ? COLORS.income : COLORS.expense },
  ]);

  const columns = [
    { title: t('common_date'), width: 13 },
    { title: t('common_description'), width: 52 },
    { title: t('web_pdf_col_type'), width: 15 },
    { title: t('common_amount'), width: 20, align: 'right' as const },
  ];
  const cells = (x: ReconcileRow): PdfCell[] => [
    { text: formatDate(x.date) },
    { text: x.description, sub: x.party && x.party !== x.description ? x.party : null },
    { text: transactionTypeLabel(x.type), color: COLORS.dim },
    { text: money(x.amount, true), color: tone(x.amount), weight: 'medium' },
  ];
  pdf.section(t('web_reconcile_pdf_reconciled'), 60, formatPeriod(r.period.start, r.period.end));
  pdf.table(columns, r.rows.map(cells), { footer: [{ text: t('web_pdf_total') }, { text: '' }, { text: '' }, { text: money(moved, true) }] });

  if (r.open.length > 0) {
    pdf.section(t('web_reconcile_pdf_open'));
    pdf.table(columns, r.open.map(cells));
  }
  return pdf.finish();
}
