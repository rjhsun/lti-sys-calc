/** Turns an expression into a sum of exponential modes and delayed fractions, which stay exact through every step. */
import { EntryError, namesIn } from '../entry/parse';
import type { Node } from '../entry/parse';
import type { Domain } from '../model';
import { add, divide, exp, magnitude, multiply, polar, real, scale, tau } from './complex';
import type { Complex } from './complex';
import {
  addFactored, boundedExp, choose, expand, factorial, fromParts, isZero, modeAt, one, polyMultiply, polySum, roots, same, sum,
} from './rational';
import type { Factored, Mode, Poly, Source } from './rational';

/** The expression is fine, but it has no exact form here. */
export class NotExact extends Error {}

export type Values = ReadonlyMap<string, number>;

/** What switches on at one moment. Its modes count time from there. */
export interface Group {
  delay: number;
  modes: readonly Mode[];
  /** Weights of δ, δ′ and so on. */
  impulses: readonly Complex[];
}

export interface Exact {
  /** Modes that hold for all time. */
  everlasting: readonly Mode[];
  /** Earliest first, one for each delay. */
  switched: readonly Group[];
  /** The transforms of the switched groups, in the same order. */
  pieces: readonly Factored[];
  /** The same transforms split into terms, which stay accurate when their sizes differ widely. */
  terms: readonly Factored[];
}

const zero = real(0);
const j: Complex = { re: 0, im: 1 };
const omega = '\\omega';
const divisionByZero = () => new EntryError('This divides by zero.');

export function domainOf(node: Node): Domain | null {
  const names = namesIn(node);
  const present = ['t', 's', omega].filter((name) => names.has(name)).map((name) => name === omega ? 'ω' : name);
  if (present.length > 1) {
    const mixed = 'This entry mixes ' + present.join(' and ') + '.';
    throw new EntryError(present.join() === 't,ω' ? mixed + ' Type w0 for a fixed frequency.' : 'Use one variable. ' + mixed);
  }
  return present[0] === 't' ? 'time' : present[0] === 's' ? 's' : present[0] ? 'omega' : null;
}

export const sameTime = (a: number, b: number) => Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b));

// Constants

const logarithm = (z: Complex): Complex => ({ re: Math.log(magnitude(z)), im: Math.atan2(z.im, z.re) });
const wholeNumber = (z: Complex) => z.im === 0 && Number.isInteger(z.re);

function raise(base: Complex, exponent: Complex): Complex {
  if (isZero(exponent)) return one;
  if (isZero(base)) {
    if (exponent.re > 0) return zero;
    throw divisionByZero();
  }
  if (base.im === 0 && exponent.im === 0 && (base.re > 0 || Number.isInteger(exponent.re))) return real(base.re ** exponent.re);
  if (wholeNumber(exponent) && Math.abs(exponent.re) <= 64) {
    let result = one;
    for (let i = 0; i < Math.abs(exponent.re); i += 1) result = multiply(result, base);
    return exponent.re < 0 ? divide(one, result) : result;
  }
  return exp(multiply(exponent, logarithm(base)));
}

function realOnly({ re, im }: Complex, name: string): number {
  if (Math.abs(im) > 1e-12 * Math.abs(re)) throw new EntryError(name + ' needs a real number inside.');
  return re;
}

function callOn(name: Extract<Node, { kind: 'call' }>['name'], z: Complex): Complex {
  const both = (a: Complex, b: Complex, by: Complex) => multiply(add(exp(a), multiply(exp(b), by)), real(0.5));
  switch (name) {
    case 'exp': return z.im ? exp(z) : real(Math.exp(z.re));
    case 'cos': return z.im ? both(multiply(j, z), multiply({ re: 0, im: -1 }, z), one) : real(Math.cos(z.re));
    case 'sin': return z.im ? multiply({ re: 0, im: -1 }, both(multiply(j, z), multiply({ re: 0, im: -1 }, z), real(-1))) : real(Math.sin(z.re));
    case 'cosh': return z.im ? both(z, scale(z, -1), one) : real(Math.cosh(z.re));
    case 'sinh': return z.im ? both(z, scale(z, -1), real(-1)) : real(Math.sinh(z.re));
    case 'sqrt': return z.im === 0 ? (z.re < 0 ? { re: 0, im: Math.sqrt(-z.re) } : real(Math.sqrt(z.re))) : raise(z, real(0.5));
    case 'abs': return real(magnitude(z));
    case 'sinc': return magnitude(z) < 1e-8 ? one : divide(callOn('sin', z), z);
    // A jump has the mean of both sides at its own moment.
    case 'u': return real((Math.sign(realOnly(z, 'u')) + 1) / 2);
    case 'rect': return real((Math.sign(0.5 - Math.abs(realOnly(z, 'rect'))) + 1) / 2);
    case 'tri': return real(Math.max(0, 1 - Math.abs(realOnly(z, 'tri'))));
    case 'delta': throw new EntryError('δ needs t inside its parentheses.');
    case 'square': case 'saw': case 'triangle': {
      const x = realOnly(z, name) / tau;
      const turn = x - Math.floor(x);
      if (name === 'triangle') return real(Math.abs(4 * turn - 2) - 1);
      if (name === 'saw') return real(turn && 2 * turn - 1);
      return real(turn && Math.sign(0.5 - turn));
    }
  }
}

