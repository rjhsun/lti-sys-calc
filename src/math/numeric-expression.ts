/** A smaller expression tree for numerical work: one real variable, with every slider already filled in. */
import { EntryError } from '../entry/parse';
import type { FunctionName, Node } from '../entry/parse';
import { add, divide, exp, magnitude, multiply, polar, real, scale, subtract, tau } from './complex';
import type { Complex } from './complex';
import { isZero, polyAt, polyMultiply, polySum, roots, trim } from './rational';
import type { Poly } from './rational';
import type { Curve } from './quadrature';

export type CallName = Exclude<FunctionName, 'exp' | 'sqrt'>;

/** A curve known only by its values, with its shares far out on each side: Σ e^(rate·x) · g(x). */
export interface Sampled {
  at: Curve;
  breaks: (lo: number, hi: number) => number[];
  /** Beyond ±from the shares hold. No shares means nothing is left there. */
  from: number;
  right: readonly FarShare[];
  left: readonly FarShare[];
  /** A distance over which the curve changes. */
  scale: number;
  /** Places on the axis where it grows like 1/x, or like a higher power of 1/x. */
  poles: (limit: number) => AxisPole[];
  /** Panels to add up for each value. */
  cost: number;
}
export interface FarShare {
  rate: Complex;
  g: Expr;
}
export interface AxisPole {
  at: number;
  order: number;
}

export type Expr =
  | { kind: 'constant'; value: Complex }
  | { kind: 'variable' }
  | { kind: 'sum'; parts: readonly Expr[] }
  | { kind: 'product'; parts: readonly Expr[] }
  | { kind: 'power'; base: Expr; exponent: number }
  | { kind: 'exp'; argument: Expr }
  | { kind: 'call'; name: CallName; argument: Expr }
  /** curve(slope·x + shift) */
  | { kind: 'sampled'; curve: Sampled; slope: number; shift: number }
  /** Behaves like lead · |x|^power for a large x, and is smooth there. */
  | { kind: 'far'; at: Curve; lead: Complex; power: number }
  /** The base with other values near the marks, and the same far out. */
  | { kind: 'mended'; base: Expr; at: Curve; marks: readonly { at: number; size: number }[] };

export const variable: Expr = { kind: 'variable' };
export const constant = (value: Complex | number): Expr => ({ kind: 'constant', value: typeof value === 'number' ? real(value) : value });
const zero = constant(0);
const isConstant = (e: Expr, value: number) => e.kind === 'constant' && e.value.re === value && e.value.im === 0;

export function sum(parts: readonly Expr[]): Expr {
  const flat = parts.flatMap((part) => part.kind === 'sum' ? part.parts : [part]);
  const fixed = flat.reduce((total, part) => part.kind === 'constant' ? add(total, part.value) : total, real(0));
  const rest: Expr[] = flat.filter((part) => part.kind !== 'constant');
  if (!isZero(fixed)) rest.push(constant(fixed));
  return rest.length === 0 ? zero : rest.length === 1 ? rest[0] : { kind: 'sum', parts: rest };
}

export function product(parts: readonly Expr[]): Expr {
  const flat = parts.flatMap((part) => part.kind === 'product' ? part.parts : [part]);
  const gain = flat.reduce((total, part) => part.kind === 'constant' ? multiply(total, part.value) : total, real(1));
  if (isZero(gain)) return zero;
  const rest: Expr[] = flat.filter((part) => part.kind !== 'constant');
  if (gain.re !== 1 || gain.im !== 0 || !rest.length) rest.unshift(constant(gain));
  return rest.length === 1 ? rest[0] : { kind: 'product', parts: rest };
}

export function complexPower(z: Complex, exponent: number): Complex {
  if (exponent === 1) return z;
  if (exponent === -1) return z.im ? divide(real(1), z) : real(1 / z.re);
  if (exponent === 2) return multiply(z, z);
  if (z.im === 0 && (z.re >= 0 || Number.isInteger(exponent))) return real(z.re ** exponent);
  return polar(magnitude(z) ** exponent, Math.atan2(z.im, z.re) * exponent);
}

