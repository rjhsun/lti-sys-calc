/** Cuts an expression into panels, with a separate treatment of what goes on forever on each side. */
import { EntryError } from '../entry/parse';
import { add, divide, exp, magnitude, multiply, real, scale, subtract, tau } from './complex';
import type { Complex } from './complex';
import {
  axisPoles, breaksOf, call, children, constant, distinct, evaluator, exponential, isReal, landmarks, lineOf, polyOf, product, substitute, sum, variable,
} from './numeric-expression';
import type { AxisPole, Expr } from './numeric-expression';
import {
  demodulate, distribute, frequencies, fundamental, growth, isConstantZero, leading, reflected, settle, switchesOff,
} from './numeric-shape';
import type { Growth, Lead } from './numeric-shape';
import { addTransform, fitPanels, order } from './quadrature';
import type { Curve, Fit, Panel, Series, Total } from './quadrature';
import { factorial, isZero } from './rational';
import type { Poly } from './rational';

const blank: Complex = { re: NaN, im: NaN };
const budget = 2500;
/** A side without any order costs too much to follow for long. */
const roughBudget = 800;
/** Each value of a sampled curve is an integral of its own, so spend fewer of them. */
const sampledTolerance = 1e-9;
const costPerValue = (e: Expr): number => e.kind === 'sampled' ? e.curve.cost : children(e).reduce((total, child) => total + costPerValue(child), 0);
const sampledBudget = (cost: number) => Math.min(260, Math.max(60, 20000 / cost));
const mostOctaves = 62;

/** One term e^(rate·(x − from)) · g far out on the right. */
export interface FarTerm {
  rate: Complex;
  g: Expr;
  lead: Lead;
  /** Coefficients in x − from when g is a polynomial, so that its transform has a formula. */
  poly: Poly | null;
}

/** One period of a wave that starts at from. */
export interface Block {
  from: number;
  period: number;
  panels: readonly Panel[];
}

/** What the signal does for x > from. The left side is stored as if time ran backward. */
export type Side =
  /** The growth tells how fast a side faded that was cut off where nothing is left. */
  | { kind: 'none'; growth?: Growth }
  | { kind: 'shares'; from: number; terms: readonly FarTerm[]; octaves: Octaves; growth: Growth }
  | { kind: 'wave'; from: number; block: Block }
  | { kind: 'rough'; from: number; octaves: Octaves; growth: Growth | null };

/** An upper bound for the integral of |x| over a panel. */
const areaOf = ({ mid, half, anchor, shares }: Panel) => half * shares.reduce((size, { rate, re, im }) =>
  size + Math.hypot(...re, ...im) * Math.exp(Math.abs(rate.re) * half + rate.re * (mid - anchor)), 0);

/** Panels that double in width, made when needed. */
export class Octaves {
  private readonly made: (readonly Panel[] | null)[] = [];
  private used = 0;
  private peak = 0;
  poor = false;
  constructor(
    private readonly curves: readonly { rate: Complex; g: Curve }[],
    private readonly cuts: (lo: number, hi: number) => number[],
    readonly from: number,
    readonly width: number,
    /** True when the values vanish for good, so that the panels may end. */
    private readonly ends: boolean,
    private readonly most: number,
    private readonly tolerance?: number,
  ) {}

  /** Null once nothing is left, or when the work would take too long. */
  at(k: number): readonly Panel[] | null {
    for (let i = this.made.length; i <= k; i += 1) this.made.push(i && !this.made[i - 1] ? null : this.make(i));
    return this.made[k];
  }

  private readonly loud: (readonly Panel[])[] = [];
  private area = 0;
  /** The same without panels that hold almost nothing. */
  loudAt(k: number): readonly Panel[] | null {
    const panels = this.at(k);
    if (!panels || !this.ends) return panels;
    for (let i = this.loud.length; i <= k; i += 1) {
      const row = this.made[i] ?? [];
      const areas = row.map((panel) => areaOf(panel));
      this.area += areas.reduce((a, b) => a + b, 0);
      this.loud.push(row.filter((_, n) => areas[n] >= 1e-14 * this.area));
    }
    return this.loud[k];
  }