/** The value of an expression without t, s or ω. */
export function constantOf(node: Node, values: Values): Complex {
  switch (node.kind) {
    case 'number': return real(node.value);
    case 'euler': return real(Math.E);
    case 'imaginary': return j;
    case 'name':
      if (['t', 's', omega].includes(node.name)) throw new EntryError('Use a number here, without ' + (node.name === omega ? 'ω' : node.name) + '.');
      return real(values.get(node.name) ?? 1);
    case 'sum': return sum(node.parts.map((part) => constantOf(part, values)), 1e-15);
    case 'product': return node.parts.map((part) => constantOf(part, values)).reduce(multiply, one);
    case 'quotient': {
      const top = constantOf(node.top, values);
      const bottom = constantOf(node.bottom, values);
      if (isZero(bottom)) throw divisionByZero();
      return bottom.im || top.im ? divide(top, bottom) : real(top.re / bottom.re);
    }
    case 'power':
      if (node.base.kind === 'euler') return callOn('exp', constantOf(node.exponent, values));
      return raise(constantOf(node.base, values), constantOf(node.exponent, values));
    case 'call': return callOn(node.name, constantOf(node.argument, values));
    case 'choice': throw new EntryError('± works only in a list of poles or zeros.');
  }
}

// Fractions that keep their factors as typed, so that (s + 1)³ has an exact triple root

/** A polynomial of degree 1 or more with leading coefficient 1. */
interface Factor {
  poly: Poly;
  power: number;
}
interface Fraction {
  gain: Complex;
  top: readonly Factor[];
  bottom: readonly Factor[];
  /** Factors that stood both above and below the line. */
  dropped: readonly Factor[];
}

const constantFraction = (gain: Complex): Fraction => ({ gain, top: [], bottom: [], dropped: [] });
const invertGain = (gain: Complex) => gain.im ? divide(one, gain) : real(1 / gain.re);

const knownRoots = new WeakMap<Poly, Complex[]>();
function rootsOf({ poly }: Factor): Complex[] {
  let found = knownRoots.get(poly);
  if (!found) knownRoots.set(poly, found = roots(poly));
  return found;
}

const sameFactor = (a: Factor, b: Factor) => a.poly === b.poly || a.poly.length === b.poly.length
  && a.poly.every((c, i) => isZero(c) ? isZero(b.poly[i]) : same(c, b.poly[i], 1e-13));

function mergeFactors(factors: readonly Factor[]): Factor[] {
  const found: Factor[] = [];
  for (const factor of factors) {
    const at = found.findIndex((other) => sameFactor(other, factor));
    if (at >= 0) found[at] = { poly: found[at].poly, power: found[at].power + factor.power };
    else found.push(factor);
  }
  return found;
}

/** Takes out what two products have in common. */
function takeShared(first: readonly Factor[], second: readonly Factor[]) {
  const a = [...first];
  const b = [...second];
  const shared: Factor[] = [];
  for (const factor of first) {
    const [i, k] = [a.indexOf(factor), b.findIndex((other) => sameFactor(other, factor))];
    if (k < 0) continue;
    const power = Math.min(a[i].power, b[k].power);
    shared.push({ poly: factor.poly, power });
    if (a[i].power > power) a[i] = { poly: a[i].poly, power: a[i].power - power }; else a.splice(i, 1);
    if (b[k].power > power) b[k] = { poly: b[k].poly, power: b[k].power - power }; else b.splice(k, 1);
  }
  return { a, b, shared };
}

