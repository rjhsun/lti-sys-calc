/** Signals and systems without an exact formula. The values come from integrals over short panels. */
import { numberText, rootsText } from '../entry/format';
import type { Node } from '../entry/parse';
import { isMissing } from '../model';
import type { Impulse, Interval, Notice, Picture, PlaneView, SpectralLine, SpectrumView, TimeView } from '../model';
import { add, exp, magnitude, multiply, polar, real, scale, subtract, tau } from './complex';
import type { Complex } from './complex';
import {
  analytic, axisPoles, breaksOf, constant, distinct, evaluator, landmarks, product, simplify,
} from './numeric-expression';
import type { AxisPole, Expr } from './numeric-expression';
import { fromCurve, fromFactored, fromSignal, inverse, knownSpectrum, poleOf, swingsOf, truePoles, Unbounded } from './numeric-inverse';
import type { Inverse, Spectrum } from './numeric-inverse';
import { fractionOf } from './numeric-known';
import { derivative, respond, respondInWindow, respondToImpulse, respondToImpulseInWindow, respondToWave, settlesOn } from './numeric-response';
import { demodulate, isConstantZero, leading, reflected, settle } from './numeric-shape';
import { buildSignal, edgeOf, isPoor, limitLines, limitShares, sharpFrequencies, stretchOf, sumOver, takeImpulses, transform, transformPoles } from './numeric-signal';
import type { Line, Signal } from './numeric-signal';
import { causalSystem } from './numeric-system';
import type { CausalSystem, Channel } from './numeric-system';
import type { Curve } from './quadrature';
import { factor, factorial, isZero } from './rational';
import type { Factored, Mode, Pole } from './rational';

type Values = ReadonlyMap<string, number>;

/** A signal or system that has no exact formula here, so its values come from numerical integration. */
export interface NumericSide {
  picture: Picture;
  notices: Notice[];
  /** Ranges that show the whole shape: time, and positive frequencies for a logarithmic axis. */
  fit?: { time: Interval; omega: Interval };
}

/** What multiplying two spectra needs to know about each of them. */
export interface Spectral {
  spectrum: SpectrumView;
  /** Switched modes c·tⁿ·e^(at)·u(t − delay) with a on the jω axis. The transform is singular there. */
  onAxis: readonly { delay: number; mode: Mode }[];
  /** The exact transform of everything that switches on, when there is one. It makes the integral faster and more accurate. */
  transform?: readonly Factored[] | null;
}

/** What this file knows about the views that it made. */
const signals = new WeakMap<TimeView, Signal>();
interface Origin {
  /** The spectrum without its lines. */
  read: () => Spectrum;
  /** Everlasting exponentials that the density leaves out. */
  lines: readonly Line[];
  signal: Signal | null;
}
const origins = new WeakMap<SpectrumView, Origin>();

const numerical: Notice = { level: 'good', text: 'Computed numerically.' };
const good = (text: string): Notice => ({ level: 'good', text });
const caution = (text: string): Notice => ({ level: 'caution', text });
const finite = (z: Complex) => Number.isFinite(z.re) && Number.isFinite(z.im);
const infinite: Complex = { re: Infinity, im: 0 };
const roughNotice = caution('The accuracy is limited, because the signal changes too fast far from t = 0.');

const nothing = (text: string, fix?: 'switch-on'): NumericSide => ({
  picture: { time: { missing: text }, spectrum: { missing: text }, plane: { missing: text } },
  notices: [fix ? { level: 'stop', text, fix } : { level: 'stop', text }],
});

// Lines

/** Most harmonics that are listed. */
const mostHarmonics = 1000;

/** Harmonics of a wave, found when needed. */
function harmonics(omega: number, weight: (n: number) => Complex) {
  const found: SpectralLine[] = [];
  let next = 0;
  let peak = 0;
  return (limit: number): readonly SpectralLine[] => {
    for (; next <= mostHarmonics && next * omega <= limit; next += 1) {
      for (const n of next ? [next, -next] : [0]) {
        const value = weight(n);
        peak = Math.max(peak, magnitude(value));
        found.push({ omega: n ? n * omega : 0, weight: value });
      }
    }
    return found.filter((line) => Math.abs(line.omega) <= limit && magnitude(line.weight) > 1e-9 * peak);
  };
}

type LineSource = (limit: number) => readonly SpectralLine[];
function joinLines(sources: readonly LineSource[]): LineSource {
  return (limit) => {
    const found: SpectralLine[] = [];
    for (const line of sources.flatMap((source) => source(limit)).sort((a, b) => a.omega - b.omega)) {
      const last = found[found.length - 1];
      if (last && Math.abs(last.omega - line.omega) <= 1e-9 * Math.abs(line.omega)) found[found.length - 1] = { omega: last.omega, weight: add(last.weight, line.weight) };
      else found.push(line);
    }
    return found.filter(({ weight }) => !isZero(weight));
  };
}
const fixedLines = (lines: readonly Line[]): LineSource => (limit) => lines.filter(({ omega }) => Math.abs(omega) <= limit);

function linesOf(signal: Signal): LineSource {
  const sources = [fixedLines(signal.lines), fixedLines(limitLines(signal.pieces)), ...signal.waves.map(({ omega, weight }) => harmonics(omega, weight))];
  for (const { left, right } of signal.pieces) {
    for (const [side, mirror] of [[left, -1], [right, 1]] as const) {
      if (side.kind !== 'wave') continue;
      // A wave on one side only holds half of each line.
      const { period, panels } = side.block;
      const omega = tau / period;
      sources.push(harmonics(omega, (n) => scale(sumOver(panels, { re: 0, im: mirror * n * omega }), 0.5 / period)));
    }
  }
  return joinLines(sources);
}

// Views of a signal

/** Remembers values, since the input and the output are drawn at the same frequencies. */
function remembered(at: Curve): Curve {
  const known = new Map<number, Complex>();
  return (x) => {
    let value = known.get(x);
    if (!value) {
      value = at(x);
      if (known.size > 8000) known.clear();
      known.set(x, value);
    }
    return value;
  };
}

const keepReal = (at: Curve): Curve => (t) => real(at(t).re);

const inside = (lo: number, hi: number) => (x: number) => x >= lo && x <= hi;

