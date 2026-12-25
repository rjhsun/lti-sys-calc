import { add, divide, magnitude, multiply, polar, real, scale, subtract } from './complex';
import type { Complex } from './complex';

/** Coefficients from the constant term up. */
export type Poly = readonly Complex[];

const zero = real(0);
export const one = real(1);
const infinite: Complex = { re: Infinity, im: 0 };
export const isZero = (z: Complex) => z.re === 0 && z.im === 0;
const precision = Number.EPSILON;

/** How close two roots must be to count as the same one. */
export const same = (a: Complex, b: Complex, tolerance = 1e-9) =>
  Math.hypot(a.re - b.re, a.im - b.im) <= tolerance * Math.max(magnitude(a), magnitude(b));

/** Divides real numbers in one step, so that round values stay round. */
const ratio = (a: Complex, b: Complex) => a.im || b.im ? divide(a, b) : real(a.re / b.re);

export function trim(p: Poly): Poly {
  let length = p.length;
  while (length > 0 && isZero(p[length - 1])) length -= 1;
  return length === p.length ? p : p.slice(0, length);
}

/** Adds, and drops what rounding leaves behind when terms cancel. */
export function sum(terms: readonly Complex[], tolerance = 1e-14): Complex {
  let re = 0;
  let im = 0;
  let size = 0;
  for (const term of terms) {
    re += term.re;
    im += term.im;
    size += magnitude(term);
  }
  const noise = tolerance * size;
  return { re: Math.abs(re) <= noise ? 0 : re, im: Math.abs(im) <= noise ? 0 : im };
}
export function polySum(polys: readonly Poly[], tolerance = 1e-14): Poly {
  if (polys.length === 1) return trim(polys[0]);
  const length = Math.max(0, ...polys.map((p) => p.length));
  return trim(Array.from({ length }, (_, i) => sum(polys.filter((p) => i < p.length).map((p) => p[i]), tolerance)));
}
export const polyAdd = (a: Poly, b: Poly): Poly => polySum([a, b]);

export function polyMultiply(a: Poly, b: Poly): Poly {
  if (!a.length || !b.length) return [];
  const result: Complex[] = Array.from({ length: a.length + b.length - 1 }, () => zero);
  a.forEach((x, i) => b.forEach((y, j) => { result[i + j] = add(result[i + j], multiply(x, y)); }));
  return trim(result);
}
export function polyAt(p: Poly, s: Complex): Complex {
  let re = 0;
  let im = 0;
  for (let i = p.length - 1; i >= 0; i -= 1) {
    const next = re * s.re - im * s.im + p[i].re;
    im = re * s.im + im * s.re + p[i].im;
    re = next;
  }
  return { re, im };
}

/** Multiplies conjugate pairs together, so that real coefficients stay exactly real. */
export function fromRoots(roots: readonly Complex[], gain = one): Poly {
  const waiting = [...roots];
  let p: Poly = [gain];
  while (waiting.length) {
    const root = waiting.pop()!;
    const partner = root.im ? waiting.findIndex((z) => z.re === root.re && z.im === -root.im) : -1;
    if (partner >= 0) {
      waiting.splice(partner, 1);
      p = polyMultiply(p, [real(root.re ** 2 + root.im ** 2), real(-2 * root.re), one]);
    } else p = polyMultiply(p, [scale(root, -1), one]);
  }
  return p;
}

function squareRoot(z: Complex): Complex {
  if (z.im === 0) return z.re < 0 ? { re: 0, im: Math.sqrt(-z.re) } : real(Math.sqrt(z.re));
  return polar(Math.sqrt(magnitude(z)), Math.atan2(z.im, z.re) / 2);
}

function quadraticRoots([c, b, a]: Poly): Complex[] {
  const root = squareRoot(subtract(multiply(b, b), scale(multiply(a, c), 4)));
  // Choose the sign that adds, so that close cancellation cannot spoil the small root.
  const plus = b.re * root.re + b.im * root.im >= 0;
  const q = scale(plus ? add(b, root) : subtract(b, root), -0.5);
  return isZero(q) ? [zero, zero] : [divide(q, a), divide(c, q)];
}