function timesFraction(x: Fraction, y: Fraction): Fraction {
  const { a, b, shared } = takeShared(mergeFactors([...x.top, ...y.top]), mergeFactors([...x.bottom, ...y.bottom]));
  return { gain: multiply(x.gain, y.gain), top: a, bottom: b, dropped: [...x.dropped, ...y.dropped, ...shared] };
}

/** Splits polynomials that share a root into linear factors, so that the shared part shows. */
function split(products: readonly (readonly Factor[])[]): (readonly Factor[])[] {
  const all = mergeFactors(products.flat());
  if (all.length < 2 || all.every(({ poly }) => poly.length === 2)) return [...products];
  const overlaps = (factor: Factor) => all.some((other) => !sameFactor(other, factor)
    && rootsOf(other).some((z) => rootsOf(factor).some((w) => same(z, w))));
  const crowded = all.filter(overlaps);
  if (!crowded.length) return [...products];
  const shared: Factor[] = [];
  const linear = (z: Complex): Factor => {
    let found = shared.find((other) => same(other.poly[0], scale(z, -1)));
    if (!found) shared.push(found = { poly: [scale(z, -1), one], power: 1 });
    return found;
  };
  return products.map((product) => mergeFactors(product.flatMap((factor) => crowded.some((other) => sameFactor(other, factor))
    ? rootsOf(factor).map((z) => ({ poly: linear(z).poly, power: factor.power })) : [factor])));
}

function overFraction(x: Fraction, y: Fraction): Fraction {
  // Clearing the denominators inside a compound fraction such as G/(1 + G) hides no pole.
  const [first, second] = split([x.bottom, y.bottom]);
  const { a, b } = takeShared(first, second);
  return timesFraction({ ...x, bottom: a }, { gain: invertGain(y.gain), top: b, bottom: y.top, dropped: y.dropped });
}

function multiplyOut(gain: Complex, ...products: (readonly Factor[])[]): Poly {
  let result: Poly = [gain];
  for (const { poly, power } of products.flat()) for (let i = 0; i < power; i += 1) result = polyMultiply(result, poly);
  if (!result.every((c) => Number.isFinite(c.re) && Number.isFinite(c.im))) throw new EntryError('These numbers are too large to calculate with.');
  return result;
}

function addFractions(terms: readonly Fraction[]): Fraction {
  const present = terms.filter(({ gain }) => !isZero(gain));
  if (!present.length) return constantFraction(zero);
  if (present.length === 1) return present[0];
  const bottoms = split(present.map(({ bottom }) => bottom));
  const common = bottoms.reduce<readonly Factor[]>((all, bottom) => mergeFactors([...all, ...takeShared(bottom, all).a]), []);
  const above = present.map(({ top }) => top).reduce((all, top) => takeShared(all, top).shared);
  const total = polySum(present.map(({ gain, top }, i) =>
    multiplyOut(gain, takeShared(top, above).a, takeShared(common, bottoms[i]).a)));
  if (!total.length) return constantFraction(zero);
  const gain = total[total.length - 1];
  const inverse = invertGain(gain);
  const rest: Factor[] = total.length === 1 ? []
    : [{ poly: total.map((c, i) => i === total.length - 1 ? one : multiply(c, inverse)), power: 1 }];
  const { a, b, shared } = takeShared(mergeFactors([...above, ...rest]), common);
  return { gain, top: a, bottom: b, dropped: [...present.flatMap(({ dropped }) => dropped), ...shared] };
}

function toFactored({ gain, top, bottom, dropped }: Fraction, delay: number, source: Source): Factored {
  const spread = (factors: readonly Factor[]) =>
    factors.flatMap((factor) => rootsOf(factor).flatMap((z) => Array.from({ length: factor.power }, () => z)));
  const result = fromParts(delay, gain, spread(top), spread(bottom).map((at) => ({ at, source })), spread(dropped));
  // A root that is still a pole is not hidden.
  return { ...result, canceled: result.canceled.filter((z) => !result.poles.some(({ at }) => same(at, z))) };
}

// Expressions in s or ω

/** A sum of e^(−delay·s) times a fraction, one term for each delay. */
type Delayed = { delay: number; fraction: Fraction }[];
interface Linear {
  slope: Complex;
  offset: Complex;
}

const highestOrder = 60;
const tooHigh = () => new EntryError('Keep the order at ' + highestOrder + ' or below.');
const order = (factors: readonly Factor[]) => factors.reduce((total, { poly, power }) => total + (poly.length - 1) * power, 0);

