/*
 * Window size classes of the web layout. Below 600 px a phone (bottom bar), 600–1099 px a tablet (rail), from
 * 1100 px a desktop: the labelled side menu, lists with their detail side by side and the editor in a side panel.
 * The same breakpoints are in the CSS (components.css); keep them in step.
 */
import { useSyncExternalStore } from 'react';

export const DESKTOP_MIN_WIDTH = 1100;
export const DESKTOP_QUERY = `(min-width: ${DESKTOP_MIN_WIDTH}px)`;

function subscribe(query: string) {
  return (onChange: () => void) => {
    const media = window.matchMedia(query);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  };
}

const subscribers = new Map<string, (onChange: () => void) => () => void>();

/** Whether [query] matches, as React state. */
export function useMediaQuery(query: string): boolean {
  let sub = subscribers.get(query);
  if (!sub) {
    sub = subscribe(query);
    subscribers.set(query, sub);
  }
  return useSyncExternalStore(
    sub,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Desktop width (≥ 1100 px): side menu, master-detail, editor panel. */
export function useIsDesktop(): boolean {
  return useMediaQuery(DESKTOP_QUERY);
}
