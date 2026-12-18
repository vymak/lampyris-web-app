/*
 * A small flag for a UI language (web only), drawn as SVG: flag emoji do not render on Windows, where they show as
 * two letters. Decorative next to the language's name; alone, the caller gives the button an accessible name.
 */
import { useId } from 'react';
import type { UiLanguage } from '@/i18n/i18n';

export function LanguageFlag({ lang, size = 20 }: { lang: UiLanguage; size?: number }) {
  const height = Math.round((size * 2) / 3);
  const clipId = useId();
  return (
    <svg className="lp-flag" width={size} height={height} viewBox="0 0 60 40" aria-hidden focusable="false">
      {lang === 'cs' ? (
        <>
          <rect width="60" height="20" fill="#ffffff" />
          <rect y="20" width="60" height="20" fill="#d7141a" />
          <path d="M0 0 L30 20 L0 40 Z" fill="#11457e" />
        </>
      ) : (
        // The Union Flag, simplified to 60×40.
        <>
          <clipPath id={clipId}>
            <rect width="60" height="40" />
          </clipPath>
          <g clipPath={`url(#${clipId})`}>
            <rect width="60" height="40" fill="#012169" />
            <path d="M0 0 L60 40 M60 0 L0 40" stroke="#ffffff" strokeWidth="8" />
            <path d="M0 0 L60 40 M60 0 L0 40" stroke="#c8102e" strokeWidth="3" />
            <path d="M30 0 V40 M0 20 H60" stroke="#ffffff" strokeWidth="12" />
            <path d="M30 0 V40 M0 20 H60" stroke="#c8102e" strokeWidth="7" />
          </g>
        </>
      )}
    </svg>
  );
}
