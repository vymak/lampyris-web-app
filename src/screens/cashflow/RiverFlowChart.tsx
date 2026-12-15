/*
 * Vertical river (Sankey) chart as SVG (Android: ui/charts/RiverFlowChart.kt): sources merge into a trunk that
 * splits into outflows; the outflow named expandedKey continues below as a cascade of its children. Widths are
 * proportional to the values. Clicking a stream (or its label) selects it, which highlights it and the streams it
 * flows from; clicking it again or empty space clears the selection (hoisted: selectedKey, onStreamSelected).
 *
 * The river fills from the top when revealKey changes (e.g. a new period) and an expanded branch unrolls on its own.
 * Light particles drift down the solid streams while the chart is visible and motion is allowed; they pause after
 * 30 s without the pointer on the chart. The layout maths is in riverFlowLayout.ts.
 *
 * The texts are drawn in the SVG, so give an accessible summary in contentDescription and list the streams elsewhere
 * for screen readers.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  RIVER_METRICS, RIVER_TRUNK_KEY, type RiverLabel, type RiverLayout, type RiverNodeSpec, type RiverRibbon, labelBottom, labelCenterX,
  lineageOf, pointX, ribbonBottomWidth, ribbonHeight, ribbonPath, ribbonTopWidth, riverLabelBudget, riverLayout, streamAt, subBand,
} from './riverFlowLayout';

/**
 * How a stream is filled. SOLID: money that actually flowed (with particles). RESERVED: expected or reserved
 * (translucent with stripes). HATCHED: a shortfall, drawn like an overspent budget.
 */
export type RiverStreamStyle = 'SOLID' | 'RESERVED' | 'HATCHED';

/**
 * One stream. value: positive (the width is proportional to it). label: the name under the stream (one line,
 * ellipsized). valueText: the value line under the name. hatchedFraction: 0..1, the right part drawn with stripes
 * (spending above a budget's limit). children: what it splits into when it is the expanded one.
 */
export interface RiverStream {
  key: string;
  value: number;
  label: string;
  valueText: string;
  color: string;
  style: RiverStreamStyle;
  hatchedFraction: number;
  children: RiverStream[];
}

export interface RiverFlowChartProps {
  sources: RiverStream[];
  outflows: RiverStream[];
  trunkColor: string;
  contentDescription: string;
  trunkLabel?: string | null;
  trunkValueText?: string | null;
  expandedKey?: string | null;
  selectedKey?: string | null;
  onStreamSelected?: (key: string | null) => void;
  /** A new value fills the river again from the top. */
  revealKey?: string;
  flowAnimation?: boolean;
}

const NAME_FONT = { font: '500 12px Roboto, system-ui, sans-serif', letterSpacing: 0.4, lineHeight: 16 };
const VALUE_FONT = { font: '600 14px Roboto, system-ui, sans-serif', letterSpacing: 0.1, lineHeight: 20 };
type Font = typeof NAME_FONT;
const PILL_GAP = 6;
const PARTICLE_SPEED = 36 / 1000; // px per ms
const PARTICLE_IDLE_MS = 30_000;
const REVEAL_MS = 1100;
const UNROLL_MS = 650;
const OVERLAP = 0.75;

// ---- Text measuring ----

let measureContext: CanvasRenderingContext2D | null | undefined;

function textWidth(text: string, f: Font): number {
  if (measureContext === undefined) measureContext = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  if (!measureContext) return text.length * 7;
  measureContext.font = f.font;
  return measureContext.measureText(text).width + f.letterSpacing * text.length;
}

interface MeasuredLine {
  text: string;
  width: number;
}

/** text in one line of at most maxWidth, ellipsized at the end. */
function fitLine(text: string, f: Font, maxWidth: number): MeasuredLine {
  const full = textWidth(text, f);
  if (full <= maxWidth) return { text, width: full };
  const chars = [...text];
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (textWidth(`${chars.slice(0, mid).join('').trimEnd()}…`, f) <= maxWidth) low = mid;
    else high = mid - 1;
  }
  const shown = `${chars.slice(0, low).join('').trimEnd()}…`;
  return { text: shown, width: Math.min(textWidth(shown, f), maxWidth) };
}

