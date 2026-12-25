/** Runs a signal through a causal system, one pole and one panel at a time. */
import { add, divide, exp, magnitude, multiply, real, scale, subtract } from './complex';
import type { Complex } from './complex';
import { call, constant, exponential, polyOf, power, product, sum, variable } from './numeric-expression';
import type { Expr } from './numeric-expression';
import { growth } from './numeric-shape';
import type { Block, Piece, Side } from './numeric-signal';
import { mirrored, panelValue, solveLinear } from './quadrature';
import type { Curve, Panel, Series, Share } from './quadrature';
import { factorial } from './rational';
import type { Mode } from './rational';

/** For each pole a, gains[j] multiplies ∫ (t − τ)^j/j! · e^(a(t − τ)) · x(τ) dτ. */
export interface Bank {
  poles: readonly { a: Complex; gains: readonly Complex[]; first: number }[];
  size: number;
}
interface State {
  re: Float64Array;
  im: Float64Array;
}

export function bankOf(modes: readonly Mode[]): Bank {
  const poles: { a: Complex; gains: Complex[]; first: number }[] = [];
  for (const { c, n, a } of modes) {
    let pole = poles.find((other) => other.a.re === a.re && other.a.im === a.im);
    if (!pole) {
      pole = { a, gains: [], first: 0 };
      poles.push(pole);
    }
    while (pole.gains.length <= n) pole.gains.push(real(0));
    pole.gains[n] = add(pole.gains[n], scale(c, factorial(n)));
  }
  let size = 0;
  for (const pole of poles) {
    pole.first = size;
    size += pole.gains.length;
  }
  return { poles, size };
}

const empty = ({ size }: Bank): State => ({ re: new Float64Array(size), im: new Float64Array(size) });

/** The state after a time with no input. */
function coast(bank: Bank, from: State, time: number): State {
  const to = empty(bank);
  for (const { a, gains, first } of bank.poles) {
    if (gains.every((_, j) => from.re[first + j] === 0 && from.im[first + j] === 0)) continue;
    const turn = exp(scale(a, time));
    for (let j = 0; j < gains.length; j += 1) {
      let re = 0;
      let im = 0;
      let share = 1;
      for (let i = 0; i <= j; i += 1) {
        re += share * from.re[first + j - i];
        im += share * from.im[first + j - i];
        share *= time / (i + 1);
      }
      to.re[first + j] = turn.re * re - turn.im * im;
      to.im[first + j] = turn.re * im + turn.im * re;
    }
  }
  return to;
}

/** The output after a time with no input. */
function coastValue(bank: Bank, from: State, time: number): Complex {
  let sumRe = 0;
  let sumIm = 0;
  for (const { a, gains, first } of bank.poles) {
    let re = 0;
    let im = 0;
    for (let j = 0; j < gains.length; j += 1) {
      let stateRe = 0;
      let stateIm = 0;
      let share = 1;
      for (let i = 0; i <= j; i += 1) {
        stateRe += share * from.re[first + j - i];
        stateIm += share * from.im[first + j - i];
        share *= time / (i + 1);
      }
      re += gains[j].re * stateRe - gains[j].im * stateIm;
      im += gains[j].re * stateIm + gains[j].im * stateRe;
    }
    if (re === 0 && im === 0) continue;
    const turn = exp(scale(a, time));
    sumRe += re * turn.re - im * turn.im;
    sumIm += re * turn.im + im * turn.re;
  }
  return { re: sumRe, im: sumIm };
}

const sumState = (a: State, b: State): State => ({ re: a.re.map((x, i) => x + b.re[i]), im: a.im.map((x, i) => x + b.im[i]) });

/** One panel of output: a polynomial that follows the input, plus the free swing of the poles. */
interface Solved {
  output: Panel;
  start: number;
  end: number;
  /** What the polynomial part holds at both ends. */
  atStart: State;
  atEnd: State;
}

function endsOf({ re, im }: Series): [Complex, Complex] {
  const low = { re: 0, im: 0 };
  const high = { re: 0, im: 0 };
  for (let n = 0; n < re.length; n += 1) {
    const sign = n % 2 ? -1 : 1;
    low.re += sign * re[n];
    low.im += sign * im[n];
    high.re += re[n];
    high.im += im[n];
  }
  return [low, high];
}

