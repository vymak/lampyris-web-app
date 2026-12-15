/*
 * Pure chart maths (Android: ui/charts/ChartMath.kt).
 */

/** A "nice" step (1, 2, 2.5, 5 × 10^n) at least as large as [raw]. */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const exp = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  const f = raw / base;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * base;
}

/** Axis ticks covering [min, max] with at most [maxTicks] intervals; includes 0 when the range crosses it. */
export function niceTicks(min: number, max: number, maxTicks = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  if (min === max) {
    if (min === 0) return [0, 1];
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  const step = niceStep((max - min) / maxTicks);
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
  return ticks;
}

/** Fritsch–Carlson tangents for a monotone cubic through the points. */
export function monotoneTangents(xs: number[], ys: number[]): number[] {
  const n = xs.length;
  if (n < 2) return new Array(n).fill(0);
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i] || 1));
  const m: number[] = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const tau = 3 / Math.sqrt(s);
      m[i] = tau * a * d[i];
      m[i + 1] = tau * b * d[i];
    }
  }
  return m;
}

/** SVG path of a monotone cubic through the points. */
export function monotonePath(points: { x: number; y: number }[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M${points[0].x},${points[0].y}`;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const m = monotoneTangents(xs, ys);
  let path = `M${xs[0]},${ys[0]}`;
  for (let i = 0; i < points.length - 1; i++) {
    const dx = (xs[i + 1] - xs[i]) / 3;
    path += ` C${xs[i] + dx},${ys[i] + m[i] * dx} ${xs[i + 1] - dx},${ys[i + 1] - m[i + 1] * dx} ${xs[i + 1]},${ys[i + 1]}`;
  }
  return path;
}

/** Whole-percent shares that add up to 100 (largest remainder, ties by larger raw share, then index), as on Android. */
export function percentageShares(values: number[]): number[] {
  const positive = values.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const maxValue = Math.max(0, ...positive);
  if (maxValue <= 0) return values.map(() => 0);
  // Scale by the maximum first so that huge values cannot overflow the total.
  const scaled = positive.map((v) => v / maxValue);
  const total = scaled.reduce((x, y) => x + y, 0);
  const raw = scaled.map((v) => (v / total) * 100);
  const result = raw.map((r) => Math.floor(r));
  let remaining = 100 - result.reduce((x, y) => x + y, 0);
  const order = raw
    .map((_, i) => i)
    .filter((i) => positive[i] > 0)
    .sort((x, y) => raw[y] - result[y] - (raw[x] - result[x]) || raw[y] - raw[x] || x - y);
  let k = 0;
  while (remaining > 0 && order.length > 0) {
    result[order[k % order.length]]++;
    remaining--;
    k++;
  }
  return result;
}

const TINY_SHARE = 0.001;

/** percentageShares as fractions 0..1; a positive value whose whole percentage is 0 gets 0.001 (legend: "< 1 %"). */
export function shareFractions(values: number[]): number[] {
  return percentageShares(values).map((percent, i) => (percent === 0 && Number.isFinite(values[i]) && values[i] > 0 ? TINY_SHARE : percent / 100));
}

/** Index of the label stride so labels of [labelWidth] fit into slots of [slotWidth]. */
export function labelStride(slotWidth: number, labelWidth: number, minGap: number): number {
  if (slotWidth <= 0) return 1;
  return Math.max(1, Math.ceil((labelWidth + minGap) / slotWidth));
}