function addDelayed(terms: Delayed): Delayed {
  const groups: { delay: number; fractions: Fraction[] }[] = [];
  for (const { delay, fraction } of terms) {
    const group = groups.find((other) => sameTime(other.delay, delay));
    if (group) group.fractions.push(fraction);
    else groups.push({ delay, fractions: [fraction] });
  }
  return groups.map(({ delay, fractions }) => ({ delay, fraction: addFractions(fractions) })).filter(({ fraction }) => !isZero(fraction.gain));
}
function timesDelayed(x: Delayed, y: Delayed): Delayed {
  if (x.length * y.length > 200) throw new NotExact('too many delays');
  const terms = x.flatMap((a) => y.map((b) => ({ delay: a.delay + b.delay, fraction: timesFraction(a.fraction, b.fraction) })));
  return terms.length > 1 ? addDelayed(terms) : terms;
}

class LaplaceReader {
  private readonly name: string;
  /** What the variable stands for, which is s itself or ω = −j·s. */
  private readonly variable: Fraction;
  private readonly values: Values;
  constructor(domain: 's' | 'omega', values: Values) {
    this.name = domain === 's' ? 's' : omega;
    this.variable = { gain: domain === 's' ? one : { re: 0, im: -1 }, top: [{ poly: [zero, one], power: 1 }], bottom: [], dropped: [] };
    this.values = values;
  }

  read(node: Node): Delayed {
    if (!namesIn(node).has(this.name)) {
      const gain = constantOf(node, this.values);
      return isZero(gain) ? [] : [{ delay: 0, fraction: constantFraction(gain) }];
    }
    switch (node.kind) {
      case 'name': return [{ delay: 0, fraction: this.variable }];
      case 'sum': return addDelayed(this.terms(node).flatMap((part) => this.read(part)));
      case 'product': return node.parts.map((part) => this.read(part)).reduce(timesDelayed);
      case 'quotient': return this.over(this.read(node.top), this.read(node.bottom));
      case 'power': return this.power(node.base, node.exponent);
      case 'call': return this.call(node);
      default: throw new NotExact(node.kind);
    }
  }

  /** All terms of a sum at once, since each separate addition rounds. */
  private terms(node: Node): Node[] {
    return node.kind === 'sum' ? node.parts.flatMap((part) => this.terms(part)) : [node];
  }

  private over(top: Delayed, bottom: Delayed): Delayed {
    if (!bottom.length) throw divisionByZero();
    if (bottom.length > 1) throw new NotExact('division by a sum of delays');
    const [{ delay, fraction }] = bottom;
    return top.map((term) => ({ delay: term.delay - delay, fraction: overFraction(term.fraction, fraction) }));
  }

  private power(base: Node, exponent: Node): Delayed {
    if (namesIn(exponent).has(this.name)) {
      if (namesIn(base).has(this.name)) throw new NotExact('power');
      const rate = base.kind === 'euler' ? one : this.logarithm(base);
      const { slope, offset } = this.linear(exponent);
      return this.exponential({ slope: multiply(rate, slope), offset: multiply(rate, offset) });
    }
    const n = constantOf(exponent, this.values);
    if (!wholeNumber(n)) throw new NotExact('power');
    let value = this.read(base);
    if (n.re < 0) value = this.over([{ delay: 0, fraction: constantFraction(one) }], value);
    const times = Math.abs(n.re);
    if (times === 0) return [{ delay: 0, fraction: constantFraction(one) }];
    if (!value.length) return value;
    if (value.length === 1) {
      const [{ delay, fraction }] = value;
      if (times * Math.max(order(fraction.top), order(fraction.bottom)) > highestOrder) throw tooHigh();
      const raised = (factors: readonly Factor[]) => factors.map(({ poly, power }) => ({ poly, power: power * times }));
      return [{
        delay: delay * times,
        fraction: { gain: raise(fraction.gain, real(times)), top: raised(fraction.top), bottom: raised(fraction.bottom), dropped: raised(fraction.dropped) },
      }];
    }
    if (times > 12) throw new NotExact('power');
    return Array.from({ length: times }, () => value).reduce(timesDelayed);
  }

  private logarithm(base: Node): Complex {
    const value = constantOf(base, this.values);
    if (isZero(value)) throw new EntryError('Zero cannot be the base of this power.');
    return logarithm(value);
  }

