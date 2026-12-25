/** What an expression does as its variable x goes to +∞. Substitute −x to ask about the other side. */
import { add, exp, magnitude, multiply, real, scale } from './complex';
import type { Complex } from './complex';
import {
  call, children, complexPower, constant, exponential, isReal, lineOf, polyOf, power, product, rebuild, substitute, sum, variable,
} from './numeric-expression';
import type { Expr, FarShare } from './numeric-expression';
import { isZero } from './rational';

/** Behaves like c·x^p. Small means that it vanishes faster than any power. Null means that it swings, or grows faster. */
export type Lead = { c: Complex; p: number } | 'small' | null;

const flat = (c: Complex | number): Lead => {
  const value = typeof c === 'number' ? real(c) : c;
  return isZero(value) ? 'small' : { c: value, p: 0 };
};

export function sharesOf(e: Extract<Expr, { kind: 'sampled' }>): FarShare[] {
  const { curve, slope, shift } = e;
  return (slope > 0 ? curve.right : curve.left).map(({ rate, g }) => ({
    rate: scale(rate, slope),
    g: product([constant(exp(scale(rate, shift))), substitute(g, slope, shift)]),
  }));
}

/** Keeps the answer for each expression. The functions below call each other, so that nesting would multiply the work. */
function once<T>(find: (e: Expr) => T): (e: Expr) => T {
  const known = new WeakMap<Expr, { found: T }>();
  return (e) => {
    let entry = known.get(e);
    if (!entry) known.set(e, entry = { found: find(e) });
    return entry.found;
  };
}

export const leading: (e: Expr) => Lead = once(findLeading);
function findLeading(e: Expr): Lead {
  const p = polyOf(e);
  if (p) return p.length ? { c: p[p.length - 1], p: p.length - 1 } : 'small';
  switch (e.kind) {
    case 'sum': {
      const parts = e.parts.map(leading);
      if (parts.includes(null)) return null;
      const real = parts.filter((part) => part !== null && part !== 'small');
      if (!real.length) return 'small';
      const top = Math.max(...real.map((part) => part.p));
      const best = real.filter((part) => part.p === top).map(({ c }) => c);
      const total = best.reduce(add);
      return magnitude(total) <= 1e-12 * best.reduce((size, c) => size + magnitude(c), 0) ? null : { c: total, p: top };
    }
    case 'product': {
      let result = { c: real(1), p: 0 };
      for (const part of e.parts.map(leading)) {
        if (part === null || part === 'small') return isSmall(e) ? 'small' : null;
        result = { c: multiply(result.c, part.c), p: result.p + part.p };
      }
      return result;
    }
    case 'power': {
      const base = leading(e.base);
      if (base === null) return isSmall(e) ? 'small' : null;
      if (base === 'small') return e.exponent > 0 ? 'small' : null;
      return { c: complexPower(base.c, e.exponent), p: base.p * e.exponent };
    }
    case 'exp': {
      const inner = leading(e.argument);
      if (inner === 'small' || (inner && inner.p < 0)) return flat(1);
      if (inner && inner.p === 0) return flat(exp(inner.c));
      return isSmall(e) ? 'small' : null;
    }
    case 'call': {
      const inner = leading(e.argument);
      if (inner === null) return null;
      const limit = inner === 'small' || inner.p < 0 ? real(0) : inner.p === 0 ? inner.c : null;
      switch (e.name) {
        case 'abs': return inner === 'small' ? 'small' : { c: real(magnitude(inner.c)), p: inner.p };
        case 'sin': case 'sinh':
          if (limit && isZero(limit)) return inner;
          return limit && leading(call(e.name, constant(limit)));
        case 'u':
          if (inner === 'small' || inner.c.re === 0) return null;
          return inner.c.re > 0 ? flat(1) : 'small';
        case 'rect': case 'tri':
          return limit ? leading(call(e.name, constant(limit))) : 'small';
        case 'delta': return 'small';
        case 'square': case 'saw':
          if (limit && isZero(limit)) return null;
          return limit && leading(call(e.name, constant(limit)));
        default: return limit && leading(call(e.name, constant(limit)));
      }
    }
    case 'sampled': {
      const shares = sharesOf(e);
      if (!shares.length) return 'small';
      return shares.length === 1 && isZero(shares[0].rate) ? leading(shares[0].g) : isSmall(e) ? 'small' : null;
    }
    case 'far': return { c: e.lead, p: e.power };
    case 'mended': return leading(e.base);
    default: return null;
  }
}

