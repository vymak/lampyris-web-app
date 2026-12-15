/*
 * Drag and drop and pasting files (web only), shared by the transaction editor, the transaction detail and the
 * receipts screen:
 * - useFileDrop(anchor, ...): the whole screen that contains [anchor] (its `.lp-screen`, so the editor in the desktop
 *   side sheet is its own zone) takes dropped files; while files are dragged over it an overlay covers it. Files
 *   dropped elsewhere on the page are refused instead of the browser opening them (the app would be left).
 * - usePasteFiles(...): Ctrl+V with files on the clipboard (a screenshot, a copied image or file) hands them over.
 *   A paste into a text field with text on the clipboard stays a text paste; with a dialog open nothing happens. When
 *   two screens listen (the editor's side sheet over a detail), the one mounted last takes the paste.
 */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@/ui/Icon';
import { dragHasFiles, filesOf, pasteTakesFiles, withUsefulName, type PasteTarget } from './fileIntake';
import './fileDrop.css';

interface OverlayRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/** [zone]'s box clipped to the viewport (a long page scrolls under a fixed overlay). */
function visibleRect(zone: HTMLElement): OverlayRect {
  const r = zone.getBoundingClientRect();
  const top = Math.max(0, r.top);
  const left = Math.max(0, r.left);
  const bottom = Math.min(window.innerHeight, r.bottom);
  const right = Math.min(window.innerWidth, r.right);
  return { top, left, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

/** Page-wide: a file dropped outside every zone is refused rather than opened by the browser. */
let guards = 0;
const refuseDrag = (e: DragEvent) => {
  if (e.defaultPrevented || !dragHasFiles(e.dataTransfer?.types)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
};
const refuseDrop = (e: DragEvent) => {
  if (!e.defaultPrevented && dragHasFiles(e.dataTransfer?.types)) e.preventDefault();
};
function addGuard(): () => void {
  if (guards++ === 0) {
    window.addEventListener('dragover', refuseDrag);
    window.addEventListener('drop', refuseDrop);
  }
  return () => {
    if (--guards === 0) {
      window.removeEventListener('dragover', refuseDrag);
      window.removeEventListener('drop', refuseDrop);
    }
  };
}

/**
 * Makes the screen around [anchor] a drop zone for files. Returns the overlay to render (anywhere: it is portalled to
 * the body and placed over the zone).
 */
export function useFileDrop(anchor: RefObject<HTMLElement | null>, options: { enabled: boolean; text: string; onFiles: (files: File[]) => void }): ReactNode {
  const { enabled, text } = options;
  const [rect, setRect] = useState<OverlayRect | null>(null);
  const onFiles = useRef(options.onFiles);
  onFiles.current = options.onFiles;

  useEffect(() => {
    if (!enabled) {
      setRect(null);
      return;
    }
    const element = anchor.current;
    const zone = element?.closest<HTMLElement>('.lp-screen') ?? element;
    if (!zone) return;
    const removeGuard = addGuard();
    let shown = false;
    const show = () => {
      shown = true;
      setRect(visibleRect(zone));
    };
    const hide = () => {
      shown = false;
      setRect(null);
    };
    const onEnter = (e: DragEvent) => {
      if (!dragHasFiles(e.dataTransfer?.types)) return;
      e.preventDefault();
      show();
    };
    const onOver = (e: DragEvent) => {
      if (!dragHasFiles(e.dataTransfer?.types)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      if (!shown) show();
    };
    const onLeave = (e: DragEvent) => {
      const next = e.relatedTarget as Node | null;
      if (next && zone.contains(next)) return;
      hide();
    };
    const onDrop = (e: DragEvent) => {
      if (!dragHasFiles(e.dataTransfer?.types)) return;
      e.preventDefault();
      e.stopPropagation();
      hide();
      const now = new Date();
      const files = filesOf(e.dataTransfer).map((f) => withUsefulName(f, now));
      if (files.length > 0) onFiles.current(files);
    };
    zone.addEventListener('dragenter', onEnter);
    zone.addEventListener('dragover', onOver);
    zone.addEventListener('dragleave', onLeave);
    zone.addEventListener('drop', onDrop);
    window.addEventListener('dragend', hide);
    window.addEventListener('drop', hide);
    window.addEventListener('blur', hide);
    return () => {
      zone.removeEventListener('dragenter', onEnter);
      zone.removeEventListener('dragover', onOver);
      zone.removeEventListener('dragleave', onLeave);
      zone.removeEventListener('drop', onDrop);
      window.removeEventListener('dragend', hide);
      window.removeEventListener('drop', hide);
      window.removeEventListener('blur', hide);
      removeGuard();
      setRect(null);
    };
  }, [anchor, enabled]);

  if (!rect || typeof document === 'undefined') return null;
  return createPortal(
    <div className="lp-drop-overlay" style={rect} data-testid="drop-overlay" aria-hidden>
      <div className="lp-drop-overlay-box">
        <Icon icon="UploadFile" size={40} />
        <span className="title-medium">{text}</span>
      </div>
    </div>,
    document.body,
  );
}

/** Listeners in mount order; only the last one takes a paste. */
const pasteStack: number[] = [];
let pasteIds = 0;

/** Ctrl+V with files on the clipboard calls [onFiles] (see the file comment for when it does not). */
export function usePasteFiles(enabled: boolean, onFiles: (files: File[]) => void): void {
  const handler = useRef(onFiles);
  handler.current = onFiles;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  useEffect(() => {
    const id = ++pasteIds;
    pasteStack.push(id);
    const onPaste = (e: ClipboardEvent) => {
      if (pasteStack[pasteStack.length - 1] !== id || !enabledRef.current || e.defaultPrevented) return;
      const data = e.clipboardData;
      const files = filesOf(data);
      const hasText = !!data && Array.from(data.types ?? []).includes('text/plain');
      const target: PasteTarget | null = e.target instanceof HTMLElement ? (e.target as PasteTarget) : null;
      if (!pasteTakesFiles(files.length, hasText, target)) return;
      // A dialog over the screen (a consent, a row editor) is not where the files should go.
      if (document.querySelector('.lp-scrim')) return;
      e.preventDefault();
      const now = new Date();
      handler.current(files.map((f) => withUsefulName(f, now)));
    };
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('paste', onPaste);
      const index = pasteStack.indexOf(id);
      if (index >= 0) pasteStack.splice(index, 1);
    };
  }, []);
}