export function power(base: Expr, exponent: number): Expr {
  if (exponent === 0) return constant(1);
  if (exponent === 1) return base;
  if (base.kind === 'constant') return constant(complexPower(base.value, exponent));
  const whole = Number.isInteger(exponent);
  if (base.kind === 'product') {
    if (whole) return product(base.parts.map((part) => power(part, exponent)));
    const [first, ...rest] = base.parts;
    // A positive gain may leave the root.
    if (first.kind === 'constant' && first.value.im === 0 && first.value.re > 0) {
      return product([constant(first.value.re ** exponent), power(product(rest), exponent)]);
    }
  }
  if (whole && base.kind === 'power') return power(base.base, base.exponent * exponent);
  if (whole && base.kind === 'exp') return exponential(product([constant(exponent), base.argument]));
  return { kind: 'power', base, exponent };
}

export function exponential(argument: Expr): Expr {
  return argument.kind === 'constant' ? constant(exp(argument.value)) : { kind: 'exp', argument };
}

export function call(name: CallName, argument: Expr): Expr {
  return argument.kind === 'constant' ? constant(callAt(name, argument.value)) : { kind: 'call', name, argument };
}

// Reading

const euler = constant(Math.E);

function logarithm(z: Complex): Complex {
  return { re: Math.log(magnitude(z)), im: Math.atan2(z.im, z.re) };
}

/** Fills in the sliders and simplifies. The variable is t or \omega. */
export function simplify(node: Node, values: ReadonlyMap<string, number>, name: string): Expr {
  const read = (inner: Node): Expr => simplify(inner, values, name);
  switch (node.kind) {
    case 'number': return constant(node.value);
    case 'euler': return euler;
    case 'imaginary': return constant({ re: 0, im: 1 });
    case 'name': {
      if (node.name === name) return variable;
      const value = values.get(node.name);
      if (value === undefined) throw new EntryError('“' + node.name.replace('\\', '') + '” has no value.');
      return constant(value);
    }
    case 'sum': return sum(node.parts.map(read));
    case 'product': return product(node.parts.map(read));
    case 'quotient': {
      const bottom = read(node.bottom);
      if (isConstant(bottom, 0)) throw new EntryError('This divides by zero.');
      return product([read(node.top), power(bottom, -1)]);
    }
    case 'power': {
      const exponent = read(node.exponent);
      if (node.base.kind === 'euler') return exponential(exponent);
      const base = read(node.base);
      if (exponent.kind === 'constant' && exponent.value.im === 0) {
        if (isConstant(base, 0) && exponent.value.re < 0) throw new EntryError('This divides by zero.');
        return power(base, exponent.value.re);
      }
      if (base.kind !== 'constant') throw new EntryError('This power has a variable below and above. Keep one of them fixed.');
      return isZero(base.value) ? zero : exponential(product([constant(logarithm(base.value)), exponent]));
    }
    case 'call': {
      const argument = read(node.argument);
      return node.name === 'exp' ? exponential(argument) : node.name === 'sqrt' ? power(argument, 0.5) : call(node.name, argument);
    }
    case 'choice': throw new EntryError('± works only in a list of poles or zeros.');
  }
}

// Values

/** Position within one period of 2π, from 0 to 1. */
const turnOf = (x: number) => x / tau - Math.floor(x / tau);