function solvePanel(bank: Bank, panel: Panel): Solved {
  const { mid, half, anchor } = panel;
  const [start, end] = [mid - half, mid + half];
  const atStart = empty(bank);
  const atEnd = empty(bank);
  const shares = panel.shares.map((share): Share => {
    let length = share.re.length;
    const re = new Float64Array(40);
    const im = new Float64Array(40);
    const still = share.rate.re === 0 && share.rate.im === 0;
    const first = still ? real(1) : exp(scale(share.rate, start - anchor));
    const last = still ? real(1) : exp(scale(share.rate, end - anchor));
    if (share.re.some((c) => c !== 0) || share.im.some((c) => c !== 0)) {
      for (const pole of bank.poles) {
        const z = scale(subtract(pole.a, share.rate), half);
        let source: Series = share;
        pole.gains.forEach((gain, j) => {
          source = solveLinear(source, z, half);
          const { re: pRe, im: pIm } = source;
          length = Math.max(length, pRe.length);
          for (let n = 0; n < pRe.length; n += 1) {
            re[n] += gain.re * pRe[n] - gain.im * pIm[n];
            im[n] += gain.re * pIm[n] + gain.im * pRe[n];
          }
          const [low, high] = endsOf(source);
          const at = pole.first + j;
          atStart.re[at] += low.re * first.re - low.im * first.im;
          atStart.im[at] += low.re * first.im + low.im * first.re;
          atEnd.re[at] += high.re * last.re - high.im * last.im;
          atEnd.im[at] += high.re * last.im + high.im * last.re;
        });
      }
    }
    return { rate: share.rate, re: re.slice(0, length), im: im.slice(0, length) };
  });
  return { output: { mid, half, anchor, shares }, start, end, atStart, atEnd };
}

/** Output on a growing row of panels. */
class Run {
  private readonly solved: (Solved & { swing: State })[] = [];
  end: number;
  state: State;
  constructor(private readonly bank: Bank, readonly start: number, state?: State) {
    this.end = start;
    this.state = state ?? empty(bank);
  }

  push(panels: readonly Panel[]) {
    for (const panel of panels) {
      const next = solvePanel(this.bank, panel);
      const swing: State = {
        re: this.state.re.map((x, i) => x - next.atStart.re[i]),
        im: this.state.im.map((x, i) => x - next.atStart.im[i]),
      };
      this.solved.push({ ...next, swing });
      this.state = sumState(coast(this.bank, swing, next.end - next.start), next.atEnd);
      this.end = next.end;
    }
  }

  at(t: number): Complex {
    if (t >= this.end || !this.solved.length) return coastValue(this.bank, this.state, t - this.end);
    let lo = 0;
    let hi = this.solved.length - 1;
    while (lo < hi) {
      const middle = (lo + hi + 1) >> 1;
      if (this.solved[middle].start <= t) lo = middle;
      else hi = middle - 1;
    }
    const { output, swing, start } = this.solved[lo];
    const followed = panelValue(output, t);
    const free = coastValue(this.bank, swing, t - start);
    return { re: followed.re + free.re, im: followed.im + free.im };
  }
}

// Waves

/** The state that repeats after every period. */
function steadyState(bank: Bank, gained: State, period: number): State {
  const state = empty(bank);
  for (const { a, gains, first } of bank.poles) {
    const turn = exp(scale(a, period));
    const rest = subtract(real(1), turn);
    for (let j = 0; j < gains.length; j += 1) {
      let lower = real(0);
      let share = 1;
      for (let i = 1; i <= j; i += 1) {
        share *= period / i;
        lower = add(lower, scale({ re: state.re[first + j - i], im: state.im[first + j - i] }, share));
      }
      const value = divide(add({ re: gained.re[first + j], im: gained.im[first + j] }, multiply(turn, lower)), rest);
      state.re[first + j] = value.re;
      state.im[first + j] = value.im;
    }
  }
  return state;
}

/** Output for a wave that has gone on forever. The system must be stable. */
function steadyWave(bank: Bank, { from, period, panels }: Block): { at: Curve; state: State } {
  const first = new Run(bank, from);
  first.push(panels);
  const state = steadyState(bank, first.state, period);
  const run = new Run(bank, from, state);
  run.push(panels);
  return { at: (t) => run.at(from + (t - from) - period * Math.floor((t - from) / period)), state };
}