  private linear(node: Node): Linear {
    const value = this.read(node);
    if (!value.length) return { slope: zero, offset: zero };
    const [{ delay, fraction: { gain, top, bottom } }] = value;
    if (value.length > 1 || delay || bottom.length || order(top) > 1) throw new NotExact('not linear');
    return top.length ? { slope: gain, offset: multiply(gain, top[0].poly[0]) } : { slope: zero, offset: gain };
  }

  private exponential({ slope, offset }: Linear): Delayed {
    if (Math.abs(slope.im) > 1e-12 * Math.abs(slope.re)) throw new NotExact('complex delay');
    return [{ delay: -slope.re || 0, fraction: constantFraction(callOn('exp', offset)) }];
  }

  private call({ name, argument }: Extract<Node, { kind: 'call' }>): Delayed {
    const wave = (by: Complex, weight: Complex): Delayed => {
      const { slope, offset } = this.linear(argument);
      return timesDelayed([{ delay: 0, fraction: constantFraction(weight) }], this.exponential({ slope: multiply(by, slope), offset: multiply(by, offset) }));
    };
    const minusJ = { re: 0, im: -1 };
    switch (name) {
      case 'exp': return wave(one, one);
      case 'cosh': return addDelayed([...wave(one, real(0.5)), ...wave(real(-1), real(0.5))]);
      case 'sinh': return addDelayed([...wave(one, real(0.5)), ...wave(real(-1), real(-0.5))]);
      case 'cos': return addDelayed([...wave(j, real(0.5)), ...wave(minusJ, real(0.5))]);
      case 'sin': return addDelayed([...wave(j, scale(minusJ, 0.5)), ...wave(minusJ, scale(j, 0.5))]);
      case 'sinc': return this.over(this.call({ kind: 'call', name: 'sin', argument }), this.read(argument));
      case 'u': case 'delta': case 'rect': case 'tri':
        if (this.name === 's') throw new EntryError((name === 'delta' ? 'δ' : name) + '(…) needs t inside. This entry uses s.');
        throw new NotExact(name);
      default: throw new NotExact(name);
    }
  }
}

/** Reads X(s), or X(ω) with ω = −j·s. Every piece switches on at its delay. */
export function fromLaplace(node: Node, values: Values, domain: 's' | 'omega', source: Source): Exact {
  const pieces = new LaplaceReader(domain, values).read(node)
    .map(({ delay, fraction }) => toFactored(fraction, delay, source))
    .sort((a, b) => a.delay - b.delay);
  if (pieces.some(({ poles, zeros }) => Math.max(poles.length, zeros.length) > highestOrder)) throw tooHigh();
  return fromPieces(pieces);
}
export const fromPieces = (pieces: readonly Factored[]): Exact =>
  ({ everlasting: [], switched: pieces.map((piece) => ({ delay: piece.delay, ...expand(piece) })), pieces, terms: pieces });

// Expressions in t

/** Adds modes that share their power and exponent. */
export function combine(modes: readonly Mode[], tolerance = 1e-13): Mode[] {
  const groups: Mode[][] = [];
  for (const mode of modes) {
    const group = groups.find(([first]) => first.n === mode.n && first.source === mode.source && same(first.a, mode.a, 1e-11));
    // A real term goes first, so that the sum is not marked as a correction.
    if (!group) groups.push([mode]);
    else if (group[0].correction && !mode.correction) group.unshift(mode);
    else group.push(mode);
  }
  return groups.map((group) => group.length === 1 ? group[0] : { ...group[0], c: sum(group.map(({ c }) => c), tolerance) })
    .filter(({ c }) => !isZero(c));
}

/** Counts time from a later moment. */
export function recenter(modes: readonly Mode[], by: number): readonly Mode[] {
  if (!by) return modes;
  return modes.flatMap((mode) => {
    const { n } = mode;
    const now = modeAt({ ...mode, n: 0 }, by);
    return Array.from({ length: n + 1 }, (_, k) => ({ ...mode, c: scale(now, choose(n, k) * by ** (n - k)), n: k }));
  });
}

interface Signal {
  everlasting: readonly Mode[];
  switched: readonly Group[];
}
const silence: Signal = { everlasting: [], switched: [] };

