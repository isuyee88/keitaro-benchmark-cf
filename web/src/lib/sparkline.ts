/**
 * Pure geometry helpers for zero-dependency SVG KPI sparklines (#1956 PR-4).
 * Avoids pulling Recharts/@mantine/charts (~400KB) into the dashboard bundle.
 */

export interface SparklineGeometry {
  polyline: string;
  areaPath: string;
  lastX: number;
  lastY: number;
  pointCount: number;
}

const MAX_SPARKLINE_POINTS = 48;

function compactPoints(values: readonly number[]): number[] {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length <= MAX_SPARKLINE_POINTS) return finite;
  const step = finite.length / MAX_SPARKLINE_POINTS;
  const sampled: number[] = [];
  for (let i = 0; i < MAX_SPARKLINE_POINTS; i++) {
    const start = Math.floor(i * step);
    const end = Math.min(finite.length, Math.max(start + 1, Math.floor((i + 1) * step)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += finite[j];
    sampled.push(sum / (end - start));
  }
  return sampled;
}

/**
 * Computes normalized SVG polyline & subtle fill area coordinates.
 * Returns `null` when fewer than 2 finite points exist.
 */
export function buildSparklineGeometry(
  values: readonly number[],
  width = 88,
  height = 20,
  padY = 2,
): SparklineGeometry | null {
  const pts = compactPoints(values);
  if (pts.length < 2) return null;

  let min = pts[0];
  let max = pts[0];
  for (let i = 1; i < pts.length; i++) {
    if (pts[i] < min) min = pts[i];
    if (pts[i] > max) max = pts[i];
  }

  const innerH = Math.max(1, height - padY * 2);
  const span = max - min;
  const stepX = width / (pts.length - 1);
  const coords: Array<[number, number]> = pts.map((v, i) => {
    const x = Number((i * stepX).toFixed(2));
    const ratio = span === 0 ? 0.5 : (v - min) / span;
    const y = Number((height - padY - ratio * innerH).toFixed(2));
    return [x, y];
  });

  const polyline = coords.map(([x, y]) => `${x},${y}`).join(" ");
  const [firstX] = coords[0];
  const [lastX, lastY] = coords[coords.length - 1];
  const baseline = Number((height - padY).toFixed(2));
  const areaPath = `M ${firstX} ${baseline} L ${coords.map(([x, y]) => `${x} ${y}`).join(" L ")} L ${lastX} ${baseline} Z`;

  return { polyline, areaPath, lastX, lastY, pointCount: pts.length };
}