  private make(k: number): readonly Panel[] | null {
    if (k >= mostOctaves) return null;
    if (this.used >= this.most) {
      this.poor = true;
      return null;
    }
    const lo = this.from + this.width * (2 ** k - 1);
    const hi = this.from + this.width * (2 ** (k + 1) - 1);
    const { panels, resolved } = fitPanels(this.curves, [lo, ...this.cuts(lo, hi).filter((x) => x > lo && x < hi), hi], this.from, this.most - this.used, this.tolerance);
    this.used += panels.length;
    if (!resolved) {
      this.poor = true;
      return null;
    }
    if (this.ends) {
      const size = Math.max(...panels.map((panel) => Math.max(...panel.shares.map(({ rate, re, im }) =>
        Math.exp(Math.min(0, rate.re * (panel.mid - panel.half - this.from))) * Math.hypot(...re.subarray(0, 4), ...im.subarray(0, 4))))));
      this.peak = Math.max(this.peak, size);
      if (size <= 1e-60 * this.peak || size < 1e-300) return null;
    }
    return panels;
  }
}

/** A stretch of panels in the middle, and what follows on both sides. */
export interface Piece {
  source: Expr;
  lo: number;
  hi: number;
  middle: readonly Panel[];
  /** True when the middle ran out of panels. */
  poor: boolean;
  /** The range that is large enough to see. */
  seen: readonly [number, number];
  left: Side;
  right: Side;
}

export interface Line {
  omega: number;
  weight: Complex;
}
/** An everlasting wave with a common period. */
export interface Wave {
  source: Expr;
  block: Block;
  omega: number;
  /** Fourier coefficient n. */
  weight: (n: number) => Complex;
}

export interface Signal {
  /** Everything except impulses. */
  source: Expr;
  at: Curve;
  breaks: (lo: number, hi: number) => number[];
  impulses: readonly { at: number; weight: Complex }[];
  lines: readonly Line[];
  waves: readonly Wave[];
  pieces: readonly Piece[];
  /** A distance over which the signal changes, and the range that shows it. */
  scale: number;
  /** True when the scale is only the hint. */
  free: boolean;
  view: readonly [number, number];
  real: boolean;
}

// Impulses

const hasImpulse = (e: Expr): boolean => (e.kind === 'call' && e.name === 'delta') || children(e).some(hasImpulse);

export function takeImpulses(e: Expr): { smooth: Expr; impulses: { at: number; weight: Complex }[] } {
  if (!hasImpulse(e)) return { smooth: e, impulses: [] };
  if (e.kind === 'call' && e.name === 'delta') {
    const line = lineOf(e.argument);
    if (!line) throw new EntryError('Write δ with a time in it, such as δ(t − 1).');
    return { smooth: constant(0), impulses: [{ at: line.shift ? -line.shift / line.slope : 0, weight: real(1 / Math.abs(line.slope)) }] };
  }
  if (e.kind === 'sum') {
    const parts = e.parts.map(takeImpulses);
    return { smooth: sum(parts.map(({ smooth }) => smooth)), impulses: parts.flatMap(({ impulses }) => impulses) };
  }
  if (e.kind === 'product') {
    const parts = e.parts.map(takeImpulses);
    const impulses = parts.flatMap((part, i) => part.impulses.map(({ at, weight }) => {
      if (parts.some((other, k) => k !== i && other.impulses.some((each) => each.at === at))) throw new EntryError('Two impulses cannot multiply each other.');
      const rest = evaluator(product(parts.filter((_, k) => k !== i).map(({ smooth }) => smooth)), 1e-6)(at);
      if (!Number.isFinite(rest.re) || !Number.isFinite(rest.im)) throw new EntryError('The impulse sits where the rest is infinite.');
      return { at, weight: multiply(weight, rest) };
    }));
    return { smooth: product(parts.map(({ smooth }) => smooth)), impulses: impulses.filter(({ weight }) => !isZero(weight)) };
  }
  throw new EntryError('δ cannot sit inside another function.');
}

// Sides

/** Points where a step, pulse, absolute value or root still changes the formula. */
function switchPoints(e: Expr, reach: number): number[] {
  const found: number[] = [];
  const visit = (node: Expr) => {
    if (switchesOff(node) && node.kind === 'call') found.push(...breaksOf(call(node.name, node.argument), -reach, reach));
    else if (node.kind === 'power' && polyOf(node.base)) found.push(...breaksOf(node, -reach, reach));
    children(node).forEach(visit);
  };
  visit(e);
  return found;
}

function maySwitch(e: Expr): boolean {
  return switchesOff(e) || (e.kind === 'power' && (e.exponent < 0 || !Number.isInteger(e.exponent))) || children(e).some(maySwitch);
}

