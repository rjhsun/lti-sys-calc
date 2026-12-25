/**
 * Integrals on short panels. On each panel a function is a sum of Legendre polynomials,
 * whose products with e^(−st) have exact integrals, so a fast oscillation costs nothing extra.
 */
import { exp, magnitude, multiply, real, scale, subtract } from './complex';
import type { Complex } from './complex';

/** Nodes and coefficients on each panel. */
export const order = 16;

/** Gauss Legendre rule on [−1, 1]. */
function gaussRule(count: number) {
  const nodes: number[] = [];
  const weights: number[] = [];
  for (let i = 0; i < count; i += 1) {
    let x = -Math.cos(Math.PI * (i + 0.75) / (count + 0.5));
    let slope = 1;
    for (let pass = 0; pass < 8; pass += 1) {
      let [before, value] = [1, x];
      for (let n = 1; n < count; n += 1) [before, value] = [value, ((2 * n + 1) * x * value - n * before) / (n + 1)];
      slope = count * (x * value - before) / (x * x - 1);
      x -= value / slope;
    }
    nodes.push(x);
    weights.push(2 / ((1 - x * x) * slope * slope));
  }
  return { nodes, weights };
}
const { nodes, weights } = gaussRule(order);

/** Longest series that legendreAt can add up. */
const longest = 40;
const stepUp = Float64Array.from({ length: longest }, (_, n) => (2 * n + 1) / (n + 1));
const stepBack = Float64Array.from({ length: longest }, (_, n) => n / (n + 1));

/** Turns values at the nodes into Legendre coefficients. */
const toSeries = new Float64Array(order * order);
nodes.forEach((x, i) => {
  let [before, value] = [0, 1];
  for (let n = 0; n < order; n += 1) {
    toSeries[n * order + i] = (n + 0.5) * weights[i] * value;
    [before, value] = [value, stepUp[n] * x * value - stepBack[n] * before];
  }
});

export type Curve = (t: number) => Complex;

/** Coefficients of P₀, P₁ and so on. */
export interface Series {
  re: Float64Array;
  im: Float64Array;
}

export function legendreAt({ re, im }: Series, x: number): Complex {
  let before = 0;
  let value = 1;
  let sumRe = 0;
  let sumIm = 0;
  for (let n = 0; n < re.length; n += 1) {
    sumRe += re[n] * value;
    sumIm += im[n] * value;
    const next = stepUp[n] * x * value - stepBack[n] * before;
    before = value;
    value = next;
  }
  return { re: sumRe, im: sumIm };
}

/** One share of a signal on a panel: e^(rate·(t − anchor)) times a series. */
export interface Share extends Series {
  rate: Complex;
}

export interface Panel {
  mid: number;
  half: number;
  anchor: number;
  shares: readonly Share[];
}

export interface Fit {
  panels: Panel[];
  /** False when the panels ran out before the function was resolved. */
  resolved: boolean;
}

function seriesOf(f: Curve, mid: number, half: number): Series {
  const re = new Float64Array(order);
  const im = new Float64Array(order);
  for (let i = 0; i < order; i += 1) {
    const value = f(mid + half * nodes[i]);
    for (let n = 0; n < order; n += 1) {
      re[n] += toSeries[n * order + i] * value.re;
      im[n] += toSeries[n * order + i] * value.im;
    }
  }
  return { re, im };
}

const sizeAt = ({ re, im }: Series, n: number) => Math.abs(re[n]) + Math.abs(im[n]);
/** About the mean of |g|. Without squares, since they could vanish for tiny values. */
function meanSize(series: Series): number {
  let most = 0;
  for (let n = 0; n < order; n += 1) most = Math.max(most, sizeAt(series, n) / Math.sqrt(2 * n + 1));
  return most;
}

/**
 * Splits [edges₀, edges₁], [edges₁, edges₂] and so on until every curve is resolved.
 * Each curve is multiplied by its own e^(rate·(t − anchor)) afterwards.
 */