/** Starting circles from the upper hull of log|coefficient|, so widely spread roots converge too. */
function startingPoints(p: Poly): Complex[] {
  const logs = p.map((c) => Math.log(magnitude(c)));
  const hull: number[] = [];
  for (let i = 0; i < p.length; i += 1) {
    if (logs[i] === -Infinity) continue;
    while (hull.length > 1) {
      const [a, b] = [hull[hull.length - 2], hull[hull.length - 1]];
      if ((logs[b] - logs[a]) * (i - a) > (logs[i] - logs[a]) * (b - a)) break;
      hull.pop();
    }
    hull.push(i);
  }
  const points: Complex[] = [];
  for (let h = 1; h < hull.length; h += 1) {
    const [low, high] = [hull[h - 1], hull[h]];
    const radius = Math.exp((logs[low] - logs[high]) / (high - low));
    for (let k = 0; k < high - low; k += 1) points.push(polar(radius, 2 * Math.PI * k / (high - low) + 0.7 + h));
  }
  return points;
}

/** The size of the rounding error to expect in p at a distance r from the origin. */
function noiseAt(p: Poly, r: number): number {
  let size = 0;
  for (let i = p.length - 1; i >= 0; i -= 1) size = size * r + magnitude(p[i]);
  return 2 * p.length * precision * size;
}

export function choose(n: number, k: number): number {
  let result = 1;
  for (let i = 0; i < k; i += 1) result = result * (n - i) / (i + 1);
  return Math.round(result);
}
export const factorial = (n: number): number => n < 2 ? 1 : n * factorial(n - 1);

/** The k-th derivative over k!, which is one coefficient of the series around each point. */
const slope = (p: Poly, k: number): Poly => k ? p.slice(k).map((c, i) => scale(c, choose(i + k, k))) : p;

function aberth(p: Poly): Complex[] {
  const first = slope(p, 1);
  const z = startingPoints(p);
  const settled = z.map(() => false);
  for (let pass = 0; pass < 120 && settled.includes(false); pass += 1) {
    for (let i = 0; i < z.length; i += 1) {
      if (settled[i]) continue;
      const value = polyAt(p, z[i]);
      if (magnitude(value) <= noiseAt(p, magnitude(z[i])) / 8) {
        settled[i] = true;
        continue;
      }
      const newton = divide(value, polyAt(first, z[i]));
      if (!Number.isFinite(newton.re) || !Number.isFinite(newton.im)) {
        z[i] = multiply(z[i], { re: 1.01, im: 0.01 });
        continue;
      }
      let pull = zero;
      for (let k = 0; k < z.length; k += 1) {
        const gap = subtract(z[i], z[k]);
        if (k !== i && !isZero(gap)) pull = add(pull, divide(one, gap));
      }
      const step = divide(newton, subtract(one, multiply(newton, pull)));
      if (!Number.isFinite(step.re) || !Number.isFinite(step.im)) continue;
      z[i] = subtract(z[i], step);
      if (magnitude(step) <= precision * magnitude(z[i])) settled[i] = true;
    }
  }
  return z;
}

/** What the roots leave of the coefficients when multiplied out again, and the largest relative change. */
function remainder(p: Poly, z: readonly Complex[]): { rest: Poly; misfit: number } {
  const lead = p[p.length - 1];
  const again = fromRoots(z, lead);
  const sizes = fromRoots(z.map((root) => real(-magnitude(root))), real(magnitude(lead)));
  const rest = p.map((c, i) => subtract(c, again[i] ?? zero));
  return { rest, misfit: Math.max(...rest.map((c, i) => magnitude(c) / magnitude(sizes[i]))) };
}

const isCrowded = (z: Complex, all: readonly Complex[]) => all.some((other) => other !== z && magnitude(subtract(other, z)) < 0.03 * magnitude(z));

/**
 * Moves close roots until their product gives the polynomial back.
 * Each one alone may sit anywhere inside the rounding noise, but together they must agree.
 */
function agree(p: Poly, input: readonly Complex[]): readonly Complex[] {
  if (!input.some((z) => isCrowded(z, input))) return input;
  let best = input;
  let { rest, misfit } = remainder(p, best);
  let z = input;
  for (let pass = 0; pass < 40 && misfit > precision * p.length; pass += 1) {
    const now = z;
    z = now.map((root, i) => {
      const others = now.reduce((all, other, k) => k === i ? all : multiply(all, subtract(root, other)), p[p.length - 1]);
      const step = divide(polyAt(rest, root), others);
      const limit = 0.003 * magnitude(root);
      const size = magnitude(step);
      return Number.isFinite(size) ? subtract(root, scale(step, size > limit ? limit / size : 1)) : root;
    });
    const next = remainder(p, z);
    rest = next.rest;
    if (next.misfit < misfit) [best, misfit] = [z, next.misfit];
  }
  return best;
}

