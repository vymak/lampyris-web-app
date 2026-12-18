/*
 * A list with its detail (web only). The layout route of a list (/transactions, /accounts …) renders it with the
 * list as [master]; the child routes (/transactions/:id, /transactions/new …) come through the outlet.
 *
 * - Desktop (≥ 1100 px): the list on the left keeps its place and scrolls with the window; the child opens in a pane
 *   on the right with its own scrolling, or the pane shows a calm empty state. The selected row is highlighted.
 * - Narrower: the child replaces the list, exactly as on a phone.
 *
 * While a child is open the URL no longer carries the list's filters (?q=, ?tab= …), so the list reads them through
 * useMasterSearchParams(), which remembers the last ones the list had.
 *
 * Every detail and every editor of an object opens this way (also "Nový …"); usePaneExit() gives them the same way
 * out: after a save the saved object's detail (or the pane clears), after a delete the pane clears.
 */
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createSearchParams, useLocation, useNavigate, useOutlet, useSearchParams, type SetURLSearchParams } from 'react-router';
import type { IconName } from '../Icon';
import { useIsDesktop } from '../useMediaQuery';
import { ScreenFrameProvider, type ScreenFrame } from './Screen';
import { EmptyState } from './States';
import { LIST_ROW_SELECTOR, rowArrowKeys } from '../listKeys';

export interface MasterDetailState {
  /** The list's path ("/transactions"). */
  base: string;
  /** Desktop: list and detail side by side. */
  split: boolean;
  /** A child route (detail, editor) is open. */
  childOpen: boolean;
  /** The first path segment after [base] ("42" of /transactions/42/edit), or null. */
  selected: string | null;
  /** The list's last query string ("?q=…" or ""). */
  listSearch: string;
  /** Back to the bare list with its filters (replaces the current entry): after a delete. */
  close: () => void;
}

const MasterDetailContext = createContext<MasterDetailState | null>(null);

/** The surrounding master-detail layout, or null outside one. */
export function useMasterDetail(): MasterDetailState | null {
  return useContext(MasterDetailContext);
}

/** The id of the row whose detail is open beside the list (desktop only; null on narrower screens). */
export function useSelectedDetail(): string | null {
  const md = useMasterDetail();
  return md && md.split ? md.selected : null;
}

/**
 * useSearchParams() for the list of a master-detail layout: while a child is open it returns the list's remembered
 * parameters, and changing them returns to the list with the new ones.
 */
export function useMasterSearchParams(): [URLSearchParams, SetURLSearchParams] {
  const [params, setParams] = useSearchParams();
  const md = useMasterDetail();
  const navigate = useNavigate();
  const childOpen = !!md?.childOpen;
  const base = md?.base ?? '';
  const listSearch = md?.listSearch ?? '';
  const pinned = useMemo(() => new URLSearchParams(listSearch), [listSearch]);
  const set = useCallback<SetURLSearchParams>(
    (next, options) => {
      if (!childOpen) {
        setParams(next, options);
        return;
      }
      const value = createSearchParams(typeof next === 'function' ? next(new URLSearchParams(pinned)) : next).toString();
      void navigate(`${base}${value ? `?${value}` : ''}`, options);
    },
    [childOpen, setParams, pinned, navigate, base],
  );
  return [childOpen ? pinned : params, set];
}

/** Goes back one entry when the app's history has one, else replaces the page with [fallback]. */
function backOr(navigate: ReturnType<typeof useNavigate>, fallback: string): void {
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  if (idx > 0) void navigate(-1);
  else void navigate(fallback, { replace: true });
}

export interface PaneExit {
  /** Beside the list (desktop). */
  split: boolean;
  /** The editor was opened from the object's detail (navigation state { fromDetail: true }). */
  fromDetail: boolean;
  /**
   * Leaving without saving (the X, Esc, Zrušit): back to the detail it was opened from; beside the list otherwise the
   * pane clears; elsewhere back (or [fallback] when the app was opened on the editor's URL).
   */
  close: (fallback: string) => void;
  /**
   * After a save: the saved object's [detail] (back to it when the editor came from it); an object without a detail
   * (null) closes the editor like close().
   */
  saved: (detail: string | null, fallback: string) => void;
  /** After a delete: beside the list the pane clears; elsewhere back (or [fallback]). */
  deleted: (fallback: string) => void;
}

/**
 * How a detail or editor leaves, the same in every list (web only): see docs/WEB_PORTING_GUIDE.md, desktop layout.
 * Outside a master-detail layout it simply goes back.
 */