/** A measured two-line label (name, value) or one-line pill (name and value side by side). */
interface RiverText {
  name: MeasuredLine | null;
  value: MeasuredLine | null;
}

const stackedWidth = (t: RiverText) => Math.max(t.name?.width ?? 0, t.value?.width ?? 0);
const stackedHeight = (t: RiverText) => (t.name ? NAME_FONT.lineHeight : 0) + (t.value ? VALUE_FONT.lineHeight : 0);
const pillWidth = (t: RiverText) => (t.name?.width ?? 0) + (t.value?.width ?? 0) + (t.name && t.value ? PILL_GAP : 0);
const pillHeight = (t: RiverText) => Math.max(t.name ? NAME_FONT.lineHeight : 0, t.value ? VALUE_FONT.lineHeight : 0);

interface RiverTexts {
  sourceSpecs: RiverNodeSpec[];
  outflowSpecs: RiverNodeSpec[];
  trunkPill: [number, number] | null;
  stacked: Map<string, RiverText>;
  pills: Map<string, RiverText>;
}

function measureRiverTexts(sources: RiverStream[], outflows: RiverStream[], expanded: RiverStream | null, width: number, trunkLabel: string | null, trunkValueText: string | null): RiverTexts {
  const total = Math.max(sources.reduce((a, s) => a + Math.max(s.value, 0), 0), outflows.reduce((a, s) => a + Math.max(s.value, 0), 0));
  const budget = riverLabelBudget(sources.length, outflows.length, expanded && total > 0 ? expanded.value / total : 0, width, RIVER_METRICS);
  const stacked = new Map<string, RiverText>();
  const pills = new Map<string, RiverText>();

  const stackedText = (s: RiverStream, maxWidth: number): RiverText => {
    const w = Math.max(maxWidth, 24);
    const text = { name: s.label ? fitLine(s.label, NAME_FONT, w) : null, value: s.valueText ? fitLine(s.valueText, VALUE_FONT, w) : null };
    stacked.set(s.key, text);
    return text;
  };
  const pillText = (key: string, name: string, value: string): RiverText => {
    const valueLine = value ? fitLine(value, VALUE_FONT, budget.pill) : null;
    const nameWidth = Math.max(budget.pill - (valueLine?.width ?? 0) - PILL_GAP, 24);
    const text = { name: name ? fitLine(name, NAME_FONT, nameWidth) : null, value: valueLine };
    pills.set(key, text);
    return text;
  };
  const spec = (s: RiverStream, maxWidth: number, children: RiverNodeSpec[] = []): RiverNodeSpec => {
    const text = stackedText(s, maxWidth);
    const pill = s === expanded ? pillText(s.key, s.label, s.valueText) : null;
    return {
      key: s.key,
      value: s.value,
      labelWidth: stackedWidth(text),
      labelHeight: stackedHeight(text),
      pillWidth: pill ? pillWidth(pill) : stackedWidth(text),
      pillHeight: pill ? pillHeight(pill) : stackedHeight(text),
      children,
    };
  };

  const sourceSpecs = sources.map((s) => spec(s, budget.source));
  const outflowSpecs = outflows.map((s) => {
    const children = s === expanded ? s.children.map((c, i) => spec(c, i === s.children.length - 1 ? budget.middleChild : budget.sideChild)) : [];
    return spec(s, budget.outflow, children);
  });
  let trunkPill: [number, number] | null = null;
  if (sources.length > 1 && (trunkLabel || trunkValueText)) {
    const text = pillText(RIVER_TRUNK_KEY, trunkLabel ?? '', trunkValueText ?? '');
    trunkPill = [pillWidth(text), pillHeight(text)];
  }
  return { sourceSpecs, outflowSpecs, trunkPill, stacked, pills };
}

// ---- Animation helpers ----