interface Region {
  /** Where the settled form starts to hold on each side. */
  lo: number;
  hi: number;
  /** The same, with room for everything that happens in the middle. */
  wideLo: number;
  wideHi: number;
  scale: number;
  /** True when nothing in the expression sets a scale. */
  free: boolean;
  marks: { at: number; size: number }[];
}

function regionOf(e: Expr, hint: number): Region {
  const all = landmarks(e);
  const fixed = all.filter(({ wave }) => !wave);
  const sizes = fixed.map(({ size }) => size).filter((size) => size > 0);
  const waves = all.filter(({ wave }) => wave).map(({ size }) => size);
  const places = fixed.map(({ at }) => at);
  const spread = places.length ? Math.max(...places) - Math.min(...places) : 0;
  const far = Math.max(0, ...places.map(Math.abs));
  const size = Math.max(0, ...sizes) || spread || far || Math.max(0, ...waves) || hint;
  const steps = maySwitch(e) ? switchPoints(e, 100 * (far + size)) : [];
  const middle = places.length ? places[0] : 0;
  const lo = steps.length ? Math.min(...steps) : middle;
  const hi = steps.length ? Math.max(...steps) : middle;
  return {
    lo, hi,
    wideLo: Math.min(lo, ...fixed.map((mark) => mark.at - (mark.size || size))),
    wideHi: Math.max(hi, ...fixed.map((mark) => mark.at + (mark.size || size))),
    scale: Math.min(size, ...sizes),
    free: !sizes.length && !spread && !far && !waves.some((each) => each > 0),
    marks: fixed,
  };
}

/** A side, with the place where it starts once some of it has moved into the middle. */
interface Placed {
  side: Side;
  from: number;
  /** Up to here the values are large enough to see. */
  seen: number;
}

/** Ends a side that fades fast at the place where nothing is left. */
function cutOff(at: Curve, from: number, size: number, growing: Growth): Placed {
  let peak = 0;
  let quiet = 0;
  let cut = from + size;
  let seen = from;
  for (let step = 0.25 * size, x = from; quiet < (peak ? 6 : 60) && x < from + size * 1e9; step *= 1.15, x += step) {
    const value = magnitude(at(x));
    peak = Math.max(peak, value || 0);
    if (value > 0.01 * peak) seen = x;
    if (value > 1e-18 * peak) {
      quiet = 0;
      cut = x + step;
    } else quiet += 1;
  }
  return { side: { kind: 'none', growth: growing }, from: cut, seen };
}

/** Harmonics kept for a wave that fades slowly, far out where the rest is too small to matter. */
const farHarmonics = 8;
const farPeriods = 12;

/** Writes each wave as a few harmonics. Null when that does not leave plain swings. */
function harmonicForm(e: Expr): { tail: Expr; period: number } | null {
  let period = 0;
  const visit = (part: Expr): Expr | null => {
    const list = frequencies(part);
    const omega = list?.length && !demodulate(part) ? fundamental(list) : null;
    if (omega) {
      const wave = waveOf(part, omega);
      period = Math.max(period, tau / omega);
      const loudest = Math.max(...[0, 1, 2, 3].map((n) => magnitude(wave.weight(n))));
      const kept = Array.from({ length: 40 }, (_, n) => n).filter((n) => n === 0 || magnitude(wave.weight(n)) > 1e-9 * loudest).slice(0, farHarmonics + 1);
      return sum(kept.flatMap((n) => n ? [n, -n] : [0]).map((n) =>
        product([constant(wave.weight(n)), exponential(product([constant({ re: 0, im: n * omega }), variable]))])));
    }
    if (demodulate(part)) return part;
    if (part.kind !== 'sum' && part.kind !== 'product') return null;
    const parts = part.parts.map(visit);
    return parts.every((each) => each !== null) ? (part.kind === 'sum' ? sum : product)(parts) : null;
  };
  const tail = visit(e);
  return tail && period && demodulate(tail) ? { tail, period } : null;
}