function pulseAt(name: CallName, x: number): number {
  switch (name) {
    case 'u': return x > 0 ? 1 : x < 0 ? 0 : 0.5;
    case 'rect': return Math.abs(x) < 0.5 ? 1 : Math.abs(x) > 0.5 ? 0 : 0.5;
    case 'tri': return Math.max(0, 1 - Math.abs(x));
    case 'square': {
      const turn = turnOf(x);
      return turn === 0 || turn === 0.5 ? 0 : turn < 0.5 ? 1 : -1;
    }
    case 'saw': {
      const turn = turnOf(x);
      return turn === 0 ? 0 : 2 * turn - 1;
    }
    case 'triangle': return Math.abs(4 * turnOf(x) - 2) - 1;
    default: return 0;
  }
}

function callAt(name: CallName, z: Complex): Complex {
  switch (name) {
    case 'cos': return z.im === 0 ? real(Math.cos(z.re))
      : { re: Math.cos(z.re) * Math.cosh(z.im), im: -Math.sin(z.re) * Math.sinh(z.im) };
    case 'sin': return z.im === 0 ? real(Math.sin(z.re))
      : { re: Math.sin(z.re) * Math.cosh(z.im), im: Math.cos(z.re) * Math.sinh(z.im) };
    case 'cosh': return z.im === 0 ? real(Math.cosh(z.re))
      : { re: Math.cosh(z.re) * Math.cos(z.im), im: Math.sinh(z.re) * Math.sin(z.im) };
    case 'sinh': return z.im === 0 ? real(Math.sinh(z.re))
      : { re: Math.sinh(z.re) * Math.cos(z.im), im: Math.cosh(z.re) * Math.sin(z.im) };
    case 'abs': return real(z.im === 0 ? Math.abs(z.re) : magnitude(z));
    case 'sinc':
      if (Math.abs(z.re) + Math.abs(z.im) < 1e-4) return subtract(real(1), scale(multiply(z, z), 1 / 6));
      return divide(callAt('sin', z), z);
    default: return real(pulseAt(name, z.re));
  }
}

/** A function that returns the value at a point, without care for single bad points. */
function direct(e: Expr): Curve {
  switch (e.kind) {
    case 'constant': return () => e.value;
    case 'variable': return real;
    case 'sum': {
      const parts = e.parts.map(direct);
      return (x) => {
        let re = 0;
        let im = 0;
        for (const part of parts) {
          const value = part(x);
          re += value.re;
          im += value.im;
        }
        return { re, im };
      };
    }
    case 'product': {
      // Powers go first, since only they are infinite at a single point.
      const powers = e.parts.filter((part) => part.kind === 'power').map(direct);
      const others = e.parts.filter((part) => part.kind !== 'power').map(direct);
      const bad = { re: NaN, im: NaN };
      return (x) => {
        let re = 1;
        let im = 0;
        for (const part of powers) {
          const value = part(x);
          if (!Number.isFinite(value.re) || !Number.isFinite(value.im)) return bad;
          const next = re * value.re - im * value.im;
          im = re * value.im + im * value.re;
          re = next;
        }
        let undefinedPart = false;
        for (const part of others) {
          const value = part(x);
          // Zero wins over infinity, so that e^(t²)·u(−t) is zero after the step.
          if (value.re === 0 && value.im === 0) return value;
          if (!Number.isFinite(value.re) || !Number.isFinite(value.im)) undefinedPart = true;
          const next = re * value.re - im * value.im;
          im = re * value.im + im * value.re;
          re = next;
        }
        return undefinedPart ? bad : { re, im };
      };
    }
    case 'power': {
      const base = direct(e.base);
      return (x) => complexPower(base(x), e.exponent);
    }
    case 'exp': {
      const argument = direct(e.argument);
      return (x) => {
        const value = argument(x);
        return value.im === 0 ? real(Math.exp(value.re)) : exp(value);
      };
    }
    case 'call': {
      const argument = direct(e.argument);
      return (x) => callAt(e.name, argument(x));
    }
    case 'sampled': return (x) => e.curve.at(e.slope * x + e.shift);
    case 'far': case 'mended': return e.at;
  }
}

