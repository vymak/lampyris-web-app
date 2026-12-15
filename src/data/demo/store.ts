/*
 * The demo's single in-memory ledger shared by all demo repositories (Android: the ledger, latency and change flow of
 * DemoFireflyRepository). The data is generated on first use from a fixed seed relative to "today", with texts in the
 * UI language of that moment; nothing is persisted and nothing leaves the browser. JavaScript runs one block at a
 * time, so the Kotlin mutex is not needed: every read or write block runs to completion on its own.
 */
import { type DateTime, type LocalDate, makeDateTime, today as browserToday } from '@/lib/dates';
import { ChangeEmitter } from '@/domain/repository';
import type { DemoLedger } from './ledger';
import { DemoSeed } from './seed';

/** Default simulated network delay per call, as in the Android demo. */
export const DEFAULT_LATENCY_MS = 120;

export interface DemoOptions {
  /** Source of "today" for the generated data and for balances (default: the browser's date). */
  today?: () => LocalDate;
  /** Source of "now" for transactions created from recurrences (default: today at the browser's time, to the second). */
  now?: () => DateTime;
  /** Simulated delay per call so loading states show; 0 in tests. */
  latencyMs?: number;
}

/** The current time of day on [date] in the browser's time zone, to the second. */
function nowOn(date: LocalDate): DateTime {
  const now = new Date();
  const minuteStamp = makeDateTime(date, now.getHours(), now.getMinutes());
  const seconds = String(now.getSeconds()).padStart(2, '0');
  return minuteStamp.slice(0, 17) + seconds + minuteStamp.slice(19);
}

export class DemoStore {
  readonly changes = new ChangeEmitter();
  readonly today: () => LocalDate;
  readonly now: () => DateTime;
  private readonly latencyMs: number;
  private current: DemoLedger | null = null;

  constructor(options: DemoOptions = {}) {
    this.today = options.today ?? browserToday;
    this.now = options.now ?? (() => nowOn(this.today()));
    this.latencyMs = options.latencyMs ?? DEFAULT_LATENCY_MS;
  }

  /** The data, generated on first use in the UI language of that moment. */
  get ledger(): DemoLedger {
    return this.current ?? (this.current = DemoSeed.create(this.today()));
  }

  /** The simulated network delay. */
  delay(): Promise<void> {
    return this.latencyMs > 0 ? new Promise((resolve) => setTimeout(resolve, this.latencyMs)) : Promise.resolve();
  }

  /** Runs [block] on the ledger after the simulated latency. */
  async read<T>(block: (ledger: DemoLedger, today: LocalDate) => T): Promise<T> {
    await this.delay();
    return block(this.ledger, this.today());
  }

  /**
   * Like read(), then emits on changes when [block] succeeded. Blocks validate before they change anything, so a
   * failed write leaves the data as it was; derived data is rebuilt either way.
   */
  async write<T>(block: (ledger: DemoLedger, today: LocalDate) => T): Promise<T> {
    const result = await this.read((ledger, today) => {
      try {
        return block(ledger, today);
      } finally {
        ledger.invalidate();
      }
    });
    this.changes.emit();
    return result;
  }

  /** Like write() but without emitting: for batches that emit once at the end (bulk edits). */
  mutate<T>(block: (ledger: DemoLedger, today: LocalDate) => T): Promise<T> {
    return this.read((ledger, today) => {
      try {
        return block(ledger, today);
      } finally {
        ledger.invalidate();
      }
    });
  }
}