/** Terms that swing at fixed rates under slow envelopes. */
function sharesSide(e: Expr, from: number, width: number): Side | null {
  const shares = demodulate(substitute(e, 1, from));
  if (!shares) return null;
  const terms = shares.map(({ rate, g }): FarTerm => ({ rate, g, lead: leading(g), poly: polyOf(g) }));
  if (!terms.length) return { kind: 'none' };
  const size = growth(e);
  const curves = shares.map(({ rate, g }) => ({ rate, g: shifted(evaluator(g, width), from) }));
  const ends = terms.every(({ rate, lead }) => rate.re < 0 || (lead === 'small' && rate.re <= 0));
  return {
    kind: 'shares', from, terms, growth: size && size !== 'zero' ? size : { power: 0, rates: [] },
    octaves: new Octaves(curves, () => [], from, width, ends, 900),
  };
}

/** How far a side stays large enough to see. */
function reachOf(side: Side): number {
  if (side.kind === 'none') return 0;
  if (side.kind === 'wave') return 4 * side.block.period;
  const { width } = side.octaves;
  if (side.kind === 'rough') return 12 * width;
  return Math.max(...side.terms.map(({ rate, lead }) => {
    if (rate.re < 0) return Math.min(5 / -rate.re, 1e3 * width);
    return lead === 'small' ? 2 * width : Math.max(rate.im ? 3 * tau / Math.abs(rate.im) : 0, 4 * width);
  }));
}

/** Describes e for x > from, where e already has its settled form. */
function sideOf(e: Expr, from: number, width: number): Placed {
  const here = (side: Side): Placed => ({ side, from, seen: from + reachOf(side) });
  const size = growth(e);
  if (isConstantZero(e) || size === 'zero') return here({ kind: 'none' });
  const shares = sharesSide(e, from, width);
  if (shares) return here(shares);
  const list = frequencies(e);
  const omega = list && fundamental(list);
  if (omega) return here({ kind: 'wave', from, block: blockOf(e, from, tau / omega) });
  const at = evaluator(e, width);
  if (size?.rates.length && size.rates[0][1] < 0) return cutOff(at, from, width, size);
  const form = size && !size.rates.length && size.power < 0 ? harmonicForm(e) : null;
  if (form) {
    const start = from + Math.max(farPeriods * form.period, 2 * width);
    const far = sharesSide(form.tail, start, start - from);
    if (far) return { side: far, from: start, seen: from + 4 * width };
  }
  const cuts = (lo: number, hi: number) => breaksOf(e, lo, hi);
  const cost = costPerValue(e);
  const octaves = new Octaves([{ rate: real(0), g: at }], cuts, from, width, false, cost ? sampledBudget(cost) : roughBudget, cost ? sampledTolerance : undefined);
  return here({ kind: 'rough', from, growth: size, octaves });
}const shifted = (g: Curve, from: number): Curve => (x) => g(x - from);

function blockOf(e: Expr, from: number, period: number): Block {
  const size = Math.min(period, ...landmarks(e).map(({ size: each }) => each).filter((each) => each > 0));
  const edges = distinct([from, ...breaksOf(e, from, from + period), from + period], period * 1e-12);
  const { panels } = fitPanels([{ rate: real(0), g: evaluator(e, size) }], edges, from, budget);
  return { from, period, panels };
}

// Pieces

const hasValuesOnly = (e: Expr): boolean => e.kind === 'sampled' || e.kind === 'mended' || children(e).some(hasValuesOnly);
const isRough = (side: Side) => side.kind === 'rough';