/** Values of a density that is infinite at some of the places, and only undefined at the others. */
function withPoles(at: Curve, places: readonly number[], size: number): { at: Curve; singular: () => readonly number[] } {
  const sorted = distinct(places, 0);
  const gap = Math.min(size, ...sorted.slice(1).map((x, i) => x - sorted[i]));
  let found: number[] | null = null;
  const singular = () => {
    // Ten times closer means ten times larger at a pole.
    found ??= sorted.filter((x) => [1, -1].some((side) => {
      const [far, near] = [1e-4, 1e-5].map((step) => magnitude(at(x + side * step * gap)));
      return near > 4 * far;
    }));
    return found;
  };
  return {
    singular,
    at: (x) => {
      const place = sorted.find((each) => Math.abs(x - each) <= 1e-12 * Math.max(Math.abs(each), gap));
      if (place === undefined) return at(x);
      return singular().includes(place) ? infinite : scale(add(at(place - 1e-4 * gap), at(place + 1e-4 * gap)), 0.5);
    },
  };
}

function timeOf(signal: Signal): TimeView {
  const view: TimeView = {
    at: signal.real ? keepReal(signal.at) : signal.at,
    breaks: signal.breaks,
    impulses: signal.impulses.map(({ at, weight }) => ({ t: at, weight, order: 0 })),
    complex: !signal.real,
    approximate: false,
    parts: [],
  };
  signals.set(view, signal);
  return view;
}

function spectrumOf(signal: Signal): { view: SpectrumView; exact: boolean } {
  const known = knownSpectrum(signal);
  const echo = (omega: number) => signal.impulses.reduce((total, { at, weight }) => add(total, multiply(weight, polar(1, -omega * at))), real(0));
  const size = 1 / signal.scale;
  const density = known && evaluator(known, size);
  const sharp = sharpFrequencies(signal);
  const empty = !signal.pieces.length && !signal.impulses.length;
  const lines = linesOf(signal);
  const exact = !signal.pieces.length || known !== null;
  // As many as the knots below. A pole that is missing here would pass for a finite peak and set the scale.
  const poles = known ? [] : transformPoles(signal, Infinity).map((pole) => pole.at);
  const { at, singular } = withPoles(density ? (omega) => add(density(omega), echo(omega)) : remembered((omega) => transform(signal, { re: 0, im: omega })), poles, size);
  const view: SpectrumView = {
    at: empty ? null : at,
    lines,
    get singular() { return singular(); },
    knots: (lo, hi) => known ? breaksOf(known, lo, hi)
      : distinct([...sharp, ...transformPoles(signal, Math.max(Math.abs(lo), Math.abs(hi))).map(({ at }) => at)].filter(inside(lo, hi)), 1e-9 * size),
    approximate: !exact,
  };
  // The far past alone. What starts later is part of the density.
  const past = limitShares(signal.pieces).filter(({ order, left }) => order === 0 && !isZero(left)).map(({ omega, left }) => ({ omega, weight: left }));
  origins.set(view, { read: () => fromSignal(signal), lines: [...signal.lines, ...(known ? [] : past)], signal });
  return { view, exact };
}

const dotsOf = (signal: Signal): Complex[] => {
  const waves = signal.waves.flatMap(({ omega, weight }) => harmonics(omega, weight)(9.5 * omega));
  return [...signal.lines, ...waves].map(({ omega }) => ({ re: 0, im: omega }));
};

/** Edges of the strip where the transform converges. */
function stripOf(signal: Signal) {
  return {
    lower: Math.max(-Infinity, ...signal.pieces.map(({ right }) => edgeOf(right).edge)),
    upper: Math.min(Infinity, ...signal.pieces.map(({ left }) => -edgeOf(left).edge)),
  };
}

/** Poles from the shares that have a formula, or none when a share has no formula. */
function polesOf(signal: Signal): Pole[] {
  const found: Pole[] = [];
  for (const { left, right } of signal.pieces) {
    for (const [side, mirror] of [[left, -1], [right, 1]] as const) {
      if (side.kind === 'rough' || side.kind === 'wave') return [];
      if (side.kind !== 'shares') continue;
      for (const { rate, poly } of side.terms) {
        if (!poly) return [];
        for (let i = 0; i < poly.length; i += 1) found.push({ at: scale(rate, mirror), source: 'input' });
      }
    }
  }
  return found;
}

function planeOf(signal: Signal): Picture['plane'] {
  if (signal.lines.length || signal.waves.length) return { poles: [], zeros: [], roc: null, dots: dotsOf(signal), at: null };
  const { lower, upper } = stripOf(signal);
  if (lower === Infinity || upper === -Infinity) return { missing: 'x(t) grows too fast for a Laplace transform.' };
  if (lower === upper && lower === 0) {
    const lasts = signal.pieces.some(({ left, right }) => [left, right].some((side) => edgeOf(side).edge === 0 && edgeOf(side).power >= 0));
    return { missing: lasts ? 'x(t) never dies out, so it has no Laplace transform.' : 'The transform converges only on the jω axis, so there is no surface.' };
  }
  if (lower >= upper) return { missing: 'There is no s where the transform converges.' };
  const known = knownSpectrum(signal);
  const formula = known && analytic(known);
  const poles = polesOf(signal);
  const everywhere = signal.pieces.every(({ left, right }) => [left, right].every((side) =>
    side.kind === 'none' || side.kind === 'wave' || (side.kind === 'shares' && side.terms.every(({ poly }) => poly))));
  const echoes: Signal = { ...signal, pieces: [] };
  return {
    poles, zeros: [], zerosUnlisted: true, roc: { lower, upper }, dots: [],
    at: (s) => {
      if (formula) return add(formula({ re: s.im, im: -s.re }), transform(echoes, s));
      return everywhere || (s.re > lower && s.re < upper) ? transform(signal, s) : { re: NaN, im: NaN };
    },
  };
}

/** A range of frequencies that shows the features of a signal, from its narrowest to its widest one. */
function omegaRange(signal: Signal): Interval {
  const waves = [...signal.lines, ...signal.waves].map(({ omega }) => Math.abs(omega)).filter((omega) => omega > 0);
  const swings = sharpFrequencies(signal).map(Math.abs).filter((omega) => omega > 0);
  const [lo, hi] = signal.view;
  waves.push(...landmarks(signal.source).filter(({ wave, size }) => wave && size > 0).map(({ size }) => 1 / size));
  const slow = Math.min(...waves, ...swings, signal.pieces.length ? 2 / Math.max(hi - lo, signal.scale) : Infinity);
  const fast = Math.max(...waves, ...swings, signal.pieces.length ? 2 / signal.scale : 0);
  return Number.isFinite(slow) && fast > 0 ? [slow / 3, fast * 5] : [0.1 / signal.scale, 10 / signal.scale];
}

