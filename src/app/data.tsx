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
  const seq = useRef(0);
  const loadRef = useRef(loadPage);
  loadRef.current = loadPage;
  const pageRef = useRef(0);
  pageRef.current = page;

  const loadFirst = useCallback(
    async (silent: boolean) => {
      const n = ++seq.current;
      if (!silent) {
        setStatus('loading');
        setItems([]);
      }
      setMoreError(null);
      try {
        // A silent reload fetches as many pages as were shown, so the list does not shrink.
        const pages = silent ? Math.max(1, pageRef.current) : 1;
        let merged: TransactionGroup[] = [];
        let last: Page<TransactionGroup> | null = null;
        for (let p = 1; p <= pages; p++) {
          last = await loadRef.current(source, p);
          if (n !== seq.current) return;
          merged = mergePage(merged, last.items);
          if (last.currentPage >= last.totalPages) break;
        }
        setItems(merged);
        setPage(last?.currentPage ?? 1);
        setTotalPages(last?.totalPages ?? 1);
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

  useEffect(() => source.changes.subscribe(() => void loadFirst(true)), [source, loadFirst]);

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

  return {
    items,
    status,
    error,
    hasMore: page < totalPages,
    loadingMore,
    moreError,
    loadMore: () => void loadMore(),
    reload: () => void loadFirst(false),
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