interface Repeated {
  at: Complex;
  times: number;
  /** How far rounding may have moved it. */
  error: number;
}

/** Newton steps on the derivative in which a root of this multiplicity is a simple one. */
function refine(p: Poly, start: Complex, times: number): Repeated {
  const f = slope(p, times - 1);
  const g = slope(f, 1);
  let at = start;
  for (let i = 0; i < 6; i += 1) {
    const value = polyAt(f, at);
    if (isZero(value)) break;
    const step = divide(value, polyAt(g, at));
    if (!Number.isFinite(step.re) || !Number.isFinite(step.im) || magnitude(step) > 0.1 * magnitude(at)) break;
    at = subtract(at, step);
    if (magnitude(step) <= precision * magnitude(at)) break;
  }
  return { at, times, error: noiseAt(f, magnitude(at)) / magnitude(polyAt(g, at)) };
}

/** Rounding spreads a root of multiplicity m by about the m-th root of the precision. */
function spread(p: Poly, at: Complex, times: number): number {
  const lead = magnitude(polyAt(slope(p, times), at));
  return Math.min(0.3 * magnitude(at), 3 * (50 * noiseAt(p, magnitude(at)) / lead) ** (1 / times));
}
function isRepeated(p: Poly, { at, times }: Repeated): boolean {
  for (let k = 0; k < times; k += 1) {
    const f = slope(p, k);
    if (magnitude(polyAt(f, at)) > 50 * noiseAt(f, magnitude(at))) return false;
  }
  return true;
}

/** Merges repeated roots that rounding pulled apart. */
function gather(guesses: readonly Complex[], p: Poly): Repeated[] {
  let waiting = [...guesses];
  const found: Repeated[] = [];
  const near = (z: Complex, reach: number) => waiting.filter((other) => magnitude(subtract(other, z)) <= reach);
  const pick = (times: number): boolean => {
    for (const z of waiting) {
      if (near(z, 0.3 * magnitude(z)).length < times) continue;
      const group = [...waiting].sort((a, b) => magnitude(subtract(a, z)) - magnitude(subtract(b, z))).slice(0, times);
      const mean = scale(group.reduce(add), 1 / times);
      if (magnitude(subtract(group[times - 1], z)) > 2 * spread(p, mean, times)) continue;
      const root = refine(p, mean, times);
      // Part of a larger cluster also looks repeated, but its center then lies elsewhere.
      if (!isRepeated(p, root) || magnitude(subtract(root.at, mean)) > 1e-3 * spread(p, mean, times)) continue;
      found.push(root);
      waiting = waiting.filter((other) => !group.includes(other));
      return true;
    }
    return false;
  };
  for (let times = waiting.length; times > 1; times -= 1) while (waiting.length >= times && pick(times));
  const single = (z: Complex): Repeated => isCrowded(z, guesses) ? { at: z, times: 1, error: 0 } : refine(p, z, 1);
  const merged = [...found, ...waiting.map(single)];
  const fits = () => remainder(p, merged.flatMap(({ at, times }) => Array.from({ length: times }, () => at))).misfit < 1e-13 * p.length;
  return !found.length || fits() ? merged : guesses.map(single);
}
/** Sets a part to zero when it is only rounding noise. */
function snap({ at, times, error }: Repeated): Repeated {
  const noise = Math.min(4 * error, 1e-6 * magnitude(at));
  return { at: { re: Math.abs(at.re) <= noise ? 0 : at.re, im: Math.abs(at.im) <= noise ? 0 : at.im }, times, error };
}

/** A real polynomial has roots that are real or in conjugate pairs. */
function pairUp(input: readonly Repeated[]): Repeated[] {
  const waiting = [...input];
  const result: Repeated[] = [];
  while (waiting.length) {
    const root = waiting.shift()!;
    const { at, times, error } = root;
    if (at.im === 0) {
      result.push(root);
      continue;
    }
    const mirror = { re: at.re, im: -at.im };
    let partner = -1;
    let gap = 2 * Math.abs(at.im);
    waiting.forEach((other, i) => {
      const distance = magnitude(subtract(other.at, mirror));
      if (other.times === times && distance < gap) [partner, gap] = [i, distance];
    });
    if (partner < 0) result.push({ at: real(at.re), times, error });
    else {
      const [{ at: other }] = waiting.splice(partner, 1);
      const [re, im] = [(at.re + other.re) / 2, Math.abs(at.im - other.im) / 2];
      result.push({ at: { re, im }, times, error }, { at: { re, im: -im }, times, error });
    }
  }
  return result;
}