/** Reads any expression in t that can be evaluated point by point, such as e^(−t²) or square(5t). Throws EntryError when it cannot. */
export function numericInput(node: Node, values: Values): NumericSide {
  const signal = buildSignal(simplify(node, values, 't'));
  const time = timeOf(signal);
  const fit = { time: signal.view, omega: omegaRange(signal) };
  const notices: Notice[] = [];
  if (!signal.real) notices.push(caution('x(t) is complex.'));
  if (signal.lines.length || signal.waves.length) notices.push({ level: 'good', text: 'Everlasting.', fix: 'switch-on' });
  const singular = poleOf(signal.source);
  if (singular !== null) {
    const text = 'x(t) is infinite at t = ' + numberText(singular) + ', with an infinite area around it.';
    return { picture: { time, spectrum: { missing: text }, plane: { missing: text } }, notices: [{ level: 'stop', text }], fit };
  }
  const plane = planeOf(signal);
  const sides = signal.pieces.flatMap(({ left, right }) => [left, right]);
  const edges = sides.map(edgeOf);
  let spectrum: Picture['spectrum'];
  const grows = ({ edge, power }: (typeof edges)[number]) => edge > 0 || (edge === 0 && power > 0);
  if (edges.some(grows)) {
    // The sides come in pairs, the left one first.
    const later = edges.some((edge, i) => i % 2 === 1 && grows(edge));
    spectrum = { missing: later ? 'x(t) grows, so it has no Fourier transform.' : 'x(t) grows toward the past, so it has no Fourier transform.' };
  }
  else if (sides.some((side) => side.kind === 'rough' && edgeOf(side).edge === 0 && edgeOf(side).power >= 0)) {
    spectrum = { missing: 'x(t) never dies out and has no period, so its spectrum has no simple form.' };
  } else {
    const { view, exact } = spectrumOf(signal);
    spectrum = view;
    if (!exact) notices.push(numerical);
    // A few values are enough to find out whether the panels run out.
    if (!exact) for (const omega of [fit.omega[0], Math.sqrt(fit.omega[0] * fit.omega[1])]) view.at?.(omega);
    if (isPoor(signal)) notices.push(roughNotice);
  }
  return { picture: { time, spectrum, plane }, notices, fit };
}

// Output of a system made of fractions

/** Multiplies, and stays infinite at a pole. */
function times(a: Complex, b: Complex): Complex {
  if (isZero(a) || isZero(b)) return real(0);
  return finite(a) && finite(b) ? multiply(a, b) : Number.isNaN(a.re) || Number.isNaN(b.re) ? { re: NaN, im: NaN } : infinite;
}

/** Without the rounding noise of a root on the jω axis. */
const damping = (z: Complex) => Math.abs(z.re) <= 1e-12 * magnitude(z) ? 0 : z.re;

/** Poles that the input has driven forever without a finite result. */
function unsettled(signal: Signal, channels: readonly Channel[]): Complex[] {
  const forever = signal.lines.length > 0 || signal.waves.length > 0;
  const stuck = channels.flatMap(({ bank }) => bank.poles.filter(({ a, gains }) => {
    const pole = damping(a) ? a : { re: 0, im: a.im };
    return (forever && pole.re >= 0) || !signal.pieces.every(({ left }) => settlesOn(left, pole, gains.length));
  }));
  return distinctPoles(stuck.map(({ a }) => a));
}

const polesText = (poles: readonly Complex[]) => (poles.length > 1 ? 'poles' : 'pole') + ' at ' + rootsText(poles);

function distinctPoles(all: readonly Complex[]): Complex[] {
  const found: Complex[] = [];
  for (const a of all) if (!found.some((other) => magnitude(subtract(other, a)) <= 1e-9 * magnitude(a))) found.push(a);
  return found;
}

/** The response of a system to one everlasting exponential, from its modes. */
const gainOf = (modes: readonly Mode[], omega: number) => modes.reduce((total, { c, n, a }) =>
  add(total, scale(multiply(c, inversePower(subtract({ re: 0, im: omega }, a), n + 1)), factorial(n))), real(0));

/** One output curve for one delay. */
function channelOutput(signal: Signal, { bank, modes, direct }: Channel): Curve {
  const curves: Curve[] = [];
  if (bank.size) {
    curves.push(...signal.pieces.map((piece) => respond(piece, bank)), ...signal.waves.map(({ block }) => respondToWave(block, bank)));
    for (const { omega, weight } of signal.lines) {
      const size = multiply(weight, gainOf(modes, omega));
      curves.push((t) => multiply(size, polar(1, omega * t)));
    }
    if (signal.impulses.length) {
      const ring = respondToImpulse(bank);
      curves.push((t) => signal.impulses.reduce((total, { at, weight }) => t < at ? total : add(total, multiply(weight, ring(t - at))), real(0)));
    }
  }
  let slope = signal.source;
  direct.forEach((weight, k) => {
    if (k) slope = derivative(slope);
    if (isZero(weight) || isConstantZero(slope)) return;
    const at = k ? evaluator(slope, signal.scale) : signal.at;
    curves.push((t) => multiply(weight, at(t)));
  });
  return (t) => {
    let re = 0;
    let im = 0;
    for (const curve of curves) {
      const value = curve(t);
      re += value.re;
      im += value.im;
    }
    return { re, im };
  };
}
function inversePower(z: Complex, n: number): Complex {
  let result = real(1);
  const size = z.re ** 2 + z.im ** 2;
  for (let i = 0; i < n; i += 1) result = multiply(result, { re: z.re / size, im: -z.im / size });
  return result;
}

/** Most impulses that a differentiator makes from the jumps of a wave. */
const mostImpulses = 200;

function channelImpulses(signal: Signal, { delay, direct }: Channel): Impulse[] {
  const found: Impulse[] = signal.impulses.flatMap(({ at, weight }) =>
    direct.map((gain, order) => ({ t: at + delay, weight: multiply(weight, gain ?? real(0)), order })));
  if (direct.length > 1) {
    // A jump turns into an impulse in the slope, and a corner does so one step later.
    const [lo, hi] = signal.view;
    const reach = 4 * (hi - lo);
    const jumps = signal.breaks(lo - reach, hi + reach);
    const near = jumps.length <= mostImpulses ? jumps : jumps.filter((t) => t >= lo && t <= hi).slice(0, mostImpulses);
    let slope = signal.source;
    for (let i = 0; i + 1 < direct.length; i += 1) {
      if (i) slope = derivative(slope);
      const at = evaluator(slope, signal.scale);
      for (const t of near) {
        const step = 1e-9 * Math.max(signal.scale, Math.abs(t));
        const [before, after] = [at(t - step), at(t + step)];
        const jump = subtract(after, before);
        if (!(magnitude(jump) > 1e-6 * (magnitude(before) + magnitude(after)))) continue;
        for (let k = i + 1; k < direct.length; k += 1) found.push({ t: t + delay, weight: multiply(jump, direct[k] ?? real(0)), order: k - 1 - i });
      }
    }
  }
  return found.filter(({ weight }) => !isZero(weight));
}