/** Output for a wave that starts when the system holds a given state. */
function startedWave(bank: Bank, { from, period, panels }: Block, state: State): Curve {
  const run = new Run(bank, from);
  run.push(panels);
  const gained = run.state;
  /** What k periods leave behind, from halves so that any k is quick. */
  const total = (k: number): State => {
    if (k === 0) return empty(bank);
    if (k % 2) return sumState(coast(bank, total(k - 1), period), gained);
    const half = total(k / 2);
    return sumState(half, coast(bank, half, k / 2 * period));
  };
  const known = new Map<number, State>();
  return (t) => {
    const k = Math.floor((t - from) / period);
    let before = known.get(k);
    if (!before) {
      before = sumState(coast(bank, state, k * period), total(k));
      if (known.size > 4000) known.clear();
      known.set(k, before);
    }
    const rest = Math.max(0, t - from - k * period);
    return add(run.at(from + rest), coastValue(bank, before, rest));
  };
}

// Pieces

const backward = (panels: readonly Panel[]) => [...panels].reverse().map(mirrored);

/** Time constants after which the past no longer counts. */
const memory = 34;

/** Runs one piece of a signal through the poles. */
export function respond({ lo, hi, middle, left, right }: Piece, bank: Bank): Curve {
  /** How far before a moment the signal still counts for the output at that moment. */
  const reach = left.kind === 'rough' ? memory / Math.min(...bank.poles.map(({ a }) => Math.abs(a.re)))
    : left.kind === 'shares' ? memory / Math.min(...bank.poles.flatMap(({ a }) => left.terms.map(({ rate }) => Math.max(0, -(a.re + rate.re))))) : 0;

  let run = new Run(bank, lo);
  let after: Curve | null = null;
  let octave = 0;
  /** The output is right from this time on. */
  let from = -Infinity;
  /** The output before the run starts. */
  let before: Curve = () => real(0);

  /** Starts far enough back for the output at t. */
  const begin = (t: number) => {
    after = null;
    octave = 0;
    if (left.kind === 'wave') {
      const { from: start, period, panels } = left.block;
      const steady = steadyWave(bank, { from: -start - period, period, panels: backward(panels) });
      run = new Run(bank, lo, steady.state);
      before = steady.at;
    } else if (left.kind !== 'none') {
      const rows: (readonly Panel[])[] = [];
      let start = lo;
      let ended = false;
      for (let k = 0; !ended && !(t - start >= reach); k += 1) {
        const panels = left.octaves.at(k);
        if (panels) {
          rows.push(backward(panels));
          start = rows[k][0].mid - rows[k][0].half;
        } else ended = true;
      }
      run = new Run(bank, start);
      for (const row of rows.reverse()) run.push(row);
      from = ended ? -Infinity : start + reach;
      if (left.octaves.poor) before = () => ({ re: NaN, im: NaN });
    }
    run.push(middle);
  };
  begin(lo);

  return (t) => {
    if (t < from) begin(2 * t - lo);
    if (t < run.start) return before(t);
    if (t <= hi || right.kind === 'none') return run.at(t);
    if (right.kind === 'wave') {
      after ??= startedWave(bank, right.block, run.state);
      return after(t);
    }
    while (run.end < t) {
      const panels = right.octaves.at(octave);
      if (!panels) return right.octaves.poor ? { re: NaN, im: NaN } : run.at(t);
      run.push(panels);
      octave += 1;
    }
    return run.at(t);
  };
}
/** The same poles heard at several delays, which cancel after the last one. */
export interface Window {
  first: number;
  last: number;
  taps: readonly { delay: number; bank: Bank }[];
}

/**
 * Output of a system that forgets everything after a while. Each run starts just before the window,
 * since whatever came earlier cancels.
 */
export function respondInWindow(panelsOf: (lo: number, hi: number) => readonly Panel[], { first, last, taps }: Window): Curve {
  const span = last - first;
  const known = new Map<number, Run[]>();
  return (t) => {
    const cell = Math.floor(t / span);
    let runs = known.get(cell);
    if (!runs) {
      const start = cell * span - last;
      const panels = panelsOf(start, (cell + 1) * span - first);
      runs = taps.map(({ bank }) => {
        const run = new Run(bank, start);
        run.push(panels);
        return run;
      });
      if (known.size > 4000) known.clear();
      known.set(cell, runs);
    }
    return runs.map((run, i) => run.at(Math.max(run.start, t - taps[i].delay))).reduce(add);
  };
}