/** Values of the expression. A single bad point, as in sin(x)/x at zero, takes the mean of its neighbors. */
export function evaluator(e: Expr, size: number): Curve {
  const value = direct(e);
  const good = (z: Complex) => Number.isFinite(z.re) && Number.isFinite(z.im);
  return (x) => {
    const found = value(x);
    if (good(found)) return found;
    const step = Math.max(1e-4 * size, 1e-9 * Math.abs(x));
    const sides = [value(x - step), value(x + step)].filter(good);
    return sides.length ? scale(sides.reduce(add), 1 / sides.length) : found;
  };
}

/** Values for a complex variable, or null when the expression has steps, corners or roots in it. */
export function analytic(e: Expr): ((z: Complex) => Complex) | null {
  switch (e.kind) {
    case 'constant': return () => e.value;
    case 'variable': return (z) => z;
    case 'sum': case 'product': {
      const parts = e.parts.map(analytic);
      if (!parts.every((part) => part !== null)) return null;
      const join = e.kind === 'sum' ? add : multiply;
      return (z) => parts.map((part) => part(z)).reduce(join);
    }
    case 'power': {
      const base = analytic(e.base);
      return base && Number.isInteger(e.exponent) ? (z) => complexPower(base(z), e.exponent) : null;
    }
    case 'exp': {
      const argument = analytic(e.argument);
      return argument && ((z) => exp(argument(z)));
    }
    case 'call': {
      const argument = ['cos', 'sin', 'cosh', 'sinh', 'sinc'].includes(e.name) ? analytic(e.argument) : null;
      return argument && ((z) => callAt(e.name, argument(z)));
    }
    default: return null;
  }
}

// Structure

export function children(e: Expr): readonly Expr[] {
  switch (e.kind) {
    case 'sum': case 'product': return e.parts;
    case 'power': return [e.base];
    case 'exp': case 'call': return [e.argument];
    case 'mended': return [e.base];
    default: return [];
  }
}

/** Rebuilds the expression with changed children. */
export function rebuild(e: Expr, change: (child: Expr) => Expr): Expr {
  switch (e.kind) {
    case 'sum': return sum(e.parts.map(change));
    case 'product': return product(e.parts.map(change));
    case 'power': return power(change(e.base), e.exponent);
    case 'exp': return exponential(change(e.argument));
    case 'call': return call(e.name, change(e.argument));
    default: return e;
  }
}

/** Puts slope·x + shift in place of x. */
export function substitute(e: Expr, slope: number, shift: number): Expr {
  if (slope === 1 && shift === 0) return e;
  if (e.kind === 'variable') return sum([product([constant(slope), variable]), constant(shift)]);
  if (e.kind === 'sampled') return { ...e, slope: e.slope * slope, shift: e.shift + e.slope * shift };
  if (e.kind === 'far') {
    return { kind: 'far', at: (x) => e.at(slope * x + shift), lead: scale(e.lead, Math.abs(slope) ** e.power), power: e.power };
  }
  if (e.kind === 'mended') {
    return {
      kind: 'mended', base: substitute(e.base, slope, shift), at: (x) => e.at(slope * x + shift),
      marks: e.marks.map(({ at, size }) => ({ at: (at - shift) / slope, size: size / Math.abs(slope) })),
    };
  }
  return rebuild(e, (child) => substitute(child, slope, shift));
}

const highest = 12;
/** Coefficients from the constant term up, or null when it is not a polynomial. */
export function polyOf(e: Expr): Poly | null {
  switch (e.kind) {
    case 'constant': return trim([e.value]);
    case 'variable': return [real(0), real(1)];
    case 'sum': {
      const parts = e.parts.map(polyOf);
      return parts.every((part) => part !== null) ? polySum(parts) : null;
    }
    case 'product': {
      let result: Poly = [real(1)];
      for (const part of e.parts) {
        const factor = polyOf(part);
        if (!factor || result.length + factor.length > highest + 2) return null;
        result = polyMultiply(result, factor);
      }
      return result;
    }
    case 'power': {
      if (!Number.isInteger(e.exponent) || e.exponent < 0 || e.exponent > highest) return null;
      const base = polyOf(e.base);
      if (!base || (base.length - 1) * e.exponent > highest) return null;
      let result: Poly = [real(1)];
      for (let i = 0; i < e.exponent; i += 1) result = polyMultiply(result, base);
      return result;
    }
    default: return null;
  }
}