function mergeImpulses(all: readonly Impulse[]): Impulse[] {
  const found: Impulse[] = [];
  for (const each of all) {
    const at = found.findIndex(({ t, order }) => order === each.order && Math.abs(t - each.t) <= 1e-12 * Math.abs(t));
    if (at >= 0) found[at] = { ...each, weight: add(found[at].weight, each.weight) };
    else found.push(each);
  }
  return found.filter(({ weight }) => !isZero(weight)).sort((a, b) => a.t - b.t);
}

/** Says why the output is not finite. A stable pole is never to blame, and no pole is when the input itself was endlessly large. */
function stuckText(signal: Signal, poles: readonly Complex[]): string {
  if (poles.every((a) => damping(a) < 0) || signal.pieces.some(({ left }) => edgeOf(left).edge > 0)) {
    return 'The input was infinitely large in the distant past, so the output is infinite.';
  }
  return 'The system ' + polesText(poles) + (poles.length > 1 ? ' never let' : ' never lets') + ' the output settle to a steady state.';
}
/**
 * Runs a signal from numericInput through a causal system made of fractions in s and delays.
 * The poles are those of the whole system, after what cancels between its pieces is gone.
 */
export function numericOutput(input: NumericSide, pieces: readonly Factored[], known?: readonly Pole[]): NumericSide {
  const { time } = input.picture;
  let signal = isMissing(time) ? undefined : signals.get(time);
  if (!signal) {
    if (isMissing(input.picture.spectrum)) return nothing(input.picture.spectrum.missing);
    return throughFrequency({ spectrum: input.picture.spectrum, onAxis: [] }, spectralOf(pieces, known));
  }
  const singular = poleOf(signal.source);
  if (singular !== null) return nothing('x(t) is infinite at t = ' + numberText(singular) + ', with an infinite area around it.');
  const system = causalSystem(pieces, known);
  const { channels, windows, speeds, delays } = system;
  const poles = distinctPoles(system.poles.map(({ at }) => at));
  const stuck = unsettled(signal, channels);
  if (stuck.length) return nothing(stuckText(signal, stuck), 'switch-on');
  // A shape without a size of its own needs panels that suit the system.
  if (signal.free && speeds.length) signal = { ...buildSignal(signal.source, 1 / Math.max(...speeds)), impulses: signal.impulses };

  const isRealSystem = [0.37, 2.1].every((x) => {
    const omega = x * (speeds[0] || 1 / signal.scale);
    const [up, down] = [omega, -omega].map((im) => system.at({ re: 0, im }));
    return Math.hypot(up.re - down.re, up.im + down.im) <= 1e-9 * magnitude(up);
  });
  const isReal = signal.real && isRealSystem;
  const source = signal;
  const outputs = channels.map((channel) => ({ delay: channel.delay, at: channelOutput(source, channel) }));
  for (const window of windows) {
    if (!isConstantZero(source.source)) outputs.push({ delay: 0, at: respondInWindow((lo, hi) => stretchOf(source.source, lo, hi, source.scale), window) });
    if (source.impulses.length) {
      const ring = respondToImpulseInWindow(window);
      outputs.push({ delay: 0, at: (t) => source.impulses.reduce((total, { at: start, weight }) => add(total, multiply(weight, ring(t - start))), real(0)) });
    }
  }
  const at: Curve = (t) => {
    let re = 0;
    let im = 0;
    for (const output of outputs) {
      const value = output.at(t - output.delay);
      re += value.re;
      im += value.im;
    }
    return { re, im: isReal ? 0 : im };
  };
  const impulses = mergeImpulses(channels.flatMap((channel) => channelImpulses(source, channel)));
  const starts = source.impulses.map((impulse) => impulse.at);
  const slowest = poles.map((a) => -damping(a)).filter((rate) => rate > 0);
  const lag = slowest.length ? Math.min(5 / Math.min(...slowest), 60 * Math.max(...speeds.map((size) => tau / size))) : 0;
  const view: TimeView = {
    at, impulses, complex: !isReal, approximate: true, parts: [],
    breaks: (lo, hi) => distinct(delays.flatMap((delay) => [...source.breaks(lo - delay, hi - delay), ...starts.filter(inside(lo - delay, hi - delay))]
      .map((t) => t + delay)), 1e-12 * (hi - lo)),
  };
  const shown: Interval = [source.view[0] + Math.min(...delays, 0), source.view[1] + Math.max(...delays, 0) + lag];
  // The far end shows whether the panels run out.
  at(shown[1]);
  const picture: Picture = { time: view, spectrum: filteredSpectrum(input.picture.spectrum, pieces, system, source.scale), plane: filteredPlane(input.picture.plane, pieces, system) };
  const notices: Notice[] = [];
  const growing = poles.filter((a) => damping(a) > 0);
  if (growing.length) notices.push(caution('The system ' + polesText(growing) + (growing.length > 1 ? ' make' : ' makes') + ' the output grow without bound.'));
  else notices.push(...resonance(meetings(input.picture.spectrum, poles), repeatedOnAxis(system)));
  if (!isReal) notices.push(caution('y(t) is complex.'));
  if (impulses.some(({ order }) => order > 0)) notices.push(caution('y(t) holds a derivative of δ.'));
  if (isPoor(source)) notices.push(roughNotice);
  notices.push(numerical);
  const omegas = speeds.length ? [Math.min(...speeds), Math.max(...speeds)] : [];
  const [slow, fast] = omegaRange(source);
  return {
    picture, notices,
    fit: {
      time: shown,
      omega: [Math.min(slow, ...omegas.map((x) => x / 5)), Math.max(fast, ...omegas.map((x) => x * 5))],
    },
  };
}