/** An upper bound e^(E₁·x^d₁ + E₂·x^d₂ + …) · x^power, with the highest degree first. */
export interface Growth {
  power: number;
  rates: readonly (readonly [degree: number, rate: number])[];
}

const bounded: Growth = { power: 0, rates: [] };
function combine(a: Growth, b: Growth, share: number): Growth {
  const rates = new Map(a.rates);
  for (const [degree, rate] of b.rates) rates.set(degree, (rates.get(degree) ?? 0) + share * rate);
  return { power: a.power + share * b.power, rates: [...rates].filter(([, rate]) => rate !== 0).sort((x, y) => y[0] - x[0]) };
}
/** Positive when a outgrows b. */
export function compare(a: Growth, b: Growth): number {
  const gap = combine(a, b, -1);
  return gap.rates.length ? gap.rates[0][1] : gap.power;
}
const larger = (a: Growth, b: Growth) => compare(a, b) >= 0 ? a : b;

/** Null when unknown, and 'zero' when nothing is left. */
export const growth: (e: Expr) => Growth | 'zero' | null = once(findGrowth);
function findGrowth(e: Expr): Growth | 'zero' | null {
  const p = polyOf(e);
  if (p) return p.length ? { power: p.length - 1, rates: [] } : 'zero';
  switch (e.kind) {
    case 'sum': {
      let total: Growth | 'zero' = 'zero';
      for (const part of e.parts.map(growth)) {
        if (part === null) return null;
        if (part !== 'zero') total = total === 'zero' ? part : larger(total, part);
      }
      return total;
    }
    case 'product': {
      let total: Growth | null = bounded;
      for (const part of e.parts.map(growth)) {
        if (part === 'zero') return 'zero';
        total = total && part && combine(total, part, 1);
      }
      return total;
    }
    case 'power': {
      const base = growth(e.base);
      return base === 'zero' ? (e.exponent > 0 ? 'zero' : null) : base && combine(bounded, base, e.exponent);
    }
    case 'exp': return growthOfExp(e.argument, (c) => c.re);
    case 'call': {
      const inner = leading(e.argument);
      const settles = inner !== null && (inner === 'small' || inner.p <= 0);
      switch (e.name) {
        case 'abs': return growth(e.argument);
        case 'u': return inner && inner !== 'small' && inner.c.re < 0 ? 'zero' : bounded;
        case 'rect': case 'tri': return leading(e) === 'small' ? 'zero' : bounded;
        case 'delta': return 'zero';
        case 'cos': case 'sin': {
          if (settles && inner !== 'small') return { power: e.name === 'sin' ? inner.p : 0, rates: [] };
          return isReal(e.argument) ? bounded : growthOfExp(e.argument, (c) => Math.abs(c.im));
        }
        case 'cosh': case 'sinh': return settles ? bounded : growthOfExp(e.argument, (c) => Math.abs(c.re));
        case 'sinc': {
          if (settles) return bounded;
          const [top, bottom] = [growth(call('sin', e.argument)), growth(e.argument)];
          return top === 'zero' || bottom === 'zero' ? null : top && bottom && combine(top, bottom, -1);
        }
        default: return bounded;
      }
    }
    case 'sampled': {
      let total: Growth | 'zero' = 'zero';
      for (const { rate, g } of sharesOf(e)) {
        const inner = growth(g);
        if (inner === null) return null;
        if (inner === 'zero') continue;
        const part = combine(inner, { power: 0, rates: rate.re ? [[1, rate.re]] : [] }, 1);
        total = total === 'zero' ? part : larger(total, part);
      }
      return total;
    }
    case 'far': return { power: e.power, rates: [] };
    case 'mended': return growth(e.base);
    default: return null;
  }
}

function growthOfExp(argument: Expr, part: (c: Complex) => number): Growth | null {
  if (argument.kind === 'sum') {
    return argument.parts.reduce<Growth | null>((total, each) => {
      const next = growthOfExp(each, part);
      return total && next && combine(total, next, 1);
    }, bounded);
  }
  const p = polyOf(argument);
  if (p) return { power: 0, rates: p.map((c, i) => [i, part(c)] as const).filter(([i, rate]) => i > 0 && rate !== 0).reverse() };
  const lead = leading(argument);
  if (lead === null) {
    const size = growth(argument);
    return size === 'zero' || (size && !size.rates.length && size.power <= 0) ? bounded : null;
  }
  if (lead === 'small' || lead.p <= 0 || part(lead.c) === 0) return bounded;
  return { power: 0, rates: [[lead.p, part(lead.c)]] };
}

