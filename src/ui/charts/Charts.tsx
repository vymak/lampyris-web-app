/*
 * SVG charts in the style of the Android app's own Compose Canvas charts (ui/charts): LineChart, BarChart,
 * DonutChart, Sparkline and ChartLegend. Values are numbers (chart geometry only); pass formatted money texts
 * through the formatter props. Colors are CSS colors (use the --chart-* tokens).
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatMoneyCompact, formatPercent } from '@/format/money';
import { t } from '@/i18n/i18n';
import { labelStride, monotonePath, niceTicks, shareFractions } from './chartMath';

export const CHART_PALETTE = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-6)', 'var(--chart-7)', 'var(--chart-8)'];
export const CHART_OTHER = 'var(--chart-other)';

/** Width of the element, kept in step with resizes. */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

const AXIS_STYLE = { fontSize: 11, fill: 'var(--on-surface-variant)', fontFeatureSettings: "'tnum' 1" } as const;

export interface LineSeries {
  label: string;
  color: string;
  /** NaN = gap. */
  values: number[];
}

export interface LineChartProps {
  series: LineSeries[];
  xLabels: (index: number) => string;
  tooltipXLabel?: (index: number) => string;
  yLabelFormatter?: (v: number) => string;
  tooltipFormatter?: (v: number) => string;
  showArea?: boolean;
  height?: number;
  emptyText?: string;
}

/** Room for the last label of the x axis (right-aligned) and half of the one before it. */
const LAST_LABEL_GAP = 64;

export function LineChart({ series, xLabels, tooltipXLabel, yLabelFormatter = (v) => formatMoneyCompact(v), tooltipFormatter, showArea = true, height = 200, emptyText }: LineChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gradId = useId();
  const n = Math.max(0, ...series.map((s) => s.values.length));
  const finite = series.flatMap((s) => s.values.filter((v) => Number.isFinite(v)));
  if (n === 0 || finite.length === 0) return <div className="lp-state" style={{ minHeight: height }}><p>{emptyText ?? t('charts_empty')}</p></div>;

  const ticks = niceTicks(Math.min(0, ...finite), Math.max(...finite), 4);
  const yMin = ticks[0];
  const yMax = ticks[ticks.length - 1];
  const labelW = Math.max(...ticks.map((v) => yLabelFormatter(v).length)) * 6.5 + 8;
  const left = labelW;
  const right = 8;
  const top = 8;
  const bottom = 24;
  const plotW = Math.max(10, width - left - right);
  const plotH = height - top - bottom;
  const x = (i: number) => left + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v: number) => top + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;
  const stride = labelStride(plotW / Math.max(1, n - 1), 40, 8);

  const onMove = (clientX: number, rect: DOMRect) => {
    const rel = clientX - rect.left - left;
    const i = Math.round((rel / plotW) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%', height }}>
      {width > 0 ? (
        <svg width={width} height={height} role="img" aria-label={series.map((s) => s.label).join(', ')}
          onMouseMove={(e) => onMove(e.clientX, e.currentTarget.getBoundingClientRect())}
          onMouseLeave={() => setHover(null)}
          onTouchMove={(e) => onMove(e.touches[0].clientX, e.currentTarget.getBoundingClientRect())}
          onTouchEnd={() => setHover(null)}
        >
          <defs>
            {series.map((s, si) => (
              <linearGradient key={si} id={`${gradId}-${si}`} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={s.color} stopOpacity={0.28} />
                <stop offset="100%" stopColor={s.color} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} stroke="var(--outline-variant)" strokeWidth={1} strokeDasharray={v === 0 ? undefined : '3 4'} />
              <text x={left - 6} y={y(v) + 4} textAnchor="end" style={AXIS_STYLE}>{yLabelFormatter(v)}</text>
            </g>
          ))}
          {Array.from({ length: n }, (_, i) => i === n - 1 || (i % stride === 0 && x(n - 1) - x(i) >= LAST_LABEL_GAP) ? (
            <text key={i} x={x(i)} y={height - 6} textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} style={AXIS_STYLE}>{xLabels(i)}</text>
          ) : null)}
          {series.map((s, si) => {
            const segments: { x: number; y: number }[][] = [];
            let cur: { x: number; y: number }[] = [];
            s.values.forEach((v, i) => {
              if (Number.isFinite(v)) cur.push({ x: x(i), y: y(v) });
              else if (cur.length) {
                segments.push(cur);
                cur = [];
              }
            });
            if (cur.length) segments.push(cur);
            return (
              <g key={si}>
                {segments.map((pts, k) => (
                  <g key={k}>
                    {showArea && pts.length > 1 ? (
                      <path d={`${monotonePath(pts)} L${pts[pts.length - 1].x},${y(Math.max(yMin, 0))} L${pts[0].x},${y(Math.max(yMin, 0))} Z`} fill={`url(#${gradId}-${si})`} />
                    ) : null}
                    <path d={monotonePath(pts)} fill="none" stroke={s.color} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
                  </g>
                ))}
              </g>
            );
          })}
          {hover !== null ? (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={top} y2={top + plotH} stroke="var(--outline)" strokeWidth={1} />
              {series.map((s, si) => (Number.isFinite(s.values[hover]) ? <circle key={si} cx={x(hover)} cy={y(s.values[hover])} r={4.5} fill={s.color} stroke="var(--surface-container)" strokeWidth={2} /> : null))}
            </g>
          ) : null}
        </svg>
      ) : null}
      {hover !== null && width > 0 ? (
        <ChartTooltip x={x(hover)} width={width}>
          <div className="label-medium on-surface-variant">{(tooltipXLabel ?? xLabels)(hover)}</div>
          {series.map((s, si) =>
            Number.isFinite(s.values[hover]) ? (
              <div key={si} className="row gap-8 body-small">
                <span style={{ width: 8, height: 8, borderRadius: 4, background: s.color }} />
                <span className="grow">{s.label}</span>
                <span className="tnum" style={{ fontWeight: 600 }}>{(tooltipFormatter ?? yLabelFormatter)(s.values[hover])}</span>
              </div>
            ) : null,
          )}
        </ChartTooltip>
      ) : null}
    </div>
  );
}