/** Poles on the jω axis where the input holds the same swing already. */
function meetings(input: Picture['spectrum'], poles: readonly Complex[]): Complex[] {
  const singular = isMissing(input) ? [] : input.singular ?? [];
  return poles.filter((a) => damping(a) === 0 && singular.some((omega) => Math.abs(omega - a.im) <= 1e-9 * Math.abs(a.im)));
}
const repeatedOnAxis = ({ poles }: CausalSystem) => distinctPoles(poles.filter(({ at }, i) =>
  damping(at) === 0 && poles.some((other, k) => k !== i && magnitude(subtract(other.at, at)) <= 1e-9 * magnitude(at))).map(({ at }) => at));

/** Warns about poles on the axis that make the output grow. */
function resonance(met: readonly Complex[], repeated: readonly Complex[]): Notice[] {
  if (repeated.length) return [caution('The repeated system ' + polesText(repeated) + (repeated.length > 1 ? ' make' : ' makes') + ' the output grow without bound.')];
  if (!met.length) return [];
  return [caution(met.some(({ im }) => im) ? 'The input drives the system at its own ' + polesText(met) + ', so the output keeps growing.'
    : 'The input and the system both have a pole at 0, so the output keeps growing.')];
}

/** What throughFrequency needs to know about an exact system. */
function spectralOf(pieces: readonly Factored[], known?: readonly Pole[]): Spectral {
  const { at, poles } = causalSystem(pieces, known);
  const sharp = sharpRoots(pieces, poles);
  return {
    onAxis: [], transform: pieces,
    spectrum: { at: (omega) => at({ re: 0, im: omega }), lines: () => [], knots: (lo, hi) => sharp.filter(inside(lo, hi)), approximate: false },
  };
}

/** Frequencies of peaks and nulls. */
function sharpRoots(pieces: readonly Factored[], poles: readonly Pole[]): number[] {
  const roots = [...poles.map(({ at }) => at), ...(pieces.length === 1 ? pieces[0].zeros : [])];
  return [...new Set(roots.filter((z) => Math.abs(z.re) <= 0.1 * magnitude(z)).map(({ im }) => im || 0))].sort((a, b) => a - b);
}

function filteredSpectrum(input: Picture['spectrum'], pieces: readonly Factored[], system: CausalSystem, scaleOfInput: number): Picture['spectrum'] {
  if (isMissing(input)) return { missing: input.missing.replace('x(t)', 'The input') };
  const poles = distinctPoles(system.poles.map(({ at }) => at));
  if (poles.some((a) => damping(a) > 0) || repeatedOnAxis(system).length || meetings(input, poles).length) return { missing: 'y(t) grows, so it has no Fourier transform.' };
  const sharp = sharpRoots(pieces, system.poles);
  const gainAt = (omega: number) => system.at({ re: 0, im: omega });
  const axis = poles.filter((a) => damping(a) === 0).map(({ im }) => im || 0);
  const source = input.at;
  const size = Math.min(1 / scaleOfInput, ...system.speeds);
  const { at, singular } = withPoles((omega) => source ? times(source(omega), gainAt(omega)) : real(0), [...input.singular ?? [], ...axis], size);
  // A pole on the axis keeps swinging after the input is gone. Its line holds half of that swing.
  const kept = source ? axis.map((omega) => ({
    omega,
    weight: scale(multiply(source(omega), system.channels.reduce((total, { delay, modes }) => modes.filter(({ a, n }) => n === 0 && Math.abs(a.im - omega) <= 1e-9 * Math.abs(omega) && damping(a) === 0)
      .reduce((rest, { c }) => add(rest, multiply(c, polar(1, -omega * delay))), total), real(0))), 0.5),
  })) : [];
  return {
    at: source && at,
    lines: joinLines([(limit) => input.lines(limit).map(({ omega, weight }) => ({ omega, weight: multiply(weight, gainAt(omega)) })).filter(({ weight }) => finite(weight)), fixedLines(kept)]),
    knots: (lo, hi) => distinct([...input.knots(lo, hi), ...(source ? sharp.filter(inside(lo, hi)) : [])], 0),
    get singular() { return source ? singular() : []; },
    approximate: input.approximate,
  };
}

function filteredPlane(input: Picture['plane'], pieces: readonly Factored[], system: CausalSystem): Picture['plane'] {
  if (isMissing(input)) return { missing: input.missing.replace('x(t)', 'The input') };
  if (!input.roc || !input.at) return input;
  const lower = Math.max(input.roc.lower, ...system.poles.map(({ at }) => damping(at)));
  if (lower >= input.roc.upper) return { missing: 'There is no s where the transform of the output converges.' };
  const { at } = input;
  const single = pieces.length === 1;
  return {
    poles: [...input.poles, ...system.poles], zeros: single ? [...input.zeros, ...pieces[0].zeros] : [], zerosUnlisted: true, dots: [],
    roc: { lower, upper: input.roc.upper },
    at: (s) => times(at(s), system.at(s)),
  };
}

// Entries in ω

/** Values at −ω are the conjugates of those at ω when the time function is real. */
function isMirrored(e: Expr, at: Curve, range: number): boolean {
  let size = 0;
  let gap = 0;
  const steps = breaksOf(e, -5 * range, 5 * range).slice(0, 200);
  // A narrow band can sit between places that are spread evenly.
  const inside = [...steps.slice(1).map((step, i) => steps[i] + 0.41 * (step - steps[i])),
    ...landmarks(e).slice(0, 200).flatMap(({ at: place, size: wide }) => [place + 0.31 * wide, place - 0.37 * wide])];
  for (const omega of [...Array.from({ length: 24 }, (_, i) => range * 1.7 ** (i - 16) * (1 + 0.013 * i)), ...inside]) {
    const [up, down] = [at(omega), at(-omega)];
    if (!finite(up) || !finite(down)) continue;
    size = Math.max(size, magnitude(up));
    gap = Math.max(gap, Math.hypot(up.re - down.re, up.im + down.im));
  }
  return gap <= 1e-9 * size;
}

const linesMirrored = (lines: readonly Line[]) => lines.every(({ omega, weight }) =>
  lines.some((other) => Math.abs(other.omega + omega) <= 1e-9 * Math.abs(omega) && magnitude(subtract(other.weight, { re: weight.re, im: -weight.im })) <= 1e-9 * magnitude(weight)));

const swing = (lines: readonly Line[]): Curve => (t) => {
  let re = 0;
  let im = 0;
  for (const { omega, weight } of lines) {
    const [c, s] = [Math.cos(omega * t), Math.sin(omega * t)];
    re += weight.re * c - weight.im * s;
    im += weight.re * s + weight.im * c;
  }
  return { re, im };
};