export function fitPanels(curves: readonly { rate: Complex; g: Curve }[], edges: readonly number[], anchor: number, budget: number, tolerance = 1e-11): Fit {
  const attempt = (lo: number, hi: number) => {
    const mid = (lo + hi) / 2;
    const half = (hi - lo) / 2;
    return { lo, hi, mid, half, series: curves.map(({ g }) => seriesOf(g, mid, half)) };
  };
  type Attempt = ReturnType<typeof attempt>;
  const waiting: Attempt[] = [];
  for (let i = edges.length - 1; i > 0; i -= 1) if (edges[i] > edges[i - 1]) waiting.push(attempt(edges[i - 1], edges[i]));
  const sizes = curves.map((_, k) => Math.max(0, ...waiting.map(({ series }) => meanSize(series[k])).filter(Number.isFinite)));
  const span = edges[edges.length - 1] - edges[0];
  const settled = ({ mid, half, series }: Attempt) => {
    if (half <= 4e-16 * Math.abs(mid) || half <= 1e-26 * span) return true;
    return series.every((s, k) => {
      const tail = Math.max(sizeAt(s, order - 1), sizeAt(s, order - 2), sizeAt(s, order - 3));
      // A tiny panel next to a singular point may stay rough, since it holds almost nothing.
      return tail <= tolerance * sizes[k] || tail * half <= 0.01 * tolerance * sizes[k] * span;
    });
  };
  const panels: Panel[] = [];
  let resolved = true;
  while (waiting.length) {
    const next = waiting.pop()!;
    const full = panels.length + waiting.length >= budget;
    if (full || settled(next)) {
      if (full && !settled(next)) resolved = false;
      panels.push({ mid: next.mid, half: next.half, anchor, shares: next.series.map((s, k) => ({ ...s, rate: curves[k].rate })) });
    } else waiting.push(attempt(next.mid, next.hi), attempt(next.lo, next.mid));
  }
  return { panels, resolved };
}

/** The same panel with time running backward. */
export function mirrored({ mid, half, anchor, shares }: Panel): Panel {
  const flip = (values: Float64Array) => values.map((value, n) => n % 2 ? -value : value);
  return { mid: -mid, half, anchor: -anchor, shares: shares.map(({ rate, re, im }) => ({ rate: scale(rate, -1), re: flip(re), im: flip(im) })) };
}

export function panelValue({ mid, half, anchor, shares }: Panel, t: number): Complex {
  let re = 0;
  let im = 0;
  for (const share of shares) {
    const value = legendreAt(share, (t - mid) / half);
    const { rate } = share;
    const shifted = rate.re || rate.im ? multiply(value, exp(scale(rate, t - anchor))) : value;
    re += shifted.re;
    im += shifted.im;
  }
  return { re, im };
}

/** Derivative of a series in t. */
export function slopeOf({ re, im }: Series, half: number): Series {
  const flat = (c: Float64Array) => {
    const result = new Float64Array(c.length);
    for (let n = c.length - 1; n > 0; n -= 1) result[n - 1] = (2 * n - 1) * (c[n] / half + (n + 1 < c.length ? result[n + 1] / (2 * n + 3) : 0));
    return result;
  };
  return { re: flat(re), im: flat(im) };
}

// Transforms

/** Spherical Bessel functions j₀ to j₁₅ at a positive argument. */
const bessel = new Float64Array(order);
let filledFor = NaN;
function fillBessel(k: number) {
  // Neighbors often have the same width.
  if (k === filledFor) return;
  filledFor = k;
  if (k < 1e-8) {
    bessel.fill(0);
    bessel[0] = 1;
    bessel[1] = k / 3;
    return;
  }
  const inverse = 1 / k;
  const first = Math.sin(k) * inverse;
  const second = (first - Math.cos(k)) * inverse;
  if (k >= order) {
    bessel[0] = first;
    bessel[1] = second;
    for (let n = 1; n + 1 < order; n += 1) bessel[n + 1] = (2 * n + 1) * inverse * bessel[n] - bessel[n - 1];
    return;
  }
  // Run the recurrence downward, where it is stable, then set the size.
  let above = 0;
  let value = 1e-290;
  for (let n = order + 8 + Math.ceil(0.8 * k); n > 0; n -= 1) {
    const below = (2 * n + 1) * inverse * value - above;
    above = value;
    value = below;
    if (n <= order) bessel[n - 1] = below;
  }
  const size = k > 1 && Math.abs(first) < Math.abs(second) ? second / bessel[1] : first / bessel[0];
  for (let n = 0; n < order; n += 1) bessel[n] *= size;
}

