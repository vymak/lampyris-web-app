/*
 * Export of a period: the transactions as CSV, or (web only) a financial overview as PDF, made in the browser.
 * Android: ui/export/TransactionExportDialog.kt + TransactionExportViewModel.kt. The
 * three phases of the Android dialog on one screen: the period choice, the running export (the server builds the
 * whole file first; it can be cancelled) and the finished file with "Save to device" (a download) and, where the
 * browser can share files, "Share".
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useData } from '@/app/data';
import { type Period, periodLabel } from '@/domain/period';
import { today as todayDate } from '@/lib/dates';
import { t, tp } from '@/i18n/i18n';
import { Screen } from '@/ui/components/Screen';
import { Button } from '@/ui/components/Buttons';
import { Card, CircleIcon, InfoBanner } from '@/ui/components/Cards';
import { SegmentedButtons, SwitchRow } from '@/ui/components/Fields';
import { DateRangeDialog } from '@/ui/components/PeriodSelector';
import { useSnackbar } from '@/ui/components/Snackbar';
import { errorMessage } from '@/ui/components/errors';
import { Icon } from '@/ui/Icon';
import { CSV_MIME_TYPE, EXPORT_PRESETS, type ExportPeriodPreset, countCsvDataRows, exportFileName, exportPeriod, formatFileSize } from './exportFormat';

type Format = 'csv' | 'pdf';

/** A finished export, ready to be saved or shared. */
interface FileExport {
  type: string;
  blob: Blob;
  url: string;
  fileName: string;
  period: Period;
  /** Data rows of a CSV (one per split); null for a PDF or when the file could not be read. */
  rows: number | null;
}

const PRESET_LABEL: Record<ExportPeriodPreset, string> = {
  THIS_MONTH: 'common_period_this_month',
  LAST_MONTH: 'common_period_last_month',
  THIS_YEAR: 'export_period_this_year',
  CUSTOM: 'common_period_custom',
};