const finite = (p: Poly) => p.every((c) => Number.isFinite(c.re) && Number.isFinite(c.im));

export function roots(input: Poly): Complex[] {
  let p = trim(input);
  const found: Complex[] = [];
  while (p.length > 1 && isZero(p[0])) {
    found.push(zero);
    p = p.slice(1);
  }
  const degree = p.length - 1;
  if (degree < 1 || !finite(p)) return found;
  // Work in units near the typical root size, so that picoseconds and hours fit alike. Powers of 2 keep it exact.
  const log = (c: Complex) => Math.log2(magnitude(c));
  const unit = Math.round((log(p[0]) - log(p[degree])) / degree);
  const lead = Math.round(log(p[degree]));
  const q = p.map((c, i) => scale(c, 2 ** (unit * (i - degree) - lead)));
  /** Back to the real size, without negative zeros. */
  const grown = (z: Complex): Complex => ({ re: z.re * 2 ** unit || 0, im: z.im * 2 ** unit || 0 });
  if (degree === 1) return [...found, grown(scale(ratio(q[0], q[1]), -1))];
  const isReal = q.every((c) => Math.abs(c.im) <= 1e-13 * magnitude(c));
  const clean = isReal ? q.map((c) => real(c.re)) : q;
  const gathered = gather(degree === 2 ? quadraticRoots(clean) : agree(clean, aberth(clean)), clean).map(snap);
  const settled = isReal ? pairUp(gathered) : gathered;
  settled.sort((a, b) => magnitude(a.at) - magnitude(b.at));
  return [...found, ...settled.flatMap(({ at, times }) => Array.from({ length: times }, () => grown(at)))];
}

export type Source = 'input' | 'system';
export interface Pole {
  at: Complex;
  source: Source;
}

/** gain · ∏(s − zero) / ∏(s − pole) · e^(−delay·s), switched on at the delay. */
export interface Factored {
  delay: number;
  gain: Complex;
  /** After a cascade each zero also says whose it is. */
  zeros: readonly (Complex & { source?: Source })[];
  poles: readonly Pole[];
  /** Roots that appeared in both places and dropped out. */
  canceled: readonly Complex[];
}

/** Drops each zero that sits on a pole. */
export function fromParts(delay: number, gain: Complex, allZeros: readonly Complex[], allPoles: readonly Pole[], before: readonly Complex[] = []): Factored {
  const zeros = [...allZeros];
  const poles: Pole[] = [];
  const canceled = [...before];
  for (const pole of allPoles) {
    const match = zeros.findIndex((z) => same(z, pole.at));
    if (match >= 0) canceled.push(...zeros.splice(match, 1));
    else poles.push(pole);
  }
  return { delay, gain, zeros, poles, canceled };
}

export function factor(num: Poly, den: Poly, delay: number, source: Source): Factored {
  const top = trim(num);
  const bottom = trim(den);
  const gain = top.length ? ratio(top[top.length - 1], bottom[bottom.length - 1]) : zero;
  return fromParts(delay, gain, roots(top), roots(bottom).map((at) => ({ at, source })));
}

export const tagged = (zeros: readonly Complex[], source: Source) => zeros.map(({ re, im }) => ({ re, im, source }));

export const cascade = (x: Factored, h: Factored): Factored =>
  fromParts(x.delay + h.delay, multiply(x.gain, h.gain), [...tagged(x.zeros, 'input'), ...tagged(h.zeros, 'system')], [...x.poles, ...h.poles]);

/** Stops short of overflow, so that sums of growing terms stay finite. */
export const boundedExp = (x: number) => Math.exp(Math.min(300, x));