export function isSmall(e: Expr): boolean {
  const size = growth(e);
  return size === 'zero' || (size !== null && size.rates.length > 0 && size.rates[0][1] < 0);
}

/** Replaces steps, pulses and absolute values by what they become for a large x. */
export function settle(e: Expr): Expr {
  if (e.kind === 'mended') return settle(e.base);
  const next = rebuild(e, settle);
  if (next.kind === 'sampled') return sharesOf(next).length ? next : constant(0);
  if (next.kind !== 'call') return next;
  const lead = leading(next.argument);
  if (next.name === 'delta') return constant(0);
  if (lead === null) return next;
  const limit = lead === 'small' || lead.p < 0 ? 0 : lead.p === 0 ? lead.c.re : null;
  const sign = lead === 'small' ? 0 : Math.sign(lead.c.re);
  switch (next.name) {
    case 'u': return sign ? constant(sign > 0 ? 1 : 0) : next;
    case 'rect':
      if (limit === null || Math.abs(limit) > 0.5) return constant(0);
      return Math.abs(limit) < 0.5 ? constant(1) : next;
    case 'tri':
      if (limit === null || Math.abs(limit) > 1) return constant(0);
      return sign && Math.abs(limit) < 1 ? sum([constant(1), product([constant(-sign), next.argument])]) : next;
    case 'abs': return sign && isReal(next.argument) ? product([constant(sign), next.argument]) : next;
    default: return next;
  }
}

/** True for steps, pulses and absolute values that stop switching at some point. */
export const switchesOff = (e: Expr): boolean =>
  e.kind === 'call' && ['u', 'rect', 'tri', 'abs'].includes(e.name) && leading(e.argument) !== null;

const mostShares = 80;
const near = (a: Complex, b: Complex) => Math.hypot(a.re - b.re, a.im - b.im) <= 1e-12 * (magnitude(a) + magnitude(b));

function merge(shares: readonly FarShare[]): FarShare[] | null {
  const found: FarShare[] = [];
  for (const share of shares) {
    const twin = found.findIndex(({ rate }) => near(rate, share.rate));
    if (twin >= 0) found[twin] = { rate: found[twin].rate, g: sum([found[twin].g, share.g]) };
    else found.push(share);
  }
  return found.length > mostShares ? null : found.filter(({ g }) => !(g.kind === 'constant' && isZero(g.value)));
}

const steady = (e: Expr): FarShare[] => [{ rate: real(0), g: e }];
const swings = new Set(['cos', 'sin', 'cosh', 'sinh']);
const waves = new Set(['cos', 'sin', 'sinc', 'square', 'saw', 'triangle']);

/** True when part of the expression keeps swinging far out. */
function keepsSwinging(e: Expr): boolean {
  if (e.kind === 'call' && waves.has(e.name)) {
    const inner = leading(e.argument);
    if (inner === null || (inner !== 'small' && inner.p > 0)) return true;
  }
  if (e.kind === 'exp' && polyOf(e.argument)?.some((c, i) => i > 0 && c.im !== 0)) return true;
  return children(e).some(keepsSwinging);
}
/** True when it settles without swinging, so that panels of growing width can follow it. */
function isSteady(e: Expr): boolean {
  const lead = leading(e);
  return lead !== null && (lead !== 'small' || !keepsSwinging(e));
}

/** Euler's formula for the two halves of a sine or cosine. */
function halves(name: string, argument: Expr): Expr {
  const turn: Complex = name === 'cos' || name === 'sin' ? { re: 0, im: 1 } : real(1);
  const gain: Complex = name === 'sin' ? { re: 0, im: -0.5 } : real(0.5);
  const flip = name === 'cos' || name === 'cosh' ? 1 : -1;
  return sum([1, -1].map((sign) =>
    product([constant(scale(gain, sign > 0 ? 1 : flip)), exponential(product([constant(scale(turn, sign)), argument]))])));
}

/**
 * Writes the expression as a sum of e^(rate·x)·g(x) in which no g swings.
 * With anywhere it holds for every x, and only waves are split off. Otherwise it holds for a large x.
 */
