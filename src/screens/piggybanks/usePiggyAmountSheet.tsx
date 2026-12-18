/*
 * The add/withdraw sheet of a piggy bank with its request handling, shared by the list and the detail (web only: the
 * detail is a web screen). One change at a time, each a read-modify-write of the absolute amount; a retry after an
 * error starts from the same saved amount, so a change whose answer was lost is not applied twice.
 */
import { useRef, useState, type ReactNode } from 'react';
import type { PiggyBank } from '@/domain/models';
import { FireflyError } from '@/domain/errors';
import type { Big } from '@/lib/decimal';
import { useData } from '@/app/data';
import { t } from '@/i18n/i18n';
import { useMoneyString } from '@/ui/components/Money';
import { useSnackbar } from '@/ui/components/Snackbar';
import { errorMessage } from '@/ui/components/errors';
import { PiggyBankAmountSheet } from './PiggyBankAmountSheet';
import type { PiggyAmountMode } from './piggyBanks';

/** The open add/withdraw sheet. [session] distinguishes reopened sheets. */
interface SheetState {
  piggyBankId: string;
  mode: PiggyAmountMode;
  session: number;
  saving: boolean;
  error: unknown;
  /**
   * Per account, the saved amount the first submit of this sheet started from. A retry after an error sends the same
   * starting point, so a change whose answer was lost is not applied twice.
   */
  baseAmounts: Record<string, Big>;
}

export interface PiggyAmountSheetCallbacks {
  /** The server's answer to a change, to show until the reload after it arrives. */
  onUpdated: (updated: PiggyBank) => void;
  /** The server rejected the change: the amounts on screen may be outdated, reload them. */
  onRejected: () => void;
}

/**
 * [piggyBanks] are the piggy banks as shown (with changes already applied). Returns [open] to open the sheet for one
 * of them and the [sheet] element to render inside the screen.
 */
export function usePiggyAmountSheet(piggyBanks: readonly PiggyBank[] | null | undefined, callbacks: PiggyAmountSheetCallbacks): { open: (piggyBankId: string, mode: PiggyAmountMode) => void; sheet: ReactNode } {
  const source = useData();
  const snackbar = useSnackbar();
  const money = useMoneyString();
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const [sheet, setSheetState] = useState<SheetState | null>(null);
  const sheetRef = useRef<SheetState | null>(null);
  const setSheet = (next: SheetState | null) => {
    sheetRef.current = next;
    setSheetState(next);
  };
  const sessions = useRef(0);
  const running = useRef(false);

  const open = (piggyBankId: string, mode: PiggyAmountMode) => {
    // One change at a time: each one is a read-modify-write of the absolute amount.
    if (running.current) return;
    sessions.current++;
    setSheet({ piggyBankId, mode, session: sessions.current, saving: false, error: null, baseAmounts: {} });
  };

  const submit = async (accountId: string, amount: Big) => {
    const current = sheetRef.current;
    if (!current || current.saving || running.current || amount.lte(0)) return;
    const saved = piggyBanks?.find((p) => p.id === current.piggyBankId)?.accounts.find((a) => a.accountId === accountId)?.currentAmount ?? null;
    const base = current.baseAmounts[accountId] ?? saved;
    const baseAmounts = base !== null ? { ...current.baseAmounts, [accountId]: base } : current.baseAmounts;
    setSheet({ ...current, saving: true, error: null, baseAmounts });
    running.current = true;
    const delta = current.mode === 'add' ? amount : amount.neg();
    try {
      const updated = await source.firefly.changePiggyBankAmount(current.piggyBankId, accountId, delta, base);
      callbacksRef.current.onUpdated(updated);
      if (sheetRef.current?.session === current.session) setSheet(null);
      snackbar.show(t(current.mode === 'add' ? 'piggy_added' : 'piggy_withdrawn', updated.name, money(amount, updated.currency)));
    } catch (e) {
      // A rejected change wrote nothing: the next attempt starts from the reloaded amount. After any other error the
      // change may have been stored, so a retry keeps the same starting point.
      const rejected = e instanceof FireflyError && e.kind === 'validation';
      const latest = sheetRef.current;
      if (latest?.session === current.session) {
        const bases = { ...baseAmounts };
        if (rejected) delete bases[accountId];
        setSheet({ ...latest, saving: false, error: e, baseAmounts: bases });
      } else {
        snackbar.show(errorMessage(e));
      }
      if (rejected) callbacksRef.current.onRejected();
    } finally {
      running.current = false;
    }
  };

  const piggyBank = sheet ? piggyBanks?.find((p) => p.id === sheet.piggyBankId) : undefined;
  const element =
    sheet && piggyBank ? (
      <PiggyBankAmountSheet
        key={sheet.session}
        piggyBank={piggyBank}
        mode={sheet.mode}
        saving={sheet.saving}
        error={sheet.error}
        onDismiss={() => {
          if (!sheetRef.current?.saving) setSheet(null);
        }}
        onSubmit={(accountId, amount) => void submit(accountId, amount)}
        onInputChange={() => {
          const s = sheetRef.current;
          if (s?.error) setSheet({ ...s, error: null });
        }}
      />
    ) : null;

  return { open, sheet: element };
}