const bentRe = new Float64Array(order);
const bentIm = new Float64Array(order);
/** Modified spherical Bessel functions i₀ to i₁₅ of a complex z, times e^(−|Re z|). */
function fillModified(z: Complex) {
  const size = magnitude(z);
  if (size < 1e-8) {
    bentRe.fill(0);
    bentIm.fill(0);
    bentRe[0] = 1;
    bentRe[1] = z.re / 3;
    bentIm[1] = z.im / 3;
    return;
  }
  const inverse = { re: z.re / size / size, im: -z.im / size / size };
  const decay = Math.abs(z.re);
  const up = exp({ re: z.re - decay, im: z.im });
  const down = exp({ re: -z.re - decay, im: -z.im });
  const first = size < 0.01
    ? multiply(real(Math.exp(-decay)), seriesOfSinh(z))
    : multiply(inverse, { re: (up.re - down.re) / 2, im: (up.im - down.im) / 2 });
  const second = multiply(inverse, subtract({ re: (up.re + down.re) / 2, im: (up.im + down.im) / 2 }, first));
  if (size >= order) {
    bentRe[0] = first.re;
    bentIm[0] = first.im;
    bentRe[1] = second.re;
    bentIm[1] = second.im;
    for (let n = 1; n + 1 < order; n += 1) {
      const gain = 2 * n + 1;
      bentRe[n + 1] = bentRe[n - 1] - gain * (inverse.re * bentRe[n] - inverse.im * bentIm[n]);
      bentIm[n + 1] = bentIm[n - 1] - gain * (inverse.re * bentIm[n] + inverse.im * bentRe[n]);
    }
    return;
  }
  let aboveRe = 0;
  let aboveIm = 0;
  let re = 1e-290;
  let im = 0;
  for (let n = order + 8 + Math.ceil(0.8 * size); n > 0; n -= 1) {
    const gain = 2 * n + 1;
    const belowRe = aboveRe + gain * (inverse.re * re - inverse.im * im);
    const belowIm = aboveIm + gain * (inverse.re * im + inverse.im * re);
    aboveRe = re;
    aboveIm = im;
    re = belowRe;
    im = belowIm;
    if (n <= order) {
      bentRe[n - 1] = re;
      bentIm[n - 1] = im;
    }
  }
  const k = size > 1 && magnitude(first) < magnitude(second) ? 1 : 0;
  const found = k ? second : first;
  const at = bentRe[k] ** 2 + bentIm[k] ** 2;
  // Divide in two steps, since the square may be too large to hold.
  const root = Math.hypot(bentRe[k], bentIm[k]);
  const unit = at < 1e300 && at > 1e-300
    ? { re: bentRe[k] / at, im: -bentIm[k] / at }
    : { re: bentRe[k] / root / root, im: -bentIm[k] / root / root };
  const size2 = multiply(found, unit);
  for (let n = 0; n < order; n += 1) {
    const before = bentRe[n];
    bentRe[n] = before * size2.re - bentIm[n] * size2.im;
    bentIm[n] = before * size2.im + bentIm[n] * size2.re;
  }
}
/** sinh(z)/z for a small z. */
function seriesOfSinh(z: Complex): Complex {
  const square = multiply(z, z);
  const next = multiply(square, { re: 1 / 6 + square.re / 120, im: square.im / 120 });
  return { re: 1 + next.re, im: next.im };
}

export interface Total {
  re: number;
  im: number;
}

/** Adds ∫ g(t)·e^(−st) dt over one share of a panel to the total. */
export function addTransform(total: Total, { mid, half, anchor }: Panel, { rate, re, im }: Share, s: Complex) {
  const zRe = (s.re - rate.re) * half;
  const zIm = (s.im - rate.im) * half;
  // The exponent at the middle of the panel.
  const outRe = rate.re * (mid - anchor) - s.re * mid;
  const outIm = rate.im * (mid - anchor) - s.im * mid;
  let sumRe = 0;
  let sumIm = 0;
  if (zRe === 0) {
    const k = Math.abs(zIm);
    const sign = zIm < 0 ? -1 : 1;
    fillBessel(k);
    // The factors (−j)ⁿ repeat every four terms.
    for (let n = 0; n < order; n += 4) {
      sumRe += re[n] * bessel[n] - re[n + 2] * bessel[n + 2] + sign * (im[n + 1] * bessel[n + 1] - im[n + 3] * bessel[n + 3]);
      sumIm += im[n] * bessel[n] - im[n + 2] * bessel[n + 2] - sign * (re[n + 1] * bessel[n + 1] - re[n + 3] * bessel[n + 3]);
    }
  } else {
    fillModified({ re: zRe, im: zIm });
    for (let n = 0; n < order; n += 1) {
      const sign = n % 2 ? -1 : 1;
      sumRe += sign * (re[n] * bentRe[n] - im[n] * bentIm[n]);
      sumIm += sign * (re[n] * bentIm[n] + im[n] * bentRe[n]);
    }
  }
  const size = outRe || zRe ? 2 * half * Math.exp(outRe + Math.abs(zRe)) : 2 * half;
  if (size === 0) return;
  const c = size * Math.cos(outIm);
  const d = size * Math.sin(outIm);
  total.re += sumRe * c - sumIm * d;
  total.im += sumRe * d + sumIm * c;
}

