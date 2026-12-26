/** Works out the output of a system and everything the page draws about it. */
import { EntryError, namesIn } from '../entry/parse';
import type { Node } from '../entry/parse';
import { numberText, rootText, rootsText } from '../entry/format';
import { isMissing } from '../model';
import type {
  Domain, Entry, Impulse, InputForm, Interval, Missing, Notice, Picture, PlaneView, Side, Solution, SolveRequest, SpectralLine, SpectrumView,
  TimeFormula, TimeView, Zero,
} from '../model';
import { add, divide, magnitude, multiply, real, scale, subtract, tau } from './complex';
import type { Complex } from './complex';
import {
  NotExact, combine, constantOf, domainOf, exponentialAt, fromLaplace, fromPieces, fromTime, gatherGroups, recenter, sameTime,
} from './exact';
import type { Exact, Group, Values } from './exact';
import { fromFrequency, numericInput, numericOutput, throughFrequency } from './numeric';
import type { NumericSide, Spectral } from './numeric';
import {
  addFactored, cascade, choose, expand, factorial, fromParts, isZero, modeAt, one, polyAt, roots, same, series, sum, tagged, valueAt,
} from './rational';
import type { Factored, Mode, Pole, Source } from './rational';

const zero = real(0);
const infinite: Complex = { re: Infinity, im: 0 };
const finite = (z: Complex) => Number.isFinite(z.re) && Number.isFinite(z.im);
/** The real part, without the rounding noise of a root on the jω axis. */
const damping = (z: Complex) => Math.abs(z.re) <= 1e-12 * magnitude(z) ? 0 : z.re;

function distinct(values: readonly Complex[], tolerance = 1e-9): Complex[] {
  const found: Complex[] = [];
  for (const z of values) if (!found.some((other) => same(other, z, tolerance))) found.push(z);
  return found;
}

// What an exact signal looks like

/** The modes in force from one moment to the next, counted from that moment. */
interface Stretch {
  start: number;
  modes: readonly Mode[];
}

function stretchesOf(everlasting: readonly Mode[], switched: readonly Group[]): Stretch[] {
  const found: Stretch[] = [{ start: -Infinity, modes: everlasting }];
  let origin = 0;
  for (const { delay, modes } of switched) {
    const before = recenter(found[found.length - 1].modes, delay - origin);
    // What cancels here must vanish for good. Otherwise its rounding error could grow later.
    found.push({ start: delay, modes: combine([...before, ...modes], 1e-9) });
    origin = delay;
  }
  return found;
}

function stretchAt(stretches: readonly Stretch[], t: number): Stretch {
  let i = stretches.length - 1;
  while (i > 0 && stretches[i].start > t) i -= 1;
  return stretches[i];
}

/** A place where poles of several pieces cancel, with the power series of what remains. */
interface Removable {
  at: Complex;
  /** Weights of 1/(s − at), 1/(s − at)² and so on that remain. */
  singular: Complex[];
  regular: Complex[];
}

class Analysis {
  readonly exact: Exact;
  readonly stretches: readonly Stretch[];
  readonly poles: readonly Pole[];
  readonly zeros: readonly Zero[];
  /** Zeros of a sum of delays, which go on without end. Null when all zeros are listed. */
  readonly endless: Endless | null = null;
  /** Real parts between which the transform converges. */
  readonly lower: number;
  readonly upper: number;
  private readonly removable: readonly Removable[] = [];
  private readonly middle: number;
  private readonly halfSpan: number;

  /** The factors are the input and the system behind an output. Its zeros are theirs. */
  constructor(exact: Exact, factors?: readonly [Analysis, Analysis]) {
    this.exact = exact;
    const { everlasting, switched, pieces } = exact;
    this.stretches = stretchesOf(everlasting, switched);
    this.lower = Math.max(-Infinity, ...this.final.map(({ a }) => damping(a)));
    this.upper = Math.min(Infinity, ...everlasting.map(({ a }) => damping(a)));
    const [first, last] = [switched[0]?.delay ?? 0, switched[switched.length - 1]?.delay ?? 0];
    this.middle = (first + last) / 2;
    this.halfSpan = (last - first) / 2;
    if (pieces.length < 2) {
      this.poles = pieces[0]?.poles ?? [];
      this.zeros = pieces[0]?.zeros ?? [];
      return;
    }
    // Several delays make a sum with endlessly many zeros, and poles that may cancel.
    const left = everlasting.length ? stretchesOf([], switched)[switched.length].modes : this.final;
    const poles: Pole[] = [];
    const removable: Removable[] = [];
    for (const at of distinct(switched.flatMap(({ modes }) => modes.map(({ a }) => a)), 1e-7)) {
      const here = ({ a, correction }: Mode) => !correction && same(a, at, 1e-7);
      const remaining = Math.max(0, ...left.filter(here).map(({ n }) => n + 1));
      const most = Math.max(...switched.map(({ modes }) => Math.max(0, ...modes.filter(here).map(({ n }) => n + 1))));
      const richest = pieces.map((piece) => piece.poles.filter((pole) => same(pole.at, at, 1e-2)))
        .reduce((best, list) => list.length > best.length ? list : best);
      richest.sort((p, q) => magnitude(subtract(p.at, at)) - magnitude(subtract(q.at, at)));
      for (let i = 0; i < remaining; i += 1) poles.push(richest[i] ?? { at, source: 'system' });
      if (remaining < most) removable.push(this.remainder(at, most, remaining, switched));
    }
    this.poles = poles;
    this.removable = removable;
    const { zeros, endless } = factors ? productZeros(...factors) : delayZeros(this);
    this.zeros = zeros;
    this.endless = endless;
  }

  get first() { return this.stretches[0].modes; }
  get final() { return this.stretches[this.stretches.length - 1].modes; }
  /** The fastest growth of what switches on, without the everlasting part. */
  get switchedLower() {
    const { everlasting, switched } = this.exact;
    const modes = everlasting.length ? stretchesOf([], switched)[switched.length].modes : this.final;
    return Math.max(-Infinity, ...modes.map(({ a }) => damping(a)));
  }
  get silent() { return !this.exact.everlasting.length && !this.exact.switched.length; }
  get converges() { return this.lower < this.upper; }

  /** Expands e^(−(s − at)(delay − middle)) so that the canceling terms drop out before they are added up. */
  private remainder(at: Complex, most: number, remaining: number, switched: readonly Group[]): Removable {
    const terms = switched.flatMap(({ delay, modes }) => modes.filter(({ a }) => same(a, at, 1e-7)).map(({ c, n }) => {
      const offset = delay - this.middle;
      return { offset, order: n + 1, weight: scale(multiply(c, exponentialAt(at, -offset)), factorial(n)) };
    }));
    const coefficient = (power: number) => sum(terms.filter(({ order }) => power + order >= 0).map(({ offset, order, weight }) =>
      scale(weight, (-offset) ** (power + order) / factorial(power + order))));
    return {
      at,
      singular: Array.from({ length: most }, (_, i) => i < remaining ? coefficient(-1 - i) : zero),
      regular: Array.from({ length: 20 }, (_, i) => coefficient(i)),
    };
  }

  private isNear(s: Complex, at: Complex): boolean {
    const [x, y] = [(s.re - at.re) * this.halfSpan, (s.im - at.im) * this.halfSpan];
    return x * x + y * y < 1;
  }

  /** The transform, wherever it can be continued to. */
  readonly at = (s: Complex): Complex => {
    for (const { at } of this.removable) {
      if (!this.isNear(s, at)) continue;
      const value = this.valueNear(s);
      return finite(value) ? value : infinite;
    }
    let re = 0;
    let im = 0;
    for (const piece of this.exact.pieces) {
      const value = valueAt(piece, s);
      re += value.re;
      im += value.im;
    }
    return { re, im };
  };