/** Plain arithmetic instead of complex helpers, since plots call this thousands of times for each frame. */
export function valueAt({ gain, zeros, poles, delay }: Factored, s: Complex): Complex {
  let { re, im } = gain;
  // Pair each zero with a pole so that high orders cannot overflow.
  for (let i = 0; i < zeros.length || i < poles.length; i += 1) {
    if (i < zeros.length) {
      const x = s.re - zeros[i].re;
      const y = s.im - zeros[i].im;
      [re, im] = [re * x - im * y, re * y + im * x];
    }
    if (i < poles.length) {
      const x = s.re - poles[i].at.re;
      const y = s.im - poles[i].at.im;
      const size = x * x + y * y;
      if (size === 0) return isZero(gain) ? zero : infinite;
      [re, im] = [(re * x + im * y) / size, (im * x - re * y) / size];
    }
  }
  if (!delay) return { re, im };
  const size = boundedExp(-s.re * delay);
  const x = size * Math.cos(s.im * delay);
  const y = -size * Math.sin(s.im * delay);
  return { re: re * x - im * y, im: re * y + im * x };
}
/** Adds fractions that share their delay. The poles stay exactly as they are. */
export function addFactored(pieces: readonly Factored[]): Factored {
  const present = pieces.filter(({ gain }) => !isZero(gain));
  if (present.length === 1) return present[0];
  const delay = pieces[0]?.delay ?? 0;
  if (!present.length) return { delay, gain: zero, zeros: [], poles: [], canceled: [] };

  const poles: Pole[] = [];
  /** What the shared denominator has beyond the poles of one piece. */
  const beyond = (piece: Factored) => {
    const rest = [...poles];
    const extra: Pole[] = [];
    for (const pole of piece.poles) {
      const match = rest.findIndex((other) => other.source === pole.source && same(other.at, pole.at));
      if (match >= 0) rest.splice(match, 1);
      else extra.push(pole);
    }
    return { rest, extra };
  };
  for (const piece of present) poles.push(...beyond(piece).extra);

  // Work in units near the typical root size to stay clear of overflow.
  const logs = present.flatMap((piece) => [...piece.zeros, ...piece.poles.map(({ at }) => at)])
    .filter((z) => !isZero(z)).map((z) => Math.log2(magnitude(z)));
  const unit = logs.length ? 2 ** Math.round(logs.reduce((a, b) => a + b, 0) / logs.length) : 1;
  const excess = (piece: Factored) => piece.zeros.length - piece.poles.length;
  const top = polySum(present.map((piece) => {
    const missing = beyond(piece).rest.map(({ at }) => at);
    return fromRoots([...piece.zeros, ...missing].map((z) => scale(z, 1 / unit)), scale(piece.gain, unit ** excess(piece)));
  }), 1e-13);
  if (!top.length) return { delay, gain: zero, zeros: [], poles: [], canceled: [] };
  const gain = scale(top[top.length - 1], unit ** (poles.length - top.length + 1));
  const sumOfAll = fromParts(delay, gain, roots(top).map((z) => scale(z, unit)).map((z) => {
    // A zero that every piece has keeps its owner.
    const owners = present.map((piece) => piece.zeros.find((other) => same(other, z))?.source);
    return owners[0] && owners.every((owner) => owner === owners[0]) ? { ...z, source: owners[0] } : z;
  }), poles);
  return { ...sumOfAll, canceled: present.flatMap(({ canceled }) => canceled) };
}

/** Power series of gain·∏(s − zero)/∏(s − pole) around a point that is not a pole. */
export function series(gain: Complex, zeros: readonly Complex[], poles: readonly Complex[], around: Complex, order: number): Complex[] {
  let result: Complex[] = Array.from({ length: order }, (_, i) => i ? zero : gain);
  for (let k = 0; k < Math.max(zeros.length, poles.length); k += 1) {
    if (k < zeros.length) {
      const distance = subtract(around, zeros[k]);
      const before = result;
      result = before.map((c, n) => n ? add(multiply(c, distance), before[n - 1]) : multiply(c, distance));
    }
    if (k < poles.length) {
      const distance = subtract(around, poles[k]);
      const next: Complex[] = [];
      result.forEach((c, n) => next.push(divide(n ? subtract(c, next[n - 1]) : c, distance)));
      result = next;
    }
  }
  return result;
}

/** c · tⁿ · e^(at) */
export interface Mode {
  c: Complex;
  n: number;
  a: Complex;
  source: Source | 'both';
  /** A small term that only makes up for poles that are not quite equal. */
  correction?: boolean;
}

export interface Expansion {
  modes: Mode[];
  /** Weights of δ(t), δ′(t) and so on. */
  impulses: Complex[];
}

/** Correction terms for poles that are not quite equal. */
const corrections = 14;

/**
 * How far apart m poles may be and still count as one repeated pole at their mean, with corrections.
 * Apart, their large shares would cancel and lose digits.
 */