function pieceOf(e: Expr, hint: number): Piece {
  const region = regionOf(e, hint);
  const width = region.scale;
  const right = settle(e);
  const left = settle(reflected(e));
  // With a formula on each side, only the stretch between the switches needs panels.
  const pure = (settled: Expr, from: number) => !hasValuesOnly(e) && (demodulate(substitute(settled, 1, from))?.every(({ g }) => polyOf(g)) ?? false);
  const swinging = (settled: Expr) => { const list = frequencies(settled); return list !== null && list.length > 0; };
  let hi = pure(right, region.hi) || swinging(right) ? region.hi : region.wideHi;
  let lo = pure(left, -region.lo) || swinging(left) ? region.lo : region.wideLo;
  if (lo > hi) lo = hi = (lo + hi) / 2;
  const [after, before] = [sideOf(right, hi, width), sideOf(left, -lo, width)];
  [lo, hi] = [-before.from, after.from];
  const { panels, resolved } = middleOf(e, lo, hi, region);
  return { source: e, lo, hi, middle: panels, poor: !resolved, seen: [-before.seen, after.seen], right: after.side, left: before.side };
}
/** Panels between lo and hi. */
export function middleOf(e: Expr, lo: number, hi: number, { marks, scale: width }: Pick<Region, 'marks' | 'scale'>): Fit {
  if (!(hi > lo)) return { panels: [], resolved: true };
  const seeds = marks.flatMap(({ at, size }) => {
    const list = [at];
    for (let reach = size; reach > 0 && list.length < 24 && reach < hi - lo; reach *= 4) list.push(at - reach, at + reach);
    return list;
  });
  const edges = distinct([lo, hi, ...breaksOf(e, lo, hi), ...seeds.filter((x) => x > lo && x < hi)], (hi - lo) * 1e-12);
  const whole = { rate: real(0), g: evaluator(e, width) };
  const carried = demodulate(e, true);
  if (carried && carried.some(({ rate }) => Math.abs(rate.im) * (hi - lo) > 40) && !carried.some(({ g }) => axisPoles(g, Infinity).length)) {
    return fitPanels(carried.map(({ rate, g }) => ({ rate, g: evaluator(g, width) })), edges, 0, budget);
  }
  const cost = costPerValue(e);
  return cost ? fitPanels([whole], edges, lo, sampledBudget(cost), sampledTolerance) : fitPanels([whole], edges, lo, budget);
}

/** Panels of the whole signal between two moments. */
export function stretchOf(e: Expr, lo: number, hi: number, scale: number): readonly Panel[] {
  return middleOf(e, lo, hi, { scale, marks: landmarks(e).filter(({ wave, at, size }) => !wave && at > lo - 40 * size && at < hi + 40 * size) }).panels;
}

function piecesOf(e: Expr, hint: number): Piece[] {
  const whole = pieceOf(e, hint);
  if (!isRough(whole.left) && !isRough(whole.right)) return [whole];
  // Terms that go on in different ways need to be told apart.
  const parts = distribute(e);
  return parts.kind === 'sum' ? parts.parts.map((part) => pieceOf(part, hint)) : [whole];
}

// Waves

function waveOf(e: Expr, omega: number): Wave {
  const period = tau / omega;
  const block = blockOf(e, 0, period);
  const known = new Map<number, Complex>();
  const mirrored = isReal(e);
  const weight = (n: number): Complex => {
    let value = known.get(n);
    if (!value) {
      if (n < 0 && mirrored) {
        const { re, im } = weight(-n);
        value = { re, im: -im };
      } else value = scale(sumOver(block.panels, { re: 0, im: n * omega }), 1 / period);
      known.set(n, value);
    }
    return value;
  };
  return { source: e, block, omega, weight };
}

/** Sorts out the terms that repeat forever. */
function splitWaves(e: Expr): { lines: Line[]; waves: Wave[]; rest: Expr } {
  const lines: Line[] = [];
  const waves: Wave[] = [];
  const rest: Expr[] = [];
  const visit = (part: Expr, mayDistribute: boolean) => {
    const list = frequencies(part);
    if (list) {
      const shares = demodulate(part, true);
      if (shares?.every(({ g }) => g.kind === 'constant')) {
        for (const { rate, g } of shares) if (g.kind === 'constant') lines.push({ omega: rate.im, weight: g.value });
        return;
      }
      const omega = fundamental(list);
      if (omega) {
        waves.push(waveOf(part, omega));
        return;
      }
    }
    const parts = mayDistribute ? distribute(part) : part;
    if (parts.kind === 'sum' && parts.parts.some((each) => frequencies(each))) parts.parts.forEach((each) => visit(each, false));
    else rest.push(part);
  };
  (e.kind === 'sum' ? e.parts : [e]).forEach((part) => visit(part, true));
  const merged: Line[] = [];
  for (const line of lines) {
    const twin = merged.find(({ omega }) => Math.abs(omega - line.omega) <= 1e-12 * Math.abs(omega));
    if (twin) twin.weight = add(twin.weight, line.weight);
    else merged.push({ ...line });
  }
  return { lines: merged.filter(({ weight }) => !isZero(weight)), waves, rest: sum(rest) };
}