/** Material's FastOutSlowIn: cubic-bezier(0.4, 0, 0.2, 1). */
function fastOutSlowIn(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bx = (t: number) => 3 * (1 - t) * (1 - t) * t * 0.4 + 3 * (1 - t) * t * t * 0.2 + t * t * t;
  const by = (t: number) => 3 * (1 - t) * t * t + t * t * t;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2;
    if (bx(mid) < x) low = mid;
    else high = mid;
  }
  return by((low + high) / 2);
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

/** Deterministic pseudo-random numbers 0..1 for the particles of a ribbon. */
function seededRandom(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    s ^= s >>> 13;
    return (s >>> 0) / 4294967296;
  };
}

function hashString(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return h;
}

interface ParticleSeed {
  ribbon: RiverRibbon;
  lateral: number;
  phase: number;
  radius: number;
}

function particleSeeds(layout: RiverLayout, styleOf: (key: string) => RiverStreamStyle): ParticleSeed[] {
  const seeds: ParticleSeed[] = [];
  for (const r of layout.ribbons) {
    if (styleOf(r.key) !== 'SOLID' || ribbonHeight(r) <= 0) continue;
    const width = (ribbonTopWidth(r) + ribbonBottomWidth(r)) / 2;
    const count = Math.min(Math.max(Math.floor(width / 14), 1), 6);
    const random = seededRandom(hashString(r.key) * 31 + Math.floor(r.yTop));
    for (let i = 0; i < count; i++) seeds.push({ ribbon: r, lateral: 0.15 + random() * 0.7, phase: random(), radius: 1.5 + random() * 0.7 });
  }
  return seeds;
}

// ---- The chart ----