  /** The sum of partial fractions, with the canceling ones taken from their power series. */
  private valueNear(s: Complex): Complex {
    const near = this.removable.filter(({ at }) => this.isNear(s, at));
    const total = { re: 0, im: 0 };
    const include = (value: Complex, delay: number) => {
      const shift = exponentialAt(s, -delay);
      total.re += value.re * shift.re - value.im * shift.im;
      total.im += value.re * shift.im + value.im * shift.re;
    };
    /** Adds weight/(s − a)^power. */
    const over = (sum: Complex, weight: Complex, a: Complex, power: number) => {
      const [x, y] = [s.re - a.re, s.im - a.im];
      const size = x * x + y * y;
      let { re, im } = weight;
      for (let i = 0; i < power; i += 1) [re, im] = [(re * x + im * y) / size, (im * x - re * y) / size];
      sum.re += re;
      sum.im += im;
    };
    for (const { delay, modes, impulses } of this.exact.switched) {
      const value = polyAt(impulses, s);
      for (const { c, n, a } of modes) if (!near.some(({ at }) => same(a, at, 1e-7))) over(value, scale(c, factorial(n)), a, n + 1);
      include(value, delay);
    }
    for (const { at, singular, regular } of near) {
      const value = polyAt(regular, subtract(s, at));
      singular.forEach((weight, i) => { if (!isZero(weight)) over(value, weight, at, i + 1); });
      include(value, this.middle);
    }
    return total;
  }

  /** Power series of the transform around a point. */
  seriesAround(s: Complex, order: number): Complex[] {
    const shifted = (coefficients: readonly Complex[], delay: number) => {
      const start = exponentialAt(s, -delay);
      const decay = Array.from({ length: order }, (_, k) => scale(start, (-delay) ** k / factorial(k)));
      return coefficients.map((_, n) => sum(coefficients.slice(0, n + 1).map((c, i) => multiply(c, decay[n - i])), 0));
    };
    const total = (parts: readonly (readonly Complex[])[], tolerance = 1e-14) =>
      Array.from({ length: order }, (_, n) => sum(parts.map((part) => part[n]), tolerance));
    const near = this.removable.filter(({ at }) => this.isNear(s, at));
    if (!near.length) {
      return total(this.exact.pieces.map((piece) =>
        shifted(series(piece.gain, piece.zeros, piece.poles.map(({ at }) => at), s, order), piece.delay)));
    }
    const fraction = (weight: Complex, at: Complex, power: number) => series(weight, [], Array.from({ length: power }, () => at), s, order);
    const parts = this.exact.switched.map(({ delay, modes, impulses }) => shifted(total([
      ...modes.filter(({ a }) => !near.some(({ at }) => same(a, at, 1e-7))).map(({ c, n, a }) => fraction(scale(c, factorial(n)), a, n + 1)),
      ...impulses.map((weight, k) => series(weight, Array.from({ length: k }, () => zero), [], s, order)),
    ], 0), delay));
    for (const { at, singular, regular } of near) {
      const distance = subtract(s, at);
      const powers = [one];
      for (let i = 1; i < regular.length; i += 1) powers.push(multiply(powers[i - 1], distance));
      const smooth = Array.from({ length: order }, (_, k) =>
        sum(regular.slice(k).map((c, i) => multiply(c, scale(powers[i], choose(i + k, k)))), 0));
      parts.push(shifted(total([smooth, ...singular.map((weight, i) => isZero(weight) ? [] : fraction(weight, at, i + 1)).filter((part) => part.length)], 0), this.middle));
    }
    return total(parts);
  }
}

const isComplex = (modes: readonly Mode[]) => {
  const largest = Math.max(0, ...modes.map(({ c }) => magnitude(c)));
  return modes.some(({ c, n, a }) => {
    if (magnitude(c) < 1e-9 * largest) return false;
    const partners = modes.filter((other) => other.n === n && same(other.a, { re: a.re, im: -a.im }, 1e-6));
    const mirror = partners.reduce((total, other) => add(total, other.c), zero);
    const own = modes.filter((other) => other.n === n && same(other.a, a, 1e-6)).reduce((total, other) => add(total, other.c), zero);
    return Math.hypot(own.re - mirror.re, own.im + mirror.im) > 1e-7 * largest;
  });
};

function timeView({ exact, stretches }: Analysis, withParts: boolean): TimeView {
  const valueOf = (source: Mode['source'] | null) => {
    const own = source ? stretches.map(({ start, modes }) => ({ start, modes: modes.filter((mode) => mode.source === source) })) : stretches;
    return (t: number): Complex => {
      const { start, modes } = stretchAt(own, t);
      const local = start === -Infinity ? t : t - start;
      let re = 0;
      let im = 0;
      for (const mode of modes) {
        const value = modeAt(mode, local);
        re += value.re;
        im += value.im;
      }
      return { re, im };
    };
  };
  const impulses: Impulse[] = exact.switched.flatMap(({ delay, impulses: weights }) =>
    weights.map((weight, order) => ({ t: delay, weight, order })).filter(({ weight }) => !isZero(weight)));
  const delays = exact.switched.map(({ delay }) => delay);
  const sources = withParts ? (['input', 'system', 'both'] as const).filter((source) =>
    stretches.some(({ modes }) => modes.some((mode) => mode.source === source))) : [];
  return {
    at: valueOf(null),
    breaks: (lo, hi) => delays.filter((delay) => delay >= lo && delay <= hi),
    impulses,
    complex: stretches.some(({ modes }) => isComplex(modes))
      || impulses.some(({ weight }) => Math.abs(weight.im) > 1e-9 * magnitude(weight)),
    approximate: false,
    parts: sources.map((source) => ({ source, at: valueOf(source) })),
  };
}

interface Endless {
  /** The ones closest to the origin when there are too many. */
  within: (limit: number) => readonly Zero[];
  /** The size of the first one that is not at the origin. */
  first: number;
  /** False when only those on the jω axis are found. */
  complete: boolean;
}
interface ZeroList {
  zeros: readonly Zero[];
  endless: Endless | null;
}
const mostZeros = 400;

/** Takes out each zero that sits on a pole, one for one. */
function withoutPoles<T extends Complex>(zeros: readonly T[], poles: readonly Pole[], slack = 0): T[] {
  const rest = poles.map(({ at }) => at);
  return zeros.filter((z) => {
    const match = rest.findIndex((at) => same(at, z) || Math.hypot(at.re - z.re, at.im - z.im) <= slack);
    if (match >= 0) rest.splice(match, 1);
    return match < 0;
  });
}

/** Delayed copies of one fraction make a polynomial in e^(−s·step), so every zero is known. */
function combOf(pieces: readonly Factored[]): { step: number; values: Complex[] } | null {
  const [first] = pieces;
  const alike = (a: readonly Complex[], b: readonly Complex[]) => {
    const rest = [...b];
    return a.length === b.length && a.every((z) => {
      const match = rest.findIndex((other) => same(z, other));
      return match >= 0 && rest.splice(match, 1).length > 0;
    });
  };
  const at = (piece: Factored) => piece.poles.map((pole) => pole.at);
  if (!pieces.every((piece) => alike(piece.zeros, first.zeros) && alike(at(piece), at(first)))) return null;
  const gap = Math.min(...pieces.slice(1).map((piece, i) => piece.delay - pieces[i].delay));
  for (let parts = 1; parts <= 4; parts += 1) {
    const step = gap / parts;
    const places = pieces.map((piece) => (piece.delay - first.delay) / step);
    if (places[places.length - 1] > 48) return null;
    if (places.some((place) => Math.abs(place - Math.round(place)) > 1e-6)) continue;
    const comb = Array.from({ length: Math.round(places[places.length - 1]) + 1 }, () => zero);
    pieces.forEach((piece, i) => { comb[Math.round(places[i])] = piece.gain; });
    return { step, values: roots(comb) };
  }
  return null;
}