function reach(z: Complex, times: number): number {
  const undamped = times === 2 ? 1e-9 : times === 3 ? 1e-5 : 1e-4;
  return Math.max(2 * 1e-16 ** (1 / (times + 4)) * Math.abs(z.re), undamped * magnitude(z));
}
/**
 * Groups poles that act as one.
 * Others must stay well outside a group, or the series of its corrections would not converge.
 */
export function clusters(poles: readonly Pole[]): Pole[][] {
  let waiting = [...poles];
  const found: Pole[][] = [];
  for (let times = waiting.length; times > 1; times -= 1) {
    for (let i = 0; i < waiting.length && waiting.length >= times; i += 1) {
      const center = waiting[i].at;
      const away = ({ at }: Pole) => magnitude(subtract(at, center));
      const nearest = [...waiting].sort((a, b) => away(a) - away(b));
      const group = nearest.slice(0, times);
      const radius = away(group[times - 1]);
      if (radius > reach(center, times)) continue;
      if (poles.some((pole) => !group.includes(pole) && away(pole) < 4 * radius)) continue;
      found.push(group);
      waiting = waiting.filter((pole) => !group.includes(pole));
      i = -1;
    }
  }
  return [...found, ...waiting.map((pole) => [pole])];
}
export function clusterMean(cluster: readonly Pole[]): Complex {
  const first = cluster[0].at;
  return add(first, scale(cluster.reduce((total, { at }) => add(total, subtract(at, first)), zero), 1 / cluster.length));
}

/** Power series of 1/∏(1 − ε·x), which corrects for poles that lie at small distances ε from their mean. */
function spreadSeries(poles: readonly Pole[], center: Complex): Complex[] {
  const offsets = poles.map(({ at }) => subtract(at, center));
  if (offsets.every((offset) => magnitude(offset) <= 1e-13 * magnitude(center))) return [one];
  let result: Complex[] = Array.from({ length: corrections + 1 }, (_, i) => i ? zero : one);
  for (const offset of offsets) {
    const next: Complex[] = [];
    result.forEach((c, n) => next.push(n ? add(c, multiply(next[n - 1], offset)) : c));
    result = next;
  }
  return result;
}

/** Partial fractions, already turned into time functions. */
export function expand({ gain, zeros, poles }: Factored): Expansion {
  if (isZero(gain)) return { modes: [], impulses: [] };
  const modes: Mode[] = [];
  for (const cluster of clusters(poles)) {
    const others = poles.filter((pole) => !cluster.includes(pole)).map(({ at }) => at);
    const center = clusterMean(cluster);
    const source = cluster.every((pole) => pole.source === cluster[0].source) ? cluster[0].source : 'both';
    const spread = spreadSeries(cluster, center);
    const highest = cluster.length + spread.length - 1;
    const smooth = series(gain, zeros, others, center, highest);
    for (let power = highest; power > 0; power -= 1) {
      // The weight of 1/(s − center)^power
      let weight = zero;
      spread.forEach((h, k) => {
        const i = cluster.length + k - power;
        if (i >= 0) weight = add(weight, multiply(h, smooth[i]));
      });
      if (isZero(weight)) continue;
      const mode: Mode = { c: scale(weight, 1 / factorial(power - 1)), n: power - 1, a: center, source };
      modes.push(power > cluster.length ? { ...mode, correction: true } : mode);
    }
  }
  return { modes, impulses: impulsesOf(gain, zeros, poles.map(({ at }) => at)) };
}

/** The polynomial part of a fraction, from its series in 1/s. */
function impulsesOf(gain: Complex, zeros: readonly Complex[], poles: readonly Complex[]): Complex[] {
  const excess = zeros.length - poles.length;
  if (excess < 0) return [];
  let result: Complex[] = Array.from({ length: excess + 1 }, (_, i) => i ? zero : gain);
  for (const z of zeros) {
    const before = result;
    result = before.map((c, n) => n ? sum([c, scale(multiply(before[n - 1], z), -1)]) : c);
  }
  for (const pole of poles) {
    const next: Complex[] = [];
    result.forEach((c, n) => next.push(n ? sum([c, multiply(next[n - 1], pole)]) : c));
    result = next;
  }
  return result.reverse();
}

export function modeAt({ c, n, a }: Mode, t: number): Complex {
  const size = (n ? t ** n : 1) * boundedExp(a.re * t);
  return a.im ? multiply(c, polar(size, a.im * t)) : scale(c, size);
}
