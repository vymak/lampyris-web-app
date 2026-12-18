/*
 * A screen with its Material 3 top app bar (Android: each screen's own Scaffold + TopAppBar). Top-level screens
 * have no back arrow; detail screens pass onBack (the arrow) or onClose (the X of editors).
 *
 * Where the screen is shown comes from its frame (web only, desktop layout): a page of its own (the window scrolls),
 * the list of a master-detail layout, its detail pane or the editor's side sheet. A pane or sheet is its own scroll
 * container: the top bar sticks inside it, the FAB sits at its bottom and its title wins the document title.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useIsDesktop } from '../useMediaQuery';
import { IconButton } from './Buttons';
import { useHotkeys } from '../useHotkeys';
import { isTypingTarget } from '../hotkeys';
import { registerScreen } from '../screenContext';
import { t } from '@/i18n/i18n';

export type ScreenFrameKind = 'page' | 'master' | 'pane' | 'sheet';

export interface ScreenFrame {
  kind: ScreenFrameKind;
  /** The scroll container of a pane or sheet; null = the window. */
  scroller: HTMLElement | null;
  /** master: a detail is open beside the list (the list is then a region, its title an h2). */
  hasDetail?: boolean;
  /** No back arrow: a destination of the desktop side menu, which is always one click away. */
  hideBack?: boolean;
  /** pane: closes the detail beside its list (the X at the end of the top bar). */
  onClosePane?: () => void;
}

const ScreenFrameContext = createContext<ScreenFrame>({ kind: 'page', scroller: null });

export const ScreenFrameProvider = ScreenFrameContext.Provider;

export function useScreenFrame(): ScreenFrame {
  return useContext(ScreenFrameContext);
}

/** Whether the screen is inside a pane or sheet with its own scrolling. */
export function isEmbedded(frame: ScreenFrame): boolean {
  return frame.kind === 'pane' || frame.kind === 'sheet';
}

/** True once the screen's scroll container (the window, a pane or a sheet) has scrolled more than [threshold] px. */
export function useScrolledPast(threshold: number): boolean {
  const frame = useScreenFrame();
  const embedded = isEmbedded(frame);
  const scroller = frame.scroller;
  const [past, setPast] = useState(false);
  useEffect(() => {
    if (embedded && !scroller) return;
    const read = () => (embedded && scroller ? scroller.scrollTop : window.scrollY);
    const onScroll = () => setPast(read() > threshold);
    onScroll();
    const target: HTMLElement | Window = embedded && scroller ? scroller : window;
    target.addEventListener('scroll', onScroll, { passive: true });
    return () => target.removeEventListener('scroll', onScroll);
  }, [embedded, scroller, threshold]);
  return past;
}

// Every shown screen registers its title; the sheet beats the pane, the pane beats the list or page, and among equals
// the newest wins. So a detail beside its list names the browser tab, and closing it gives the list its name back.
interface TitleEntry {
  id: number;
  title: string;
  priority: number;
}
let titleSeq = 0;
const titles: TitleEntry[] = [];

function applyTitle() {
  let best: TitleEntry | null = null;
  for (const entry of titles) if (!best || entry.priority > best.priority || (entry.priority === best.priority && entry.id > best.id)) best = entry;
  if (best) document.title = `${best.title} · Lampyris`;
}

/** Sets the document title ("<title> · Lampyris") while the calling screen is shown. */
export function useDocumentTitle(title: string | null | undefined) {
  const { kind } = useScreenFrame();
  const priority = kind === 'sheet' ? 2 : kind === 'pane' ? 1 : 0;
  useEffect(() => {
    if (!title) return;
    const entry: TitleEntry = { id: ++titleSeq, title, priority };
    titles.push(entry);
    applyTitle();
    return () => {
      const index = titles.indexOf(entry);
      if (index >= 0) titles.splice(index, 1);
      applyTitle();
    };
  }, [title, priority]);
}

export interface ScreenProps {
  title: ReactNode;
  subtitle?: ReactNode;
  onBack?: () => void;
  /** Editors close with an X instead of the back arrow: at the end of the top bar on a desktop, first on a phone. */
  onClose?: () => void;
  actions?: ReactNode;
  /** The FAB, placed fixed at the bottom right (at the bottom of the pane or list column on desktop). */
  fab?: ReactNode;
  /** Wider content column (dashboards, charts). */
  wide?: boolean;
  /** Content without the side padding (full-width lists). */
  flush?: boolean;
  /**
   * Ctrl+Enter (⌘+Enter) in an editor: its save, the same as its Save button. Pass it only while saving is possible
   * (undefined while the button is disabled). Web only.
   */
  onSaveShortcut?: () => void;
  children: ReactNode;
}