function delayZeros(signal: Analysis): ZeroList {
  const { pieces, switched } = signal.exact;
  const comb = combOf(pieces);
  if (!comb) {
    const span = switched[switched.length - 1].delay - switched[0].delay;
    let last: { limit: number; found: Complex[] } | null = null;
    const within = (limit: number) => {
      if (last?.limit !== limit) last = { limit, found: searchNulls(signal, limit, span).map((im) => ({ re: 0, im })) };
      return last.found;
    };
    return { zeros: [], endless: { within, first: tau / span, complete: false } };
  }
  const { step, values } = comb;
  const period = tau / step;
  // A real part that is only rounding noise counts as none.
  const starts = values.map((z) => {
    const re = -Math.log(magnitude(z)) / step;
    return { re: Math.abs(re) < 1e-6 * period ? 0 : re, im: -Math.atan2(z.im, z.re) / step };
  });
  const turns = Math.ceil(mostZeros / 2 / starts.length);
  const within = (limit: number) => {
    const found = starts.flatMap((start) => {
      const from = Math.max(-turns, Math.ceil((-limit - start.im) / period - 1e-9));
      const to = Math.min(turns, Math.floor((limit - start.im) / period + 1e-9));
      return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => ({ re: start.re, im: start.im + (from + i) * period }));
    });
    return withoutPoles(found, pieces[0].poles, 1e-6 * period).filter((z) => magnitude(z) <= limit * (1 + 1e-9))
      .map(({ re, im }) => ({ re, im: Math.abs(im) < 1e-9 * period ? 0 : im }));
  };
  const reach = 2 * period + Math.max(...starts.map(({ re }) => Math.abs(re)));
  const first = Math.min(...within(reach).map(magnitude).filter((size) => size > 0));
  return { zeros: withoutPoles(pieces[0].zeros, signal.poles), endless: { within, first: Number.isFinite(first) ? first : period, complete: true } };
}

/** The zeros of a product are those of both factors, except where one sits on a pole of the other. */
function productZeros(x: Analysis, h: Analysis): ZeroList {
  const lists = [x.endless, h.endless].filter((list) => list !== null);
  const both = (first: readonly Complex[], second: readonly Complex[], slack: number): Zero[] =>
    [...withoutPoles(tagged(first, 'input'), h.poles, slack), ...withoutPoles(tagged(second, 'system'), x.poles, slack)];
  const first = Math.min(...lists.map((list) => list.first));
  return {
    zeros: both(x.zeros, h.zeros, 0),
    endless: lists.length ? {
      within: (limit) => both(x.endless?.within(limit) ?? [], h.endless?.within(limit) ?? [], 1e-6 * first),
      first, complete: lists.every((list) => list.complete),
    } : null,
  };
}

/** Finds nulls on the jω axis by sampling, for sums of delayed fractions that differ. */
function searchNulls({ at }: Analysis, limit: number, span: number): number[] {
  const step = Math.min(limit / 8, 1 / (1.5 * span));
  const top = Math.min(limit, mostZeros * step);
  const size = (omega: number) => magnitude(at({ re: 0, im: omega }));
  const mirrored = [0.37, 0.71].every((x) => Math.abs(size(x * top) - size(-x * top)) <= 1e-9 * size(x * top));
  const lo = mirrored ? -1.5 * step : -top;
  const count = Math.ceil((top - lo) / step);
  const sizes = Array.from({ length: count + 1 }, (_, i) => size(lo + i * step));
  const found: number[] = [];
  for (let i = 1; i < count; i += 1) {
    if (!(sizes[i] <= sizes[i - 1] && sizes[i] <= sizes[i + 1])) continue;
    // Close in on the lowest point by thirds.
    let [a, b] = [lo + (i - 1) * step, lo + (i + 1) * step];
    for (let pass = 0; pass < 60; pass += 1) {
      const third = (b - a) / 3;
      if (size(a + third) < size(b - third)) b -= third; else a += third;
    }
    const lowest = Math.abs(a + b) / 2 < 1e-6 * step ? 0 : (a + b) / 2;
    if (Math.abs(lowest) > top || size(lowest) > 1e-4 * Math.max(sizes[i - 1], sizes[i + 1])) continue;
    if (!mirrored) found.push(lowest);
    else if (lowest >= 0) found.push(...lowest ? [lowest, -lowest] : [0]);
  }
  return found;
}
/** The angle of one real fraction, counted from ω = 0. The angle alone cannot tell −225° from 135°. */
function phaseOf({ exact: { pieces } }: Analysis): ((omega: number) => number) | null {
  if (pieces.length !== 1) return null;
  const [{ gain, delay, zeros, poles: list }] = pieces;
  const poles = list.map(({ at }) => at);
  const count = (roots: readonly Complex[], z: Complex) => roots.filter((other) => same(other, z)).length;
  const mirrored = [zeros, poles].every((roots) => roots.every((z) => !z.im || count(roots, z) === count(roots, { re: z.re, im: -z.im })));
  if (!mirrored || Math.abs(gain.im) > 1e-9 * Math.abs(gain.re) || !gain.re) return null;
  const away = (z: Complex) => magnitude(z) > 0;
  const order = poles.length - zeros.length - poles.filter(away).length + zeros.filter(away).length;
  const flips = [...zeros, ...poles].filter(({ re, im }) => !im && re > 0).length + Number(gain.re < 0);
  let base = -90 * order;
  if (flips % 2) {
    // A sign is half a turn either way. Take the way that stays closer to zero.
    if (!order) return null;
    base += order > 0 ? 180 : -180;
  }
  const turned = (z: Complex, omega: number) => {
    const damped = damping(z);
    if (!damped) return z.im > 0 && omega > z.im ? 180 : 0;
    const size = Math.abs(z.re);
    return -Math.sign(damped) * (Math.atan((omega - z.im) / size) + Math.atan(z.im / size)) * 180 / Math.PI;
  };
  const total = (roots: readonly Complex[], omega: number) => roots.filter(away).reduce((rest, z) => rest + turned(z, omega), 0);
  const ahead = (omega: number) => base + total(zeros, omega) - total(poles, omega) - omega * delay * 180 / Math.PI;
  return (omega) => omega < 0 ? -ahead(-omega) : ahead(omega);
}

function spectrumView(signal: Analysis, withLines: boolean): SpectrumView {
  const { exact, poles, zeros } = signal;
  const line = (modes: readonly Mode[], origin: number) => modes.filter(({ n, a }) => !n && !damping(a))
    .map(({ c, a }) => ({ omega: a.im, weight: multiply(c, exponentialAt(a, -origin)) }));
  const [first, last] = [line(signal.first, 0), line(signal.final, exact.switched[exact.switched.length - 1]?.delay ?? 0)];
  // A line holds the mean of what the far past and the far future contain.
  const lines = withLines ? mergeLines([...first, ...last].map(({ omega, weight }) => ({ omega, weight: scale(weight, 0.5) }))) : [];
  const sharp = [...poles.map(({ at }) => at), ...zeros].filter((z) => Math.abs(z.re) <= 0.1 * magnitude(z)).map((z) => z.im);
  const phase = phaseOf(signal);
  return {
    ...(phase ? { phase } : {}),
    // A response is read by its corners. The spectra of signals follow on the same scale.
    ...(withLines ? {} : { corners: [...poles.map(({ at }) => at), ...zeros].map(magnitude).filter((size) => size > 0) }),
    at: exact.pieces.length ? (omega) => signal.at({ re: 0, im: omega }) : null,
    lines: (limit) => lines.filter(({ omega }) => Math.abs(omega) <= limit),
    knots(lo, hi) {
      const nulls = signal.endless?.within(Math.max(Math.abs(lo), Math.abs(hi))) ?? [];
      const found = [...sharp, ...nulls.filter(({ re }) => !re).map(({ im }) => im)];
      return [...new Set(found)].filter((omega) => omega >= lo && omega <= hi).sort((a, b) => a - b);
    },
    singular: distinct(poles.map(({ at }) => at).filter((at) => !damping(at))).map(({ im }) => im),
    approximate: false,
  };
}

/** Neither the far past nor the far future may grow. */
function growthOf(signal: Analysis): 'future' | 'past' | null {
  if (!signal.final.every(({ n, a }) => damping(a) < 0 || (!damping(a) && !n))) return 'future';
  return signal.first.every(({ n, a }) => damping(a) > 0 || (!damping(a) && !n)) ? null : 'past';
}

function planeView(signal: Analysis): PlaneView {
  if (!signal.converges) {
    return { poles: [], zeros: [], roc: null, dots: distinct([...signal.first, ...signal.final.filter(({ a }) => damping(a) >= 0)].map(({ a }) => a)), at: null };
  }
  const { poles, zeros, endless, lower, upper, at } = signal;
  return {
    poles, zeros, roc: { lower, upper }, dots: [], at,
    ...(endless ? { zerosWithin: endless.within, zerosUnlisted: !endless.complete } : {}),
  };
}

