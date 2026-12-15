/*
 * Pure layout of the vertical river (Sankey) chart (Android: ui/charts/RiverFlowLayout.kt): no React, pixels as
 * numbers, unit-tested with vitest.
 *
 * Bands from the top: source labels, the merge of the sources (when there is more than one), the trunk, the split
 * into the outflows, their labels and, when an outflow is expanded, its cascade: the expanded stream bends to the
 * centre, passes a pill with its label and its children peel off one per row, alternately to the left and the right
 * (the last one flows straight on). Every stream is one or more ribbons: bands between two cubic edges with vertical
 * tangents at both ends, so the river always flows downwards.
 */

/** Key of the trunk (the merged income) in a RiverLayout. */
export const RIVER_TRUNK_KEY = '\u0000trunk';

/**
 * The cascade of an expanded stream is at least this part of the trunk wide: below its pill the branch is magnified
 * (its children stay in proportion to each other), so small branches stay readable.
 */
export const RIVER_CASCADE_MIN_FRACTION = 0.7;

/**
 * A stream to lay out.
 *
 * value: positive; non-positive or non-finite values get the minimum width. labelWidth: width of its two-line label
 * (name, value), already limited by riverLabelBudget. pillWidth: width of its one-line label pill, used when the
 * stream is expanded. children: the streams it splits into when expanded (summing to value).
 */
export interface RiverNodeSpec {
  key: string;
  value: number;
  labelWidth: number;
  labelHeight: number;
  pillWidth?: number;
  pillHeight?: number;
  children?: RiverNodeSpec[];
}

/** Sizes in pixels (see RiverFlowChart for the values). */
export interface RiverMetrics {
  padding: number;
  verticalPadding: number;
  seam: number;
  minStream: number;
  maxTrunkFraction: number;
  maxTrunk: number;
  mergeHeight: number;
  trunkHeight: number;
  splitHeight: number;
  bendHeight: number;
  cascadeStep: number;
  nodeGap: number;
  labelGap: number;
  labelRowGap: number;
  capHeight: number;
  pillPaddingH: number;
  pillPaddingV: number;
  pillMargin: number;
  minTouch: number;
}

/** The sizes of the Android chart (dp = CSS px). */
export const RIVER_METRICS: RiverMetrics = {
  padding: 8,
  verticalPadding: 8,
  seam: 2,
  minStream: 3,
  maxTrunkFraction: 0.42,
  maxTrunk: 200,
  mergeHeight: 56,
  trunkHeight: 20,
  splitHeight: 88,
  bendHeight: 44,
  cascadeStep: 52,
  nodeGap: 8,
  labelGap: 6,
  labelRowGap: 6,
  capHeight: 4,
  pillPaddingH: 12,
  pillPaddingV: 6,
  pillMargin: 10,
  minTouch: 48,
};

/**
 * One band of a stream. Edges run from (topLeft, topRight) at yTop to (bottomLeft, bottomRight) at yBottom; curved
 * edges are cubic Béziers with vertical tangents (x follows smoothstep), straight ones are straight. The fill goes
 * from the colour of topKey to the colour of bottomKey over fade pixels from the top (0 = the whole height).
 */
export interface RiverRibbon {
  key: string;
  topKey: string;
  bottomKey: string;
  yTop: number;
  yBottom: number;
  topLeft: number;
  topRight: number;
  bottomLeft: number;
  bottomRight: number;
  curved: boolean;
  terminal: boolean;
  fade: number;
}

export const ribbonHeight = (r: RiverRibbon) => r.yBottom - r.yTop;
export const ribbonTopWidth = (r: RiverRibbon) => r.topRight - r.topLeft;
export const ribbonBottomWidth = (r: RiverRibbon) => r.bottomRight - r.bottomLeft;

/** STACKED: name above value, under (or above) the end of a stream. PILL: one line in a rounded pill over the stream. */
export type RiverLabelKind = 'STACKED' | 'PILL';

/**
 * A label rectangle. hasLeader draws a thin line from (leaderX, leaderY) (the end of the stream) to the label, used
 * for the second row of staggered labels.
 */
