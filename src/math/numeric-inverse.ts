/** Inverse Fourier integrals, with care for poles on the axis and slow decay. */
import { add, magnitude, multiply, polar, real, scale, subtract, tau } from './complex';
import type { Complex } from './complex';
import {
  axisPoles, breaksOf, complexPower, constant, distinct, evaluator, exponential, landmarks, power, product, sum, variable,
} from './numeric-expression';
import type { AxisPole, Expr, FarShare, Sampled } from './numeric-expression';
import { knownTransform } from './numeric-known';
import { demodulate, isConstantZero, reflected, settle } from './numeric-shape';
import { buildSignal, costOf, edgeOf, isPoor, limitShares, sharpFrequencies, transform, transformPoles } from './numeric-signal';
import type { Signal } from './numeric-signal';
import { fitPanels, legendreAt, slopeOf } from './quadrature';
import type { Curve, Series } from './quadrature';
import { factorial, isZero } from './rational';
import type { Factored } from './rational';

const j: Complex = { re: 0, im: 1 };

/** Thrown when an integral has no finite value. */
export class Unbounded extends Error {
  constructor(readonly at: number, readonly reason: 'jump' | 'infinite' | 'grows') { super(reason); }
}

// Error function

export function erf(x: number): number {
  const size = Math.abs(x);
  if (size > 6) return Math.sign(x);
  const square = size * size;
  if (size < 3) {
    // Every term is positive, so nothing cancels.
    let term = size;
    let total = size;
    for (let n = 1; term > 1e-17 * total; n += 1) {
      term *= 2 * square / (2 * n + 1);
      total += term;
    }
    return Math.sign(x) * 2 / Math.sqrt(Math.PI) * Math.exp(-square) * total;
  }
  let fraction = 0;
  for (let n = 40; n > 0; n -= 1) fraction = n / 2 / (size + fraction);
  return Math.sign(x) * (1 - Math.exp(-square) / Math.sqrt(Math.PI) / (size + fraction));
}

/** The inverse transform of e^(−(ω/width)²)/(jω)^order: a step or ramp with a soft start. */
function softStep(t: number, order: number, width: number): number {
  let before = width / (2 * Math.sqrt(Math.PI)) * Math.exp(-((width * t / 2) ** 2));
  if (order === 0) return before;
  let value = (1 + erf(width * t / 2)) / 2;
  for (let m = 1; m < order; m += 1) [before, value] = [value, (t * value + 2 / width ** 2 * before) / m];
  return value;
}

// Poles on the axis

interface Ringing {
  at: number;
  width: number;
  /** Weights of 1/(jδ), 1/(jδ)² and so on. */
  weights: Complex[];
}

function derivativesAt(series: Series, half: number, x: number, count: number): Complex[] {
  const found: Complex[] = [];
  let current = series;
  for (let n = 0; n < count; n += 1) {
    found.push(legendreAt(current, x));
    current = slopeOf(current, half);
  }
  return found;
}

/** Splits off what makes the function infinite at one of its poles. Null when nothing is infinite there after all. */
function principal(value: Curve, { at: center, order: m }: AxisPole, reach: number): { weights: Complex[]; size: number } | null {
  const lifted: Curve = (x) => {
    const distance = x - center;
    return multiply(value(x), complexPower({ re: 0, im: distance }, m));
  };
  const half = reach / 2;
  const sides = [-1, 1].map((sign) => {
    const edges = sign > 0 ? [center, center + reach] : [center - reach, center];
    const { panels } = fitPanels([{ rate: real(0), g: lifted }], edges, 0, 0);
    const [share] = panels[0].shares;
    const smooth = Math.hypot(share.re[15], share.im[15], share.re[14], share.im[14]);
    const size = Math.max(magnitude(legendreAt(share, 0)), magnitude(legendreAt(share, 0.7)), magnitude(legendreAt(share, -0.7)));
    return { values: derivativesAt(share, half, -sign, m), smooth: smooth <= 1e-5 * size, size };
  });
  const size = Math.max(...sides.map((side) => side.size));
  if (size === 0) return null;
  if (sides.some(({ smooth, size: own }) => !smooth && own > 0)) throw new Unbounded(center, 'infinite');
  const weights: Complex[] = Array.from({ length: m }, () => real(0));
  for (let i = 0; i < m; i += 1) {
    const [low, high] = sides.map(({ values }) => scale(values[i], reach ** i / factorial(i)));
    if (magnitude(subtract(low, high)) > 1e-6 * size) throw new Unbounded(center, 'jump');
    const mean = scale(add(low, high), 0.5 / reach ** i);
    // Rounding is not a pole.
    if (magnitude(mean) * reach ** i > 1e-9 * size) weights[m - i - 1] = multiply(mean, complexPower(j, -i));
  }
  return weights.every(isZero) ? null : { weights, size };
}