const impulsesOf = ({ impulses }: Inverse, isReal: boolean): Impulse[] =>
  impulses.map(({ at, order, weight }) => ({ t: at, order, weight: isReal ? real(weight.re) : weight }));

function startsEarly({ at, view: [lo, hi], impulses }: Inverse): boolean {
  if (impulses.some((impulse) => impulse.at < 0)) return true;
  if (lo >= 0) return false;
  const size = (from: number, to: number) => {
    let most = 0;
    for (let i = 0; i < 40; i += 1) most = Math.max(most, magnitude(at(from + (to - from) * (i + 0.5) / 40)) || 0);
    return most;
  };
  const early = Math.max(size(lo, 0.02 * lo), size(0.2 * lo, 0.004 * lo));
  return early > 1e-6 * Math.max(early, size(0, Math.max(hi, -lo)));
}

function sizesIn(e: Expr): number[] {
  return landmarks(e).flatMap(({ at, size, wave, edge }) => wave || edge ? [] : [Math.abs(at), size]).filter((size) => size > 1e-300);
}

/** The smallest distance over which the expression changes. */
function finest(e: Expr, otherwise: number): number {
  const sizes = sizesIn(e);
  const waves = landmarks(e).filter(({ wave, size }) => wave && size > 1e-300).map(({ size }) => size);
  return sizes.length ? Math.min(...sizes) : waves.length ? Math.min(...waves) : otherwise;
}

/** The Laplace transform behind a fraction in ω, on the strip that holds the jω axis. */
function planeOfFraction(e: Expr, source: 'input' | 'system'): PlaneView | null {
  const fraction = fractionOf(e);
  const formula = analytic(e);
  if (!fraction || !fraction.top.length || !formula) return null;
  const { zeros, poles } = factor(fraction.top, fraction.bottom, 0, source);
  const turned = (z: Complex): Complex => ({ re: z.im ? -z.im : 0, im: z.re });
  const found = poles.map(({ at }) => turned(at));
  return {
    poles: found.map((at) => ({ at, source })), zeros: zeros.map(turned), dots: [],
    roc: { lower: Math.max(-Infinity, ...found.filter(({ re }) => re <= 0).map(({ re }) => re)), upper: Math.min(Infinity, ...found.filter(({ re }) => re > 0).map(({ re }) => re)) },
    at: (s) => formula({ re: s.im, im: -s.re }),
  };
}

/** Reads any expression in ω as a frequency response or a spectrum. The time function may start before zero. */
export function fromFrequency(node: Node, values: Values, role: 'input' | 'system'): NumericSide {
  const { smooth, impulses } = takeImpulses(simplify(node, values, '\\omega'));
  // W·δ(ω − ω₀) stands for W/(2π)·e^(jω₀t).
  const typed: Line[] = impulses.map(({ at, weight }) => ({ omega: at, weight: scale(weight, 1 / tau) }));
  const poles = truePoles(smooth);
  const onLine = (omega: number, pole: number) => Math.abs(pole - omega) <= 1e-9 * Math.max(Math.abs(omega), Math.abs(pole));
  /** Half of what a pole on the axis switches on. */
  const halfOf = (omega: number) => poles.filter(({ at }) => onLine(omega, at)).reduce((total, { weights }) => add(total, scale(weights?.[0] ?? real(0), 0.5)), real(0));
  const read = poles.filter(({ at }) => !typed.some(({ omega }) => onLine(omega, at)));
  // Beside a δ, a pole is a principal value, as in πδ(ω) + 1/(jω) for a step. Alone it counts as causal, which holds a δ of its own.
  const lines = typed.map(({ omega, weight }) => ({ omega, size: magnitude(weight), weight: subtract(weight, halfOf(omega)) }))
    .filter(({ size, weight }) => magnitude(weight) > 1e-12 * size);
  const shownLines = role === 'input' ? [...typed, ...read.map(({ at }) => ({ omega: at, weight: halfOf(at) }))] : typed;
  const sizes = sizesIn(smooth);
  const typical = sizes.length ? Math.max(...sizes) : 1;
  const value = evaluator(smooth, finest(smooth, 1));
  const notices: Notice[] = [];
  const name = role === 'input' ? 'x(t)' : 'h(t)';
  const range: Interval = [Math.min(...sizes, ...lines.map(({ omega }) => Math.abs(omega) || Infinity), typical) / 20, Math.max(typical, ...lines.map(({ omega }) => Math.abs(omega))) * 5];

  const density = withPoles(value, poles.map(({ at }) => at), typical);
  const spectrum: SpectrumView = {
    at: isConstantZero(smooth) ? null : density.at,
    lines: joinLines([fixedLines(shownLines)]),
    singular: poles.map(({ at }) => at),
    knots: (lo, hi) => breaksOf(smooth, lo, hi),
    approximate: false,
  };
  origins.set(spectrum, { read: () => ({ density: smooth, complete: true }), lines, signal: null });
  const plane = (!lines.length && planeOfFraction(smooth, role)) || (isConstantZero(smooth) && lines.length
    ? { poles: [], zeros: [], roc: null, dots: lines.map(({ omega }) => ({ re: 0, im: omega })), at: null }
    : { missing: 'An entry in ω holds only along the jω axis.' });

  let time: Picture['time'];
  let fit: NumericSide['fit'];
  try {
    const found = inverse(smooth);
    const isReal = isMirrored(smooth, value, typical) && linesMirrored(lines);
    const forever = swing(lines);
    const curve: Curve = lines.length ? (t) => add(found.at(t), forever(t)) : found.at;
    const slowest = Math.min(...lines.map(({ omega }) => Math.abs(omega)).filter((omega) => omega > 0));
    const view = Number.isFinite(slowest) ? [Math.min(found.view[0], -tau / slowest), Math.max(found.view[1], 3 * tau / slowest)] as const : found.view;
    const list = impulsesOf(found, isReal);
    time = { at: isReal ? keepReal(curve) : curve, breaks: found.breaks, impulses: list, complex: !isReal, approximate: !found.exact, parts: [] };
    fit = { time: view, omega: range };
    if (!isReal) notices.push(caution(name + ' is complex.'));
    if (role === 'system' && (lines.length || startsEarly(found))) notices.push(caution('Noncausal. The response starts before the input.'));
    if (list.some(({ order }) => order > 0)) notices.push(caution(name + ' holds a derivative of δ.'));
    if (found.poor) notices.push(caution('The accuracy is limited, because the entry swings many times before it dies out.'));
    if (lines.length && role === 'input') notices.push(good('Everlasting.'));
    if (read.length) notices.push(good('The ' + (read.length > 1 ? 'poles' : 'pole') + ' at ω = ' + read.map(({ at }) => numberText(at)).join(', ') + ' count' + (read.length > 1 ? '' : 's') + ' as causal.'));
    if (!found.exact) notices.push(numerical);
  } catch (problem) {
    if (!(problem instanceof Unbounded)) throw problem;
    time = {
      missing: problem.reason === 'grows' ? 'The entry grows too fast with ω, so ' + name + ' does not exist.'
        : 'The entry is infinite at ω = ' + numberText(problem.at) + ', so ' + name + ' does not exist.',
    };
    notices.push(caution(time.missing));
    fit = { time: [-8 / typical, 20 / typical], omega: range };
  }
  return { picture: { time, spectrum, plane }, notices, fit };
}

