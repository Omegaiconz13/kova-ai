export interface CorrelationPair {
  a: string;
  b: string;
  i: number;
  j: number;
  r: number;
}

export interface LinearFit {
  slope: number;
  intercept: number;
  r: number;
  r2: number;
}

/** Diverging scale for the dark theme: indigo (opposite) → graphite (none) → burnt orange (together). */
export const CORR_STOPS = [
  "#4F46E5",
  "#4338CA",
  "#3730A3",
  "#1E1B4B",
  "#14161D",
  "#431407",
  "#7C2D12",
  "#9A3412",
  "#C2410C",
] as const;

export const CORR_POSITIVE = "#FB923C";
export const CORR_NEGATIVE = "#818CF8";
export const CORR_DIAGONAL = "#151821";
export const CORR_SELECTED = "#38BDF8";

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(-1, value));
}

export function correlationColor(value: number): string {
  const pos = ((clampUnit(value) + 1) / 2) * (CORR_STOPS.length - 1);
  const idx = Math.min(CORR_STOPS.length - 2, Math.floor(pos));
  const frac = pos - idx;
  const [r1, g1, b1] = hexToRgb(CORR_STOPS[idx]);
  const [r2, g2, b2] = hexToRgb(CORR_STOPS[idx + 1]);
  const channel = (a: number, b: number) => Math.round(a + (b - a) * frac).toString(16).padStart(2, "0");
  return `#${channel(r1, r2)}${channel(g1, g2)}${channel(b1, b2)}`;
}

export function correlationTextColor(value: number): string {
  return Math.abs(value) < 0.25 ? "#E5E7EB" : "#FFFFFF";
}

export function pearson(x: readonly number[], y: readonly number[]): number | null {
  const n = Math.min(x.length, y.length);
  if (n < 2) return null;
  let meanX = 0;
  let meanY = 0;
  for (let i = 0; i < n; i++) {
    meanX += x[i];
    meanY += y[i];
  }
  meanX /= n;
  meanY /= n;
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  if (varX <= 0 || varY <= 0) return null;
  const r = cov / Math.sqrt(varX * varY);
  if (!Number.isFinite(r)) return null;
  return Math.max(-1, Math.min(1, r));
}

export function rollingCorrelation(
  x: readonly (number | null)[],
  y: readonly (number | null)[],
  window: number,
): (number | null)[] {
  const n = Math.min(x.length, y.length);
  const out: (number | null)[] = new Array(n).fill(null);
  if (window < 2) return out;
  for (let end = window - 1; end < n; end++) {
    const xs: number[] = [];
    const ys: number[] = [];
    let complete = true;
    for (let k = end - window + 1; k <= end; k++) {
      const xv = x[k];
      const yv = y[k];
      if (
        xv === null || xv === undefined || yv === null || yv === undefined
        || !Number.isFinite(xv) || !Number.isFinite(yv)
      ) {
        complete = false;
        break;
      }
      xs.push(xv);
      ys.push(yv);
    }
    out[end] = complete ? pearson(xs, ys) : null;
  }
  return out;
}

export function linearFit(x: readonly number[], y: readonly number[]): LinearFit | null {
  const n = Math.min(x.length, y.length);
  if (n < 2) return null;
  let meanX = 0;
  let meanY = 0;
  for (let i = 0; i < n; i++) {
    meanX += x[i];
    meanY += y[i];
  }
  meanX /= n;
  meanY /= n;
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - meanX;
    const dy = y[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  if (varX <= 0 || varY <= 0) return null;
  const slope = cov / varX;
  const intercept = meanY - slope * meanX;
  const r = cov / Math.sqrt(varX * varY);
  const r2 = Math.max(0, Math.min(1, r * r));
  if (!Number.isFinite(slope) || !Number.isFinite(intercept) || !Number.isFinite(r2)) return null;
  return { slope, intercept, r, r2 };
}

export function rankCorrelationPairs(
  labels: readonly string[],
  matrix: readonly (number | null)[][],
  limit = 5,
): { correlated: CorrelationPair[]; antiCorrelated: CorrelationPair[] } {
  const pairs: CorrelationPair[] = [];
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      const r = matrix[i]?.[j] ?? null;
      if (r === null || !Number.isFinite(r)) continue;
      pairs.push({ a: labels[i], b: labels[j], i, j, r });
    }
  }
  return {
    correlated: pairs.filter((p) => p.r > 0).sort((p, q) => q.r - p.r).slice(0, limit),
    antiCorrelated: pairs.filter((p) => p.r < 0).sort((p, q) => p.r - q.r).slice(0, limit),
  };
}

export function strongestPair(
  labels: readonly string[],
  matrix: readonly (number | null)[][],
): [string, string] | null {
  let best: CorrelationPair | null = null;
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      const r = matrix[i]?.[j] ?? null;
      if (r === null || !Number.isFinite(r)) continue;
      if (!best || Math.abs(r) > Math.abs(best.r)) best = { a: labels[i], b: labels[j], i, j, r };
    }
  }
  if (best) return [best.a, best.b];
  return labels.length >= 2 ? [labels[0], labels[1]] : null;
}

export function formatCorrelation(value: number | null | undefined, digits = 2, signed = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const text = value.toFixed(digits);
  return signed && value > 0 ? `+${text}` : text;
}