/** Distance from each pole to the nearest other place where something happens. */
function clearance(e: Expr, at: number, poles: readonly AxisPole[], size: number): number {
  const others = [...poles.map((pole) => pole.at), ...breaksOf(e, at - 20 * size, at + 20 * size)];
  return others.map((x) => Math.abs(x - at)).filter((gap) => gap > 1e-9 * Math.max(Math.abs(at), size)).reduce((a, b) => Math.min(a, b), 4 * size);
}

function sizeOf(e: Expr): number {
  const sizes = landmarks(e).filter(({ wave }) => !wave).map(({ size }) => size).filter((size) => size > 0);
  const places = landmarks(e).map(({ at }) => Math.abs(at)).filter((at) => at > 0);
  return sizes.length ? Math.min(...sizes) : places.length ? Math.max(...places) : 1;
}

export interface TruePole extends AxisPole {
  /** Weights of 1/(j(x − at)), of its square and so on. Null when the function is infinite in another way. */
  weights: readonly Complex[] | null;
}

/** The real poles that the numerator does not cancel, with the order that remains. */
export function truePoles(e: Expr, limit = Infinity): TruePole[] {
  const poles = axisPoles(e, limit);
  if (!poles.length) return [];
  const size = sizeOf(e);
  const value = evaluator(e, size);
  return poles.flatMap((pole): TruePole[] => {
    try {
      const found = principal(value, pole, clearance(e, pole.at, poles, size) / 4);
      return found ? [{ at: pole.at, order: 1 + Math.max(...found.weights.flatMap((weight, i) => isZero(weight) ? [] : [i])), weights: found.weights }] : [];
    } catch (problem) {
      if (problem instanceof Unbounded) return [{ ...pole, weights: null }];
      throw problem;
    }
  });
}

/**
 * The same, once the delays are split off so that each share is smooth near its poles.
 * With causal poles, 1/(j(ω − ω₀)) stands for a swing that switches on, and its square for one that grows.
 */
export function swingsOf(e: Expr, limit = Infinity): TruePole[] {
  const found: { at: number; weights: Complex[] }[] = [];
  for (const { rate, g } of demodulate(e, true) ?? [{ rate: real(0), g: e }]) {
    for (const { at, weights } of truePoles(g, limit)) {
      if (!weights) continue;
      let twin = found.find((other) => Math.abs(other.at - at) <= 1e-9 * Math.abs(at));
      if (!twin) found.push(twin = { at, weights: [] });
      const { weights: total } = twin;
      const turn = polar(1, rate.im * at);
      // e^(jτω) = e^(jτω₀)·(1 + τ·jδ + (τ·jδ)²/2 + …)
      weights.forEach((weight, m) => {
        for (let l = 0; l <= m; l += 1) total[m - l] = add(total[m - l] ?? real(0), scale(multiply(weight, turn), rate.im ** l / factorial(l)));
      });
    }
  }
  return found.flatMap(({ at, weights }) => {
    const list = Array.from(weights, (weight) => weight ?? real(0));
    const most = Math.max(...list.map(magnitude));
    const order = 1 + Math.max(-1, ...list.flatMap((weight, i) => magnitude(weight) > 1e-9 * most ? [i] : []));
    return order ? [{ at, order, weights: list }] : [];
  });
}