/** Output of the same system after a unit impulse. */
export function respondToImpulseInWindow({ last, taps }: Window): Curve {
  const rings = taps.map(({ delay, bank }) => ({ delay, ring: respondToImpulse(bank) }));
  return (t) => t > last ? real(0) : rings.reduce((total, { delay, ring }) => add(total, ring(t - delay)), real(0));
}
export const respondToWave = (block: Block, bank: Bank): Curve => bank.size ? steadyWave(bank, block).at : () => real(0);

/** The output of the poles after a unit impulse. */
export function respondToImpulse(bank: Bank): Curve {
  const state = empty(bank);
  // An impulse sets ∫ e^(a(t − τ))·δ(τ) dτ to 1 and leaves the higher ones at zero.
  for (const { first } of bank.poles) state.re[first] = 1;
  return (t) => t < 0 ? real(0) : scale(coastValue(bank, state, t), t === 0 ? 0.5 : 1);
}

/** True when the output of a pole that repeats this many times is finite, however long the left side has gone on. */
export function settlesOn(left: Side, a: Complex, times: number): boolean {
  /** What the past adds up to near the edge depends on the power that remains. */
  const adds = (p: number, swings: boolean) => p + times - 1 < (swings ? 0 : -1);
  if (left.kind === 'none') {
    const [top] = left.growth?.rates ?? [];
    return !top || (top[0] === 1 ? a.re + top[1] < 0 : top[0] > 1 || a.re <= 0);
  }
  if (left.kind === 'wave') return a.re < 0;
  if (left.kind === 'rough') {
    if (a.re < 0) return !left.growth?.rates.some(([degree, rate]) => degree > 1 && rate > 0);
    return a.re === 0 && adds(left.growth?.power ?? 0, false);
  }
  return left.terms.every(({ rate, g, lead }) => {
    const total = a.re + rate.re;
    const size = lead === 'small' ? growth(g) : null;
    const [top] = size && size !== 'zero' ? size.rates : [];
    if (top && top[0] > 1) return top[1] < 0;
    if (Math.abs(total) > 1e-12 * (Math.abs(a.re) + Math.abs(rate.re))) return total < 0;
    return lead === 'small' || (lead !== null && adds(lead.p, Math.abs(a.im + rate.im) > 1e-9 * magnitude(a)));
  });
}
// Differentiators

/** The derivative away from jumps. */
export function derivative(e: Expr): Expr {
  const p = polyOf(e);
  if (p) return p.length < 2 ? constant(0) : sum(p.slice(1).map((c, i) => product([constant(scale(c, i + 1)), power(variable, i)])));
  switch (e.kind) {
    case 'sum': return sum(e.parts.map(derivative));
    case 'product': return sum(e.parts.map((part, i) => product([derivative(part), ...e.parts.filter((_, k) => k !== i)])));
    case 'power': return product([constant(e.exponent), power(e.base, e.exponent - 1), derivative(e.base)]);
    case 'exp': return product([derivative(e.argument), exponential(e.argument)]);
    case 'call': {
      const { argument } = e;
      const sign = sum([product([constant(2), call('u', argument)]), constant(-1)]);
      const outer: Record<typeof e.name, () => Expr> = {
        cos: () => product([constant(-1), call('sin', argument)]),
        sin: () => call('cos', argument),
        cosh: () => call('sinh', argument),
        sinh: () => call('cosh', argument),
        abs: () => sign,
        u: () => constant(0),
        delta: () => constant(0),
        rect: () => constant(0),
        tri: () => product([constant(-1), sign, call('rect', product([constant(0.5), argument]))]),
        sinc: () => product([sum([call('cos', argument), product([constant(-1), call('sinc', argument)])]), power(argument, -1)]),
        square: () => constant(0),
        saw: () => constant(1 / Math.PI),
        triangle: () => product([constant(-2 / Math.PI), call('square', argument)]),
      };
      return product([outer[e.name](), derivative(argument)]);
    }
    default: return constant(0);
  }
}