const timeFormula = ({ exact: { everlasting, switched } }: Analysis): TimeFormula =>
  ({ everlasting, switched: switched.map((group) => ({ ...group, modes: group.modes.filter(({ correction }) => !correction) })) });

function signalPicture(signal: Analysis, name: 'x' | 'y'): Picture {
  const growth = growthOf(signal);
  return {
    time: timeView(signal, name === 'y'),
    spectrum: growth ? { missing: name + '(t) grows' + (growth === 'past' ? ' toward the past' : '') + ', so it has no Fourier transform.' } : spectrumView(signal, true),
    plane: planeView(signal),
  };
}
function systemPicture(system: Analysis): Picture {
  return {
    time: timeView(system, false),
    spectrum: system.lower > 0 ? { missing: 'The system is unstable, so it has no frequency response.' } : spectrumView(system, false),
    plane: planeView(system),
  };
}

// Reading the entries

/** One entry after reading. The reason says why there is nothing to calculate with. */
type Reading =
  | { kind: 'exact'; domain: Domain; signal: Analysis }
  | { kind: 'numeric'; domain: Domain; side: NumericSide }
  | { kind: 'none'; domain: Domain | null; reason: string; notices: Notice[] };

const stopped = (domain: Domain | null, reason: string, text: string, fix?: 'switch-on'): Reading =>
  ({ kind: 'none', domain, reason, notices: [fix ? { level: 'stop', text, fix } : { level: 'stop', text }] });

/** An entry in ω has a causal exact form when no pole is unstable. A pole on the axis is read as causal, as in s. */
function causal(node: Node, values: Values, source: Source): Analysis | null {
  try {
    const signal = new Analysis(fromLaplace(node, values, 'omega', source));
    return signal.lower <= 0 ? signal : null;
  } catch (error) {
    if (error instanceof NotExact) return null;
    throw error;
  }
}

function readInputNode(node: Node, values: Values, domain: Domain): Reading {
  if (domain === 'time') {
    try {
      return { kind: 'exact', domain, signal: new Analysis(fromTime(node, values, 'input')) };
    } catch (error) {
      if (!(error instanceof NotExact)) throw error;
      return { kind: 'numeric', domain, side: numericInput(node, values) };
    }
  }
  if (domain === 's') return { kind: 'exact', domain, signal: new Analysis(fromLaplace(node, values, 's', 'input')) };
  const signal = causal(node, values, 'input');
  if (signal) return { kind: 'exact', domain, signal };
  const side = fromFrequency(node, values, 'input');
  const { spectrum } = side.picture;
  if (isMissing(spectrum) || spectrum.at) return { kind: 'numeric', domain, side };
  // Impulses alone are a sum of everlasting tones, which has an exact form.
  const everlasting = spectrum.lines(Infinity).map(({ omega, weight }) => ({ c: weight, n: 0, a: { re: 0, im: omega }, source: 'input' as const }));
  return { kind: 'exact', domain, signal: new Analysis({ everlasting, switched: [], pieces: [], terms: [] }) };
}
/** A product with u(t) makes no sense for an entry in ω. */
const withoutFix = (notices: readonly Notice[]) => notices.map(({ level, text }) => ({ level, text }));

function readSystemNode(node: Node, values: Values, domain: Domain): Reading {
  if (domain === 'omega') {
    const system = causal(node, values, 'system');
    return system ? { kind: 'exact', domain, signal: system } : { kind: 'numeric', domain, side: fromFrequency(node, values, 'system') };
  }
  const exact = domain === 's' ? fromLaplace(node, values, 's', 'system') : fromTime(node, values, 'system');
  const signal = new Analysis(exact);
  if (exact.everlasting.length && (goesOn(signal) || signal.upper <= 0)) {
    return stopped(domain, 'h(t) must switch on.', 'h(t) must switch on, or fade toward the past.', lastsBeyondZero(signal) ? 'switch-on' : undefined);
  }
  if (!signal.converges) return stopped(domain, 'This h(t) has no transfer function.', 'h(t) grows faster than it fades toward the past, so it has no transfer function.');
  return { kind: 'exact', domain, signal };
}

function readRoots(entry: Extract<Entry, { kind: 'roots' }>, values: Values, source: Source): Exact {
  const numbers = (nodes: readonly Node[]) => nodes.map((node) => constantOf(node, values));
  const gain = constantOf(entry.gain, values);
  if (isZero(gain)) return fromPieces([]);
  return fromPieces([fromParts(0, gain, numbers(entry.zeros), numbers(entry.poles).map((at) => ({ at, source })))]);
}

function read(entry: Entry, values: Values, source: Source, inputAs: InputForm = 'time'): Reading {
  const isInput = source === 'input';
  const name = isInput ? 'input' : 'system';
  const plain: Domain = isInput && inputAs === 'time' ? 'time' : 's';
  if (entry.kind === 'empty') return stopped(null, 'Enter ' + (isInput ? 'an input.' : 'a system.'), isInput ? (inputAs === 'time' ? 'Enter x(t) or X(s).' : 'Enter X(s) or X(ω).') : 'Enter H(s) or h(t).');
  const unfinished = 'The ' + name + ' cannot be read yet.';
  if (entry.kind === 'error') return stopped(null, unfinished, entry.message);
  let domain: Domain = plain;
  try {
    if (entry.kind === 'roots') return { kind: 'exact', domain, signal: new Analysis(readRoots(entry, values, source)) };
    domain = domainOf(entry.node) ?? plain;
    return isInput ? readInputNode(entry.node, values, domain) : readSystemNode(entry.node, values, domain);
  } catch (error) {
    if (error instanceof EntryError) return stopped(domain, unfinished, error.message);
    const reason = 'Numerical math does not cover this ' + name + ' yet.';
    const covered = domain === 'time' ? 'Use powers of t, exponentials, sinusoids and steps.' : 'Use fractions, whole powers and delays.';
    return stopped(domain, reason, error instanceof NotExact ? reason + ' ' + covered : reason);
  }
}

// The output

/** Why there is no output. The input was too large in the past, a pole never dies out, or the input outgrows an h(t) from the past. */
type Trouble = 'past' | 'pole' | 'growth';

function troubleOf(x: Analysis, h: Analysis): { kind: Trouble; poles: Complex[] } | null {
  const stuck = x.exact.everlasting.map(({ a }) => damping(a)).filter((rate) => rate <= h.lower);
  if (stuck.length) {
    const limit = Math.min(...stuck);
    return { kind: limit < 0 ? 'past' : 'pole', poles: distinct(h.poles.map(({ at }) => at).filter((at) => damping(at) >= limit)) };
  }
  const fastest = x.converges ? x.lower : Math.max(x.switchedLower, ...x.exact.everlasting.map(({ a }) => damping(a)));
  return h.upper < Infinity && fastest >= h.upper ? { kind: 'growth', poles: [] } : null;
}
/** An everlasting tⁿ·e^(at) comes out as the power series of H around a. */
function steadyState({ exact: { everlasting } }: Analysis, h: Analysis): Mode[] {
  return combine(everlasting.flatMap(({ c, n, a, source }) => {
    // Rounding must not let a trace through where the system has a zero.
    const at = h.zeros.find((z) => same(z, a)) ?? a;
    return h.seriesAround(at, n + 1).map((weight, k) =>
      ({ c: scale(multiply(c, weight), factorial(n) / factorial(n - k)), n: n - k, a, source }));
  }));
}

/** Where some pieces have a pole of both sides and others do not, count it as shared throughout. */
function shareSources(groups: readonly Group[], everlasting: readonly Mode[]): { groups: Group[]; everlasting: Mode[] } {
  const all = [...everlasting, ...groups.flatMap(({ modes }) => modes)];
  const shared = distinct(all.filter(({ source }) => source === 'both').map(({ a }) => a));
  const relabel = (modes: readonly Mode[]) => shared.length
    ? modes.map((mode): Mode => shared.some((a) => same(a, mode.a)) ? { ...mode, source: 'both' } : mode) : [...modes];
  return { groups: groups.map((group) => ({ ...group, modes: relabel(group.modes) })), everlasting: relabel(everlasting) };
}