export function RiverFlowChart({
  sources, outflows, trunkColor, contentDescription, trunkLabel = null, trunkValueText = null, expandedKey = null, selectedKey = null,
  onStreamSelected, revealKey = '', flowAnimation = true,
}: RiverFlowChartProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const clipRectRef = useRef<SVGRectElement>(null);
  const particlesRef = useRef<SVGGElement>(null);
  const [width, setWidth] = useState(0);
  const [fontsTick, setFontsTick] = useState(0);

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => setWidth(entries[0].contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Web fonts change the text widths: measure again once they are loaded.
  useEffect(() => {
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (!fonts) return;
    let alive = true;
    void fonts.ready.then(() => alive && setFontsTick((n) => n + 1));
    const onDone = () => setFontsTick((n) => n + 1);
    fonts.addEventListener?.('loadingdone', onDone);
    return () => {
      alive = false;
      fonts.removeEventListener?.('loadingdone', onDone);
    };
  }, []);

  const expanded = outflows.find((o) => o.key === expandedKey && o.children.length > 0) ?? null;
  const texts = useMemo(
    () => (width > 0 ? measureRiverTexts(sources, outflows, expanded, width, trunkLabel, trunkValueText) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sources, outflows, expanded, width, trunkLabel, trunkValueText, fontsTick],
  );
  const layout = useMemo(
    () => (texts ? riverLayout(texts.sourceSpecs, texts.outflowSpecs, expanded?.key ?? null, width, RIVER_METRICS, texts.trunkPill) : null),
    [texts, expanded, width],
  );

  const styles = useMemo(() => {
    const all = [...sources, ...outflows, ...outflows.flatMap((o) => o.children)];
    const colors = new Map(all.map((s) => [s.key, s.color] as const));
    colors.set(RIVER_TRUNK_KEY, trunkColor);
    const style = new Map(all.map((s) => [s.key, s.style] as const));
    const hatched = new Map(all.filter((s) => s.hatchedFraction > 0).map((s) => [s.key, Math.min(Math.max(s.hatchedFraction, 0), 1)] as const));
    return {
      colorOf: (key: string) => colors.get(key) ?? trunkColor,
      styleOf: (key: string): RiverStreamStyle => style.get(key) ?? 'SOLID',
      hatchedOf: (key: string) => hatched.get(key) ?? 0,
    };
  }, [sources, outflows, trunkColor]);

  // Selection emphasis: the selected stream, its lineage half, the rest faint.
  const lineage = useMemo(() => (layout && selectedKey ? new Set(lineageOf(layout, selectedKey)) : null), [layout, selectedKey]);
  const alphaOf = (key: string) => (!selectedKey ? 1 : key === selectedKey ? 1 : lineage?.has(key) ? 0.6 : 0.25);
  const alphaRef = useRef(alphaOf);
  alphaRef.current = alphaOf;

  // ---- Fill and unroll: both only move the clip of the river ----
  const anim = useRef({ reveal: reducedMotion() ? 1 : 0, revealedKey: null as string | null, unroll: 1, shownExpanded: undefined as string | null | undefined });
  const cascadeTop = expanded && layout ? (layout.labels.find((l) => l.key === expanded.key)?.top ?? null) : null;
  const geometry = useRef({ height: 0, cascadeTop: null as number | null });
  geometry.current = { height: layout?.height ?? 0, cascadeTop };
  const [revealDone, setRevealDone] = useState(anim.current.reveal >= 1);

  const applyClip = () => {
    const rect = clipRectRef.current;
    if (!rect) return;
    const { height, cascadeTop: top } = geometry.current;
    const entry = anim.current.reveal * height;
    const unrolled = top !== null ? top + anim.current.unroll * (height - top) : height;
    rect.setAttribute('height', String(Math.max(0, Math.min(entry, unrolled, height)) + 1));
  };
  useLayoutEffect(applyClip);

  const animate = (key: 'reveal' | 'unroll', duration: number, onDone?: () => void) => {
    const start = performance.now();
    const from = anim.current[key];
    let frame = 0;
    const step = (now: number) => {
      const f = Math.min((now - start) / duration, 1);
      anim.current[key] = from + (1 - from) * fastOutSlowIn(f);
      applyClip();
      if (f < 1) frame = requestAnimationFrame(step);
      else onDone?.();
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  };

  // Layout effects: the clip must be reset before the new river is painted, or it flashes in full for a frame.
  useLayoutEffect(() => {
    if (!layout || layout.ribbons.length === 0) return;
    const a = anim.current;
    if (reducedMotion()) {
      a.reveal = 1;
      a.revealedKey = revealKey;
      applyClip();
      setRevealDone(true);
      return;
    }
    if (a.revealedKey !== revealKey) {
      a.revealedKey = revealKey;
      a.reveal = 0;
      applyClip();
      setRevealDone(false);
    }
    if (a.reveal >= 1) return;
    return animate('reveal', REVEAL_MS, () => setRevealDone(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealKey, layout !== null && layout.ribbons.length > 0]);

  useLayoutEffect(() => {
    const a = anim.current;
    const key = expanded?.key ?? null;
    if (a.shownExpanded === undefined) {
      a.shownExpanded = key;
      return;
    }
    if (a.shownExpanded === key) return;
    a.shownExpanded = key;
    if (key !== null && !reducedMotion()) {
      a.unroll = 0;
      applyClip();
      return animate('unroll', UNROLL_MS);
    }
    a.unroll = 1;
    applyClip();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded?.key]);

  // ---- Particles: their own layer, updated every frame without React ----
  const lastPointer = useRef(performance.now());
  const [idle, setIdle] = useState(false);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => setVisible(entries.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');
  useEffect(() => {
    const onChange = () => setPageVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  const particlesOn = flowAnimation && !reducedMotion() && revealDone && !idle && visible && pageVisible && !!layout && layout.ribbons.length > 0;

  useEffect(() => {
    const group = particlesRef.current;
    if (!particlesOn || !group || !layout) return;
    const seeds = particleSeeds(layout, styles.styleOf);
    const circles = seeds.map((s) => {
      const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      c.setAttribute('r', String(s.radius));
      c.setAttribute('fill', '#ffffff');
      group.appendChild(c);
      return c;
    });
    const started = performance.now();
    let frame = 0;
    const step = (now: number) => {
      if (now - Math.max(started, lastPointer.current) > PARTICLE_IDLE_MS) {
        setIdle(true);
        return;
      }
      const alphaOfKey = alphaRef.current;
      seeds.forEach((s, i) => {
        const h = ribbonHeight(s.ribbon);
        const f = ((((now * PARTICLE_SPEED) / h + s.phase) % 1) + 1) % 1;
        const c = circles[i];
        c.setAttribute('cx', pointX(s.ribbon, f, s.lateral).toFixed(2));
        c.setAttribute('cy', (s.ribbon.yTop + h * f).toFixed(2));
        c.setAttribute('opacity', (0.75 * alphaOfKey(s.ribbon.key) * Math.sin(Math.PI * f)).toFixed(3));
      });
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      circles.forEach((c) => c.remove());
    };
  }, [particlesOn, layout, styles]);

  const touch = () => {
    lastPointer.current = performance.now();
    if (idle) setIdle(false);
  };

  const hitAt = (e: { clientX: number; clientY: number }): string | null => {
    const svg = svgRef.current;
    if (!svg || !layout) return null;
    const rect = svg.getBoundingClientRect();
    return streamAt(layout, e.clientX - rect.left, e.clientY - rect.top, 6, RIVER_METRICS.minTouch);
  };

  // ---- Paint ----
  const height = layout?.height ?? 0;
  const ribbons = layout?.ribbons ?? [];
  const patternColors = useMemo(() => {
    const set = new Set<string>();
    for (const r of ribbons) if (styles.styleOf(r.key) !== 'SOLID') set.add(styles.colorOf(r.key));
    return [...set];
  }, [ribbons, styles]);
  const patternId = (color: string) => `${uid}-p${patternColors.indexOf(color)}`;
  const hasHatch = ribbons.some((r) => styles.hatchedOf(r.key) > 0 && r.key === r.bottomKey);
  const s = 7; // stripe spacing
  const stripes = (id: string, color: string) => (
    <pattern key={id} id={id} patternUnits="userSpaceOnUse" width={s} height={s}>
      <path d={`M${-s},${s}L${s},${-s}M0,${s}L${s},0M0,${2 * s}L${2 * s},0`} style={{ stroke: color }} strokeWidth={2} />
    </pattern>
  );

  return (
    <div ref={boxRef} style={{ width: '100%', height, transition: 'height 0.3s ease', overflow: 'hidden' }}>
      {layout && width > 0 ? (
        <svg
          ref={svgRef}
          width={width}
          height={height}
          role="img"
          aria-label={contentDescription}
          style={{ display: 'block', cursor: 'default', touchAction: 'manipulation' }}
          onPointerDown={touch}
          onPointerMove={(e) => {
            touch();
            e.currentTarget.style.cursor = hitAt(e) ? 'pointer' : 'default';
          }}
          onClick={(e) => {
            const hit = hitAt(e);
            onStreamSelected?.(hit === null || hit === selectedKey ? null : hit);
          }}
        >
          <defs>
            <clipPath id={`${uid}-clip`}>
              <rect ref={clipRectRef} x={0} y={0} width={width} height={height} />
            </clipPath>
            {ribbons.map((r, i) => {
              const top = styles.colorOf(r.topKey);
              const bottom = styles.colorOf(r.bottomKey);
              if (top === bottom) return null;
              const end = r.yTop + (r.fade > 0 ? r.fade : ribbonHeight(r));
              return (
                <linearGradient key={i} id={`${uid}-g${i}`} gradientUnits="userSpaceOnUse" x1={0} x2={0} y1={r.yTop} y2={Math.max(end, r.yTop + 1)}>
                  <stop offset={0} style={{ stopColor: top }} />
                  <stop offset={1} style={{ stopColor: bottom }} />
                </linearGradient>
              );
            })}
            {patternColors.map((c) => stripes(patternId(c), c))}
            {hasHatch ? stripes(`${uid}-hatch`, 'var(--on-surface)') : null}
          </defs>
          <g clipPath={`url(#${uid}-clip)`}>
            {ribbons.map((r, i) => {
              const style = styles.styleOf(r.key);
              const top = styles.colorOf(r.topKey);
              const bottom = styles.colorOf(r.bottomKey);
              const fill = top === bottom ? top : `url(#${uid}-g${i})`;
              const d = ribbonPath(r, OVERLAP);
              const hatched = styles.hatchedOf(r.key);
              const capWidth = ribbonBottomWidth(r);
              const cap = RIVER_METRICS.capHeight;
              return (
                <g key={i} style={{ opacity: alphaOf(r.key), transition: 'opacity 220ms' }}>
                  <path d={d} style={{ fill }} fillOpacity={style === 'SOLID' ? 1 : 0.38} />
                  {style !== 'SOLID' ? <path d={d} fill={`url(#${patternId(styles.colorOf(r.key))})`} fillOpacity={0.75} /> : null}
                  {hatched > 0 && r.key === r.bottomKey ? (
                    <path d={ribbonPath(subBand(r, 1 - hatched, 1), OVERLAP)} fill={`url(#${uid}-hatch)`} fillOpacity={0.35} />
                  ) : null}
                  {r.terminal ? (
                    <rect
                      x={r.bottomLeft}
                      y={r.yBottom - cap}
                      width={Math.max(capWidth, 0)}
                      height={cap * 2}
                      rx={Math.min(cap, capWidth / 2)}
                      style={{ fill: bottom }}
                    />
                  ) : null}
                </g>
              );
            })}
            {layout.labels.map((label, i) => (
              <RiverLabelView key={`l${i}`} label={label} text={texts?.pills.get(label.key) ?? texts?.stacked.get(label.key) ?? null} alpha={alphaOf(label.key)} />
            ))}
            <g ref={particlesRef} pointerEvents="none" />
          </g>
        </svg>
      ) : null}
    </div>
  );
}

function RiverLabelView({ label, text, alpha }: { label: RiverLabel; text: RiverText | null; alpha: number }) {
  const cx = labelCenterX(label);
  return (
    <g style={{ opacity: alpha, transition: 'opacity 220ms' }} pointerEvents="none">
      {label.hasLeader ? (
        <line
          x1={label.leaderX}
          y1={label.leaderY}
          x2={cx}
          y2={label.leaderY < label.top ? label.top : labelBottom(label)}
          style={{ stroke: 'var(--outline-variant)' }}
          strokeWidth={1}
        />
      ) : null}
      {text && label.kind === 'STACKED' ? (
        <>
          {text.name ? (
            <text x={cx} y={label.top + NAME_FONT.lineHeight / 2} textAnchor="middle" dominantBaseline="central" className="label-medium" style={{ fill: 'var(--on-surface-variant)' }}>
              {text.name.text}
            </text>
          ) : null}
          {text.value ? (
            <text
              x={cx}
              y={label.top + (text.name ? NAME_FONT.lineHeight : 0) + VALUE_FONT.lineHeight / 2}
              textAnchor="middle"
              dominantBaseline="central"
              className="label-large tnum"
              style={{ fill: 'var(--on-surface)' }}
            >
              {text.value.text}
            </text>
          ) : null}
        </>
      ) : null}
      {text && label.kind === 'PILL' ? <PillView label={label} text={text} /> : null}
    </g>
  );
}

function PillView({ label, text }: { label: RiverLabel; text: RiverText }) {
  const total = pillWidth(text);
  const x = label.left + (label.width - total) / 2;
  const cy = label.top + label.height / 2;
  return (
    <>
      <rect
        x={label.left}
        y={label.top}
        width={label.width}
        height={label.height}
        rx={label.height / 2}
        style={{ fill: 'var(--surface-container-highest)', stroke: 'var(--outline-variant)' }}
        strokeWidth={1}
      />
      {text.name ? (
        <text x={x} y={cy} dominantBaseline="central" className="label-medium" style={{ fill: 'var(--on-surface-variant)' }}>
          {text.name.text}
        </text>
      ) : null}
      {text.value ? (
        <text x={x + (text.name ? text.name.width + PILL_GAP : 0)} y={cy} dominantBaseline="central" className="label-large tnum" style={{ fill: 'var(--on-surface)' }}>
          {text.value.text}
        </text>
      ) : null}
    </>
  );
}
