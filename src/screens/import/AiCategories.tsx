/*
 * "Doplnit přes AI" over the rows of an import (one file or every e-mail of a sync): the AI chooses categories and
 * budgets from the user's own for the rows that have none. Shown only with the AI set up; asks for its own consent
 * before the first send. Nothing is stored: the choices only fill the review.
 */
import { useEffect, useRef, useState } from 'react';
import { useAi, useAiReady } from '@/app/ai';
import { useData } from '@/app/data';
import { aiErrorMessage } from '@/data/ai';
import { MAX_CANDIDATES } from '@/data/ai/ruleSuggestions';
import type { Suggestion } from '@/domain/models';
import { t } from '@/i18n/i18n';
import { AiConsentDialog } from '@/screens/settings/AiConsentDialogs';
import { Icon } from '@/ui/Icon';
import { Button } from '@/ui/components/Buttons';
import { Card, InfoBanner } from '@/ui/components/Cards';
import { needsCategory, type ImportRow } from './importPlan';

export interface AiChoice {
  category: string | null;
  budget: Suggestion | null;
}

export function AiCategories({ rows, disabled, busy, onBusy, onChoices }: {
  /** Every row of the review with an id unique in it. */
  rows: readonly { id: string; row: ImportRow }[];
  disabled: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onChoices: (choices: ReadonlyMap<string, AiChoice>) => void;
}) {
  const ai = useAi();
  const ready = useAiReady();
  const source = useData();
  const [consent, setConsent] = useState(false);
  const [result, setResult] = useState<{ tone: 'success' | 'info' | 'error'; text: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const open = rows.filter(({ row }) => needsCategory(row));
  if (!ready || (open.length === 0 && !result)) return null;

  const run = async () => {
    onBusy(true);
    setResult(null);
    let categories = 0;
    let budgetsSet = 0;
    try {
      const [categoryList, budgetList] = await Promise.all([source.firefly.autocompleteCategories(''), source.firefly.autocompleteBudgets('')]);
      const budgets = budgetList.filter((b) => b.id);
      for (let i = 0; i < open.length && alive.current; i += MAX_CANDIDATES) {
        const part = open.slice(i, i + MAX_CANDIDATES);
        const answers = await ai.suggestCategories(
          part.map(({ id, row }) => ({
            id,
            description: row.description,
            counterparty: row.counterparty === row.description ? null : row.counterparty,
            amount: row.row.amount,
            type: row.type === 'WITHDRAWAL' ? 'withdrawal' : 'deposit',
          })),
          categoryList.map((c) => c.name),
          budgets.map((b) => b.name),
        );
        if (!alive.current) return;
        const byId = new Map(part.map(({ id, row }) => [id, row]));
        const choices = new Map<string, AiChoice>();
        for (const a of answers) {
          const row = byId.get(a.id);
          if (!row) continue;
          const category = row.categoryName.trim() === '' ? a.category : null;
          const budget = row.budgetId === '' ? (budgets.find((b) => b.name === a.budget) ?? null) : null;
          if (category) categories++;
          if (budget) budgetsSet++;
          if (category || budget) choices.set(a.id, { category, budget });
        }
        onChoices(choices);
      }
      setResult(categories + budgetsSet > 0 ? { tone: 'success', text: t('web_import_ai_done', categories, budgetsSet) } : { tone: 'info', text: t('web_import_ai_none') });
    } catch (e) {
      if (alive.current) setResult({ tone: 'error', text: aiErrorMessage(e) });
    } finally {
      if (alive.current) onBusy(false);
    }
  };

  return (
    <Card>
      <div className="stack gap-12">
        {open.length > 0 ? (
          <div className="row gap-12" style={{ flexWrap: 'wrap' }}>
            <Icon icon="AutoAwesome" style={{ color: 'var(--primary)' }} />
            <span className="grow body-medium" style={{ minWidth: 200 }} role="status">
              {busy ? t('web_import_ai_running') : t('web_import_ai_text', open.length)}
            </span>
            <Button variant="tonal" icon="AutoAwesome" disabled={disabled || busy} busy={busy} onClick={() => (ai.getSettings().importConsentGiven ? void run() : setConsent(true))}>
              {t('web_import_ai_button')}
            </Button>
          </div>
        ) : null}
        {result ? <InfoBanner tone={result.tone} text={result.text} /> : null}
      </div>
      {consent ? (
        <AiConsentDialog
          kind="import"
          onAgree={() => {
            setConsent(false);
            ai.setImportConsent(true).then(run, (e: unknown) => setResult({ tone: 'error', text: aiErrorMessage(e) }));
          }}
          onDismiss={() => setConsent(false)}
        />
      ) : null}
    </Card>
  );
}