/** The first true pole, or null. */
export const poleOf = (e: Expr): number | null => truePoles(e)[0]?.at ?? null;
/** Takes the poles on the axis out of g and returns them as swings with a soft start. */
function withoutPoles(g: Expr): { rest: Expr; rings: Ringing[] } {
  const bounds = [settle(g), settle(reflected(g))].every(isConstantZero) ? 1e3 * Math.max(...landmarks(g).map(({ at, size }) => Math.abs(at) + size)) : Infinity;
  const poles = axisPoles(g, bounds);
  if (!poles.length) return { rest: g, rings: [] };
  const size = sizeOf(g);
  const value = evaluator(g, size);
  const rings: Ringing[] = [];
  for (const pole of poles) {
    const gap = clearance(g, pole.at, poles, size);
    const found = principal(value, pole, gap / 4);
    if (!found) continue;
    const width = gap / 7;
    // Match e^(+(δ/width)²) times the weights, so that the soft start cancels the pole exactly.
    const weights = found.weights.map((_, m) => {
      let total = real(0);
      for (let l = 0; m + 2 * l < found.weights.length; l += 1) {
        total = add(total, scale(found.weights[m + 2 * l], (-1) ** l / (width ** (2 * l) * factorial(l))));
      }
      return total;
    });
    rings.push({ at: pole.at, width, weights });
  }
  if (!rings.length) return { rest: g, rings };
  const infinite = (x: number) => {
    let total = real(0);
    for (const { at, width, weights } of rings) {
      const distance = x - at;
      if (Math.abs(distance) > 7 * width) continue;
      let sumOfAll = real(0);
      const inverse = { re: 0, im: -1 / distance };
      for (let m = weights.length - 1; m >= 0; m -= 1) sumOfAll = multiply(add(sumOfAll, weights[m]), inverse);
      total = add(total, scale(sumOfAll, Math.exp(-((distance / width) ** 2))));
    }
    return total;
  };
  const difference: Curve = (x) => subtract(value(x), infinite(x));
  const at: Curve = (x) => {
    for (const { at: center, width, weights } of rings) {
      // Too close to the pole only rounding is left, so continue the curve from a little further out.
      const reach = width * (weights.length === 1 ? 1e-3 : weights.length === 2 ? 1e-2 : 3e-2);
      const distance = x - center;
      if (Math.abs(distance) >= reach) continue;
      const sign = distance < 0 ? -1 : 1;
      const u = Math.abs(distance) / reach;
      const points = [1, 1.5, 2, 2.5];
      return points.map((p, i) => scale(difference(center + sign * p * reach),
        points.reduce((share, q, k) => k === i ? share : share * (u - q) / (p - q), 1))).reduce(add);
    }
    return difference(x);
  };
  const marks = rings.flatMap(({ at: center, width }) => [-7, 0, 7].map((k) => ({ at: center + k * width, size: width })));
  return { rest: { kind: 'mended', base: g, at, marks }, rings };
}

// Inverse transform

export interface Echo {
  at: number;
  weight: Complex;
  order: number;
}
export interface Inverse {
  at: Curve;
  breaks: (lo: number, hi: number) => number[];
  impulses: Echo[];
  /** True when every part has a formula. */
  exact: boolean;
  poor: boolean;
  /** The range in time that shows it. */
  view: [number, number];
}

interface Part {
  at: Curve;
  breaks: (lo: number, hi: number) => number[];
  impulses: Echo[];
  exact: boolean;
  poor: boolean;
  view: readonly [number, number];
}

const back = 1 / tau;

function knownPart(g: Expr): Part | null {
  const known = knownTransform(g, true);
  if (!known) return null;
  // x(t) = F(−t)/2π
  const curve = product([constant(back), reflected(known.density)]);
  const { at, breaks, view } = isConstantZero(curve)
    ? { at: () => real(0), breaks: () => [], view: [0, 0] as const }
    : buildView(curve);
  return {
    at, breaks, view, exact: true, poor: false,
    impulses: known.spikes.map((spike) => ({ at: spike.at ? -spike.at : 0, order: spike.order, weight: scale(spike.weight, back * (spike.order % 2 ? -1 : 1)) })),
  };
}
function buildView(curve: Expr) {
  const marks = landmarks(curve);
  const size = sizeOf(curve);
  const fixed = marks.filter(({ wave }) => !wave);
  const places = fixed.length ? fixed : [{ at: 0, size }];
  return {
    at: evaluator(curve, size),
    breaks: (lo: number, hi: number) => breaksOf(curve, lo, hi),
    view: [Math.min(...places.map((mark) => mark.at - 60 * mark.size)), Math.max(...places.map((mark) => mark.at + 60 * mark.size))] as const,
  };
}

/** Most impulses in a train that repeats forever. */
const mostEchoes = 60;