interface Through {
  signal: Analysis;
  /** Roots of one side that meet and cancel roots of the other. */
  met: readonly Complex[];
}

function through(x: Analysis, h: Analysis): Through {
  const cascades = x.exact.pieces.flatMap((p) => h.exact.pieces.map((q) => cascade(p, q)));
  const terms = x.exact.terms.flatMap((p) => h.exact.terms.map((q) => cascade(p, q)));
  const parts = terms.map((term) => ({ delay: term.delay, ...expand(term) }));
  // When h(t) comes from the past, poles to the right of the strip where Y(s) converges belong to modes that end instead of start.
  const twoSided = h.upper < Infinity;
  const edge = !twoSided ? Infinity : x.converges ? Math.min(x.upper, h.upper) : h.upper;
  const ending = parts.flatMap(({ delay, modes }) =>
    recenter(modes.filter(({ a }) => damping(a) >= edge), -delay).map((mode) => ({ ...mode, c: scale(mode.c, -1) })));
  const steady = twoSided && x.converges ? [] : steadyState(x, h);
  const { groups, everlasting } = shareSources(parts, combine([...steady, ...ending]));
  const switched = gatherGroups(groups, 1e-10);
  const pieces = switched.map(({ delay }) => addFactored(cascades.filter((piece) => sameTime(piece.delay, delay))));
  return { signal: new Analysis({ everlasting, switched, pieces, terms: pieces }, [x, h]), met: distinct(cascades.flatMap(({ canceled }) => canceled)) };
}

// Notices

const sort = { stop: 0, caution: 1, good: 2 };
const top3 = (notices: readonly Notice[]) => [...notices].sort((a, b) => sort[a.level] - sort[b.level]).slice(0, 3);
const good = (text: string): Notice => ({ level: 'good', text });
const caution = (text: string): Notice => ({ level: 'caution', text });

function withUnit(value: number, unit: string, digits = 3): string {
  const text = numberText(value, digits);
  return /[a-zA-Zμ]$/.test(text) ? text + unit : text + ' ' + unit;
}
const plural = (list: readonly Complex[]) => list.length > 1;
/** Pole at −1, or poles at −1 ± 3j. */
const polesAt = (list: readonly Complex[]) => (plural(list) ? 'poles' : 'pole') + ' at ' + rootsText(list);
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);

function systemNotices(h: Analysis, domain: Domain): Notice[] {
  const { exact, poles } = h;
  if (h.silent) return [caution('The system is zero, so nothing comes out.')];
  const notices: Notice[] = [];
  const at = poles.map((pole) => pole.at);
  // Poles beyond the strip belong to the part of h(t) that fades toward the past.
  const unstable = distinct(at.filter((z) => damping(z) > 0 && damping(z) < h.upper));
  const axis = at.filter((z) => damping(z) === 0);
  const repeated = distinct(axis.filter((z, i) => axis.some((other, k) => k !== i && same(z, other))));
  const [ringing, offset] = [distinct(axis.filter(({ im }) => im !== 0)), axis.some(({ im }) => im === 0)];
  if (unstable.length) notices.push(caution('Unstable. The ' + polesAt(unstable) + (plural(unstable) ? ' make' : ' makes') + ' h(t) grow without bound.'));
  else if (repeated.length) notices.push(caution('Unstable. The repeated ' + polesAt(repeated) + (plural(repeated) ? ' make' : ' makes') + ' h(t) grow.'));
  else {
    if (ringing.length) notices.push(caution('Ringing from the ' + polesAt(ringing) + ' never dies out.'));
    if (offset) notices.push(caution('An offset from the pole at 0 never dies out.'));
  }
  const hidden = distinct(exact.pieces.flatMap(({ canceled }) => canceled)).filter((z) => damping(z) >= 0);
  if (hidden.length) {
    const worst = hidden.some((z) => damping(z) > 0) ? 'unstable ' : '';
    notices.push(caution('A zero cancels the ' + worst + polesAt(hidden) + ', so a hidden mode remains.'));
  }
  if (exact.everlasting.length || exact.switched[0].delay < 0) notices.push(caution('h(t) starts before zero, so the system is noncausal.'));
  if (timeView(h, false).complex) {
    notices.push(caution('h(t) is complex.' + (domain === 's' ? ' Give each complex root its conjugate to make it real.' : '')));
  }
  if (!notices.length) notices.push(good(systemFact(h)));
  return notices;
}

function systemFact({ exact: { pieces, switched }, poles, zeros }: Analysis): string {
  const last = pieces[pieces.length - 1];
  if (poles.length) {
    const at = poles.map((pole) => pole.at);
    if (distinct(at).length <= 3) return 'Stable. ' + capital(polesAt(at)) + '.';
    const slowest = at.reduce((best, z) => z.re > best.re ? z : best);
    return 'Stable. The slowest ' + polesAt(at.filter((z) => same(z, slowest) || same(z, { re: slowest.re, im: -slowest.im }))) + '.';
  }
  if (pieces.length > 1) {
    return 'Stable. h(t) ' + (switched.every(({ modes }) => !modes.length) ? 'is ' + pieces.length + ' impulses.' : 'ends at ' + withUnit(last.delay, 's') + '.');
  }
  if (zeros.length) return 'No poles. The gain keeps rising with frequency.';
  const gain = 'multiplies by ' + rootText(last.gain);
  const delay = last.delay ? 'delays by ' + withUnit(last.delay, 's') : '';
  if (!delay) return capital(gain) + '.';
  return same(last.gain, one) ? capital(delay) + '.' : capital(gain) + ' and ' + delay + '.';
}

function derivativeNotice(name: 'input' | 'output', { exact: { switched } }: Analysis): Notice[] {
  const marked = switched.flatMap(({ delay, impulses }) => impulses.flatMap((weight, order) => order && !isZero(weight) ? [{ delay, order }] : []));
  if (!marked.length) return [];
  if (marked.length > 1 || marked[0].order > 3) return [good('The ' + name + ' contains derivatives of δ.')];
  const [{ delay, order }] = marked;
  const moment = !delay ? 't' : 't ' + (delay > 0 ? '−' : '+') + ' ' + numberText(Math.abs(delay));
  return [good('The ' + name + ' contains δ' + '′″‴'[order - 1] + '(' + moment + ').')];
}
/** True when the signal still holds what it held in the far past. */
const goesOn = (x: Analysis) => x.first.some(({ a }) => x.final.some((mode) => same(mode.a, a)));

const endlessPast = 'The input was infinitely large in the distant past, so the output is infinite.';

/** True when something is left after a product with u(t). */
const lastsBeyondZero = ({ stretches }: Analysis) => stretches.some(({ modes }, i) => modes.length > 0 && (stretches[i + 1]?.start ?? Infinity) > 0);

/** 1/(jω) alone leaves open what happens at ω = 0. */
function causalNotice({ poles }: Analysis): Notice[] {
  const at = distinct(poles.map((pole) => pole.at).filter((z) => !damping(z))).map(({ im }) => numberText(im));
  if (!at.length) return [];
  return [good(at.length > 1 ? 'Poles on the ω axis are read as causal.' : 'The pole at ω = ' + at[0] + ' is read as causal.')];
}

const troubleTexts: Record<Trouble, string> = {
  past: endlessPast,
  pole: 'Everlasting, and the system never settles for it.',
  growth: 'The input grows too fast for an h(t) that comes from the past, so the output is infinite.',
};

function inputNotices(x: Analysis, trouble: Trouble | null): Notice[] {
  if (x.silent) return [good('The input is zero.')];
  const notices: Notice[] = derivativeNotice('input', x);
  if (timeView(x, false).complex) notices.push(caution('x(t) is complex.'));
  if (trouble) {
    notices.push({ level: 'stop', text: troubleTexts[trouble], ...(trouble !== 'growth' && lastsBeyondZero(x) ? { fix: 'switch-on' as const } : {}) });
  } else if (goesOn(x)) {
    const text = x.first.some(({ a }) => damping(a) < 0) ? 'Everlasting, and larger the further back.' : 'Everlasting, so the output is the steady state.';
    notices.push({ level: 'good', text, fix: 'switch-on' });
  } else if (x.first.length) notices.push(good('Starts in the distant past.'));
  return notices;
}

