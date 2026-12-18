/*
 * The current data source (server or demo) for every screen, and the loading hooks screens use
 * (Android: AppContainer + ViewModels with LoadState and ChangeGate).
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { DataSource } from '@/domain/repository';
import type { Page, TransactionGroup } from '@/domain/models';
import { mergePage } from '@/domain/transactions';
import { isAbort } from '@/domain/errors';

const DataContext = createContext<DataSource | null>(null);

export function DataProvider({ source, children }: { source: DataSource; children: ReactNode }) {
  return <DataContext.Provider value={source}>{children}</DataContext.Provider>;
}

/** The data source; only inside the connected app (after onboarding). */
export function useData(): DataSource {
  const source = useContext(DataContext);
  if (!source) throw new Error('useData outside DataProvider');
  return source;
}

export type LoadState<T> =
  | { status: 'loading'; data?: undefined; error?: undefined }
  | { status: 'success'; data: T; error?: undefined }
  | { status: 'error'; data?: undefined; error: unknown };

export interface Loaded<T> {
  state: LoadState<T>;
  /** The last loaded data, also while reloading silently. */
  data: T | undefined;
  /** Reload; silent keeps the current data on screen (refresh after a write). */
  reload: (silent?: boolean) => void;
  /** A silent reload is running. */
  refreshing: boolean;
  /** Why the last silent reload failed (the data shown may be out of date); null after a success. */
  reloadError: unknown;
}

/**
 * Loads data with [load] when the deps change, and again (silently) after every write anywhere in the app, like the
 * Android ViewModels with ChangeGate. Results of an outdated call are dropped.
 */
export interface LoadOptions {
  /** Return true to skip the silent reload after a write (e.g. the record is being deleted, a reload would only 404). */
  skipReload?: () => boolean;
}