/** The hint is a size to use for an expression without one of its own, such as √t. */
export function buildSignal(e: Expr, hint = 1): Signal {
  const { smooth, impulses } = takeImpulses(e);
  const { lines, waves, rest } = splitWaves(smooth);
  const pieces = isConstantZero(rest) ? [] : piecesOf(rest, hint);
  const region = regionOf(isConstantZero(rest) ? smooth : rest, hint);
  const at = evaluator(smooth, region.scale);
  const view = viewOf(pieces, lines, waves, impulses, region);
  const samples = Array.from({ length: 48 }, (_, i) => at(view[0] + (view[1] - view[0]) * (i + 0.37) / 48)).filter(({ re, im }) => Number.isFinite(re) && Number.isFinite(im));
  const peak = Math.max(0, ...samples.map(magnitude));
  return {
    source: smooth, at, impulses, lines, waves, pieces, view, scale: region.scale, free: region.free,
    breaks: (lo, hi) => breaksOf(smooth, lo, hi),
    real: samples.every(({ im }) => Math.abs(im) <= 1e-10 * peak) && impulses.every(({ weight }) => weight.im === 0),
  };
}

function viewOf(pieces: readonly Piece[], lines: readonly Line[], waves: readonly Wave[], impulses: Signal['impulses'], region: Region): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  const take = (from: number, to: number) => {
    lo = Math.min(lo, from);
    hi = Math.max(hi, to);
  };
  const slowest = [...lines.map(({ omega }) => Math.abs(omega)), ...waves.map(({ omega }) => omega)].filter((omega) => omega > 0);
  if (slowest.length) take(-tau / Math.min(...slowest), 3 * tau / Math.min(...slowest));
  for (const { seen } of pieces) take(...seen);
  for (const { at } of impulses) take(at, at);
  if (!(hi > lo)) {
    const middle = Number.isFinite(lo) ? lo : 0;
    return [middle - region.scale, middle + 3 * region.scale];
  }
  return [lo, hi];
}

// Transforms

/** Values of the m-th derivative of P₀ to P₁₅ at the start of a panel, for each m. */
const most = 9;
const startSlopes = Array.from({ length: most }, (_, m) => Float64Array.from({ length: order }, (_unused, n) =>
  n < m ? 0 : ((n - m) % 2 ? -1 : 1) * factorial(n + m) / (2 ** m * factorial(m) * factorial(n - m))));

const slopesAtStart = new WeakMap<Series, Complex[]>();
function startValues(share: Series, half: number): Complex[] {
  let found = slopesAtStart.get(share);
  if (!found) {
    found = startSlopes.map((row, m) => {
      let re = 0;
      let im = 0;
      for (let n = 0; n < order; n += 1) {
        re += row[n] * share.re[n];
        im += row[n] * share.im[n];
      }
      return { re: re / half ** m, im: im / half ** m };
    });
    slopesAtStart.set(share, found);
  }
  return found;
}

/** ∫ g·e^(μx) dx from a point to infinity, from the values g, g′, g″ and so on at that point. */
function remainder(values: readonly Complex[], mu: Complex, exact: boolean): Complex {
  const square = mu.re * mu.re + mu.im * mu.im;
  // Each step multiplies by −1/μ.
  const stepRe = -mu.re / square;
  const stepIm = mu.im / square;
  let re = 0;
  let im = 0;
  let factorRe = stepRe;
  let factorIm = stepIm;
  let last = Infinity;
  for (const value of values) {
    const termRe = value.re * factorRe - value.im * factorIm;
    const termIm = value.re * factorIm + value.im * factorRe;
    const size = Math.abs(termRe) + Math.abs(termIm);
    // The series is only good up to its smallest term.
    if (!exact && (size > last || (size > 0 && size < 1e-17 * (Math.abs(re) + Math.abs(im))))) break;
    if (size > 0) last = size;
    re += termRe;
    im += termIm;
    const next = factorRe * stepRe - factorIm * stepIm;
    factorIm = factorRe * stepIm + factorIm * stepRe;
    factorRe = next;
  }
  return { re, im };
}
export function sumOver(panels: readonly Panel[], s: Complex): Complex {
  const total: Total = { re: 0, im: 0 };
  for (const panel of s.re ? panels : loud(panels)) for (const share of panel.shares) addTransform(total, panel, share, s);
  return total;
}

const loudPanels = new WeakMap<readonly Panel[], readonly Panel[]>();
/** Leaves out panels that hold almost nothing. */
function loud(panels: readonly Panel[]): readonly Panel[] {
  let found = loudPanels.get(panels);
  if (!found) {
    const areas = panels.map(areaOf);
    const least = 1e-14 * areas.reduce((a, b) => a + b, 0);
    found = panels.filter((_, i) => !(areas[i] < least));
    loudPanels.set(panels, found);
  }
  return found;
}