/** slope·x + shift with real numbers, or null. */
export function lineOf(e: Expr): { slope: number; shift: number } | null {
  const p = polyOf(e);
  if (!p || p.length !== 2 || p[0].im !== 0 || p[1].im !== 0) return null;
  return { slope: p[1].re, shift: p[0].re };
}

// Jumps and corners

/** Values of the argument at which the function jumps or bends. A step repeats them forever. */
const levels: Partial<Record<CallName, { values: number[]; step?: number }>> = {
  u: { values: [0] }, abs: { values: [0] }, rect: { values: [-0.5, 0.5] }, tri: { values: [-1, 0, 1] },
  square: { values: [0], step: Math.PI }, triangle: { values: [0], step: Math.PI }, saw: { values: [0], step: tau },
};
/** More than this many breaks cannot be drawn or used one by one. */
export const mostBreaks = 6000;

function lattice(values: readonly number[], step: number | undefined, lo: number, hi: number): number[] {
  if (!step) return values.filter((value) => value >= lo && value <= hi);
  const first = Math.ceil(lo / step);
  const count = Math.min(mostBreaks + 1, Math.floor(hi / step) - first + 1);
  return Array.from({ length: Math.max(0, count) }, (_, i) => (first + i) * step);
}

function crossings(e: Expr, values: readonly number[], step: number | undefined, lo: number, hi: number): number[] {
  const p = polyOf(e);
  if (p) {
    if (p.length < 2) return [];
    if (p.length === 2) {
      if (p[1].im !== 0 && p[1].re === 0) return [];
      const at = (x: number) => (x - p[0].re) / p[1].re;
      const ends = [lo, hi].map((x) => p[0].re + p[1].re * x);
      return lattice(values, step, Math.min(...ends), Math.max(...ends)).map(at);
    }
    const inside = (x: number) => polyAt(p, real(x)).re;
    const turns = roots(p.slice(1).map((c, i) => real(c.re * (i + 1)))).map(({ re }) => re).filter((x) => x > lo && x < hi);
    const reached = [lo, hi, ...turns].map(inside);
    return lattice(values, step, Math.min(...reached), Math.max(...reached)).slice(0, 400).flatMap((value) =>
      roots(p.map((c, i) => real(i ? c.re : c.re - value)))
        .filter((z) => Math.abs(z.im) <= 1e-7 * magnitude(z)).map(({ re }) => re));
  }
  if (e.kind === 'product' && e.parts.length === 2 && e.parts[0].kind === 'constant' && e.parts[0].value.im === 0) {
    const gain = e.parts[0].value.re;
    return crossings(e.parts[1], values.map((value) => value / gain), step && Math.abs(step / gain), lo, hi);
  }
  if (e.kind === 'sum' && e.parts.length === 2 && e.parts[1].kind === 'constant' && !step) {
    const shift = e.parts[1].value.re;
    return crossings(e.parts[0], values.map((value) => value - shift), step, lo, hi);
  }
  if (e.kind === 'call' && (e.name === 'cos' || e.name === 'sin')) {
    const angles = lattice(values, step, -1, 1).flatMap((value) => {
      const angle = Math.acos(Math.max(-1, Math.min(1, value)));
      return e.name === 'cos' ? [angle, -angle] : [Math.PI / 2 - angle, Math.PI / 2 + angle];
    });
    return [...new Set(angles)].flatMap((angle) => crossings(sum([e.argument, constant(-angle)]), [0], tau, lo, hi));
  }
  return scan(direct(e), lattice(values, step, -1e3, 1e3), lo, hi);
}