const neverSettlesText = (poles: readonly Complex[]) =>
  'The system ' + polesAt(poles) + (plural(poles) ? ' never let' : ' never lets') + ' the output settle to a steady state.';
/** A zero of the system on top of a pole of the input. */
function blockedText(at: readonly Complex[]): string {
  if (at.every(isZero)) return 'The system zero at 0 removes the offset.';
  return 'The system ' + (plural(at) ? 'zeros' : 'zero') + ' at ' + rootsText(at) + (plural(at) ? ' block' : ' blocks') + ' the input there.';
}
/** Close frequencies get enough digits to tell them apart. */
function frequenciesText(waves: readonly number[]): string {
  for (let digits = 3; digits <= 6; digits += 1) {
    const texts = waves.map((omega) => withUnit(omega, 'rad/s', digits));
    if (new Set(texts).size === texts.length) return texts.join(' and ');
  }
  return 'two frequencies very close to ' + withUnit(waves[0], 'rad/s');
}

function outputNotices(x: Analysis, h: Analysis, { signal: y, met }: Through): Notice[] {
  if (y.silent) return [good('The output is zero.')];
  const notices: Notice[] = [];
  const { final, first, exact } = y;
  const growing = final.filter(({ a, n }) => damping(a) > 0 || (damping(a) === 0 && n > 0));
  if (growing.length) notices.push(growthNotice(growing, x));
  const unstable = met.filter((z) => damping(z) > 0 && damping(z) < h.upper && h.exact.pieces.some(({ poles }) => poles.some(({ at }) => same(at, z))));
  if (unstable.length) notices.push(caution('A zero of the input hides the unstable ' + polesAt(unstable) + '. The slightest error makes the output grow.'));
  notices.push(...derivativeNotice('output', y));
  if (timeView(y, false).complex) notices.push(caution('y(t) is complex.'));
  if (!growing.length) {
    const constant = final.find(({ a }) => isZero(a));
    // A complex signal can turn one way only, so count both signs.
    const waves = distinct(final.filter(({ a }) => damping(a) === 0 && a.im !== 0).map(({ a }) => ({ re: 0, im: Math.abs(a.im) }))).map(({ im }) => im).sort((a, b) => a - b);
    const oscillates = waves.length > 2 ? 'keeps oscillating' : 'keeps oscillating at ' + frequenciesText(waves);
    const rest = constant ? rootText(constant.c) : '0';
    const last = exact.switched[exact.switched.length - 1];
    if (waves.length) notices.push(good(rest === '0' ? capital(oscillates) + '.' : capital(oscillates) + ' around ' + rest + '.'));
    else if (constant && !exact.switched.length) notices.push(good('Stays at ' + rest + '.'));
    else if (constant) notices.push(good('Settles to ' + rest + '.'));
    else if (final.some(({ a }) => damping(a) < 0)) notices.push(good('Decays to zero.'));
    else if (last?.modes.length) notices.push(good('Ends at ' + withUnit(last.delay, 's') + '.'));
    else if (exact.switched.every(({ impulses }) => impulses.length < 2)) notices.push(good(exact.switched.length === 1 ? 'The output is an impulse.' : 'The output is a row of impulses.'));
  }
  // The whole input must have the pole, and none of it may be left in the output.
  const has = (signal: Analysis, z: Complex) => signal.poles.some(({ at }) => same(at, z));
  const blocked = met.filter((z) => damping(z) === 0 && has(x, z) && !has(y, z));
  if (blocked.length) notices.push(good(blockedText(blocked)));
  return notices;
}

function growthNotice(growing: readonly Mode[], x: Analysis): Notice {
  const fastest = Math.max(...growing.map(({ a }) => damping(a)));
  const worst = growing.filter(({ a }) => damping(a) === fastest);
  const at = distinct(worst.map(({ a }) => a));
  const own = (source: Mode['source']) => worst.some((mode) => mode.source === source);
  const makes = plural(at) ? ' make' : ' makes';
  if (own('both') && !(fastest > 0)) {
    // Two poles of the system may already repeat there, so blame the input only for its own share.
    if (at.some(({ im }) => im)) return caution('The input drives the system at its own ' + polesAt(at) + ', so the output keeps growing.');
    return caution('The input and the system both have a pole at 0, so the output keeps growing.');
  }
  if (own('system') || own('both')) {
    const repeated = fastest > 0 ? '' : 'repeated ';
    return caution('The ' + repeated + 'system ' + polesAt(at) + makes + ' the output grow without bound.');
  }
  return x.final.some(({ a, n }) => damping(a) > 0 || n) ? good('Keeps growing with the input.') : caution('The output grows without bound.');
}

// Axis ranges

const steps = [1, 1.5, 2, 3, 5, 7, 10];
/** Rounds up to a value that stays put while a slider moves a little. */
function roundUp(value: number): number {
  const decade = 10 ** Math.floor(Math.log10(value));
  const step = steps.find((each) => each * decade >= value * (1 - 1e-9)) ?? 10;
  return Number((step * decade).toPrecision(3));
}
function roundDown(value: number): number {
  const decade = 10 ** Math.floor(Math.log10(value));
  const step = [...steps].reverse().find((each) => each * decade <= value * (1 + 1e-9)) ?? 1;
  return Number((step * decade).toPrecision(3));
}

const mostCycles = 40;
/** The largest value that c·tⁿ·e^(at) reaches while it decays. */
function peak({ c, n, a }: Mode): number {
  const rate = -damping(a);
  return magnitude(c) * (n ? rate > 0 ? (n / (Math.E * rate)) ** n : 1 : 1);
}

/** What one signal asks of the time axis. */
interface Need {
  start: number;
  /** The last switch. */
  end: number;
  /** Time to settle after the last switch. */
  settle: number;
  /** Time to show before zero for a signal without a beginning. */
  past: number;
  limit: number;
}

function needOf({ exact, stretches, first }: Analysis): Need {
  const need: Need = {
    start: exact.switched[0]?.delay ?? 0, end: exact.switched[exact.switched.length - 1]?.delay ?? 0, settle: 0, past: 0, limit: Infinity,
  };
  for (const { modes } of stretches) {
    const largest = Math.max(...modes.map(peak));
    for (const mode of modes) {
      if (peak(mode) < 0.01 * largest) continue;
      const [rate, omega] = [damping(mode.a), Math.abs(mode.a.im)];
      const isFirst = modes === first;
      const cycles = omega ? mostCycles * tau / omega : Infinity;
      if (rate > 0 && isFirst) need.past = Math.max(need.past, Math.min(5 / rate, cycles));
      else if (rate > 0) {
        need.settle = Math.max(need.settle, 4 / rate);
        need.limit = Math.min(need.limit, 6 / rate);
      } else if (rate < 0) {
        const life = (5 + 2 * mode.n) / -rate;
        need.settle = Math.max(need.settle, life);
        if (life > cycles) need.limit = Math.min(need.limit, cycles);
        if (isFirst) need.past = Math.max(need.past, 1 / -rate);
      } else if (omega) {
        need.settle = Math.max(need.settle, 4 * tau / omega);
        need.limit = Math.min(need.limit, cycles);
        if (isFirst) need.past = Math.max(need.past, tau / omega);
      }
    }
  }
  if (first.length && !need.past) need.past = -1;
  return need;
}

function timeFit(needs: readonly Need[], ranges: readonly Interval[]): Interval {
  const start = Math.min(0, ...needs.map((need) => need.start), ...ranges.map(([lo]) => lo));
  const end = Math.max(0, ...needs.map((need) => need.end));
  const settle = Math.max(0, ...needs.map((need) => need.settle));
  const span = Math.max(end + (settle || 0.5 * (end - start)), ...ranges.map(([, hi]) => hi)) || 5;
  const limit = Math.min(...needs.map((need) => need.limit), Infinity);
  const hi = span > limit ? roundDown(limit) : roundUp(span);
  const past = Math.max(...needs.map((need) => need.past), 0);
  const everlasting = needs.some((need) => need.past);
  const before = Math.min(everlasting ? Math.max(past, 0.25 * hi) : 0, hi);
  return [-roundUp(Math.max(before, -start + 0.1 * hi)), hi];
}