/** ∫ x·e^(−st) dt over a right side. NaN where it does not converge and has no formula. */
export function sideTransform(side: Side, s: Complex): Complex {
  if (side.kind === 'none') return real(0);
  if (side.kind === 'wave') {
    const { period, panels } = side.block;
    const turn = exp(scale(s, -period));
    return divide(sumOver(panels, s), subtract(real(1), turn));
  }
  if (side.kind === 'rough') {
    if (s.re < 0) return blank;
    const total: Total = { re: 0, im: 0 };
    for (let k = 0; ; k += 1) {
      const panels = side.octaves.at(k);
      if (!panels || s.re * (panels[0].mid - side.from) > 45) return total;
      for (const panel of panels) addTransform(total, panel, panel.shares[0], s);
    }
  }
  const start = exp(scale(s, -side.from));
  let sumOfAll = real(0);
  side.terms.forEach(({ rate, poly, lead }, i) => {
    const mu = subtract(rate, s);
    if (poly) {
      if (isZero(mu)) sumOfAll = { re: Infinity, im: 0 };
      else sumOfAll = add(sumOfAll, multiply(start, remainder(poly.map((c, m) => scale(c, factorial(m))), mu, true)));
      return;
    }
    if (mu.re > 1e-12 * magnitude(rate) && lead !== 'small') {
      sumOfAll = blank;
      return;
    }
    const total: Total = { re: 0, im: 0 };
    const speed = magnitude(mu);
    for (let k = 0; ; k += 1) {
      const panels = s.re ? side.octaves.at(k) : side.octaves.loudAt(k);
      if (!panels?.length || mu.re * (panels[0].mid - panels[0].half - side.from) < -45) break;
      const smooth = panels.findIndex(({ half }) => speed * half >= 60);
      for (const panel of smooth < 0 ? panels : panels.slice(0, smooth)) addTransform(total, panel, panel.shares[i], s);
      if (smooth < 0) continue;
      const { mid, half, shares } = panels[smooth];
      const from = mid - half;
      const outside = exp(subtract(scale(rate, from - side.from), scale(s, from)));
      const rest = multiply(outside, remainder(startValues(shares[i], half), mu, false));
      total.re += rest.re;
      total.im += rest.im;
      break;
    }
    sumOfAll = add(sumOfAll, total);
  });
  return sumOfAll;
}

export function pieceTransform({ middle, left, right }: Piece, s: Complex): Complex {
  return [sideTransform(right, s), sideTransform(left, scale(s, -1))].reduce(add, sumOver(middle, s));
}

/** The transform without its lines. */
export function transform(signal: Signal, s: Complex): Complex {
  let total = real(0);
  for (const piece of signal.pieces) total = add(total, pieceTransform(piece, s));
  for (const { at, weight } of signal.impulses) total = add(total, multiply(weight, exp(scale(s, -at))));
  return total;
}

/** Real part of s above which the transform of a right side converges, and what it does right on that edge. */
export function edgeOf(side: Side): { edge: number; power: number } {
  if (side.kind === 'none' && !side.growth) return { edge: -Infinity, power: 0 };
  if (side.kind === 'wave') return { edge: 0, power: 0 };
  const size = side.growth;
  if (!size) return { edge: Infinity, power: 0 };
  const [first] = size.rates;
  if (!first || first[0] < 1) return { edge: 0, power: first ? Math.sign(first[1]) * Infinity : size.power };
  return { edge: first[0] > 1 ? Math.sign(first[1]) * Infinity : first[1], power: size.power };
}

/** c · x^order · e^(jωx) that never dies out, with its weight on each side. */
export interface LimitShare {
  omega: number;
  order: number;
  right: Complex;
  left: Complex;
}
export function limitShares(pieces: readonly Piece[]): LimitShare[] {
  const found: LimitShare[] = [];
  const take = (side: Side, name: 'right' | 'left') => {
    if (side.kind !== 'shares') return;
    const mirror = name === 'right' ? 1 : -1;
    for (const { rate, g } of side.terms) {
      if (rate.re !== 0) continue;
      for (const { c, n } of limitPoly(g, side.from, side.octaves.width)) {
        const omega = mirror * rate.im;
        // The share starts its phase at the edge of the side.
        const weight = scale(multiply(c, exp({ re: 0, im: -rate.im * side.from })), n % 2 ? mirror : 1);
        let twin = found.find((other) => other.order === n && Math.abs(other.omega - omega) <= 1e-9 * Math.abs(omega));
        if (!twin) {
          twin = { omega, order: n, right: real(0), left: real(0) };
          found.push(twin);
        }
        twin[name] = add(twin[name], weight);
      }
    }
  };
  for (const { left, right } of pieces) {
    take(right, 'right');
    take(left, 'left');
  }
  return found;
}