/** Looks for crossings by sampling, for arguments without a formula. */
function scan(f: Curve, values: readonly number[], lo: number, hi: number): number[] {
  const count = 400;
  const at = (x: number) => f(x).re;
  const found: number[] = [];
  let before = at(lo);
  for (let i = 1; i <= count; i += 1) {
    const [from, to] = [lo + (hi - lo) * (i - 1) / count, lo + (hi - lo) * i / count];
    const after = at(to);
    for (const value of values) {
      if ((before < value) === (after < value) || Number.isNaN(before) || Number.isNaN(after)) continue;
      let [a, b] = [from, to];
      for (let pass = 0; pass < 52; pass += 1) {
        const middle = (a + b) / 2;
        if ((at(middle) < value) === (before < value)) a = middle;
        else b = middle;
      }
      found.push((a + b) / 2);
    }
    before = after;
  }
  return found;
}

/** Jumps, corners and singular points in the interval, in no order. */
function collectBreaks(e: Expr, lo: number, hi: number, found: number[]) {
  if (found.length > mostBreaks) return;
  const take = (list: readonly number[]) => { for (const x of list) if (x >= lo && x <= hi) found.push(x); };
  if (e.kind === 'call') {
    const level = levels[e.name];
    if (level) take(crossings(e.argument, level.values, level.step, lo, hi));
  } else if (e.kind === 'power' && (e.exponent < 0 || !Number.isInteger(e.exponent))) {
    const p = polyOf(e.base);
    take(p ? roots(p).filter((z) => Math.abs(z.im) <= 1e-9 * magnitude(z)).map(({ re }) => re) : crossings(e.base, [0], undefined, lo, hi));
  } else if (e.kind === 'sampled') {
    const ends = [lo, hi].map((x) => e.slope * x + e.shift);
    take(e.curve.breaks(Math.min(...ends), Math.max(...ends)).map((x) => (x - e.shift) / e.slope));
  }
  if (e.kind === 'mended') take(e.marks.map(({ at }) => at));
  for (const child of children(e)) collectBreaks(child, lo, hi, found);
}

/** In order, without repeats. Empty when there are too many to use. */
export function breaksOf(e: Expr, lo: number, hi: number): number[] {
  const found: number[] = [];
  collectBreaks(e, lo, hi, found);
  if (found.length > mostBreaks) return [];
  return distinct(found, (hi - lo) * 1e-13);
}

export function distinct(values: readonly number[], gap: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.filter((x, i) => i === 0 || x - sorted[i - 1] > gap);
}

// Places where something happens

export interface Landmark {
  at: number;
  /** A distance over which the expression changes there. Zero when there is none. */
  size: number;
  /** True for a wave, which has no place of its own. */
  wave: boolean;
  /** True where only the calculation changes, not the curve. */
  edge?: boolean;
}