function ChartTooltip({ x, width, children }: { x: number; width: number; children: ReactNode }) {
  const w = 180;
  const leftPos = Math.max(0, Math.min(width - w, x - w / 2));
  return (
    <div style={{ position: 'absolute', top: -8, left: leftPos, width: w, pointerEvents: 'none', background: 'var(--surface-container-highest)', borderRadius: 8, padding: '6px 10px', boxShadow: 'var(--elevation-2)', display: 'flex', flexDirection: 'column', gap: 2, zIndex: 2 }}>
      {children}
    </div>
  );
}

export interface BarGroup {
  label: string;
  values: number[];
}

export interface BarChartProps {
  groups: BarGroup[];
  seriesColors: string[];
  seriesLabels: string[];
  yLabelFormatter?: (v: number) => string;
  tooltipFormatter?: (v: number) => string;
  height?: number;
  onGroupSelected?: (index: number | null) => void;
  selectedIndex?: number | null;
  emptyText?: string;
}

export function BarChart({ groups, seriesColors, seriesLabels, yLabelFormatter = (v) => formatMoneyCompact(v), tooltipFormatter, height = 200, onGroupSelected, selectedIndex, emptyText }: BarChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const all = groups.flatMap((g) => g.values).filter(Number.isFinite);
  if (groups.length === 0 || all.every((v) => v === 0)) return <div className="lp-state" style={{ minHeight: height }}><p>{emptyText ?? t('charts_empty')}</p></div>;
  const ticks = niceTicks(Math.min(0, ...all), Math.max(...all), 4);
  const yMin = ticks[0];
  const yMax = ticks[ticks.length - 1];
  const labelW = Math.max(...ticks.map((v) => yLabelFormatter(v).length)) * 6.5 + 8;
  const left = labelW;
  const right = 4;
  const top = 8;
  const bottom = 24;
  const plotW = Math.max(10, width - left - right);
  const plotH = height - top - bottom;
  const slot = plotW / groups.length;
  const nSeries = Math.max(1, ...groups.map((g) => g.values.length));
  const groupW = Math.min(slot * 0.7, nSeries * 22);
  const barW = groupW / nSeries - (nSeries > 1 ? 2 : 0);
  const y = (v: number) => top + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;
  const active = hover ?? selectedIndex ?? null;
  const stride = labelStride(slot, 32, 6);

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%', height }}>
      {width > 0 ? (
        <svg width={width} height={height} role="img" aria-label={seriesLabels.join(', ')} onMouseLeave={() => setHover(null)}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} stroke="var(--outline-variant)" strokeDasharray={v === 0 ? undefined : '3 4'} />
              <text x={left - 6} y={y(v) + 4} textAnchor="end" style={AXIS_STYLE}>{yLabelFormatter(v)}</text>
            </g>
          ))}
          {groups.map((g, gi) => {
            const gx = left + gi * slot + (slot - groupW) / 2;
            const dim = active !== null && active !== gi;
            return (
              <g key={gi} opacity={dim ? 0.45 : 1} style={{ cursor: onGroupSelected ? 'pointer' : undefined }}
                onMouseEnter={() => setHover(gi)}
                onClick={() => onGroupSelected?.(selectedIndex === gi ? null : gi)}
              >
                <rect x={left + gi * slot} y={top} width={slot} height={plotH} fill="transparent" />
                {g.values.map((v, si) => {
                  const y0 = y(Math.max(0, yMin));
                  const y1 = y(v);
                  const h = Math.abs(y0 - y1);
                  return <rect key={si} x={gx + si * (barW + 2)} y={Math.min(y0, y1)} width={Math.max(1, barW)} height={Math.max(v === 0 ? 0 : 1, h)} rx={Math.min(4, barW / 2)} fill={seriesColors[si % seriesColors.length]} />;
                })}
                {gi % stride === 0 ? <text x={left + gi * slot + slot / 2} y={height - 6} textAnchor="middle" style={AXIS_STYLE}>{g.label}</text> : null}
              </g>
            );
          })}
        </svg>
      ) : null}
      {active !== null && width > 0 && groups[active] ? (
        <ChartTooltip x={left + active * slot + slot / 2} width={width}>
          <div className="label-medium on-surface-variant">{groups[active].label}</div>
          {groups[active].values.map((v, si) => (
            <div key={si} className="row gap-8 body-small">
              <span style={{ width: 8, height: 8, borderRadius: 4, background: seriesColors[si % seriesColors.length] }} />
              <span className="grow">{seriesLabels[si]}</span>
              <span className="tnum" style={{ fontWeight: 600 }}>{(tooltipFormatter ?? yLabelFormatter)(v)}</span>
            </div>
          ))}
        </ChartTooltip>
      ) : null}
    </div>
  );
}