// Linear differential equations

/** Below this size of z a panel is short next to the time constant. */
const short = 2.5;
const shortLength = 22;

/**
 * A polynomial P with P′ = a·P + g on a panel, where z = a·half.
 * A short panel starts from P = 0. A long one leaves out the part that follows e^(at).
 */
export function solveLinear(g: Series, z: Complex, half: number): Series {
  const size = Math.hypot(z.re, z.im);
  const from = g.re.length;
  if (size >= short) {
    // The exact polynomial solution, from the highest power down.
    const re = new Float64Array(from);
    const im = new Float64Array(from);
    const iRe = z.re / size / size;
    const iIm = -z.im / size / size;
    // Coefficients of the slope, two steps above the current one.
    let farRe = 0;
    let farIm = 0;
    let nearRe = 0;
    let nearIm = 0;
    for (let n = from; n > 0; n -= 1) {
      const slopeRe = (2 * n - 1) * ((n < from ? re[n] : 0) + farRe / (2 * n + 3));
      const slopeIm = (2 * n - 1) * ((n < from ? im[n] : 0) + farIm / (2 * n + 3));
      const restRe = slopeRe - half * g.re[n - 1];
      const restIm = slopeIm - half * g.im[n - 1];
      re[n - 1] = restRe * iRe - restIm * iIm;
      im[n - 1] = restRe * iIm + restIm * iRe;
      farRe = nearRe;
      farIm = nearIm;
      nearRe = slopeRe;
      nearIm = slopeIm;
    }
    return { re, im };
  }
  const length = Math.min(longest - 1, Math.max(shortLength, from + 2));
  const at = (values: Float64Array, n: number) => n < from ? values[n] : 0;
  // Eliminate downward: pₙ = aₙ·pₙ₋₁ + bₙ.
  const aRe = new Float64Array(length + 1);
  const aIm = new Float64Array(length + 1);
  const bRe = new Float64Array(length + 1);
  const bIm = new Float64Array(length + 1);
  for (let n = length - 1; n > 0; n -= 1) {
    const share = 1 / (2 * n + 3);
    const lead = 1 / (2 * n - 1);
    const dRe = 1 + share * (z.re * aRe[n + 1] - z.im * aIm[n + 1]);
    const dIm = share * (z.re * aIm[n + 1] + z.im * aRe[n + 1]);
    const d = dRe * dRe + dIm * dIm;
    aRe[n] = lead * (z.re * dRe + z.im * dIm) / d;
    aIm[n] = lead * (z.im * dRe - z.re * dIm) / d;
    const rRe = half * (at(g.re, n - 1) * lead - at(g.re, n + 1) * share) - share * (z.re * bRe[n + 1] - z.im * bIm[n + 1]);
    const rIm = half * (at(g.im, n - 1) * lead - at(g.im, n + 1) * share) - share * (z.re * bIm[n + 1] + z.im * bRe[n + 1]);
    bRe[n] = (rRe * dRe + rIm * dIm) / d;
    bIm[n] = (rIm * dRe - rRe * dIm) / d;
  }
  // Write pₙ = uₙ·p₀ + vₙ and choose p₀ so that P starts at zero.
  let uRe = 1;
  let uIm = 0;
  let vRe = 0;
  let vIm = 0;
  let topRe = 0;
  let topIm = 0;
  let lowRe = 1;
  let lowIm = 0;
  for (let n = 1; n < length; n += 1) {
    const nextRe = aRe[n] * uRe - aIm[n] * uIm;
    uIm = aRe[n] * uIm + aIm[n] * uRe;
    uRe = nextRe;
    const next = aRe[n] * vRe - aIm[n] * vIm + bRe[n];
    vIm = aRe[n] * vIm + aIm[n] * vRe + bIm[n];
    vRe = next;
    const sign = n % 2 ? -1 : 1;
    lowRe += sign * uRe;
    lowIm += sign * uIm;
    topRe -= sign * vRe;
    topIm -= sign * vIm;
  }
  const low = lowRe * lowRe + lowIm * lowIm;
  const re = new Float64Array(length);
  const im = new Float64Array(length);
  re[0] = (topRe * lowRe + topIm * lowIm) / low;
  im[0] = (topIm * lowRe - topRe * lowIm) / low;
  for (let n = 1; n < length; n += 1) {
    re[n] = aRe[n] * re[n - 1] - aIm[n] * im[n - 1] + bRe[n];
    im[n] = aRe[n] * im[n - 1] + aIm[n] * re[n - 1] + bIm[n];
  }
  return { re, im };
}