/** Centers and widths, read from every polynomial inside the expression. */
export function landmarks(e: Expr): Landmark[] {
  const found: Landmark[] = [];
  const visit = (node: Expr) => {
    if (node.kind === 'sampled') {
      const size = node.curve.scale / Math.abs(node.slope);
      const reach = node.curve.from / Math.abs(node.slope);
      const middle = -node.shift / node.slope;
      found.push({ at: middle, size, wave: false }, { at: middle - reach, size, wave: false, edge: true }, { at: middle + reach, size, wave: false, edge: true });
      return;
    }
    if (node.kind === 'mended') {
      found.push(...node.marks.map(({ at, size }) => ({ at, size, wave: false, edge: true })));
      visit(node.base);
      return;
    }
    const inner = node.kind === 'power' ? node.base : node.kind === 'exp' || node.kind === 'call' ? node.argument : null;
    const p = inner && polyOf(inner);
    if (!inner || !p) {
      children(node).forEach(visit);
      return;
    }
    if (p.length < 2) return;
    const wave = node.kind === 'call' ? ['cos', 'sin', 'square', 'saw', 'triangle'].includes(node.name)
      : node.kind === 'exp' && p.every((c, i) => i === 0 || c.re === 0) && p.length === 2;
    const slopes = p.slice(1).map((c, i) => scale(c, i + 1));
    /** Distance over which the polynomial changes by 1 near x. */
    const sizeAt = (x: number) => {
      let size = Infinity;
      let q: Poly = p;
      for (let k = 1; k < p.length; k += 1) {
        q = q.slice(1).map((c, i) => scale(c, (i + 1) / k));
        const c = magnitude(polyAt(q, real(x)));
        if (c > 0) size = Math.min(size, c ** (-1 / k));
      }
      return Number.isFinite(size) ? size : 0;
    };
    if (node.kind === 'power') {
      for (const z of roots(p)) found.push({ at: z.re, size: Math.abs(z.im), wave });
      return;
    }
    const sharp = node.kind === 'call' && (node.name === 'u' || node.name === 'abs');
    for (const z of p.length === 2 ? roots(p) : [...roots(slopes), ...(node.kind === 'call' ? roots(p) : [])]) {
      found.push({ at: z.re, size: sharp ? 0 : sizeAt(z.re), wave });
    }
  };
  visit(e);
  return found;
}

/** Real points where a denominator is zero, with the power of the zero. */
export function axisPoles(e: Expr, limit: number): AxisPole[] {
  const found: AxisPole[] = [];
  const add = (at: number, order: number) => {
    const twin = found.find((pole) => Math.abs(pole.at - at) <= 1e-9 * Math.max(Math.abs(at), Math.abs(pole.at)));
    if (twin) twin.order += order;
    else found.push({ at, order });
  };
  const visit = (node: Expr) => {
    if (node.kind === 'sampled') {
      for (const { at, order } of node.curve.poles(limit * Math.abs(node.slope) + Math.abs(node.shift))) add((at - node.shift) / node.slope, order);
    } else if (node.kind === 'power' && node.exponent <= -1 && Number.isInteger(node.exponent)) {
      const p = polyOf(node.base);
      if (p) for (const z of roots(p)) if (Math.abs(z.im) <= 1e-9 * magnitude(z)) add(z.re, -node.exponent);
    } else if (node.kind === 'sum' || node.kind === 'product') node.parts.forEach(visit);
  };
  visit(e);
  return found.filter(({ at }) => Math.abs(at) <= limit);
}

/** True when the value is real wherever the variable is real. */
export function isReal(e: Expr): boolean {
  switch (e.kind) {
    case 'constant': return e.value.im === 0;
    case 'variable': return true;
    case 'power': return isReal(e.base) && (Number.isInteger(e.exponent) || neverNegative(e.base));
    case 'call': return e.name === 'abs' || isReal(e.argument);
    case 'sampled': case 'far': case 'mended': return false;
    default: return children(e).every(isReal);
  }
}
function neverNegative(e: Expr): boolean {
  const p = polyOf(e);
  if (p && p.length) {
    const lead = p[p.length - 1];
    return p.length % 2 === 1 && lead.re > 0 && p.every((c) => c.im === 0) && roots(p).every((z) => z.im !== 0);
  }
  if (e.kind === 'constant') return e.value.im === 0 && e.value.re >= 0;
  if (e.kind === 'call') return e.name === 'abs' || e.name === 'u' || e.name === 'rect' || e.name === 'tri' || e.name === 'cosh';
  if (e.kind === 'exp') return isReal(e.argument);
  if (e.kind === 'power') return e.exponent % 2 === 0 && isReal(e.base);
  return (e.kind === 'sum' || e.kind === 'product') && e.parts.every(neverNegative);
}