export function gatherGroups(groups: readonly Group[], tolerance = 1e-13): Group[] {
  const found: { delay: number; modes: Mode[]; impulses: Complex[][] }[] = [];
  for (const { delay, modes, impulses } of [...groups].sort((a, b) => a.delay - b.delay)) {
    let group = found[found.length - 1];
    if (!group || !sameTime(group.delay, delay)) found.push(group = { delay, modes: [], impulses: [] });
    group.modes.push(...modes);
    impulses.forEach((weight, i) => (group.impulses[i] ??= []).push(weight));
  }
  return found.map(({ delay, modes, impulses }) => {
    const weights = Array.from(impulses, (terms) => sum(terms ?? [], tolerance));
    while (weights.length && isZero(weights[weights.length - 1])) weights.pop();
    return { delay, modes: combine(modes, tolerance), impulses: weights };
  }).filter(({ modes, impulses }) => modes.length || impulses.length);
}
function addSignals(terms: readonly Signal[]): Signal {
  if (terms.length === 1) return terms[0];
  return { everlasting: combine(terms.flatMap(({ everlasting }) => everlasting)), switched: gatherGroups(terms.flatMap(({ switched }) => switched)) };
}

function timesModes(x: readonly Mode[], y: readonly Mode[]): Mode[] {
  if (x.length * y.length > 2000) throw new NotExact('too many terms');
  return combine(x.flatMap((p) => y.map((q) => ({ c: multiply(p.c, q.c), n: p.n + q.n, a: sum([p.a, q.a]), source: p.source }))));
}
const startValue = (modes: readonly Mode[]) => sum(modes.filter(({ n }) => n === 0).map(({ c }) => c));
/** An impulse takes the value of the other factor at its moment. */
const sampled = (impulses: readonly Complex[], by: readonly Mode[]) =>
  impulses.length ? [multiply(impulses[0], startValue(by))].filter((weight) => !isZero(weight)) : [];

function timesSignals(x: Signal, y: Signal): Signal {
  const groups: Group[] = [];
  const always = (everlasting: readonly Mode[], switched: readonly Group[]) => {
    if (everlasting.length) for (const { delay, modes, impulses } of switched) {
      const here = recenter(everlasting, delay);
      groups.push({ delay, modes: timesModes(modes, here), impulses: sampled(impulses, here) });
    }
  };
  always(x.everlasting, y.switched);
  always(y.everlasting, x.switched);
  for (const p of x.switched) for (const q of y.switched) {
    if (sameTime(p.delay, q.delay)) {
      if (p.impulses.length && q.impulses.length) throw new EntryError('δ times δ at the same moment has no meaning.');
      groups.push({ delay: p.delay, modes: timesModes(p.modes, q.modes), impulses: [...sampled(p.impulses, q.modes), ...sampled(q.impulses, p.modes)] });
    } else {
      const [early, late] = p.delay < q.delay ? [p, q] : [q, p];
      const here = recenter(early.modes, late.delay - early.delay);
      groups.push({ delay: late.delay, modes: timesModes(here, late.modes), impulses: sampled(late.impulses, here) });
    }
  }
  if (groups.length > 400) throw new NotExact('too many switches');
  return { everlasting: timesModes(x.everlasting, y.everlasting), switched: gatherGroups(groups) };
}

/** A corner of |…|, and the sign of what is inside in each stretch of time. */
type Signs = ReadonlyMap<Node, number>;

class TimeReader {
  private readonly values: Values;
  private readonly source: Source;
  private readonly signs: Signs;
  constructor(values: Values, source: Source, signs: Signs = new Map()) {
    this.values = values;
    this.source = source;
    this.signs = signs;
  }

  private mode(c: Complex, n = 0, a = zero): Mode { return { c, n, a, source: this.source }; }
  private always(...modes: Mode[]): Signal { return { everlasting: combine(modes), switched: [] }; }
  private from(delay: number, ...modes: Mode[]): Signal { return { everlasting: [], switched: [{ delay, modes, impulses: [] }] }; }

  read(node: Node): Signal {
    if (!namesIn(node).has('t')) {
      const value = constantOf(node, this.values);
      return isZero(value) ? silence : this.always(this.mode(value));
    }
    switch (node.kind) {
      case 'name': return this.always(this.mode(one, 1));
      case 'sum': return addSignals(node.parts.map((part) => this.read(part)));
      case 'product': return node.parts.map((part) => this.read(part)).reduce(timesSignals);
      case 'quotient': return timesSignals(this.read(node.top), this.inverse(this.read(node.bottom)));
      case 'power': return this.power(node.base, node.exponent);
      case 'call': return this.call(node);
      default: throw new NotExact(node.kind);
    }
  }