/** A menu or a non-modal popup (an inline editor of the table) is open: its own Esc closes it first. */
function popupOpen(root: HTMLElement | null): boolean {
  for (const el of document.querySelectorAll('[role="menu"], [role="dialog"]:not([aria-modal="true"])')) {
    if (el !== root && !el.contains(root)) return true;
  }
  return false;
}

export function Screen({ title, subtitle, onBack, onClose, actions, fab, wide, flush, onSaveShortcut, children }: ScreenProps) {
  const frame = useScreenFrame();
  const rootRef = useRef<HTMLDivElement>(null);
  const scrolled = useScrolledPast(4);
  useDocumentTitle(typeof title === 'string' ? title : null);
  // What is on screen, for the AI chat side panel (src/ui/screenContext.ts).
  const titleText = typeof title === 'string' ? title : null;
  const subtitleText = typeof subtitle === 'string' ? subtitle : null;
  useEffect(() => (titleText ? registerScreen(frame.kind, titleText, subtitleText) : undefined), [frame.kind, titleText, subtitleText]);

  // In the pane beside a list a screen also gets a Zavřít (X) at the end of its top bar that closes the pane; the back
  // arrow stays for steps inside the pane (e.g. a rule test opened from its editor). Editors have their own X there.
  const closePane = frame.kind === 'pane' && !onClose ? frame.onClosePane : undefined;
  const back = frame.hideBack ? undefined : onBack;
  // A window or a pane closes at its top right corner; a phone keeps the Android place of the X.
  const desktop = useIsDesktop();
  const editorClose = !back ? onClose : undefined;
  const endClose = closePane ?? (desktop || isEmbedded(frame) ? editorClose : undefined);
  const master = frame.kind === 'master';
  // Beside an open detail the list is a region named by its title, and the detail's title is the page's h1.
  const besideDetail = master && !!frame.hasDetail;
  const Heading = besideDetail ? 'h2' : 'h1';
  const contentClass = `lp-content${wide ? ' wide' : ''}${flush ? ' flush' : ''}`;

  // Keyboard (web only): Esc closes a pane or the editor's side sheet like its X (a text field is left first, so a
  // second Esc closes); Ctrl+Enter saves an editor. Both only while no dialog covers the screen.
  const escClose = isEmbedded(frame) ? (onClose ?? closePane) : undefined;
  useHotkeys(
    [
      escClose && {
        keys: 'escape',
        allowInInputs: true,
        scope: () => rootRef.current,
        when: (e) => {
          if (e.defaultPrevented || popupOpen(rootRef.current)) return false;
          const target = e.target as HTMLElement | null;
          // A field elsewhere (the list's search beside the pane) keeps its own Esc; an open suggestion list closes first.
          if (target && isTypingTarget(target)) return !!rootRef.current?.contains(target) && target.getAttribute('aria-expanded') !== 'true';
          return true;
        },
        handler: (e) => {
          const target = e.target as HTMLElement | null;
          if (target && isTypingTarget(target)) target.blur();
          else escClose();
        },
      },
      onSaveShortcut && {
        keys: 'mod+enter',
        allowInInputs: true,
        scope: () => rootRef.current,
        handler: () => onSaveShortcut(),
      },
    ],
    [!!escClose, !!onSaveShortcut],
  );

  return (
    <div ref={rootRef} className={`lp-screen${isEmbedded(frame) ? ' embedded' : ''}`}>
      <header className={`lp-topbar${scrolled ? ' scrolled' : ''}${wide ? ' wide' : ''}`}>
        <div className="lp-topbar-inner">
          {back ? <IconButton className="lp-topbar-nav" icon="ArrowBack" label={t('common_back')} tone="on-surface" onClick={back} /> : null}
          {editorClose && !endClose ? <IconButton className="lp-topbar-nav" icon="Close" label={t('common_close')} tone="on-surface" onClick={editorClose} /> : null}
          <div className="lp-topbar-title">
            <Heading>{title}</Heading>
            {subtitle ? <div className="lp-topbar-subtitle">{subtitle}</div> : null}
          </div>
          {actions || endClose ? (
            <div className="lp-topbar-actions">
              {actions}
              {endClose ? <IconButton icon="Close" label={t('common_close')} tone="on-surface" onClick={endClose} /> : null}
            </div>
          ) : null}
        </div>
      </header>
      {master ? (
        // A div in both states, so opening a detail does not rebuild the list.
        <div
          className={contentClass}
          role={besideDetail ? 'region' : 'main'}
          aria-label={besideDetail && typeof title === 'string' ? title : undefined}
        >
          {children}
        </div>
      ) : (
        <main className={contentClass}>{children}</main>
      )}
      {fab ? <div className="lp-fab-slot">{fab}</div> : null}
    </div>
  );
}