export function usePaneExit(): PaneExit {
  const md = useMasterDetail();
  const navigate = useNavigate();
  const location = useLocation();
  const split = !!md?.split;
  const fromDetail = (location.state as { fromDetail?: boolean } | null)?.fromDetail === true;
  const close = md?.close;
  return useMemo<PaneExit>(
    () => ({
      split,
      fromDetail,
      close: (fallback) => {
        if (split && !fromDetail && close) close();
        else backOr(navigate, fallback);
      },
      saved: (detail, fallback) => {
        if (detail === null) {
          if (split && close) close();
          else backOr(navigate, fallback);
        } else if (fromDetail) backOr(navigate, detail);
        else void navigate(detail, { replace: true });
      },
      deleted: (fallback) => {
        if (split && close) close();
        else backOr(navigate, fallback);
      },
    }),
    [split, fromDetail, close, navigate],
  );
}

export interface MasterDetailProps {
  /** The list's path, e.g. "/transactions". */
  base: string;
  /** The list screen. */
  master: ReactNode;
  /** The pane with nothing selected ("Vyberte transakci"). */
  empty: { icon: IconName; title: string; text?: string };
  /**
   * The list is a wide table (transactions): with nothing open it takes the whole width (no empty pane), with a child
   * open it keeps a wider column than other lists and hides columns it cannot hold.
   */
  wideMaster?: boolean;
}

function trimSlash(path: string): string {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

export function MasterDetail({ base, master, empty, wideMaster }: MasterDetailProps) {
  const split = useIsDesktop();
  const location = useLocation();
  const navigate = useNavigate();
  const outlet = useOutlet();
  const pathname = trimSlash(location.pathname);
  const childOpen = pathname !== base && pathname.startsWith(`${base}/`);
  const selected = childOpen ? safeDecode(pathname.slice(base.length + 1).split('/')[0]) : null;

  // The list's filters, kept while a child is open (its URL has none).
  const listSearchRef = useRef(childOpen ? '' : location.search);
  if (!childOpen) listSearchRef.current = location.search;
  const listSearch = listSearchRef.current;

  const close = useCallback(() => void navigate(`${base}${listSearch}`, { replace: true }), [navigate, base, listSearch]);
  const state = useMemo<MasterDetailState>(
    () => ({ base, split, childOpen, selected, listSearch, close }),
    [base, split, childOpen, selected, listSearch, close],
  );

  const [pane, setPane] = useState<HTMLDivElement | null>(null);
  // Another detail starts at its top.
  useLayoutEffect(() => {
    if (pane) pane.scrollTop = 0;
  }, [pane, pathname]);

  const masterFrame = useMemo<ScreenFrame>(() => ({ kind: 'master', scroller: null, hasDetail: split && childOpen, hideBack: split }), [split, childOpen]);
  const paneFrame = useMemo<ScreenFrame>(() => ({ kind: 'pane', scroller: pane, onClosePane: close }), [pane, close]);

  if (!split) {
    return (
      <MasterDetailContext.Provider value={state}>
        {childOpen ? (
          outlet
        ) : (
          <div className="lp-md-keys" onKeyDown={listArrowKeys}>
            <ScreenFrameProvider value={masterFrame}>{master}</ScreenFrameProvider>
          </div>
        )}
      </MasterDetailContext.Provider>
    );
  }
  return (
    <MasterDetailContext.Provider value={state}>
      <div className={`lp-md${wideMaster ? ' wide-master' : ''}${childOpen ? ' has-child' : ''}`}>
        <div className="lp-md-master" onKeyDown={listArrowKeys}>
          <ScreenFrameProvider value={masterFrame}>{master}</ScreenFrameProvider>
        </div>
        {wideMaster && !childOpen ? null : (
          <div className="lp-md-pane" ref={setPane}>
            {childOpen && outlet ? (
              <ScreenFrameProvider value={paneFrame}>{outlet}</ScreenFrameProvider>
            ) : (
              <div className="lp-md-empty">
                <EmptyState icon={empty.icon} title={empty.title} message={empty.text} />
              </div>
            )}
          </div>
        )}
      </div>
    </MasterDetailContext.Provider>
  );
}

/** ↑/↓ between the rows of any list (each row's main button is marked data-row); the table has its own. */
function listArrowKeys(e: KeyboardEvent<HTMLElement>): void {
  rowArrowKeys(e, LIST_ROW_SELECTOR);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