  private inverse({ everlasting, switched }: Signal): Signal {
    if (!everlasting.length && !switched.length) throw divisionByZero();
    if (switched.length || everlasting.length > 1 || everlasting[0].n) throw new NotExact('division');
    const [{ c, a }] = everlasting;
    return this.always(this.mode(invertGain(c), 0, scale(a, -1)));
  }

  private power(base: Node, exponent: Node): Signal {
    if (namesIn(exponent).has('t')) {
      if (namesIn(base).has('t')) throw new NotExact('power');
      const { slope, offset } = this.linear(exponent);
      if (base.kind === 'euler') return this.exponential({ slope, offset });
      const value = constantOf(base, this.values);
      if (isZero(value)) throw new EntryError('Zero cannot be the base of this power.');
      const rate = logarithm(value);
      return this.exponential({ slope: multiply(rate, slope), offset: multiply(rate, offset) });
    }
    const n = constantOf(exponent, this.values);
    const value = this.read(base);
    if (!value.switched.length && value.everlasting.length === 1) {
      // One mode raised to a power is one mode again.
      const [mode] = value.everlasting;
      const plain = mode.a.im === 0 && mode.c.im === 0 && mode.c.re > 0 && n.im === 0;
      if (wholeNumber(n) && n.re >= 0 || !mode.n && (wholeNumber(n) || plain)) {
        if (mode.n * n.re > highestOrder) throw tooHigh();
        return this.always(this.mode(raise(mode.c, n), mode.n * n.re, scale(mode.a, n.re)));
      }
    }
    if (!wholeNumber(n) || n.re < 0 || n.re > 24) throw new NotExact('power');
    if (n.re === 0) return this.always(this.mode(one));
    return Array.from({ length: n.re }, () => value).reduce(timesSignals);
  }

  linear(node: Node): Linear {
    const { everlasting, switched } = this.read(node);
    if (switched.length || everlasting.some(({ n, a }) => n > 1 || !isZero(a))) throw new NotExact('not linear');
    const coefficient = (n: number) => everlasting.find((mode) => mode.n === n)?.c ?? zero;
    return { slope: coefficient(1), offset: coefficient(0) };
  }

  /** The slope and offset of a time such as 2t − 1. */
  private time(node: Node, name: string): { slope: number; offset: number } {
    const { slope, offset } = this.linear(node);
    return { slope: realOnly(slope, name), offset: realOnly(offset, name) };
  }

  private exponential({ slope, offset }: Linear, weight = one): Signal {
    return this.always(this.mode(multiply(weight, callOn('exp', offset)), 0, slope));
  }

  private call(node: Extract<Node, { kind: 'call' }>): Signal {
    const { name, argument } = node;
    const pair = (by: Complex, first: Complex, second: Complex): Signal => {
      const { slope, offset } = this.linear(argument);
      const minus = scale(by, -1);
      return addSignals([
        this.exponential({ slope: multiply(by, slope), offset: multiply(by, offset) }, first),
        this.exponential({ slope: multiply(minus, slope), offset: multiply(minus, offset) }, second),
      ]);
    };
    /** Straight lines between corners at given values of the argument. The weight is the change of slope or height. */
    const corners = (label: string, power: 0 | 1, list: readonly (readonly [number, number])[]): Signal => {
      const { slope, offset } = this.time(argument, label);
      if (!slope) return this.always(...[callOn(name, real(offset))].filter((c) => !isZero(c)).map((c) => this.mode(c)));
      const steps = slope < 0 ? list.map(([x, weight]) => [-x, power ? weight : -weight] as const) : list;
      const signal = steps.map(([x, weight]) => this.from((x - Math.sign(slope) * offset) / Math.abs(slope),
        this.mode(real(weight * (power ? Math.abs(slope) : 1)), power)));
      return addSignals(signal);
    };
    switch (name) {
      case 'exp': return this.exponential(this.linear(argument));
      case 'cos': return pair(j, real(0.5), real(0.5));
      case 'sin': return pair(j, { re: 0, im: -0.5 }, { re: 0, im: 0.5 });
      case 'cosh': return pair(one, real(0.5), real(0.5));
      case 'sinh': return pair(one, real(0.5), real(-0.5));
      case 'u': {
        const step = corners('u', 0, [[0, 1]]);
        // A step that runs backwards is on until its moment.
        return step.switched.length && step.switched[0].modes[0].c.re < 0 ? addSignals([this.always(this.mode(one)), step]) : step;
      }
      case 'rect': return corners('rect', 0, [[-0.5, 1], [0.5, -1]]);
      case 'tri': return corners('tri', 1, [[-1, 1], [0, -2], [1, 1]]);
      case 'delta': {
        const { slope, offset } = this.time(argument, 'δ');
        if (!slope) throw new EntryError('The factor of t inside δ is zero.');
        return { everlasting: [], switched: [{ delay: -offset / slope || 0, modes: [], impulses: [real(1 / Math.abs(slope))] }] };
      }
      case 'abs': {
        const sign = this.signs.get(node);
        if (!sign) throw new NotExact('abs');
        return timesSignals(this.always(this.mode(real(sign))), this.read(argument));
      }
      default: throw new NotExact(name);
    }
  }
}

