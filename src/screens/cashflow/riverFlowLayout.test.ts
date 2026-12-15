import { describe, expect, it } from 'vitest';
import {
  RIVER_METRICS, RIVER_TRUNK_KEY, type RiverLabel, type RiverNodeSpec, type RiverRibbon, edgesAt, isEmptyLayout, labelBottom,
  labelCenterX, labelRight, lineageOf, pointX, ribbonHeight, ribbonParamAt, ribbonPath, ribbonProgress, riverLayout,
  riverTrunkWidth, smoothstep, spreadCenters, streamAt, streamWidths,
} from './riverFlowLayout';

// Ported from the Android RiverFlowLayoutTest (1 px = 1 dp, the sizes the chart uses).
const metrics = RIVER_METRICS;

const node = (key: string, value: number, labelWidth = 60, children: RiverNodeSpec[] = []): RiverNodeSpec => ({
  key, value, labelWidth, labelHeight: 34, pillWidth: 120, pillHeight: 18, children,
});

const outflows = [node('saved', 28), node('spent', 20), node('planned', 1), node('left', 1)];
const sources = [node('src:1', 45), node('src:cash', 1), node('src:other', 4)];

const near = (expected: number, actual: number, tolerance = 0.01) => expect(Math.abs(expected - actual)).toBeLessThanOrEqual(tolerance);

const overlap = (a: RiverLabel, b: RiverLabel) =>
  a.left < labelRight(b) - 0.5 && b.left < labelRight(a) - 0.5 && a.top < labelBottom(b) - 0.5 && b.top < labelBottom(a) - 0.5;

const rib = (p: Partial<RiverRibbon>): RiverRibbon => ({
  key: 'a', topKey: 'a', bottomKey: 'a', yTop: 0, yBottom: 100, topLeft: 0, topRight: 0, bottomLeft: 0, bottomRight: 0,
  curved: true, terminal: false, fade: 0, ...p,
});