export function demodulate(e: Expr, anywhere = false): FarShare[] | null {
  const fallback = () => anywhere || isSteady(e) ? steady(e) : null;
  switch (e.kind) {
    case 'sum': {
      const parts = e.parts.map((part) => demodulate(part, anywhere));
      return parts.every((part) => part !== null) ? merge(parts.flat()) : fallback();
    }
    case 'product': {
      let result = steady(constant(1));
      for (const part of e.parts) {
        const next = demodulate(part, anywhere);
        if (!next || next.length * result.length > 4 * mostShares) return fallback();
        const merged = merge(result.flatMap((a) => next.map((b) => ({ rate: add(a.rate, b.rate), g: product([a.g, b.g]) }))));
        if (!merged) return fallback();
        result = merged;
      }
      return result;
    }
    case 'exp': {
      const parts = e.argument.kind === 'sum' ? e.argument.parts : [e.argument];
      const linear = parts.filter((part) => {
        const p = polyOf(part);
        return p && p.length <= 2 && (!anywhere || p.length < 2 || p[1].re === 0);
      });
      const p = polyOf(sum(linear)) ?? [];
      if (p.length < 2) return fallback();
      const rest = sum(parts.filter((part) => !linear.includes(part)));
      const g = product([constant(exp(p[0])), exponential(rest)]);
      return anywhere || isSteady(g) ? [{ rate: p[1], g }] : null;
    }
    case 'power': {
      const whole = Number.isInteger(e.exponent) && e.exponent > 1 && e.exponent <= 6;
      if (!whole || !(hasWave(e.base) || (!anywhere && e.base.kind === 'call' && e.base.name === 'sinc'))) return fallback();
      return demodulate({ kind: 'product', parts: Array.from({ length: e.exponent }, () => e.base) }, anywhere);
    }
    case 'call': {
      if (swings.has(e.name)) {
        const line = polyOf(e.argument);
        if (!line || line.length !== 2 || (anywhere && (!lineOf(e.argument) || e.name === 'cosh' || e.name === 'sinh'))) return fallback();
        return demodulate(halves(e.name, e.argument), anywhere);
      }
      if (e.name === 'sinc' && !anywhere && polyOf(e.argument)?.length === 2) {
        return demodulate(product([call('sin', e.argument), power(e.argument, -1)]));
      }
      return fallback();
    }
    case 'sampled': return anywhere ? steady(e) : merge(sharesOf(e));
    case 'mended': return anywhere ? steady(e) : demodulate(e.base);
    default: return steady(e);
  }
}

function hasWave(e: Expr): boolean {
  return (e.kind === 'call' && swings.has(e.name)) || (e.kind === 'exp' && polyOf(e.argument)?.length === 2) || children(e).some(hasWave);
}

/** The frequencies of all waves in an expression that depends on x only through waves. Null when it is not made of waves alone. */
export function frequencies(e: Expr): number[] | null {
  if (e.kind === 'constant') return [];
  if (e.kind === 'variable' || e.kind === 'sampled' || e.kind === 'far' || e.kind === 'mended') return null;
  if (e.kind === 'exp') {
    const p = polyOf(e.argument);
    if (p && p.length === 2) return p[1].re === 0 ? [Math.abs(p[1].im)] : null;
  }
  if (e.kind === 'call' && ['cos', 'sin', 'square', 'saw', 'triangle'].includes(e.name)) {
    const line = lineOf(e.argument);
    if (line) return [Math.abs(line.slope)];
  }
  const inner = children(e).map(frequencies);
  return inner.every((list) => list !== null) ? inner.flat() : null;
}

/** The largest frequency of which all the others are multiples, or null when they share no sensible period. */
export function fundamental(all: readonly number[]): number | null {
  if (!all.length) return null;
  const smallest = Math.min(...all);
  let parts = 1;
  for (const each of all) {
    const ratio = each / smallest * parts;
    let q = 1;
    while (q <= 64 && Math.abs(ratio * q - Math.round(ratio * q)) > 1e-9 * ratio * q) q += 1;
    if (q > 64) return null;
    parts *= q;
  }
  return parts * Math.max(...all) / smallest > 2000 ? null : smallest / parts;
}

/** Multiplies out products of sums. */
export function distribute(e: Expr): Expr {
  if (e.kind === 'sum') return sum(e.parts.map(distribute));
  if (e.kind !== 'product') return e;
  const at = e.parts.findIndex((part) => part.kind === 'sum');
  if (at < 0) return e;
  const inner = e.parts[at];
  if (inner.kind !== 'sum' || inner.parts.length * e.parts.length > 64) return e;
  const others = e.parts.filter((_, i) => i !== at);
  return sum(inner.parts.map((part) => distribute(product([part, ...others]))));
}

export const reflected = (e: Expr) => substitute(e, -1, 0);
export const isConstantZero = (e: Expr) => e.kind === 'constant' && isZero(e.value);
export { variable };