function numericPart(g: Expr): Part {
  const { rest, rings } = withoutPoles(g);
  const signal = buildSignal(rest);
  for (const { left, right } of signal.pieces) {
    for (const side of [left, right]) if (edgeOf(side).edge > 0) throw new Unbounded(0, 'grows');
  }
  const impulses: Echo[] = signal.lines.map(({ omega, weight }) => ({ at: omega ? -omega : 0, weight, order: 0 }));
  for (const { omega, order, right, left } of limitShares(signal.pieces)) {
    const mean = scale(add(right, left), 0.5);
    if (magnitude(mean) > 1e-9 * magnitude(right)) impulses.push({ at: omega ? -omega : 0, order, weight: multiply(mean, complexPower(j, -order)) });
  }
  for (const wave of signal.waves) {
    const peak = Math.max(...[0, 1, 2, 3].map((n) => magnitude(wave.weight(n))));
    for (let n = -mostEchoes; n <= mostEchoes; n += 1) {
      if (magnitude(wave.weight(n)) > 1e-9 * peak) impulses.push({ at: n ? -n * wave.omega : 0, weight: wave.weight(n), order: 0 });
    }
  }
  // Slow decay means that the result jumps, bends or is infinite at one moment for each swing.
  const sharp: { at: number; infinite: boolean }[] = [];
  for (const { left, right } of signal.pieces) {
    for (const [side, mirror] of [[left, -1], [right, 1]] as const) {
      if (side.kind !== 'shares') continue;
      for (const { rate, lead } of side.terms) {
        if (rate.re === 0 && lead !== null && lead !== 'small' && lead.p > -4) sharp.push({ at: rate.im ? -mirror * rate.im : 0, infinite: lead.p > -1 });
      }
    }
  }
  const size = 1 / signal.scale;
  const whole: Curve = (t) => {
    let total = scale(transform(signal, { re: 0, im: -t }), back);
    for (const { at, width, weights } of rings) {
      const swing = polar(1, at * t);
      weights.forEach((weight, m) => { if (!isZero(weight)) total = add(total, scale(multiply(weight, swing), softStep(t, m + 1, width))); });
    }
    return total;
  };
  const at: Curve = (t) => {
    for (const spot of sharp) {
      const near = spot.infinite ? 1e-3 * size : Math.max(1e-10 * size, 1e-13 * Math.abs(t));
      if (Math.abs(t - spot.at) < near) return scale(add(whole(spot.at - near), whole(spot.at + near)), 0.5);
    }
    return whole(t);
  };
  // The narrowest and widest features in ω set the range in time.
  const [lo, hi] = signal.view;
  const widest = Math.max(Math.abs(lo), Math.abs(hi), signal.scale);
  const reach = Math.max(8 / signal.scale, 40 / widest, ...rings.map(({ width }) => 1 / width));
  return {
    at, impulses, exact: false, poor: isPoor(signal), view: [-reach, reach],
    breaks: (from, to) => distinct(sharp.map((spot) => spot.at).filter((x) => x >= from && x <= to), 1e-12 * size),
  };
}

/** (1/2π)·∫ X(ω)·e^(jωt) dω for an expression in ω. Throws Unbounded when it is infinite. */
export function inverse(e: Expr): Inverse {
  const shares = demodulate(e, true) ?? [{ rate: real(0), g: e }];
  const parts = shares.map(({ rate, g }) => ({ late: -rate.im, part: knownPart(g) ?? numericPart(g) }));
  const impulses: Echo[] = [];
  for (const { late, part } of parts) {
    for (const echo of part.impulses) {
      const at = echo.at + late || 0;
      const twin = impulses.find((other) => other.order === echo.order && Math.abs(other.at - at) <= 1e-12 * Math.abs(at));
      if (twin) twin.weight = add(twin.weight, echo.weight);
      else impulses.push({ ...echo, at });
    }
  }
  const at: Curve = parts.length === 1 && parts[0].late === 0 ? parts[0].part.at : (t) => {
    let re = 0;
    let im = 0;
    for (const { late, part } of parts) {
      const value = part.at(t - late);
      re += value.re;
      im += value.im;
    }
    return { re, im };
  };
  const loudest = Math.max(0, ...impulses.map(({ weight }) => magnitude(weight)));
  const moments = impulses.filter(({ weight }) => magnitude(weight) > 0.03 * loudest).map((echo) => echo.at);
  const views = parts.filter(({ part }) => part.view[1] > part.view[0]).map(({ late, part }) => [late + part.view[0], late + part.view[1]]);
  const [lo, hi] = visibleRange(at, Math.min(...views.map((view) => view[0])), Math.max(...views.map((view) => view[1])));
  return {
    at,
    breaks: (from, to) => distinct(parts.flatMap(({ late, part }) => part.breaks(from - late, to - late).map((t) => t + late)), 1e-13 * (to - from)),
    impulses: impulses.filter(({ weight }) => !isZero(weight)).sort((a, b) => a.at - b.at),
    exact: parts.every(({ part }) => part.exact),
    poor: parts.some(({ part }) => part.poor),
    view: [Math.min(lo, ...moments), Math.max(hi, ...moments)],
  };
}