export interface DonutSlice {
  label: string;
  value: number;
  color: string;
}

export interface DonutChartProps {
  slices: DonutSlice[];
  size?: number;
  thickness?: number;
  selectedIndex?: number | null;
  onSliceSelected?: (index: number | null) => void;
  /** Content in the hole; gets the selected index. */
  center?: (selected: number | null) => ReactNode;
  gapDegrees?: number;
}

function arcPath(cx: number, cy: number, r: number, start: number, end: number): string {
  const toXY = (a: number) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  const [x0, y0] = toXY(start);
  const [x1, y1] = toXY(end);
  const large = end - start > Math.PI ? 1 : 0;
  return `M${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1}`;
}

export function DonutChart({ slices, size = 200, thickness = 28, selectedIndex = null, onSliceSelected, center, gapDegrees = 2 }: DonutChartProps) {
  const total = slices.reduce((a, s) => a + Math.max(0, s.value), 0);
  const r = (size - thickness) / 2 - 4;
  const c = size / 2;
  const arcs = useMemo(() => {
    const out: { start: number; end: number }[] = [];
    let angle = 0;
    const gap = slices.filter((s) => s.value > 0).length > 1 ? (gapDegrees * Math.PI) / 180 : 0;
    for (const s of slices) {
      const sweep = total > 0 ? (Math.max(0, s.value) / total) * Math.PI * 2 : 0;
      out.push({ start: angle + gap / 2, end: angle + Math.max(gap / 2, sweep - gap / 2) });
      angle += sweep;
    }
    return out;
  }, [slices, total, gapDegrees]);
  return (
    <div style={{ position: 'relative', width: size, height: size, flex: '0 0 auto' }}>
      <svg width={size} height={size} role="img" aria-label={slices.map((s) => s.label).join(', ')}>
        <circle cx={c} cy={c} r={r} fill="none" stroke="var(--surface-container-highest)" strokeWidth={thickness} />
        {total > 0
          ? slices.map((s, i) => {
              if (s.value <= 0) return null;
              const a = arcs[i];
              const selected = selectedIndex === i;
              const full = slices.filter((x) => x.value > 0).length === 1;
              return full ? (
                <circle key={i} cx={c} cy={c} r={r} fill="none" stroke={s.color} strokeWidth={thickness} />
              ) : (
                <path key={i} d={arcPath(c, c, r, a.start, a.end)} fill="none" stroke={s.color} strokeWidth={selected ? thickness + 6 : thickness}
                  opacity={selectedIndex !== null && !selected ? 0.4 : 1} style={{ cursor: onSliceSelected ? 'pointer' : undefined, transition: 'opacity 0.2s, stroke-width 0.2s' }}
                  onClick={() => onSliceSelected?.(selected ? null : i)}
                >
                  <title>{s.label}</title>
                </path>
              );
            })
          : null}
      </svg>
      {center ? <div style={{ position: 'absolute', inset: thickness + 4, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', pointerEvents: 'none' }}>{center(selectedIndex)}</div> : null}
    </div>
  );
}

export interface LegendItem {
  label: string;
  color: string;
  valueText?: string;
  share?: number;
}

/** Legend rows: dot, label, share, value; clicking selects the slice. */
export function ChartLegend({ items, selectedIndex = null, onItemClick }: { items: LegendItem[]; selectedIndex?: number | null; onItemClick?: (i: number) => void }) {
  return (
    <div className="stack" style={{ gap: 2 }}>
      {items.map((item, i) => {
        const selected = selectedIndex === i;
        const content = (
          <>
            <span style={{ width: 10, height: 10, borderRadius: 5, background: item.color, flex: '0 0 auto' }} />
            <span className="grow ellipsis body-medium" style={{ fontWeight: selected ? 600 : 400 }}>{item.label}</span>
            {item.share !== undefined ? <span className="body-small on-surface-variant tnum">{item.share > 0 && item.share < 0.005 ? `< ${formatPercent(1)}` : formatPercent(item.share * 100)}</span> : null}
            {item.valueText ? <span className="body-medium tnum" style={{ fontWeight: 600, minWidth: 0 }}>{item.valueText}</span> : null}
          </>
        );
        const style = { padding: '6px 8px', borderRadius: 8, background: selected ? 'var(--surface-container-high)' : undefined, opacity: selectedIndex !== null && !selected ? 0.6 : 1 };
        return onItemClick ? (
          <button key={i} type="button" className="row gap-12" style={{ ...style, border: 0, color: 'inherit', cursor: 'pointer', textAlign: 'left', width: '100%', background: style.background ?? 'none' }} onClick={() => onItemClick(i)}>
            {content}
          </button>
        ) : (
          <div key={i} className="row gap-12" style={style}>
            {content}
          </div>
        );
      })}
    </div>
  );
}

export { shareFractions };

export function Sparkline({ values, color, height = 64, fill = true, showEndDot = true, label }: { values: number[]; color: string; height?: number; fill?: boolean; showEndDot?: boolean; label?: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const gradId = useId();
  const finite = values.filter(Number.isFinite);
  const min = Math.min(...finite);
  const max = Math.max(...finite);
  const pad = 6;
  const pts = values
    .map((v, i) => (Number.isFinite(v) ? { x: pad + (values.length === 1 ? 0 : (i / (values.length - 1)) * (width - pad * 2)), y: pad + (max === min ? (height - pad * 2) / 2 : (1 - (v - min) / (max - min)) * (height - pad * 2)) } : null))
    .filter((p): p is { x: number; y: number } => p !== null);
  return (
    <div ref={ref} style={{ width: '100%', height }} role={label ? 'img' : undefined} aria-label={label}>
      {width > 0 && pts.length > 1 ? (
        <svg width={width} height={height} aria-hidden>
          <defs>
            <linearGradient id={gradId} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.35} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          {fill ? <path d={`${monotonePath(pts)} L${pts[pts.length - 1].x},${height} L${pts[0].x},${height} Z`} fill={`url(#${gradId})`} /> : null}
          <path d={monotonePath(pts)} fill="none" stroke={color} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
          {showEndDot ? (
            <>
              <circle cx={pts[pts.length - 1].x} cy={pts[pts.length - 1].y} r={7} fill={color} opacity={0.25} />
              <circle cx={pts[pts.length - 1].x} cy={pts[pts.length - 1].y} r={4} fill={color} />
            </>
          ) : null}
        </svg>
      ) : null}
    </div>
  );
}