export function useLoad<T>(load: (source: DataSource) => Promise<T>, deps: unknown[], options?: LoadOptions): Loaded<T> {
  const source = useData();
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [reloadError, setReloadError] = useState<unknown>(null);
  const seq = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const run = useCallback(
    (silent: boolean) => {
      const n = ++seq.current;
      if (silent) setRefreshing(true);
      else {
        setState({ status: 'loading' });
        setReloadError(null);
      }
      loadRef.current(source).then(
        (data) => {
          if (n !== seq.current) return;
          setState({ status: 'success', data });
          setReloadError(null);
          setRefreshing(false);
        },
        (error) => {
          if (n !== seq.current || isAbort(error)) return;
          setRefreshing(false);
          // A failed silent reload keeps the data on screen.
          setState((prev) => (silent && prev.status === 'success' ? prev : { status: 'error', error }));
          if (silent) {
            console.warn(error);
            setReloadError(error);
          }
        },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source, ...deps],
  );

  useEffect(() => {
    run(false);
  }, [run]);

  useEffect(
    () =>
      source.changes.subscribe(() => {
        if (!optionsRef.current?.skipReload?.()) run(true);
      }),
    [source, run],
  );

  return { state, data: state.status === 'success' ? state.data : undefined, reload: (silent = false) => run(silent), refreshing, reloadError };
}

export interface PagedTransactions {
  items: TransactionGroup[];
  status: 'loading' | 'success' | 'error';
  error: unknown;
  hasMore: boolean;
  loadingMore: boolean;
  /** Error of the last "load more" (the list stays). */
  moreError: unknown;
  loadMore: () => void;
  reload: () => void;
  /** Pages loaded so far and the server's page count. */
  page: number;
  totalPages: number;
  /** loadAll() is fetching the remaining pages. */
  loadingAll: boolean;
  /**
   * Loads every remaining page, one after another, up to [maxPages] pages in all (the Firefly III API cannot sort
   * transactions, so a table sorted by another column needs them all). Stops at an error (moreError) or stopLoadingAll().
   */
  loadAll: (maxPages: number) => void;
  stopLoadingAll: () => void;
}

/** Pages a silent reload fetches at once, and how long it waits for more writes of a burst. */
const RELOAD_PARALLEL = 4;
const RELOAD_DEBOUNCE_MS = 250;

/**
 * The pages after the first that a silent reload fetches, in batches of [parallel]: the [shown] pages, as far as the
 * server still has them ([total]).
 */
export function reloadBatches(shown: number, total: number, parallel: number): number[][] {
  const last = Math.min(shown, total);
  const batches: number[][] = [];
  for (let start = 2; start <= last; start += parallel) {
    batches.push(Array.from({ length: Math.min(parallel, last - start + 1) }, (_, i) => start + i));
  }
  return batches;
}

/**
 * A paged transaction list: page 1 when the deps change, further pages on loadMore(), merged by split (mergePage).
 * After a write anywhere it reloads the pages loaded so far, silently.
 */
export function usePagedTransactions(loadPage: (source: DataSource, page: number) => Promise<Page<TransactionGroup>>, deps: unknown[]): PagedTransactions {
  const source = useData();
  const [items, setItems] = useState<TransactionGroup[]>([]);
  const [status, setStatus] = useState<PagedTransactions['status']>('loading');
  const [error, setError] = useState<unknown>(null);
  const [page, setPage] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const [loadingAll, setLoadingAll] = useState(false);
  const allRun = useRef(0);
  const seq = useRef(0);
  const loadRef = useRef(loadPage);
  loadRef.current = loadPage;
  const pageRef = useRef(0);
  pageRef.current = page;

  const loadFirst = useCallback(
    async (silent: boolean) => {
      const n = ++seq.current;
      if (!silent) {
        allRun.current++;
        setLoadingAll(false);
        setStatus('loading');
        setItems([]);
      }
      setMoreError(null);
      try {
        // A silent reload fetches as many pages as were shown, so the list does not shrink: page 1 first (it tells
        // how many there are now), the rest a few at a time in parallel, merged in page order. A newer reload makes
        // this one stop after its current batch.
        const shown = silent ? Math.max(1, pageRef.current) : 1;
        const first = await loadRef.current(source, 1);
        if (n !== seq.current) return;
        let merged = mergePage([], first.items);
        let last: Page<TransactionGroup> = first;
        for (const batch of reloadBatches(shown, first.totalPages, RELOAD_PARALLEL)) {
          const pages = await Promise.all(batch.map((p) => loadRef.current(source, p)));
          if (n !== seq.current) return;
          for (const pg of pages) merged = mergePage(merged, pg.items);
          last = pages[pages.length - 1];
        }
        setItems(merged);
        setPage(last.currentPage);
        setTotalPages(last.totalPages);
        setStatus('success');
        setError(null);
      } catch (e) {
        if (n !== seq.current || isAbort(e)) return;
        if (!silent) {
          setError(e);
          setStatus('error');
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source, ...deps],
  );

  useEffect(() => {
    void loadFirst(false);
  }, [loadFirst]);

  // Writes come in bursts (a bulk edit writes transaction by transaction): one silent reload after the last of them.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = source.changes.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void loadFirst(true), RELOAD_DEBOUNCE_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [source, loadFirst]);

  const loadMore = useCallback(async () => {
    if (loadingMore || status !== 'success' || page >= totalPages) return;
    const n = seq.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const next = await loadRef.current(source, page + 1);
      if (n !== seq.current) return;
      setItems((prev) => mergePage(prev, next.items));
      setPage(next.currentPage);
      setTotalPages(next.totalPages);
    } catch (e) {
      if (n === seq.current && !isAbort(e)) setMoreError(e);
    } finally {
      if (n === seq.current) setLoadingMore(false);
    }
  }, [loadingMore, status, page, totalPages, source]);

  const loadAll = useCallback(
    async (maxPages: number) => {
      if (loadingAll || loadingMore || status !== 'success' || page >= totalPages) return;
      const n = seq.current;
      const run = ++allRun.current;
      const active = () => n === seq.current && run === allRun.current;
      setLoadingAll(true);
      setMoreError(null);
      let current = page;
      let total = totalPages;
      try {
        while (current < total && current < maxPages) {
          const next = await loadRef.current(source, current + 1);
          if (!active()) return;
          setItems((prev) => mergePage(prev, next.items));
          current = next.currentPage;
          total = next.totalPages;
          setPage(current);
          setTotalPages(total);
        }
      } catch (e) {
        if (active() && !isAbort(e)) setMoreError(e);
      } finally {
        // A reload in between (a write elsewhere) ends the run too; only a newer run or Stop owns the flag.
        if (run === allRun.current) setLoadingAll(false);
      }
    },
    [loadingAll, loadingMore, status, page, totalPages, source],
  );

  return {
    items,
    status,
    error,
    hasMore: page < totalPages,
    loadingMore: loadingMore || loadingAll,
    moreError,
    loadMore: () => void loadMore(),
    reload: () => void loadFirst(false),
    page,
    totalPages,
    loadingAll,
    loadAll: (maxPages: number) => void loadAll(maxPages),
    stopLoadingAll: () => {
      allRun.current++;
      setLoadingAll(false);
    },
  };
}

/** Calls [onVisible] when the returned ref's element scrolls into view (infinite lists). */
export function useInView(onVisible: () => void, enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onVisible);
  cb.current = onVisible;
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) cb.current();
    }, { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [enabled]);
  return ref;
}