/** The part of a range where the curve has not settled yet. */
function visibleRange(at: Curve, lo: number, hi: number): [number, number] {
  if (!(hi > lo)) return [0, 0];
  const middle = (lo + hi) / 2;
  const count = 36;
  // Crowd the samples around the middle, where most happens.
  const side = (end: number) => Array.from({ length: count }, (_, i) => middle + (end - middle) * 1.17 ** (i - count + 1));
  const [early, late] = [side(lo), side(hi)].map((times) => times.map((t) => ({ t, value: at(t) })));
  const all = [...early, ...late].map(({ value }) => value);
  const sizes = all.map((value) => magnitude(subtract(value, all[count - 1]))).filter(Number.isFinite).sort((a, b) => a - b);
  // Skip the largest few, which may sit next to an infinite point.
  const range = sizes[Math.floor(0.95 * (sizes.length - 1))] ?? 0;
  const edge = (list: typeof early) => {
    const last = list[count - 1].value;
    let i = count - 1;
    while (i >= 0 && !(magnitude(subtract(list[i].value, last)) > 0.04 * range)) i -= 1;
    return i < 0 ? middle : list[i].t;
  };
  return range > 0 ? [edge(early), edge(late)] : [lo, hi];
}

// Spectra as expressions

const jOmega = product([constant(j), variable]);

/** A sum of exact fractions along s = jω. */
export function fromFactored(pieces: readonly Factored[]): Expr {
  return sum(pieces.map(({ gain, zeros, poles, delay }) => product([
    constant(gain),
    ...zeros.map((z) => sum([jOmega, constant(scale(z, -1))])),
    ...poles.map(({ at }) => power(sum([jOmega, constant(scale(at, -1))]), -1)),
    exponential(product([constant({ re: 0, im: -delay }), variable])),
  ])));
}

/** The Fourier transform of everything that is neither a wave nor an impulse, when it has a formula. */
export function knownSpectrum(signal: Signal): Expr | null {
  if (!signal.pieces.length) return null;
  const known = knownTransform(sum(signal.pieces.map(({ source }) => source)), poleOf(signal.source) === null);
  return known && !known.spikes.length ? known.density : null;
}

/** Most jumps and corners that are followed one by one. */
const mostSharp = 64;

/** The slow decay of a spectrum: Σ jump/(jω) + jump of the slope/(jω)² + … for each jump and corner of the signal. */
function decayOf(signal: Signal): { shares: FarShare[]; complete: boolean } {
  const source = sum(signal.pieces.map((piece) => piece.source));
  const value = evaluator(source, signal.scale);
  const size = signal.scale;
  const [lo, hi] = signal.view;
  const reach = 4 * (hi - lo) + 10 * size;
  const all = breaksOf(source, lo - reach, hi + reach);
  const count = 6;
  let smooth = true;
  const found = all.map((at, i) => {
    const gaps = [at - (all[i - 1] ?? -Infinity), (all[i + 1] ?? Infinity) - at].map((gap) => Math.min(size, gap));
    const [before, after] = gaps.map((gap, side) => {
      const edges = side ? [at, at + gap] : [at - gap, at];
      const [share] = fitPanels([{ rate: real(0), g: value }], edges, 0, 0).panels[0].shares;
      // A root such as √|t| has no slopes to work with at its corner.
      if (Math.hypot(share.re[15], share.im[15], share.re[14], share.im[14]) > 1e-6 * magnitude(legendreAt(share, 0))) smooth = false;
      return derivativesAt(share, gap / 2, side ? -1 : 1, count);
    });
    const jumps = before.map((low, m) => scale(subtract(after[m], low), size ** m));
    const noise = 1e-8 * Math.max(...[before, after].flatMap((side) => side.map((z, m) => magnitude(z) * size ** m)));
    return { at, jumps, noise, size: Math.max(...jumps.map(magnitude)) };
  });
  const loudest = Math.max(0, ...found.map((each) => each.size));
  const kept = found.filter((each) => each.size > Math.max(each.noise, 1e-9 * loudest)).sort((a, b) => b.size - a.size);
  const shares = kept.slice(0, mostSharp).map(({ at, jumps, noise }) => ({
    rate: { re: 0, im: -at },
    g: sum(jumps.flatMap((jump, m) => magnitude(jump) > noise ? [product([constant(scale(jump, size ** -m)), power(jOmega, -m - 1)])] : [])),
  }));
  const goesOn = signal.pieces.some(({ left, right }) => [left, right].some((side) => side.kind === 'wave' || side.kind === 'rough'));
  return { shares, complete: smooth && kept.length <= mostSharp && !goesOn };
}