// Products of spectra

interface Factor extends Spectrum {
  lines: readonly Line[];
  waves: Signal['waves'];
}

function factorOf({ spectrum, onAxis, transform: exact }: Spectral, partner?: Spectral): Factor {
  const origin = origins.get(spectrum);
  if (origin) return { ...origin.read(), lines: origin.lines, waves: origin.signal?.waves ?? [] };
  // Each line holds half of what switches on there. That half belongs to the density.
  const listed = spectrum.lines(Number.MAX_VALUE);
  const least = 1e-9 * Math.max(0, ...listed.map(({ weight }) => magnitude(weight)));
  const lines = listed.map((line) => ({
    omega: line.omega,
    weight: onAxis.filter(({ mode }) => mode.n === 0 && Math.abs(mode.a.im - line.omega) <= 1e-9 * Math.abs(line.omega))
      .reduce((rest, { delay, mode }) => subtract(rest, scale(multiply(mode.c, exp(scale(mode.a, -delay))), 0.5)), line.weight),
  })).filter(({ weight }) => magnitude(weight) > least);
  if (exact) return { density: fromFactored(exact), complete: true, lines, waves: [] };
  const poles: AxisPole[] = [];
  for (const { mode: { a, n } } of onAxis) {
    const twin = poles.find(({ at }) => Math.abs(at - a.im) <= 1e-9 * Math.abs(at));
    if (twin) twin.order = Math.max(twin.order, n + 1);
    else poles.push({ at: a.im, order: n + 1 });
  }
  // The other factor may tell how large this one is.
  const sizes = partner && (partner.transform || origins.has(partner.spectrum)) ? sizesIn(factorOf(partner).density) : [];
  return { density: spectrum.at ? fromCurve(spectrum.at, spectrum.knots, poles, sizes.length ? Math.max(...sizes) : 1) : constant(0), complete: true, lines, waves: [] };
}

/** Weights lines by a response. */
function weighLines(lines: readonly Line[], response: Expr): Line[] {
  if (!lines.length || isConstantZero(response)) return [];
  const at = evaluator(response, finest(response, Math.max(...lines.map(({ omega }) => Math.abs(omega))) || 1));
  const poles = truePoles(response);
  return lines.map(({ omega, weight }) => {
    const value = at(omega);
    if (!finite(value) || poles.some((pole) => Math.abs(pole.at - omega) <= 1e-9 * Math.max(Math.abs(omega), Math.abs(pole.at)))) throw new Unbounded(omega, 'infinite');
    return { omega, weight: multiply(weight, value) };
  }).filter(({ weight }) => !isZero(weight));
}

/** Highest harmonic of a wave that is followed. */
const lastHarmonic = 800;

/** An everlasting wave through a frequency response. */
function waveThrough(wave: Signal['waves'][number], response: Expr): Curve {
  const at = evaluator(wave.source, tau / wave.omega);
  const loudest = Math.max(...[0, 1, 2, 3].map((n) => magnitude(wave.weight(n))));
  for (const pole of truePoles(response)) {
    const n = Math.round(pole.at / wave.omega);
    if (Math.abs(pole.at - n * wave.omega) <= 1e-9 * Math.max(wave.omega, Math.abs(pole.at)) && magnitude(wave.weight(n)) > 1e-9 * loudest) throw new Unbounded(pole.at, 'infinite');
  }
  const whole = [{ rate: real(0), g: response }];
  const split = demodulate(response, true) ?? whole;
  // Poles that cancel between two delays have to stay together.
  const curves = (split.some(({ g }) => axisPoles(g, Infinity).length) ? whole : split).map(({ rate, g }): Curve => {
    const value = evaluator(g, finest(g, wave.omega));
    const [right, left] = [leading(settle(g)), leading(settle(reflected(g)))];
    if ([right, left].some((lead) => lead !== null && lead !== 'small' && lead.p > 0)) throw new Unbounded(0, 'grows');
    // What the response settles to passes the wave itself. Only the rest needs a sum of harmonics.
    const level = right !== null && right !== 'small' && right.p === 0 && left !== null && left !== 'small' && magnitude(subtract(right.c, left.c)) < 1e-9 * magnitude(right.c)
      ? right.c : real(0);
    const ends = right === 'small' && left === 'small';
    const count = ends ? Math.min(lastHarmonic, Math.ceil(edgeOfZero(g) / wave.omega)) : lastHarmonic;
    const weights: Complex[][] = [1, -1].map((sign) => Array.from({ length: count + 1 }, (_, n) => {
      if (sign < 0 && n === 0) return real(0);
      const omega = sign * n * wave.omega;
      const weight = wave.weight(sign * n);
      if (magnitude(weight) <= 1e-13 * loudest) return real(0);
      const gain = value(omega);
      if (!finite(gain)) throw new Unbounded(omega, 'infinite');
      return multiply(weight, subtract(gain, level));
    }));
    const series = (list: readonly Complex[], turn: Complex): Complex => {
      let re = 0;
      let im = 0;
      for (let n = list.length - 1; n >= 0; n -= 1) {
        const next = re * turn.re - im * turn.im + list[n].re;
        im = re * turn.im + im * turn.re + list[n].im;
        re = next;
      }
      return { re, im };
    };
    const strongest = Math.max(...weights[0].map(magnitude));
    // A real wave needs only one half of the sum.
    const isReal = Math.abs(weights[0][0].im) <= 1e-12 * strongest
      && weights[0].every(({ re, im }, n) => n === 0 || Math.abs(re - weights[1][n].re) + Math.abs(im + weights[1][n].im) <= 1e-12 * strongest);
    return (time) => {
      const t = time + rate.im;
      const angle = wave.omega * t;
      const upper = series(weights[0], polar(1, angle));
      const total = isReal ? real(2 * upper.re - weights[0][0].re) : add(upper, series(weights[1], polar(1, -angle)));
      return isZero(level) ? total : add(total, multiply(level, at(t)));
    };
  });
  return (t) => curves.reduce((total, curve) => add(total, curve(t)), real(0));
}