const decadeDown = (value: number) => 10 ** Math.floor(Math.log10(value) + 1e-9);
const decadeUp = (value: number) => 10 ** Math.ceil(Math.log10(value) - 1e-9);

function omegaFit(sizes: readonly number[], ranges: readonly Interval[]): Interval {
  const lows = [...sizes.map((size) => decadeDown(size / 10)), ...ranges.map(([lo]) => decadeDown(lo))];
  const highs = [...sizes.map((size) => decadeUp(size * 10)), ...ranges.map(([, hi]) => decadeUp(hi))];
  return lows.length ? [Math.min(...lows), Math.max(...highs)] : [0.1, 100];
}

/** How much each pole contributes to a signal, beside the largest share. */
function shares({ exact }: Analysis, weigh: (mode: Mode) => number) {
  const modes = [...exact.everlasting, ...exact.switched.flatMap((group) => group.modes)];
  const largest = Math.max(0, ...modes.map(weigh));
  return modes.map((mode) => ({ size: magnitude(mode.a), share: weigh(mode) / largest }));
}

/** The largest |ω| to show in the s-plane and on a linear frequency axis. */
function sizeFit(x: Analysis | null, h: Analysis | null, y: Analysis | null): { plane: number; linear: number } {
  const area = (mode: Mode) => magnitude(mode.c) * factorial(mode.n) / Math.max(1e-300, magnitude(mode.a)) ** (mode.n + 1);
  const listed = [
    ...(x ? shares(x, peak) : []), ...(y ? shares(y, peak) : []), ...(h ? shares(h, y ? area : peak) : []),
  ].filter(({ size }) => size > 0).sort((p, q) => p.size - q.size);
  // Skip a far pole that hardly shows, since the others would crowd together at the origin.
  let largest = 0;
  for (const { size, share } of listed) if (!largest || size <= 10 * largest || share > 0.02) largest = size;
  const nearby = (size: number) => !largest || size <= 10 * largest;
  const zeros = [...(x?.zeros ?? []), ...(h?.zeros ?? [])].map(magnitude).filter((size) => size > 0).sort((a, b) => a - b);
  for (const size of zeros) if (nearby(size)) largest = Math.max(largest, size);
  // The first zeros of a pulse sit at 2π over its width.
  const pulse = Math.max(0, ...[x, h].flatMap((signal) => signal?.endless ? [signal.endless.first] : []).filter(nearby));

  // Lines crowd together when the axis runs far beyond them.
  const tone = x ? Math.max(0, ...x.exact.everlasting.filter(({ a }) => !damping(a)).map(({ a }) => magnitude(a))) : 0;
  const widest = tone && largest > 10 * tone ? tone : Math.max(largest, pulse);
  return { plane: roundUp(Math.max(1.4 * largest, 1.1 * pulse) || 1.4), linear: roundUp(3.5 * (widest || 1)) };
}
function fitOf(x: Reading, h: Reading, y: Analysis | null, numeric: NumericSide | null): Solution['fit'] {
  const [xs, hs] = [x, h].map((reading) => reading.kind === 'exact' ? reading.signal : null);
  const signals = [xs, hs, y].filter((signal) => signal !== null);
  const fits = [x.kind === 'numeric' ? x.side.fit : undefined, h.kind === 'numeric' ? h.side.fit : undefined, numeric?.fit]
    .filter((fit) => fit !== undefined);
  const sizes = [xs, hs].flatMap((signal) => {
    if (!signal) return [];
    const { exact, poles, zeros } = signal;
    const spans = exact.switched.slice(1).map(({ delay }, i) => tau / (delay - exact.switched[i].delay));
    return [...poles.map(({ at }) => at), ...zeros, ...exact.everlasting.map(({ a }) => a)].map(magnitude).concat(spans);
  }).filter((size) => size > 0 && Number.isFinite(size));
  const omega = omegaFit(sizes, fits.map((fit) => fit.omega));
  const { plane, linear } = sizeFit(xs, hs, y);
  const isExact = signals.some(({ exact }) => exact.pieces.length || exact.everlasting.length);
  // A numerical range ends at 5 times its largest feature.
  const numericLinear = fits.length ? 0.7 * Math.max(...fits.map((fit) => fit.omega[1])) : 0;
  return {
    time: timeFit(signals.map(needOf), fits.map((fit) => fit.time)),
    omega,
    linear: numericLinear ? roundUp(isExact ? Math.max(linear, numericLinear) : numericLinear) : linear,
    plane: isExact || !fits.length ? plane : roundUp(omega[1] / 10),
  };
}

// Putting it together

const blank = (missing: string): Picture => {
  const nothing: Missing = { missing };
  return { time: nothing, spectrum: nothing, plane: nothing };
};
const blankSide = (domain: Domain | null, reason: string, notices: readonly Notice[]): Side =>
  ({ domain, picture: blank(reason), notices, timeFormula: null, transform: null });
const numericSide = (domain: Domain | null, { picture, notices }: NumericSide): Side =>
  ({ domain, picture, notices: top3(notices), timeFormula: null, transform: null });
const exactSide = (domain: Domain | null, signal: Analysis, picture: Picture, notices: readonly Notice[]): Side =>
  ({ domain, picture, notices: top3(notices), timeFormula: timeFormula(signal), transform: signal.converges ? signal.exact.pieces : null });

/** What multiplying spectra needs to know about an exact signal. */
function spectral(signal: Analysis, spectrum: SpectrumView): Spectral {
  const axis = signal.poles.map(({ at }) => at).filter((at) => !damping(at));
  // The poles on the axis are listed apart, so they are not knots here.
  const isPole = (omega: number) => axis.some(({ im }) => sameTime(im, omega));
  return {
    spectrum: { ...spectrum, knots: (lo, hi) => spectrum.knots(lo, hi).filter((omega) => !isPole(omega)) },
    onAxis: signal.exact.switched.flatMap(({ delay, modes }) =>
      modes.filter(({ a }) => axis.some((at) => same(at, a))).map((mode) => ({ delay, mode }))),
    transform: signal.exact.pieces.length ? signal.exact.pieces : null,
  };
}

function mergeLines(lines: readonly SpectralLine[]): SpectralLine[] {
  const found: SpectralLine[] = [];
  for (const { omega, weight } of lines) {
    const at = found.findIndex((other) => sameTime(other.omega, omega));
    if (at >= 0) found[at] = { omega, weight: add(found[at].weight, weight) };
    else found.push({ omega, weight });
  }
  return found.filter(({ weight }) => !isZero(weight)).sort((a, b) => a.omega - b.omega);
}

/** The numerical math offers u(t) on the output when the input never settles. The button belongs to the input. */
function blameInput(side: NumericSide, result: NumericSide): { input: NumericSide; output: NumericSide } | null {
  const { time } = side.picture;
  const stuck = result.notices.find(({ level, fix }) => level === 'stop' && fix);
  if (!stuck || isMissing(time)) return null;
  const span = Math.max(1e-12, ...(side.fit?.time ?? [1]).map(Math.abs));
  // Offer the button only when something is left after a product with u(t).
  const lasts = [0.013, 0.11, 0.37, 0.9, 3.1].some((x) => !isZero(time.at(x * span)));
  const [far, near] = [-8, -1].map((x) => magnitude(time.at(x * span)));
  const growsBack = !Number.isFinite(far) || far > 10 * near;
  const past = stuck.text === troubleTexts.past || growsBack;
  const text = troubleTexts[past ? 'past' : 'pole'];
  const notice: Notice = { level: 'stop', text, ...(lasts ? { fix: 'switch-on' as const } : {}) };
  return {
    input: { ...side, notices: [notice, ...side.notices.filter(({ fix }) => !fix)] },
    output: { ...result, ...(past ? { picture: blank(text) } : {}), notices: [{ level: 'stop', text: past ? text : stuck.text }] },
  };
}
/** Runs a pair that has no exact output. Returns a sentence when that is not possible. */
function numericPair(x: Reading, h: Reading): NumericSide | string {
  if (x.kind === 'none' || h.kind === 'none') return '';
  if (x.kind === 'numeric' && x.domain === 'time' && h.kind === 'exact' && !h.signal.exact.everlasting.length) {
    return numericOutput(x.side, h.signal.exact.pieces, h.signal.poles);
  }
  const side = (reading: typeof x | typeof h, picture: Picture): Spectral | string => {
    if (isMissing(picture.spectrum)) return picture.spectrum.missing;
    return reading.kind === 'exact' ? spectral(reading.signal, picture.spectrum) : { spectrum: picture.spectrum, onAxis: [] };
  };
  // A switched ramp has no Fourier transform to draw, but its transform along jω is enough here.
  const isRamp = x.kind === 'exact' && x.signal.lower === 0 && x.signal.first.every(({ n, a }) => damping(a) > 0 || (!damping(a) && !n));
  const input = isRamp ? spectral(x.signal, spectrumView(x.signal, true))
    : side(x, x.kind === 'exact' ? signalPicture(x.signal, 'x') : x.side.picture);
  const system = side(h, h.kind === 'exact' ? systemPicture(h.signal) : h.side.picture);
  if (typeof input === 'string') return input;
  if (typeof system === 'string') return system;
  return throughFrequency(input, system);
}