export interface RiverLabel {
  key: string;
  kind: RiverLabelKind;
  left: number;
  top: number;
  width: number;
  height: number;
  hasLeader: boolean;
  leaderX: number;
  leaderY: number;
}

export const labelRight = (l: RiverLabel) => l.left + l.width;
export const labelBottom = (l: RiverLabel) => l.top + l.height;
export const labelCenterX = (l: RiverLabel) => l.left + l.width / 2;

/** The laid-out river. parents maps a stream to the one it flows from (outflows and sources to the trunk). */
export interface RiverLayout {
  width: number;
  height: number;
  ribbons: RiverRibbon[];
  labels: RiverLabel[];
  parents: Map<string, string>;
}

export const isEmptyLayout = (layout: RiverLayout) => layout.ribbons.length === 0;

/** Maximum label widths per group, so the caller can measure (and ellipsize) the texts before the layout. */
export interface RiverLabelBudget {
  source: number;
  outflow: number;
  sideChild: number;
  middleChild: number;
  pill: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Maths

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 3t² − 2t³: the x progress of a ribbon edge at curve parameter t. */
export function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/** The y progress of a ribbon edge at curve parameter t: 1.5t − 1.5t² + t³ (strictly increasing). */
export function ribbonProgress(t: number): number {
  return 1.5 * t - 1.5 * t * t + t * t * t;
}

/** The curve parameter where ribbonProgress equals fraction (0..1): Newton steps, bisection as a fallback. */
export function ribbonParamAt(fraction: number): number {
  const f = clamp(fraction, 0, 1);
  if (f <= 0) return 0;
  if (f >= 1) return 1;
  let t = f;
  for (let i = 0; i < 6; i++) {
    const derivative = 1.5 - 3 * t + 3 * t * t;
    t = clamp(t - (ribbonProgress(t) - f) / derivative, 0, 1);
  }
  if (Math.abs(ribbonProgress(t) - f) < 1e-4) return t;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (low + high) / 2;
    if (ribbonProgress(mid) < f) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

/** Left and right edge of the ribbon at y, or null outside its height. */
export function edgesAt(r: RiverRibbon, y: number): [number, number] | null {
  if (y < r.yTop || y > r.yBottom) return null;
  const height = ribbonHeight(r);
  if (!r.curved || height <= 0) {
    const fraction = height <= 0 ? 0 : (y - r.yTop) / height;
    return [r.topLeft + (r.bottomLeft - r.topLeft) * fraction, r.topRight + (r.bottomRight - r.topRight) * fraction];
  }
  const s = smoothstep(ribbonParamAt((y - r.yTop) / height));
  return [r.topLeft + (r.bottomLeft - r.topLeft) * s, r.topRight + (r.bottomRight - r.topRight) * s];
}

/**
 * The x of a point fraction of the way down the ribbon (0..1 of its height) and lateral of the way across it
 * (0 = left edge), for the particles drawn every frame.
 */
export function pointX(r: RiverRibbon, fraction: number, lateral: number): number {
  const s = r.curved && ribbonHeight(r) > 0 ? smoothstep(ribbonParamAt(fraction)) : clamp(fraction, 0, 1);
  const left = r.topLeft + (r.bottomLeft - r.topLeft) * s;
  const right = r.topRight + (r.bottomRight - r.topRight) * s;
  return left + (right - left) * lateral;
}

/** The ribbon's sub-band between from and to (fractions of its width, 0 = left edge). */
export function subBand(r: RiverRibbon, from: number, to: number): RiverRibbon {
  const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
  return {
    ...r,
    topLeft: lerp(r.topLeft, r.topRight, from),
    topRight: lerp(r.topLeft, r.topRight, to),
    bottomLeft: lerp(r.bottomLeft, r.bottomRight, from),
    bottomRight: lerp(r.bottomLeft, r.bottomRight, to),
  };
}

const safe = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Widths of streams sharing parentWidth in proportion to values, none narrower than minWidth (when they fit): the
 * streams held at the minimum are taken out and the rest share what is left, so the widths always add up to
 * parentWidth.
 */
export function streamWidths(values: number[], parentWidth: number, minWidth: number): number[] {
  const n = values.length;
  if (n === 0) return [];
  const parent = Math.max(parentWidth, 0);
  const safeValues = values.map(safe);
  const floor = Math.min(minWidth, parent / n);
  const fixed = safeValues.map((v) => v <= 0);
  const result = new Array<number>(n).fill(0);
  for (;;) {
    const fixedCount = fixed.filter(Boolean).length;
    if (fixedCount === n) return result.map(() => parent / n);
    let freeTotal = 0;
    for (let i = 0; i < n; i++) if (!fixed[i]) freeTotal += safeValues[i];
    const remaining = parent - floor * fixedCount;
    let changed = false;
    for (let i = 0; i < n; i++) {
      if (fixed[i]) {
        result[i] = floor;
      } else {
        const width = (safeValues[i] / freeTotal) * remaining;
        if (width < floor) {
          fixed[i] = true;
          changed = true;
        }
        result[i] = width;
      }
    }
    if (!changed) return result;
  }
}

/**
 * Centres for items that would like to sit at desired (ascending) inside minX..maxX without crowding: neighbours keep
 * at least near (index i = distance between i − 1 and i) and items two apart at least far (used by staggered labels).
 * Items keep halves (half extents) inside the bounds. When they cannot all fit, the positions are squeezed evenly
 * into the bounds.
 */
export function spreadCenters(desired: number[], halves: number[], near: number[], far: number[] | null, minX: number, maxX: number): number[] {
  const n = desired.length;
  if (n === 0) return [];
  const x = new Array<number>(n).fill(0);
  const forward = (start: number[]) => {
    for (let i = 0; i < n; i++) {
      let value = Math.max(start[i], minX + halves[i]);
      if (i >= 1) value = Math.max(value, x[i - 1] + near[i]);
      if (i >= 2 && far) value = Math.max(value, x[i - 2] + far[i]);
      x[i] = value;
    }
  };
  forward(desired);
  for (let i = n - 1; i >= 0; i--) {
    let value = Math.min(x[i], maxX - halves[i]);
    if (i <= n - 2) value = Math.min(value, x[i + 1] - near[i + 1]);
    if (i <= n - 3 && far) value = Math.min(value, x[i + 2] - far[i + 2]);
    x[i] = value;
  }
  if (x[0] < minX + halves[0] - 0.5) {
    // Not enough room: pack from the left, then squeeze into the bounds.
    forward(halves.map((h) => minX + h));
    const first = minX + halves[0];
    const last = maxX - halves[n - 1];
    const span = x[n - 1] - x[0];
    if (span > 0 && x[n - 1] > last) {
      const scale = Math.max((last - first) / span, 0);
      const origin = x[0];
      for (let i = 0; i < n; i++) x[i] = first + (x[i] - origin) * scale;
    }
  }
  return x;
}

/** Splits left..left + Σwidths into adjacent slots, inset by half a seam where a neighbour touches. */
function slots(left: number, widths: number[], seam: number): [number, number][] {
  let cursor = left;
  const n = widths.length;
  return widths.map((width, i) => {
    let a = cursor;
    let b = cursor + width;
    cursor = b;
    const inset = seam / 2;
    if (b - a > seam + 1) {
      if (i > 0) a += inset;
      if (i < n - 1) b -= inset;
    }
    return [a, b];
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Layout

/** Width of the trunk for a chart width pixels wide. */
export function riverTrunkWidth(width: number, metrics: RiverMetrics): number {
  return Math.max(Math.min((width - 2 * metrics.padding) * metrics.maxTrunkFraction, metrics.maxTrunk), 0);
}

/** Label width limits for a river with these counts; expandedShare = expanded value / total (0 when none). */
export function riverLabelBudget(sourceCount: number, outflowCount: number, expandedShare: number, width: number, metrics: RiverMetrics): RiverLabelBudget {
  const usable = Math.max(width - 2 * metrics.padding, 0);
  const row = (count: number) => (count <= 1 ? usable * 0.8 : Math.min((2 * usable) / count - metrics.nodeGap, usable * 0.7));
  const trunk = riverTrunkWidth(width, metrics);
  const column = expandedShare > 0 ? Math.max(trunk * clamp(expandedShare, 0, 1), trunk * RIVER_CASCADE_MIN_FRACTION) : 0;
  return {
    source: Math.max(row(sourceCount), 0),
    outflow: Math.max(row(outflowCount), 0),
    sideChild: Math.max((usable - column) / 2 - metrics.nodeGap, 0),
    middleChild: usable * 0.7,
    pill: Math.max(usable * 0.8 - 2 * metrics.pillPaddingH, 0),
  };
}

/** Where a row of stream ends goes: centres, label row per end (0 = next to the stream) and the number of rows. */
interface RowPlacement {
  centers: number[];
  rows: number[];
  rowCount: number;
}

function placeRow(widths: number[], labels: RiverNodeSpec[], desired: number[], minX: number, maxX: number, gap: number, labelled: (i: number) => boolean): RowPlacement {
  const n = widths.length;
  const labelWidths = widths.map((_, i) => (labelled(i) ? labels[i].labelWidth : 0));
  const cells = widths.map((w, i) => Math.max(w, labelWidths[i]));
  const single = cells.reduce((a, b) => a + b, 0) + gap * (n - 1) <= maxX - minX;
  const halves = widths.map((w, i) => Math.max(w, Math.min(labelWidths[i], maxX - minX)) / 2);
  if (single || n <= 1) {
    const near = widths.map((_, i) => (i === 0 ? 0 : (cells[i - 1] + cells[i]) / 2 + gap));
    return { centers: spreadCenters(desired, halves, near, null, minX, maxX), rows: new Array<number>(n).fill(0), rowCount: 1 };
  }
  const near = widths.map((_, i) =>
    i === 0 ? 0 : Math.max((widths[i - 1] + widths[i]) / 2, Math.max(labelWidths[i - 1], labelWidths[i]) / 2) + gap,
  );
  const far = widths.map((_, i) => (i < 2 ? 0 : (labelWidths[i - 2] + labelWidths[i]) / 2 + gap));
  const stream = widths.map((w) => w / 2);
  return { centers: spreadCenters(desired, stream, near, far, minX, maxX), rows: widths.map((_, i) => i % 2), rowCount: 2 };
}

/** A label centred at centerX, kept inside minX..maxX. */
function centeredLabel(spec: RiverNodeSpec, centerX: number, top: number, minX: number, maxX: number, leader: [number, number] | null = null): RiverLabel {
  const width = Math.min(spec.labelWidth, maxX - minX);
  const left = clamp(centerX - width / 2, minX, Math.max(maxX - width, minX));
  return {
    key: spec.key,
    kind: 'STACKED',
    left,
    top,
    width,
    height: spec.labelHeight,
    hasLeader: leader !== null,
    leaderX: leader?.[0] ?? 0,
    leaderY: leader?.[1] ?? 0,
  };
}

function ribbon(r: Omit<RiverRibbon, 'fade'> & { fade?: number }): RiverRibbon {
  return { fade: 0, ...r };
}

/**
 * Lays out the river. sources tile the top of the trunk, outflows its bottom; expandedKey names the outflow whose
 * children are shown as a cascade (ignored when it has no children). trunkPill is the size of the trunk's label pill
 * (drawn only when there is more than one source), or null for none.
 */
export function riverLayout(
  sources: RiverNodeSpec[],
  outflows: RiverNodeSpec[],
  expandedKey: string | null,
  width: number,
  metrics: RiverMetrics,
  trunkPill: [number, number] | null = null,
): RiverLayout {
  const sourceTotal = sources.reduce((a, s) => a + safe(s.value), 0);
  const outflowTotal = outflows.reduce((a, s) => a + safe(s.value), 0);
  if (sourceTotal <= 0 || outflowTotal <= 0 || width <= 2 * metrics.padding) {
    return { width, height: 0, ribbons: [], labels: [], parents: new Map() };
  }
  const m = metrics;
  const minX = m.padding;
  const maxX = width - m.padding;
  const cx = width / 2;
  const trunkWidth = riverTrunkWidth(width, m);
  const trunkLeft = cx - trunkWidth / 2;
  const ribbons: RiverRibbon[] = [];
  const labels: RiverLabel[] = [];
  const parents = new Map<string, string>();

  // ---- Sources and their labels (above) ----
  const sourceWidths = streamWidths(sources.map((s) => s.value), trunkWidth, m.minStream);
  const sourceSlots = slots(trunkLeft, sourceWidths, m.seam);
  const multiSource = sources.length > 1;
  const sourceEndWidths = sourceSlots.map(([a, b]) => b - a);
  const sourcePlacement: RowPlacement = multiSource
    ? placeRow(sourceEndWidths, sources, sources.map((_, i) => minX + ((maxX - minX) * (i + 0.5)) / sources.length), minX, maxX, m.nodeGap, () => true)
    : { centers: [cx], rows: [0], rowCount: 1 };
  const rowHeights = Array.from({ length: sourcePlacement.rowCount }, (_, row) => {
    let h = 0;
    sources.forEach((s, i) => {
      if (sourcePlacement.rows[i] === row) h = Math.max(h, s.labelHeight);
    });
    return h;
  });
  const sourceLabelsHeight = rowHeights.reduce((a, b) => a + b, 0) + m.labelRowGap * (sourcePlacement.rowCount - 1);
  const sourceTop = m.verticalPadding + sourceLabelsHeight + m.labelGap;
  sources.forEach((spec, i) => {
    parents.set(spec.key, RIVER_TRUNK_KEY);
    const row = sourcePlacement.rows[i];
    // Row 0 sits right above the streams, row 1 above it.
    const bottom = sourceTop - m.labelGap - (row === 1 ? rowHeights[0] + m.labelRowGap : 0);
    const center = sourcePlacement.centers[i];
    labels.push(centeredLabel(spec, center, bottom - spec.labelHeight, minX, maxX, row === 1 ? [center, sourceTop - m.capHeight] : null));
  });

  // ---- Merge and trunk ----
  const mergeBottom = multiSource ? sourceTop + m.mergeHeight : sourceTop;
  if (multiSource) {
    sources.forEach((spec, i) => {
      const [a, b] = sourceSlots[i];
      const half = (b - a) / 2;
      const center = sourcePlacement.centers[i];
      ribbons.push(
        ribbon({
          key: spec.key, topKey: spec.key, bottomKey: RIVER_TRUNK_KEY, yTop: sourceTop, yBottom: mergeBottom,
          topLeft: center - half, topRight: center + half, bottomLeft: a, bottomRight: b, curved: true, terminal: false,
        }),
      );
    });
  }
  const pill = multiSource ? trunkPill : null;
  const trunkHeight = pill ? Math.max(m.trunkHeight, pill[1] + 2 * m.pillPaddingV + 2 * m.pillMargin) : m.trunkHeight;
  const trunkBottom = mergeBottom + trunkHeight;
  if (multiSource) {
    ribbons.push(
      ribbon({
        key: RIVER_TRUNK_KEY, topKey: RIVER_TRUNK_KEY, bottomKey: RIVER_TRUNK_KEY, yTop: mergeBottom, yBottom: trunkBottom,
        topLeft: trunkLeft, topRight: trunkLeft + trunkWidth, bottomLeft: trunkLeft, bottomRight: trunkLeft + trunkWidth, curved: false, terminal: false,
      }),
    );
  } else {
    // One source: it is the trunk.
    const spec = sources[0];
    ribbons.push(
      ribbon({
        key: spec.key, topKey: spec.key, bottomKey: RIVER_TRUNK_KEY, yTop: sourceTop, yBottom: trunkBottom,
        topLeft: trunkLeft, topRight: trunkLeft + trunkWidth, bottomLeft: trunkLeft, bottomRight: trunkLeft + trunkWidth, curved: false, terminal: false,
      }),
    );
  }
  if (pill) {
    const pillWidth = Math.min(pill[0] + 2 * m.pillPaddingH, maxX - minX);
    const pillHeight = pill[1] + 2 * m.pillPaddingV;
    labels.push({
      key: RIVER_TRUNK_KEY, kind: 'PILL', left: cx - pillWidth / 2, top: mergeBottom + (trunkHeight - pillHeight) / 2,
      width: pillWidth, height: pillHeight, hasLeader: false, leaderX: 0, leaderY: 0,
    });
  }

  // ---- Split into the outflows ----
  const expanded = outflows.find((o) => o.key === expandedKey && (o.children?.length ?? 0) > 0) ?? null;
  const outWidths = streamWidths(outflows.map((o) => o.value), trunkWidth, m.minStream);
  const outSlots = slots(trunkLeft, outWidths, m.seam);
  const outEndWidths = outSlots.map(([a, b]) => b - a);
  const outDesired = outflows.map((_, i) => minX + ((maxX - minX) * (i + 0.5)) / outflows.length);
  const outPlacement = placeRow(outEndWidths, outflows, outDesired, minX, maxX, m.nodeGap, (i) => outflows[i] !== expanded);
  const splitBottom = trunkBottom + m.splitHeight;
  const outRowHeights = Array.from({ length: outPlacement.rowCount }, (_, row) => {
    let h = 0;
    outflows.forEach((o, i) => {
      if (outPlacement.rows[i] === row && o !== expanded) h = Math.max(h, o.labelHeight);
    });
    return h;
  });
  const labelsTop = splitBottom + m.capHeight + m.labelGap;
  const labelsBottom = labelsTop + outRowHeights.reduce((a, b) => a + b, 0) + m.labelRowGap * (outPlacement.rowCount - 1);
  outflows.forEach((spec, i) => {
    parents.set(spec.key, RIVER_TRUNK_KEY);
    const [a, b] = outSlots[i];
    const half = (b - a) / 2;
    const center = outPlacement.centers[i];
    ribbons.push(
      ribbon({
        key: spec.key, topKey: RIVER_TRUNK_KEY, bottomKey: spec.key, yTop: trunkBottom, yBottom: splitBottom,
        topLeft: a, topRight: b, bottomLeft: center - half, bottomRight: center + half, curved: true, terminal: spec !== expanded,
      }),
    );
    if (spec !== expanded) {
      const row = outPlacement.rows[i];
      const top = labelsTop + (row === 1 ? outRowHeights[0] + m.labelRowGap : 0);
      labels.push(centeredLabel(spec, center, top, minX, maxX, row === 1 ? [center, splitBottom + m.capHeight] : null));
    }
  });

  let bottom = labelsBottom;
  if (expanded) {
    const index = outflows.indexOf(expanded);
    const streamHalf = outEndWidths[index] / 2;
    bottom = layoutCascade({
      expanded,
      endCenter: outPlacement.centers[index],
      streamWidth: streamHalf * 2,
      cascadeWidth: Math.max(streamHalf * 2, trunkWidth * RIVER_CASCADE_MIN_FRACTION),
      yStart: splitBottom,
      yLabelsBottom: labelsBottom,
      cx,
      minX,
      maxX,
      metrics: m,
      ribbons,
      labels,
      parents,
    });
  }

  return { width, height: bottom + m.verticalPadding, ribbons, labels, parents };
}

/** The expanded stream: pass-through, bend to the centre (widening to cascadeWidth), pill and the peeling children. Returns the bottom. */
function layoutCascade(p: {
  expanded: RiverNodeSpec;
  endCenter: number;
  streamWidth: number;
  cascadeWidth: number;
  yStart: number;
  yLabelsBottom: number;
  cx: number;
  minX: number;
  maxX: number;
  metrics: RiverMetrics;
  ribbons: RiverRibbon[];
  labels: RiverLabel[];
  parents: Map<string, string>;
}): number {
  const { expanded, endCenter, cx, minX, maxX, ribbons, labels, parents } = p;
  const m = p.metrics;
  const key = expanded.key;
  const half = p.streamWidth / 2;
  // Straight through the outflow labels, then bend to the centre.
  ribbons.push(
    ribbon({
      key, topKey: key, bottomKey: key, yTop: p.yStart, yBottom: p.yLabelsBottom,
      topLeft: endCenter - half, topRight: endCenter + half, bottomLeft: endCenter - half, bottomRight: endCenter + half, curved: false, terminal: false,
    }),
  );
  const bendBottom = p.yLabelsBottom + m.bendHeight;
  const wide = p.cascadeWidth / 2;
  ribbons.push(
    ribbon({
      key, topKey: key, bottomKey: key, yTop: p.yLabelsBottom, yBottom: bendBottom,
      topLeft: endCenter - half, topRight: endCenter + half, bottomLeft: cx - wide, bottomRight: cx + wide,
      curved: Math.abs(endCenter - cx) > 0.5 || Math.abs(wide - half) > 0.5, terminal: false,
    }),
  );
  // The pill with the expanded stream's label.
  const pillWidth = Math.min((expanded.pillWidth ?? expanded.labelWidth) + 2 * m.pillPaddingH, maxX - minX);
  const pillHeight = (expanded.pillHeight ?? expanded.labelHeight) + 2 * m.pillPaddingV;
  const pillTop = bendBottom + m.pillMargin;
  const columnTop = pillTop + pillHeight + m.pillMargin;
  ribbons.push(
    ribbon({
      key, topKey: key, bottomKey: key, yTop: bendBottom, yBottom: columnTop,
      topLeft: cx - wide, topRight: cx + wide, bottomLeft: cx - wide, bottomRight: cx + wide, curved: false, terminal: false,
    }),
  );
  labels.push({ key, kind: 'PILL', left: cx - pillWidth / 2, top: pillTop, width: pillWidth, height: pillHeight, hasLeader: false, leaderX: 0, leaderY: 0 });

  // Children: the first ones peel off alternately left and right, the last one flows straight on.
  const children = expanded.children ?? [];
  const count = children.length;
  children.forEach((c) => parents.set(c.key, key));
  const widths = streamWidths(children.map((c) => c.value), p.cascadeWidth, m.minStream);
  const last = count - 1;
  // Slot order across the column: left peelers (outermost first), the straight one, right peelers (innermost first).
  const lefts: number[] = [];
  const rights: number[] = [];
  for (let i = 0; i < last; i++) (i % 2 === 0 ? lefts : rights).push(i);
  const order = [...lefts, last, ...rights.reverse()];
  const orderedSlots = slots(cx - wide, order.map((child) => widths[child]), m.seam);
  const slotOf = new Map<number, [number, number]>();
  order.forEach((child, position) => slotOf.set(child, orderedSlots[position]));

  let bottom = columnTop;
  for (let j = 0; j < count; j++) {
    const spec = children[j];
    const [a, b] = slotOf.get(j)!;
    const w = b - a;
    const peelTop = columnTop + j * m.cascadeStep;
    if (peelTop > columnTop) {
      ribbons.push(
        ribbon({
          key: spec.key, topKey: key, bottomKey: spec.key, yTop: columnTop, yBottom: peelTop,
          topLeft: a, topRight: b, bottomLeft: a, bottomRight: b, curved: false, terminal: false,
          fade: Math.min(m.cascadeStep * 0.6, peelTop - columnTop),
        }),
      );
    }
    const endBottom = peelTop + m.bendHeight;
    const labelTop = endBottom + m.capHeight + m.labelGap;
    if (j === last) {
      ribbons.push(
        ribbon({
          key: spec.key, topKey: peelTop > columnTop ? spec.key : key, bottomKey: spec.key, yTop: peelTop, yBottom: endBottom,
          topLeft: a, topRight: b, bottomLeft: a, bottomRight: b, curved: false, terminal: true,
        }),
      );
      labels.push(centeredLabel(spec, (a + b) / 2, labelTop, minX, maxX));
    } else {
      // The column's edge on this side once the earlier peelers are gone.
      const left = j % 2 === 0;
      let columnLeft = Infinity;
      let columnRight = -Infinity;
      for (let k = j; k < count; k++) {
        const [sa, sb] = slotOf.get(k)!;
        columnLeft = Math.min(columnLeft, sa);
        columnRight = Math.max(columnRight, sb);
      }
      const areaMin = left ? minX : columnRight + m.nodeGap;
      const areaMax = left ? columnLeft - m.nodeGap : maxX;
      const center = clamp((areaMin + areaMax) / 2, areaMin + w / 2, Math.max(areaMin + w / 2, areaMax - w / 2));
      ribbons.push(
        ribbon({
          key: spec.key, topKey: peelTop > columnTop ? spec.key : key, bottomKey: spec.key, yTop: peelTop, yBottom: endBottom,
          topLeft: a, topRight: b, bottomLeft: center - w / 2, bottomRight: center + w / 2, curved: true, terminal: true,
          fade: peelTop > columnTop ? 0 : m.bendHeight * 0.6,
        }),
      );
      labels.push(centeredLabel(spec, center, labelTop, areaMin, Math.max(areaMin, areaMax)));
    }
    bottom = Math.max(bottom, labelTop + spec.labelHeight);
  }
  return bottom;
}

/**
 * The stream at (x, y): labels first (each at least minTouch tall), then ribbons widened by slack; with several
 * ribbons hit, the narrowest wins so thin streams stay tappable. Null for empty space.
 */
export function streamAt(layout: RiverLayout, x: number, y: number, slack: number, minTouch: number): string | null {
  for (const label of layout.labels) {
    const extra = Math.max((minTouch - label.height) / 2, 0);
    if (x >= label.left - slack && x <= labelRight(label) + slack && y >= label.top - extra && y <= labelBottom(label) + extra) {
      return label.key;
    }
  }
  let best: string | null = null;
  let bestWidth = Number.MAX_VALUE;
  for (const r of layout.ribbons) {
    const edges = edgesAt(r, y);
    if (!edges) continue;
    const [left, right] = edges;
    if (x >= left - slack && x <= right + slack) {
      const width = right - left;
      if (width < bestWidth) {
        best = r.key;
        bestWidth = width;
      }
    }
  }
  return best;
}

/** key and the streams it flows from, nearest first (e.g. a budget, the spent stream, the trunk). */
export function lineageOf(layout: RiverLayout, key: string): string[] {
  const result: string[] = [];
  let current: string | undefined = key;
  while (current !== undefined && !result.includes(current)) {
    result.push(current);
    current = layout.parents.get(current);
  }
  return result;
}

/**
 * The closed SVG outline of a ribbon (cubic edges with vertical tangents, or a trapezoid), stretched by overlap
 * pixels above and (unless it ends with a cap) below, so neighbouring pieces of a stream overlap instead of leaving
 * an anti-aliasing seam.
 */
export function ribbonPath(r: RiverRibbon, overlap: number): string {
  const f = (v: number) => Math.round(v * 100) / 100;
  const top = r.yTop - overlap;
  const bottom = r.terminal ? r.yBottom : r.yBottom + overlap;
  let d = `M${f(r.topLeft)},${f(top)}L${f(r.topRight)},${f(top)}L${f(r.topRight)},${f(r.yTop)}`;
  if (r.curved) {
    const mid = (r.yTop + r.yBottom) / 2;
    d += `C${f(r.topRight)},${f(mid)} ${f(r.bottomRight)},${f(mid)} ${f(r.bottomRight)},${f(r.yBottom)}`;
    d += `L${f(r.bottomRight)},${f(bottom)}L${f(r.bottomLeft)},${f(bottom)}L${f(r.bottomLeft)},${f(r.yBottom)}`;
    d += `C${f(r.bottomLeft)},${f(mid)} ${f(r.topLeft)},${f(mid)} ${f(r.topLeft)},${f(r.yTop)}`;
  } else {
    d += `L${f(r.bottomRight)},${f(bottom)}L${f(r.bottomLeft)},${f(bottom)}`;
  }
  return `${d}Z`;
}