/** The largest |ω| at which a response with an end still has values. */
function edgeOfZero(g: Expr): number {
  const at = evaluator(g, finest(g, 1));
  const size = Math.max(...sizesIn(g), 1e-300);
  const steps = breaksOf(g, -1e3 * size, 1e3 * size);
  const reach = Math.max(size, ...steps.map(Math.abs));
  let far = reach * (1 + 1e-9);
  while (far < 1e6 * reach && magnitude(at(far)) + magnitude(at(-far)) > 1e-12 * (magnitude(at(0)) + magnitude(at(0.5 * reach)))) far *= 1.3;
  return far;
}

/** Multiplies two spectra and returns to time by an inverse Fourier integral. */
export function throughFrequency(input: Spectral, system: Spectral): NumericSide {
  const [x, h] = [factorOf(input, system), factorOf(system, input)];
  try {
    const density = product([x.density, h.density]);
    const found = inverse(density);
    const [xPoles, hPoles] = [x, h].map((factor) => axisPoles(factor.density, Infinity));
    const growing = hPoles.length ? swingsOf(density).filter(({ order }) => order > 1).map(({ at }) => ({ re: 0, im: at })) : [];
    const lines = [...weighLines(x.lines, h.density), ...weighLines(h.lines, x.density)];
    const waves = x.waves.map((wave) => waveThrough(wave, h.density));
    const swinging = swing(lines);
    const curve: Curve = (t) => {
      const value = found.at(t);
      const steady = lines.length ? swinging(t) : real(0);
      return waves.reduce((total, wave) => add(total, wave(t)), add(value, steady));
    };
    const slowest = Math.min(...[...lines, ...x.waves].map(({ omega }) => Math.abs(omega)).filter((omega) => omega > 0));
    const view: Interval = Number.isFinite(slowest) ? [Math.min(found.view[0], -tau / slowest), Math.max(found.view[1], 3 * tau / slowest)] : found.view;
    const samples = Array.from({ length: 24 }, (_, i) => curve(view[0] + (view[1] - view[0]) * (i + 0.41) / 24)).filter(finite);
    const isReal = samples.every(({ im }) => Math.abs(im) <= 1e-7 * Math.max(...samples.map(magnitude)));
    const [xAt, hAt] = [input.spectrum.at, system.spectrum.at];
    const gain = (at: ((omega: number) => Complex) | null) => (line: SpectralLine) => ({ omega: line.omega, weight: at ? times(line.weight, at(line.omega)) : real(0) });
    const list = impulsesOf(found, isReal);
    const time: TimeView = {
      at: isReal ? keepReal(curve) : curve, impulses: list, complex: !isReal, approximate: !found.exact || waves.length > 0, parts: [],
      breaks: (lo, hi) => distinct([...found.breaks(lo, hi), ...x.waves.flatMap((wave) => breaksOf(wave.source, lo, hi))], 1e-12 * (hi - lo)),
    };
    const sizes = [...sizesIn(x.density), ...sizesIn(h.density), ...[...lines, ...x.waves].map(({ omega }) => Math.abs(omega))].filter((size) => size > 0);
    const marked = withPoles((omega) => xAt && hAt ? times(xAt(omega), hAt(omega)) : real(0), [...xPoles, ...hPoles].map((pole) => pole.at).slice(0, 200), Math.min(finest(density, 1), ...sizes));
    // A pole on the axis switches a swing on. Its line holds half of that swing.
    let kept: Line[] | null = null;
    const switchedOn: LineSource = (limit) => {
      kept ??= swingsOf(density).map(({ at, weights }) => ({ omega: at, weight: scale(weights?.[0] ?? real(0), 0.5) }));
      return kept.filter(({ omega }) => Math.abs(omega) <= limit);
    };
    const spectrum: Picture['spectrum'] = growing.length ? { missing: 'y(t) grows, so it has no Fourier transform.' } : {
      at: xAt && hAt && marked.at,
      lines: joinLines([
        fixedLines(lines), switchedOn,
        ...x.waves.map(({ omega, weight }): LineSource => (limit) => harmonics(omega, weight)(limit).map(gain(hAt)).filter((line) => finite(line.weight))),
      ]),
      get singular() { return xAt && hAt ? marked.singular() : []; },
      knots: (lo, hi) => distinct([...input.spectrum.knots(lo, hi), ...system.spectrum.knots(lo, hi)], 0),
      approximate: input.spectrum.approximate || system.spectrum.approximate,
    };
    const dots = !xAt && x.lines.length && !h.lines.length ? lines.map(({ omega }) => ({ re: 0, im: omega })) : null;
    const plane: Picture['plane'] = dots ? { poles: [], zeros: [], roc: null, dots, at: null } : { missing: 'The output is known only along the jω axis.' };
    const notices: Notice[] = [];
    if (growing.length) {
      const own = growing.filter(({ im }) => hPoles.some((pole) => pole.order > 1 && Math.abs(pole.at - im) <= 1e-9 * Math.abs(im)));
      notices.push(...resonance(growing, own));
    }
    if (!isReal) notices.push(caution('y(t) is complex.'));
    if (list.some(({ order }) => order > 0)) notices.push(caution('y(t) holds a derivative of δ.'));
    const ends = (factor: Factor) => [settle(factor.density), settle(reflected(factor.density))].every(isConstantZero);
    const partial = (!x.complete && !ends(h)) || (!h.complete && !ends(x));
    if (found.poor || partial) notices.push(caution('The accuracy is limited, because the spectrum swings many times before it dies out.'));
    if (time.approximate) notices.push(numerical);
    return {
      picture: { time, spectrum, plane }, notices,
      fit: { time: view, omega: sizes.length ? [Math.min(...sizes) / 10, Math.max(...sizes) * 5] : [0.1, 100] },
    };
  } catch (problem) {
    if (!(problem instanceof Unbounded)) throw problem;
    const at = numberText(problem.at);
    return nothing(problem.reason === 'grows' ? 'The product of the spectra grows too fast with ω, so there is no output.'
      : problem.reason === 'jump' ? 'The input never dies out at ω = ' + at + ', right where the frequency response jumps, so the output is infinite.'
        : 'The frequency response is infinite at ω = ' + at + ', where the input never dies out.');
  }
}
