/*
 * Budget bar and progress ring (Android: ui/charts BudgetProgressBar, ProgressRing; ui/theme budgetProgressColor).
 */
import type { ReactNode } from 'react';

export const BUDGET_WARNING_FRACTION = 0.8;

/** > 1 expense coral, >= 0.8 amber, else cyan. */
export function budgetProgressColor(fraction: number): string {
  if (fraction > 1) return 'var(--expense)';
  if (fraction >= BUDGET_WARNING_FRACTION) return 'var(--secondary)';
  return 'var(--primary)';
}

export function BudgetProgressBar({ fraction, height = 10, color, label }: { fraction: number; height?: number; color?: string; label?: string }) {
  const over = fraction > 1;
  const width = Math.max(0, Math.min(1, fraction)) * 100;
  return (
    <div className="lp-progress" style={{ height, borderRadius: height / 2 }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)} aria-label={label}>
      <div className={`lp-progress-bar${over ? ' over' : ''}`} style={{ width: `${over ? 100 : width}%`, background: color ?? budgetProgressColor(fraction) }} />
    </div>
  );
}

export function ProgressRing({ fraction, size = 56, stroke = 6, color = 'var(--primary)', track = 'var(--surface-container-high)', children, label }: { fraction: number; size?: number; stroke?: number; color?: string; track?: string; children?: ReactNode; label?: string }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const f = Math.max(0, Math.min(1, fraction));
  return (
    <div style={{ position: 'relative', width: size, height: size, flex: '0 0 auto' }} role="progressbar" aria-valuenow={Math.round(f * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${c * f} ${c}`} style={{ transition: 'stroke-dasharray 0.5s ease-out' }} />
      </svg>
      {children ? <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{children}</div> : null}
    </div>
  );
}