export default function ExportScreen() {
  const navigate = useNavigate();
  const source = useData();
  const snackbar = useSnackbar();
  const [today] = useState(todayDate);
  const [search] = useSearchParams();
  const [format, setFormat] = useState<Format>(search.get('format') === 'pdf' ? 'pdf' : 'csv');
  const [withTransactions, setWithTransactions] = useState(false);
  const [preset, setPreset] = useState<ExportPeriodPreset>('THIS_MONTH');
  const [customPeriod, setCustomPeriod] = useState<Period | null>(null);
  const [pickingRange, setPickingRange] = useState(false);
  const [exporting, setExporting] = useState<Period | null>(null);
  const [result, setResult] = useState<FileExport | null>(null);
  const [error, setError] = useState<unknown>(null);
  const generation = useRef(0);

  const period = exportPeriod(preset, today, customPeriod);

  // The object URL of the finished file lives as long as it is offered.
  useEffect(() => () => {
    if (result) URL.revokeObjectURL(result.url);
  }, [result]);
  // Leaving the screen drops a running export.
  useEffect(() => () => void generation.current++, []);

  const start = async () => {
    if (!period || exporting) return;
    const gen = ++generation.current;
    setExporting(period);
    setError(null);
    setResult(null);
    try {
      if (format === 'pdf') {
        // The PDF library, the fonts and the logo are loaded only when they are needed.
        const [{ loadReport }, { PDF_MIME_TYPE, reportFileName, reportPdf }, { loadPdfAssets }] = await Promise.all([import('./reportData'), import('./reportPdf'), import('@/lib/pdf/assets')]);
        const [report, assets] = await Promise.all([loadReport(source, period, today, { transactions: withTransactions, otherName: t('web_report_rest') }), loadPdfAssets()]);
        if (gen !== generation.current) return;
        const blob = reportPdf(assets, report);
        setResult({ type: PDF_MIME_TYPE, blob, url: URL.createObjectURL(blob), fileName: reportFileName(period), period, rows: null });
        return;
      }
      const blob = await source.extras.exportTransactionsCsv(period.start, period.end);
      let rows: number | null = null;
      try {
        rows = countCsvDataRows(await blob.text());
      } catch {
        rows = null;
      }
      if (gen !== generation.current) return;
      // Always as CSV, whatever type the server named: the link opens a blob URL in the app's own origin.
      const typed = new Blob([blob], { type: CSV_MIME_TYPE });
      setResult({ type: CSV_MIME_TYPE, blob: typed, url: URL.createObjectURL(typed), fileName: exportFileName(period), period, rows });
    } catch (e) {
      if (gen !== generation.current) return;
      setError(e);
    } finally {
      if (gen === generation.current) setExporting(null);
    }
  };

  const cancel = () => {
    generation.current++;
    setExporting(null);
  };

  const canShareFiles = (() => {
    if (!result || typeof navigator === 'undefined' || !navigator.canShare) return false;
    try {
      return navigator.canShare({ files: [new File([result.blob], result.fileName, { type: result.type })] });
    } catch {
      return false;
    }
  })();

  const share = async (r: FileExport) => {
    try {
      await navigator.share({ files: [new File([r.blob], r.fileName, { type: r.type })], title: t('export_share_subject', periodLabel(r.period)) });
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') snackbar.show(t('export_no_share_app'));
    }
  };

  return (
    <Screen title={t('export_title')} onBack={() => navigate(-1)}>
      <div style={{ paddingTop: 8 }}>
        <Card xl padding="large">
          {exporting ? (
            <div className="stack gap-16" aria-live="polite">
              <div className="row gap-12">
                <Icon icon="FileDownload" style={{ color: 'var(--secondary)' }} />
                <h2 className="title-large" style={{ margin: 0 }}>{t(format === 'pdf' ? 'web_report_running' : 'export_running_title')}</h2>
              </div>
              <span className="body-large">{t('export_running_period', periodLabel(exporting))}</span>
              <div className="lp-linear-progress" role="progressbar" aria-label={t('export_running_progress')} />
              <span className="body-medium on-surface-variant">{t(format === 'pdf' ? 'web_report_hint' : 'export_hint')}</span>
              <Button variant="text" onClick={cancel} style={{ alignSelf: 'flex-end' }}>{t('export_cancel')}</Button>
            </div>
          ) : result ? (
            <div className="stack gap-16" aria-live="polite">
              <div className="row gap-12">
                <Icon icon="CheckCircle" style={{ color: 'var(--income)' }} />
                <h2 className="title-large" style={{ margin: 0 }}>{t('export_ready_title')}</h2>
              </div>
              <ExportFileCard result={result} />
              {result.rows === 0 ? <InfoBanner text={t('export_empty')} /> : null}
              <div className="stack gap-8">
                <a className="lp-btn tonal has-icon block" href={result.url} download={result.fileName} style={{ minHeight: 48, textDecoration: 'none' }}>
                  <Icon icon="SaveAlt" size={18} />
                  {t('export_save')}
                </a>
                {canShareFiles ? (
                  <Button variant="tonal" icon="Share" block onClick={() => void share(result)} style={{ minHeight: 48 }}>
                    {t('export_share')}
                  </Button>
                ) : null}
              </div>
              <Button variant="text" onClick={() => setResult(null)} style={{ alignSelf: 'flex-end' }}>{t('export_other_period')}</Button>
            </div>
          ) : (
            <div className="stack gap-12">
              {error ? <InfoBanner tone="error" title={t('export_failed_title')} text={<span style={{ whiteSpace: 'pre-line' }}>{errorMessage(error)}</span>} /> : null}
              <SegmentedButtons<Format>
                ariaLabel={t('web_report_format')}
                value={format}
                onChange={setFormat}
                // No icons, as on Android: on a phone the labels need the room.
                segments={[
                  { value: 'csv', label: t('web_report_format_csv') },
                  { value: 'pdf', label: t('web_report_format_pdf') },
                ]}
              />
              <span className="label-large">{t('export_period')}</span>
              <div role="radiogroup" aria-label={t('export_period')} className="stack">
                {EXPORT_PRESETS.map((p) => {
                  const presetPeriod = exportPeriod(p, today, customPeriod);
                  return (
                    <label key={p} className="row gap-16" style={{ minHeight: 56, padding: '4px 0', cursor: 'pointer' }}>
                      <input
                        type="radio"
                        className="lp-radio"
                        name="export-period"
                        checked={preset === p}
                        // "Custom range…" always opens the picker, also to change a range picked before.
                        onChange={() => (p === 'CUSTOM' ? setPickingRange(true) : setPreset(p))}
                        onClick={p === 'CUSTOM' && preset === 'CUSTOM' ? () => setPickingRange(true) : undefined}
                      />
                      <span className="stack">
                        <span className="body-large">{t(PRESET_LABEL[p])}</span>
                        <span className="body-medium on-surface-variant">{presetPeriod ? periodLabel(presetPeriod) : t('export_period_custom_none')}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {format === 'pdf' ? (
                <div style={{ margin: '0 -16px' }}>
                  <SwitchRow title={t('web_report_with_transactions')} supporting={t('web_report_with_transactions_text')} checked={withTransactions} onChange={setWithTransactions} />
                </div>
              ) : null}
              <span className="body-small on-surface-variant">{t(format === 'pdf' ? 'web_report_hint' : 'export_hint')}</span>
              <Button variant="filled" icon="FileDownload" onClick={() => void start()} disabled={!period} style={{ alignSelf: 'flex-end' }}>
                {t(format === 'pdf' ? 'web_report_start' : 'export_start')}
              </Button>
            </div>
          )}
        </Card>
      </div>
      {pickingRange ? (
        <DateRangeDialog
          initial={customPeriod ?? period}
          onDismiss={() => setPickingRange(false)}
          onConfirm={(p) => {
            setPickingRange(false);
            setCustomPeriod(p);
            setPreset('CUSTOM');
          }}
        />
      ) : null}
    </Screen>
  );
}

function ExportFileCard({ result }: { result: FileExport }) {
  const label = periodLabel(result.period);
  const size = formatFileSize(result.blob.size);
  const details = result.rows !== null ? t('export_file_details', label, tp('export_rows', result.rows), size) : t('export_file_details_no_rows', label, size);
  return (
    <div className="row gap-12" style={{ padding: 12, borderRadius: 'var(--shape-lg)', background: 'var(--surface-container-highest)', border: 'var(--card-border)' }}>
      <CircleIcon icon={result.type === CSV_MIME_TYPE ? 'Description' : 'PictureAsPdf'} />
      <span className="stack grow">
        <span className="body-medium" style={{ overflowWrap: 'anywhere' }}>{result.fileName}</span>
        <span className="body-small on-surface-variant">{details}</span>
      </span>
    </div>
  );
}