describe('riverFlowLayout', () => {
  it('curve maths hits its ends and is monotone', () => {
    expect(smoothstep(0)).toBe(0);
    expect(smoothstep(1)).toBe(1);
    near(0.5, smoothstep(0.5));
    expect(ribbonParamAt(0)).toBe(0);
    expect(ribbonParamAt(1)).toBe(1);
    near(0.5, ribbonParamAt(0.5), 1e-3);
    let previous = -1;
    for (let i = 0; i <= 100; i++) {
      const t = ribbonParamAt(i / 100);
      expect(t).toBeGreaterThanOrEqual(previous);
      near(i / 100, ribbonProgress(t), 1e-3);
      previous = t;
    }
  });

  it('edges follow the ribbon', () => {
    const r = rib({ yTop: 0, yBottom: 100, topLeft: 10, topRight: 30, bottomLeft: 110, bottomRight: 130, terminal: true });
    const [tl, tr] = edgesAt(r, 0)!;
    near(10, tl);
    near(30, tr);
    const [bl, br] = edgesAt(r, 100)!;
    near(110, bl);
    near(130, br);
    const [ml, mr] = edgesAt(r, 50)!;
    near(60, ml, 0.1);
    near(80, mr, 0.1);
    expect(edgesAt(r, 101)).toBeNull();
  });

  it('pointX matches the edges', () => {
    const curved = rib({ yTop: 10, yBottom: 110, topLeft: 10, topRight: 30, bottomLeft: 110, bottomRight: 150 });
    const straight = rib({ key: 'b', yTop: 0, yBottom: 50, topLeft: 20, topRight: 40, bottomLeft: 20, bottomRight: 40, curved: false });
    for (const r of [curved, straight]) {
      for (let i = 0; i <= 10; i++) {
        const f = i / 10;
        const [left, right] = edgesAt(r, r.yTop + ribbonHeight(r) * f)!;
        near(left, pointX(r, f, 0));
        near(right, pointX(r, f, 1));
        near((left + right) / 2, pointX(r, f, 0.5));
      }
    }
  });

  it('stream widths keep the total and the floor', () => {
    const widths = streamWidths([1000, 1, 1], 100, 3);
    near(100, widths.reduce((a, b) => a + b, 0));
    near(3, widths[1]);
    near(3, widths[2]);
    near(94, widths[0]);
    // Too many for the floor: equal shares of the parent.
    const crowded = streamWidths(new Array(10).fill(1), 20, 3);
    near(20, crowded.reduce((a, b) => a + b, 0));
  });

  it('trunk is capped by fraction and absolute width', () => {
    near((360 - 16) * 0.42, riverTrunkWidth(360, metrics));
    near(200, riverTrunkWidth(800, metrics));
  });

  it('outflows tile the trunk and stay inside', () => {
    const layout = riverLayout(sources, outflows, null, 360, metrics);
    const trunk = layout.ribbons.find((r) => r.key === RIVER_TRUNK_KEY)!;
    const splits = outflows.map((o) => layout.ribbons.find((r) => r.key === o.key && r.topKey === RIVER_TRUNK_KEY)!);
    near(trunk.bottomLeft, splits[0].topLeft);
    near(trunk.bottomRight, splits[splits.length - 1].topRight);
    for (let i = 1; i < splits.length; i++) {
      const a = splits[i - 1];
      const b = splits[i];
      expect(b.topLeft >= a.topRight - 0.01 && b.topLeft - a.topRight <= metrics.seam + 0.01).toBe(true);
    }
    for (const r of layout.ribbons) {
      expect(Math.min(r.topLeft, r.bottomLeft)).toBeGreaterThanOrEqual(metrics.padding - 0.5);
      expect(Math.max(r.topRight, r.bottomRight)).toBeLessThanOrEqual(360 - metrics.padding + 0.5);
    }
    for (const l of layout.labels) {
      expect(l.left >= metrics.padding - 0.5 && labelRight(l) <= 360 - metrics.padding + 0.5).toBe(true);
    }
  });

  it('labels in a row never overlap', () => {
    const wide = outflows.map((o) => node(o.key, o.value, 110));
    const layout = riverLayout(sources, wide, null, 360, metrics);
    const rowLabels = layout.labels.filter((l) => l.kind === 'STACKED');
    rowLabels.forEach((a, i) => rowLabels.slice(i + 1).forEach((b) => expect(overlap(a, b)).toBe(false)));
    // 4 × 110 does not fit in 344 px: the labels are staggered and the second row has leader lines.
    expect(layout.labels.some((l) => l.hasLeader)).toBe(true);
  });

  it('uses a single row when the labels fit', () => {
    const layout = riverLayout(sources, outflows, null, 360, metrics);
    expect(layout.labels.some((l) => l.hasLeader)).toBe(false);
    const outflowLabels = layout.labels.filter((l) => outflows.some((o) => o.key === l.key));
    expect(new Set(outflowLabels.map((l) => l.top)).size).toBe(1);
  });

  it('multiple sources get a trunk pill', () => {
    const layout = riverLayout(sources, outflows, null, 360, metrics, [140, 18]);
    const pills = layout.labels.filter((l) => l.key === RIVER_TRUNK_KEY);
    expect(pills).toHaveLength(1);
    expect(pills[0].kind).toBe('PILL');
    const single = riverLayout([node('income', 50)], outflows, null, 360, metrics, [140, 18]);
    expect(single.labels.some((l) => l.key === RIVER_TRUNK_KEY)).toBe(false);
  });

  it('cascade puts each child on its own row without overlaps', () => {
    const children = [1, 2, 3, 4, 5, 6, 7].map((i) => node(`b:${i}`, 8 - i, 90));
    const withChildren = outflows.map((o) => (o.key === 'spent' ? node('spent', 28, 60, children) : o));
    const collapsed = riverLayout(sources, withChildren, null, 360, metrics);
    const layout = riverLayout(sources, withChildren, 'spent', 360, metrics);

    expect(layout.height).toBeGreaterThan(collapsed.height);
    expect(layout.parents.get('b:1')).toBe('spent');
    expect(layout.parents.get('spent')).toBe(RIVER_TRUNK_KEY);
    expect(lineageOf(layout, 'b:1')).toEqual(['b:1', 'spent', RIVER_TRUNK_KEY]);
    expect(layout.labels.filter((l) => l.key === 'spent').map((l) => l.kind)).toEqual(['PILL']);
    expect(layout.labels.filter((l) => l.key.startsWith('b:'))).toHaveLength(7);
    const all = layout.labels;
    all.forEach((a, i) => all.slice(i + 1).forEach((b) => expect(overlap(a, b), `${a.key} overlaps ${b.key}`).toBe(false)));
    const ends = children.map((c) => layout.ribbons.filter((r) => r.key === c.key).find((r) => r.terminal)!);
    expect(ends.every((r) => r.bottomRight - r.bottomLeft > 0)).toBe(true);
    for (const r of ends) expect(r.bottomLeft >= metrics.padding - 0.5 && r.bottomRight <= 360 - metrics.padding + 0.5).toBe(true);
  });

  it('hit test finds streams, labels and nothing', () => {
    const layout = riverLayout(sources, outflows, null, 360, metrics);
    const spent = layout.ribbons.find((r) => r.key === 'spent' && r.topKey === RIVER_TRUNK_KEY)!;
    const y = (spent.yTop + spent.yBottom) / 2;
    const [left, right] = edgesAt(spent, y)!;
    expect(streamAt(layout, (left + right) / 2, y, 0, 48)).toBe('spent');
    const label = layout.labels.find((l) => l.key === 'saved')!;
    expect(streamAt(layout, labelCenterX(label), label.top + 1, 0, 48)).toBe('saved');
    expect(streamAt(layout, 1, 1, 0, 48)).toBeNull();
    expect(streamAt(layout, 180, layout.height - 1, 0, 48)).toBeNull();
  });

  it('narrowest stream wins when slack overlaps', () => {
    const layout = riverLayout(sources, outflows, null, 360, metrics);
    const planned = layout.ribbons.find((r) => r.key === 'planned' && r.topKey === RIVER_TRUNK_KEY)!;
    const y = planned.yTop + 1;
    const [left, right] = edgesAt(planned, y)!;
    expect(streamAt(layout, (left + right) / 2, y, 6, 48)).toBe('planned');
  });

  it('empty and tiny inputs do not crash', () => {
    expect(isEmptyLayout(riverLayout([], outflows, null, 360, metrics))).toBe(true);
    expect(isEmptyLayout(riverLayout(sources, [node('x', 0)], null, 360, metrics))).toBe(true);
    const tiny = riverLayout(sources, outflows, null, 40, metrics);
    expect(tiny.height).toBeGreaterThanOrEqual(0);
  });

  it('spreadCenters squeezes when crowded', () => {
    const x = spreadCenters([10, 11, 12], [5, 5, 5], [0, 40, 40], null, 0, 60);
    expect(x[0]).toBeGreaterThanOrEqual(5 - 0.01);
    expect(x[2]).toBeLessThanOrEqual(55 + 0.01);
    expect(x[0] <= x[1] && x[1] <= x[2]).toBe(true);
  });

  it('ribbon paths are closed SVG outlines', () => {
    const layout = riverLayout(sources, outflows, null, 360, metrics);
    for (const r of layout.ribbons) {
      const d = ribbonPath(r, 0.75);
      expect(d.startsWith('M')).toBe(true);
      expect(d.endsWith('Z')).toBe(true);
      expect(d.includes('C')).toBe(r.curved);
      expect(d).not.toMatch(/NaN|Infinity/);
    }
  });
});