export function solve({ input, system, values, inputAs }: SolveRequest): Solution {
  const x = read(input, values, 'input', inputAs);
  const h = read(system, values, 'system');
  let y: Through | null = null;
  let numeric: NumericSide | null = null;
  let output: Side;
  let inputSide = x.kind === 'numeric' ? x.side : null;

  const trouble = x.kind === 'exact' && h.kind === 'exact' ? troubleOf(x.signal, h.signal) : null;

  const none = x.kind === 'none' ? x : h.kind === 'none' ? h : null;
  if (none) output = blankSide(null, none.reason, [{ level: 'stop', text: none.reason }]);
  else if (x.kind === 'exact' && h.kind === 'exact') {
    if (trouble) {
      const reason = trouble.kind === 'pole' ? neverSettlesText(trouble.poles) : troubleTexts[trouble.kind];
      output = blankSide(null, reason, [{ level: 'stop', text: reason }]);
    } else {
      y = through(x.signal, h.signal);
      output = exactSide(null, y.signal, signalPicture(y.signal, 'y'), outputNotices(x.signal, h.signal, y));
    }
  } else {
    let result: NumericSide | string;
    try {
      result = numericPair(x, h);
    } catch (error) {
      result = error instanceof EntryError ? error.message : 'Numerical math does not cover this pair yet.';
    }
    if (typeof result === 'string') output = blankSide(null, result, [{ level: 'stop', text: result }]);
    else {
      const blamed = x.kind === 'numeric' && x.domain === 'time' ? blameInput(x.side, result) : null;
      if (blamed) inputSide = blamed.input;
      numeric = blamed?.output ?? result;
      output = numericSide(null, numeric);
    }
  }

  return {
    input: x.kind === 'none' ? blankSide(x.domain, x.reason, x.notices) : x.kind === 'numeric' ? numericSide(x.domain, inputSide ?? x.side)
      : exactSide(x.domain, x.signal, signalPicture(x.signal, 'x'), x.domain === 'omega' ? [...withoutFix(inputNotices(x.signal, trouble && trouble.kind)), ...causalNotice(x.signal)] : inputNotices(x.signal, trouble && trouble.kind)),
    system: h.kind === 'none' ? blankSide(h.domain, h.reason, h.notices) : h.kind === 'numeric' ? numericSide(h.domain, h.side)
      : exactSide(h.domain, h.signal, systemPicture(h.signal), systemNotices(h.signal, h.domain)),
    output,
    fit: fitOf(x, h, y && y.signal, numeric),
  };
}

/** Every variable that needs a slider, in reading order. */
export function sliderNames(input: Entry, system: Entry): string[] {
  const found = new Set<string>();
  for (const entry of [input, system]) {
    if (entry.kind === 'formula') namesIn(entry.node, found);
    if (entry.kind === 'roots') [...entry.poles, ...entry.zeros, entry.gain].forEach((node) => namesIn(node, found));
  }
  return [...found].filter((name) => !['t', 's', '\\omega'].includes(name));
}

// Moving poles and zeros

/** The system as one fraction with real coefficients, or null when it is not one. */
export function systemFactored(system: Entry, values: Values): Factored | null {
  const reading = read(system, values, 'system');
  if (reading.kind !== 'exact' || reading.signal.exact.pieces.length !== 1 || reading.signal.exact.everlasting.length) return null;
  const [piece] = reading.signal.exact.pieces;
  const paired = (list: readonly Complex[]) => {
    const waiting = list.filter(({ im }) => im !== 0);
    while (waiting.length) {
      const { re, im } = waiting.pop()!;
      const partner = waiting.findIndex((z) => same(z, { re, im: -im }));
      if (partner < 0) return false;
      waiting.splice(partner, 1);
    }
    return true;
  };
  return !piece.gain.im && paired(piece.zeros) && paired(piece.poles.map(({ at }) => at)) ? piece : null;
}

const product = (list: readonly Complex[]) => list.reduce(multiply, one);

/** Replaces roots and adjusts the gain so that H(0) stays, or the leading gain where H(0) is zero or infinite. */
function withRoots(system: Factored, kind: 'pole' | 'zero', removed: readonly Complex[], next: readonly Complex[]): Factored {
  const changed: Factored = kind === 'zero' ? { ...system, zeros: next } : { ...system, poles: next.map((at) => ({ at, source: 'system' })) };
  const atOrigin = ({ zeros, poles }: Factored) => zeros.some(isZero) || poles.some(({ at }) => isZero(at));
  if (atOrigin(system) || atOrigin(changed)) return changed;
  const kept = kind === 'zero' ? system.zeros : system.poles.map(({ at }) => at);
  const added = next.filter((z) => !kept.includes(z));
  // Only the roots that changed affect H(0), each through a factor of −root.
  const ratio = divide(product(added.map((z) => scale(z, -1))), product(removed.map((z) => scale(z, -1))));
  const gain = kind === 'pole' ? multiply(system.gain, ratio) : divide(system.gain, ratio);
  return finite(gain) && !isZero(gain) ? { ...changed, gain: real(gain.re) } : changed;
}

const rootsOf = (system: Factored, kind: 'pole' | 'zero') => kind === 'zero' ? [...system.zeros] : system.poles.map(({ at }) => at);

function partnerOf(list: readonly Complex[], index: number): number {
  const { re, im } = list[index];
  if (!im) return -1;
  return list.findIndex((z, i) => i !== index && same(z, { re, im: -im }));
}

/** Moves one root and takes its conjugate along. A real root stays real, unless a second one at the same place can leave the axis with it. */
export function moveRoot(system: Factored, kind: 'pole' | 'zero', index: number, to: Complex): Factored {
  const list = rootsOf(system, kind);
  if (!list[index]) return system;
  const twin = to.im && !list[index].im ? list.findIndex((z, i) => i !== index && same(z, list[index])) : -1;
  const partner = twin < 0 ? partnerOf(list, index) : twin;
  const target = partner < 0 ? real(to.re) : { ...to };
  const next = list.map((z, i) => i === index ? target : i === partner ? { re: to.re, im: -to.im || 0 } : z);
  return withRoots(system, kind, list.filter((_, i) => i === index || i === partner), next);
}

export function addRoot(system: Factored, kind: 'pole' | 'zero', at: Complex): Factored {
  const added = at.im ? [{ re: at.re, im: Math.abs(at.im) }, { re: at.re, im: -Math.abs(at.im) }] : [real(at.re)];
  return withRoots(system, kind, [], [...rootsOf(system, kind), ...added]);
}

export function removeRoot(system: Factored, kind: 'pole' | 'zero', index: number): Factored {
  const list = rootsOf(system, kind);
  if (!list[index]) return system;
  const partner = partnerOf(list, index);
  const gone = (i: number) => i === index || i === partner;
  return withRoots(system, kind, list.filter((_, i) => gone(i)), list.filter((_, i) => !gone(i)));
}