export interface Spectrum {
  density: Expr;
  /** False when its decay at high frequencies is only partly known. */
  complete: boolean;
}

/** The spectrum of a signal without its lines. */
export function fromSignal(signal: Signal): Spectrum {
  const echoes = signal.impulses.map(({ at, weight }) => product([constant(weight), exponential(product([constant({ re: 0, im: -at }), variable]))]));
  if (!signal.pieces.length) return { density: sum(echoes), complete: true };
  const known = knownSpectrum(signal);
  if (known) return { density: sum([known, ...echoes]), complete: true };
  const smooth: Signal = { ...signal, impulses: [], lines: [], waves: [] };
  const size = signal.scale;
  const { shares, complete } = decayOf(signal);
  const at: Curve = (omega) => transform(smooth, { re: 0, im: omega });
  let from = 40 / size;
  if (!shares.length) {
    const peak = Math.max(...[0.03, 0.1, 0.3, 1, 3].map((x) => magnitude(at(x / size)) || 0));
    from = 2 / size;
    while (from < 1e3 / size && [1, 1.07, 1.13].some((x) => magnitude(at(from * x)) + magnitude(at(-from * x)) > 1e-14 * peak)) from *= 1.2;
  }
  const curve: Sampled = {
    at, from, right: shares, left: shares, scale: 1 / size, cost: costOf(smooth),
    breaks: (lo, hi) => [...sharpFrequencies(smooth), ...transformPoles(smooth, Math.max(Math.abs(lo), Math.abs(hi))).map((pole) => pole.at)].filter((x) => x >= lo && x <= hi),
    poles: (limit) => transformPoles(smooth, limit),
  };
  return { density: sum([{ kind: 'sampled', curve, slope: 1, shift: 0 }, ...echoes]), complete };
}

/** A curve without structure. Its decay is guessed from two points far out. The hint is a size to use when it has none, like 1/ω. */
export function fromCurve(at: Curve, knots: (lo: number, hi: number) => number[], poles: readonly AxisPole[], hint = 1): Expr {
  const places = [...poles.map((pole) => Math.abs(pole.at)), ...knots(-1e15, 1e15).map(Math.abs)].filter((x) => x > 0);
  const size = places.length ? Math.max(...places) : widthOf(at, hint);
  const from = 30 * size;
  const guess = (sign: number): Sampled['right'] => {
    const [near, far] = [from, 2 * from].map((x) => magnitude(at(sign * x)));
    if (!(far > 1e-14 * magnitude(at(sign * size * 1.1)))) return [];
    const p = Math.round(Math.log2(far / near) * 2) / 2;
    return [{ rate: real(0), g: { kind: 'far', at, lead: scale(at(sign * 1e3 * from), (1e3 * from) ** -p), power: p } }];
  };
  const curve: Sampled = {
    at, from, right: guess(1), left: guess(-1), scale: size, cost: 1,
    breaks: (lo, hi) => [...knots(lo, hi), ...poles.map((pole) => pole.at).filter((x) => x >= lo && x <= hi)],
    poles: (limit) => poles.filter((pole) => Math.abs(pole.at) <= limit),
  };
  return { kind: 'sampled', curve, slope: 1, shift: 0 };
}

/** The frequency where the logarithmic slope changes most. */
function widthOf(at: Curve, hint: number): number {
  let best = hint;
  let most = 1e-3;
  const level = (k: number) => Math.log(magnitude(at(10 ** (k / 2))) || 1e-300);
  for (let k = -24; k <= 30; k += 1) {
    const bend = Math.abs(level(k + 1) - 2 * level(k) + level(k - 1));
    if (Number.isFinite(bend) && bend > most) [most, best] = [bend, 10 ** (k / 2)];
  }
  return best;
}