/** Lines of a signal that never dies out. Each one holds the mean of the far past and the far future. */
export function limitLines(pieces: readonly Piece[]): Line[] {
  return limitShares(pieces).filter(({ order: n }) => n === 0).map(({ omega, right, left }) => ({ omega, weight: scale(add(right, left), 0.5) }));
}
/** The polynomial that g(x − from) approaches, in powers of the true x. */
function limitPoly(g: Expr, from: number, width: number): { c: Complex; n: number }[] {
  const lead = leading(g);
  if (lead === null || lead === 'small' || lead.p < 0 || !Number.isInteger(lead.p)) return [];
  const exact = polyOf(substitute(g, 1, -from));
  if (exact) return exact.map((c, n) => ({ c, n })).filter(({ c }) => !isZero(c));
  const at = evaluator(substitute(g, 1, -from), width);
  const result = [{ c: lead.c, n: lead.p }];
  const size = magnitude(lead.c);
  for (let n = lead.p - 1; n >= 0; n -= 1) {
    // What is left after the higher powers, from three points far out.
    const left = (x: number) => scale(result.reduce((rest, { c, n: k }) => subtract(rest, scale(c, x ** k)), at(x)), x ** -n);
    const x = 2000 * width + Math.abs(from);
    const [a, b, c] = [left(x), left(2 * x), left(4 * x)];
    const [d, e] = [subtract(scale(b, 2), a), subtract(scale(c, 2), b)];
    const value = scale(subtract(scale(e, 4), d), 1 / 3);
    if (magnitude(value) > 1e-7 * size * width ** (lead.p - n)) result.push({ c: value, n });
  }
  return result;
}

/** Places on the axis where the transform of the signal is infinite, from shares that never die out on one side. */
export function transformPoles(signal: Signal, limit: number, harmonics = 400): AxisPole[] {
  const found: AxisPole[] = limitShares(signal.pieces)
    .filter(({ omega, right, left }) => Math.abs(omega) <= limit && magnitude(subtract(right, left)) > 1e-9 * magnitude(right))
    .map(({ omega, order: n }) => ({ at: omega, order: n + 1 }));
  for (const { left, right } of signal.pieces) {
    for (const side of [left, right]) {
      if (side.kind !== 'wave') continue;
      const step = tau / side.block.period;
      for (let n = 0; n * step <= limit && n < harmonics; n += 1) for (const at of n ? [n * step, -n * step] : [0]) found.push({ at, order: 1 });
    }
  }
  const merged: AxisPole[] = [];
  for (const pole of found) {
    const twin = merged.find(({ at }) => Math.abs(at - pole.at) <= 1e-9 * Math.abs(at));
    if (twin) twin.order = Math.max(twin.order, pole.order);
    else merged.push({ ...pole });
  }
  return merged;
}

/** Frequencies at which slowly fading swings leave a jump or a corner in the spectrum. */
export function sharpFrequencies(signal: Signal): number[] {
  return signal.pieces.flatMap(({ left, right }) => ([[left, -1], [right, 1]] as const).flatMap(([side, mirror]) => side.kind !== 'shares' ? []
    : side.terms.filter(({ rate, lead }) => rate.re === 0 && lead !== 'small').map(({ rate }) => rate.im ? mirror * rate.im : 0)));
}

/** Panels to add up for one value of the transform. */
export const costOf = (signal: Signal) => signal.pieces.reduce((total, { middle, left, right }) =>
  total + middle.length + [left, right].reduce((sides, side) => sides + (side.kind === 'shares' ? 6 * side.terms.length : side.kind === 'wave' ? side.block.panels.length : side.kind === 'rough' ? 300 : 0), 1), 0);

/** True when some part could not be followed to the end. */
export const isPoor = (signal: Signal) => signal.pieces.some(({ left, right, poor }) => poor ||
  [left, right].some((side) => (side.kind === 'shares' || side.kind === 'rough') && side.octaves.poor));