function absolutesIn(node: Node, found: Extract<Node, { kind: 'call' }>[] = []) {
  switch (node.kind) {
    case 'call':
      if (node.name === 'abs' && namesIn(node).has('t')) found.push(node);
      absolutesIn(node.argument, found);
      break;
    case 'sum': case 'product': node.parts.forEach((part) => absolutesIn(part, found)); break;
    case 'quotient': absolutesIn(node.top, found); absolutesIn(node.bottom, found); break;
    case 'power': absolutesIn(node.base, found); absolutesIn(node.exponent, found); break;
  }
  return found;
}

/** Splits time at the corners of |…| and reads the expression once for each stretch. */
function readTime(node: Node, values: Values, source: Source): Signal {
  const absolutes = absolutesIn(node);
  const plain = new TimeReader(values, source);
  if (!absolutes.length) return plain.read(node);
  const lines = absolutes.map((call) => {
    const { slope, offset } = plain.linear(call.argument);
    if (slope.im || offset.im) throw new NotExact('complex abs');
    return { call, slope: slope.re, offset: offset.re };
  });
  const moments = lines.filter(({ slope }) => slope).map(({ slope, offset }) => -offset / slope || 0).sort((a, b) => a - b)
    .filter((t, i, all) => !i || !sameTime(t, all[i - 1]));
  if (moments.length > 12) throw new NotExact('too many corners');
  const stretch = (i: number) => {
    const [before, after] = [moments[i - 1], moments[i]];
    const t = before === undefined ? (after ?? 0) - Math.abs(after ?? 0) - 1 : after === undefined ? before + Math.abs(before) + 1 : (before + after) / 2;
    const signs = new Map<Node, number>(lines.map(({ call, slope, offset }) => [call, slope * t + offset < 0 ? -1 : 1]));
    return new TimeReader(values, source, signs).read(node);
  };
  const minusOne: Signal = { everlasting: [{ c: real(-1), n: 0, a: zero, source }], switched: [] };
  let before = stretch(0);
  const terms = [before];
  moments.forEach((delay, i) => {
    const after = stretch(i + 1);
    const step: Signal = { everlasting: [], switched: [{ delay, modes: [{ c: one, n: 0, a: zero, source }], impulses: [] }] };
    terms.push(timesSignals(addSignals([after, timesSignals(minusOne, before)]), step));
    before = after;
  });
  return addSignals(terms);
}

/** The transform of each term that switches on at one moment. */
const groupTerms = ({ delay, modes, impulses }: Group, source: Source): Factored[] => [
  ...modes.map(({ c, n, a }): Factored =>
    ({ delay, gain: scale(c, factorial(n)), zeros: [], poles: Array.from({ length: n + 1 }, () => ({ at: a, source })), canceled: [] })),
  ...impulses.map((gain, k): Factored => ({ delay, gain, zeros: Array.from({ length: k }, () => zero), poles: [], canceled: [] })),
];
/** Reads x(t) or h(t). */
export function fromTime(node: Node, values: Values, source: Source): Exact {
  const { everlasting, switched } = readTime(node, values, source);
  const all = [...everlasting, ...switched.flatMap(({ modes }) => modes)];
  if (!all.every(({ c, a }) => Number.isFinite(c.re) && Number.isFinite(c.im) && Number.isFinite(a.re) && Number.isFinite(a.im))) {
    throw new EntryError('These numbers are too large to calculate with.');
  }
  const terms = switched.map((group) => groupTerms(group, source));
  return { everlasting, switched, pieces: terms.map(addFactored), terms: terms.flat() };
}

/** e^(at) on its own, kept finite. */
export const exponentialAt = (a: Complex, t: number): Complex => polar(boundedExp(a.re * t), a.im * t);
