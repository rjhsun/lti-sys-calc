/** Writes the partner of a signal from the table of Fourier pairs, such as sinc(t) and rect(ω/2). */
import { exp, magnitude, multiply, real, scale } from '../math/complex';
import type { Complex } from '../math/complex';
import type { Values } from '../math/exact';
import { call, complexPower, constant, lineOf, polyOf, power, product, simplify, substitute, sum } from '../math/numeric-expression';
import type { Expr } from '../math/numeric-expression';
import { knownTransform } from '../math/numeric-known';
import { distribute, isConstantZero } from '../math/numeric-shape';
import { takeImpulses } from '../math/numeric-signal';
import { entryNumber } from './format';
import type { Node } from './parse';

// Numbers

/** A positive number as LaTeX above and below a fraction bar. Nothing below means no bar. */
interface Amount {
  top: string;
  bottom: string;
}
const symbols: readonly [string, number][] = [['', 1], ['\\pi', Math.PI], ['\\sqrt{\\pi}', Math.sqrt(Math.PI)], ['\\sqrt{2\\pi}', Math.sqrt(2 * Math.PI)]];
const close = (a: number, b: number) => Math.abs(a - b) <= 1e-10 * Math.abs(b);
const isShort = (value: number) => value >= 0.001 && value < 10000 && close(value, Number(value.toPrecision(4)));
const isWhole = (value: number) => value > 1.5 && value < 10000 && close(value, Math.round(value));

/** Looks for a short multiple of π and its roots before it settles for digits. */
function amountOf(value: number, digits: number, fractions: boolean): Amount {
  for (const [symbol, size] of symbols) {
    const times = value / size;
    if (isWhole(1 / times) && (symbol || fractions)) return { top: symbol || '1', bottom: String(Math.round(1 / times)) };
    if (isShort(times)) return { top: symbol && close(times, 1) ? symbol : entryNumber(times) + symbol, bottom: '' };
  }
  for (const [symbol, size] of symbols.slice(1)) {
    const times = value * size;
    if (isWhole(1 / times)) return { top: '1', bottom: Math.round(1 / times) + symbol };
    if (isShort(times)) return { top: entryNumber(times), bottom: symbol };
  }
  return { top: entryNumber(value, digits), bottom: '' };
}

/** Puts pieces together without letting a command swallow the letter after it. */
const join = (...pieces: string[]) =>
  pieces.reduce((all, next) => all + (/\\[a-zA-Z]+$/.test(all) && /^[a-zA-Z]/.test(next) ? ' ' : '') + next, '');
const inParentheses = (text: string) => '\\left(' + text + '\\right)';
const barred = ({ top, bottom }: Amount) => bottom ? '\\frac{' + top + '}{' + bottom + '}' : top;
/** The amount times something. A lone 1 stays out. */
const times = ({ top, bottom }: Amount, text: string) => barred({ top: top === '1' ? text : join(top, text), bottom });

// Terms

/** c · e^(j·wave·x) · e^(decay·x) · u(±(x − at)) · factors / divisors */
interface Term {
  c: Complex;
  wave: number;
  decay: number;
  step: { at: number; side: number } | null;
  powers: string[];
  factors: string[];
  divisors: string[];
}

class Writer {
  private readonly x: string;
  private readonly digits: number;
  constructor(x: 't' | '\\omega', digits: number) {
    this.x = x;
    this.digits = digits;
  }

  private amount(value: number, fractions = true) { return amountOf(value, this.digits, fractions); }

  /** x − at */
  private shifted(at: number): string {
    return this.x + (at ? (at > 0 ? '-' : '+') + barred(this.amount(Math.abs(at), false)) : '');
  }
  /** The same for use beside a factor or a power. */
  private grouped(at: number) { return at ? inParentheses(this.shifted(at)) : this.x; }

  /** slope · (x − at) for a positive slope. */
  private line(slope: number, at: number): string {
    const amount = this.amount(slope);
    return times(amount, amount.top === '1' ? this.shifted(at) : this.grouped(at));
  }

  private named(name: string, argument: Expr): string | null {
    const line = lineOf(argument);
    // All three are even, so the sign of the slope does not matter.
    return line && '\\operatorname{' + name + '}' + inParentheses(this.line(Math.abs(line.slope), placeOf(line)));
  }

  term(e: Expr): Term | null {
    const term: Term = { c: real(1), wave: 0, decay: 0, step: null, powers: [], factors: [], divisors: [] };
    for (const part of e.kind === 'product' ? e.parts : [e]) if (!this.take(part, term)) return null;
    // Count the decay from the moment of the step.
    if (term.step) term.c = scale(term.c, Math.exp(term.decay * term.step.at));
    return term;
  }

  private take(part: Expr, term: Term): boolean {
    if (part.kind === 'constant') {
      term.c = multiply(term.c, part.value);
      return true;
    }
    if (part.kind === 'exp') return this.takeExponential(part.argument, term);
    if (part.kind === 'call' && part.name === 'u') {
      const line = lineOf(part.argument);
      if (!line || term.step) return false;
      term.step = { at: placeOf(line), side: Math.sign(line.slope) };
      return true;
    }
    if (part.kind === 'call' && ['sinc', 'rect', 'tri'].includes(part.name)) {
      const text = this.named(part.name, part.argument);
      if (text) term.factors.push(text);
      return text !== null;
    }
    if (part.kind === 'power' && part.base.kind === 'call' && part.base.name === 'sinc' && part.exponent === 2) {
      const text = this.named('sinc', part.base.argument);
      if (text) term.factors.push(inParentheses(text) + '^2');
      return text !== null;
    }
    return this.takePower(part.kind === 'power' ? part : { base: part, exponent: 1 }, term);
  }

  /** A power of x − at, or one over a square that never gets to zero. */
  private takePower({ base, exponent }: { base: Expr; exponent: number }, term: Term): boolean {
    const p = polyOf(base);
    if (!p || p.length < 2 || p.length > 3 || !Number.isInteger(exponent) || p.some(({ im }) => im !== 0)) return false;
    const lead = p[p.length - 1].re;
    term.c = multiply(term.c, complexPower(real(lead), exponent));
    const raised = Math.abs(exponent) === 1 ? '' : '^' + Math.abs(exponent);
    if (p.length === 2) {
      if (exponent < 0 || exponent > 9) return false;
      term.powers.push(this.grouped(clean(-p[0].re / lead)) + raised);
      return true;
    }
    const at = clean(-p[1].re / (2 * lead));
    const rest = p[0].re / lead - at * at;
    if (exponent > -1 || exponent < -9 || !(rest > 0)) return false;
    const square = this.grouped(at) + '^2+' + barred(this.amount(rest, false));
    term.divisors.push(raised ? inParentheses(square) + raised : square);
    return true;
  }

  private takeExponential(argument: Expr, term: Term): boolean {
    const p = polyOf(argument);
    if (!p || p.length > 3) return false;
    const [start, slope = real(0), bend = real(0)] = p;
    term.wave += slope.im;
    if (!bend.re && !bend.im) {
      term.decay += slope.re;
      term.c = multiply(term.c, exp(start));
      return true;
    }
    if (bend.im || bend.re > 0) return false;
    const at = clean(-slope.re / (2 * bend.re));
    term.c = multiply(term.c, exp({ re: start.re - bend.re * at * at, im: start.im }));
    term.factors.push('e^{-' + times(this.amount(-bend.re), this.grouped(at) + '^2') + '}');
    return true;
  }

  tone(wave: number, c: Complex): Term {
    return { c, wave, decay: 0, step: null, powers: [], factors: [], divisors: [] };
  }
  impulse(at: number, weight: Complex): Term {
    return { ...this.tone(0, weight), factors: ['\\delta' + inParentheses(this.shifted(at))] };
  }

  /** Two halves that fall off alike on both sides of a moment are one e^(−a|x|). */
  joinHalves(terms: readonly Term[]): Term[] {
    const left = [...terms];
    const found: Term[] = [];
    while (left.length) {
      const term = left.shift()!;
      const { step, decay } = term;
      const twin = step && decay * step.side < 0 ? left.findIndex((other) => other.step && close(other.step.at + 1, step.at + 1)
        && other.step.side === -step.side && close(other.decay, -decay) && isNear(other.c, term.c) && close(other.wave + 1, term.wave + 1)
        && sameText(other.powers, term.powers) && sameText(other.factors, term.factors) && sameText(other.divisors, term.divisors)) : -1;
      if (twin < 0 || !step) {
        found.push(term);
        continue;
      }
      left.splice(twin, 1);
      const distance = '\\left|' + this.shifted(step.at) + '\\right|';
      found.push({ ...term, step: null, decay: 0, factors: ['e^{-' + times(this.amount(Math.abs(decay)), distance) + '}', ...term.factors] });
    }
    return found;
  }

  /** The terms with a sign between them. */
  write(terms: readonly Term[]): string {
    const left = [...terms];
    let text = '';
    while (left.length) {
      const term = left.shift()!;
      let wave = '';
      let { c } = term;
      const partner = this.x === 't' && term.wave ? left.findIndex((other) => close(other.wave, -term.wave) && isNear(other.c, { re: c.re, im: -c.im })
        && close(other.decay + 1, term.decay + 1) && other.step?.at === term.step?.at && other.step?.side === term.step?.side
        && sameText(other.powers, term.powers) && sameText(other.factors, term.factors) && sameText(other.divisors, term.divisors)) : -1;
      if (partner >= 0) {
        left.splice(partner, 1);
        [wave, c] = this.cosine(term.wave > 0 ? c : { re: c.re, im: -c.im }, Math.abs(term.wave));
      } else if (term.wave) wave = 'e^{' + (term.wave < 0 ? '-' : '') + times(this.amount(Math.abs(term.wave), false), join('j', this.x)) + '}';
      const { negative, text: next } = this.whole(term, c, wave);
      text += (negative ? '-' : text ? '+' : '') + next;
    }
    return text || '0';
  }

  /** c·e^(jωt) and its mirror image add up to one cosine. */
  private cosine(c: Complex, frequency: number): [string, Complex] {
    const size = 2 * magnitude(c);
    const angle = Math.atan2(c.im, c.re);
    const argument = this.line(frequency, 0);
    const quarters = angle / (Math.PI / 2);
    if (Math.abs(quarters - Math.round(quarters)) < 1e-9) {
      const quarter = Math.round(quarters);
      const isSine = Math.abs(quarter) === 1;
      return [(isSine ? '\\sin' : '\\cos') + inParentheses(argument), real(quarter === 1 || Math.abs(quarter) === 2 ? -size : size)];
    }
    return ['\\cos' + inParentheses(argument + (angle < 0 ? '-' : '+') + barred(this.amount(Math.abs(angle)))), real(size)];
  }

  private whole({ decay, step, powers, factors, divisors }: Term, c: Complex, wave: string): { negative: boolean; text: string } {
    const size = magnitude(c);
    const [re, im] = [c.re, c.im].map((value) => Math.abs(value) <= 1e-9 * size ? 0 : value);
    let amount: Amount;
    if (re && im) {
      const imaginary = entryNumber(Math.abs(im), this.digits);
      amount = { top: inParentheses(entryNumber(re, this.digits) + (im < 0 ? '-' : '+') + join(imaginary, 'j')), bottom: '' };
    } else {
      amount = this.amount(Math.abs(re || im), false);
      if (im) amount.top = amount.top === '1' ? 'j' : join(amount.top, 'j');
    }
    const fall = decay ? 'e^{' + (decay < 0 ? '-' : '') + times(this.amount(Math.abs(decay), false), this.grouped(step?.at ?? 0)) + '}' : '';
    const switched = step ? 'u' + inParentheses(step.side > 0 ? this.shifted(step.at) : '-' + this.grouped(step.at)) : '';
    const rest = join(...powers, fall, ...factors.filter((text) => text.startsWith('e^')), wave, ...factors.filter((text) => !text.startsWith('e^')), switched);
    const negative = re && im ? false : (re || im) < 0;
    if (divisors.length) {
      const alone = divisors.length === 1 && !amount.bottom;
      const bottom = join(amount.bottom, ...divisors.map((text) => alone ? text : inParentheses(text)));
      return { negative, text: join(barred({ top: amount.top, bottom }), rest) };
    }
    return { negative, text: amount.top === '1' && !amount.bottom && rest ? rest : join(barred(amount), rest) };
  }
}

const clean = (value: number) => Math.abs(value) < 1e-12 ? 0 : value;
/** Where a line crosses zero. */
const placeOf = ({ slope, shift }: { slope: number; shift: number }) => clean(-shift / slope);
const sameText = (a: readonly string[], b: readonly string[]) => a.join() === b.join();
const isNear = (a: Complex, b: Complex) => Math.hypot(a.re - b.re, a.im - b.im) <= 1e-9 * magnitude(b);

/** Reads sin(kx)/x as k·sinc(kx), and the same for squares. */
function withSinc(e: Expr): Expr {
  if (e.kind === 'sum') return sum(e.parts.map(withSinc));
  if (e.kind !== 'product') return e;
  for (const swing of e.parts) {
    const [base, exponent] = swing.kind === 'power' ? [swing.base, swing.exponent] : [swing, 1];
    if (base.kind !== 'call' || base.name !== 'sin' || (exponent !== 1 && exponent !== 2)) continue;
    const line = lineOf(base.argument);
    if (!line) continue;
    for (const below of e.parts) {
      const root = below.kind === 'power' && below.exponent === -exponent ? lineOf(below.base) : null;
      if (!root) continue;
      const at = placeOf(root);
      const phase = line.slope * at + line.shift;
      if (Math.abs(Math.sin(phase)) > 1e-9) continue;
      const sinc = call('sinc', sum([product([constant(line.slope), { kind: 'variable' }]), constant(clean(-line.slope * at))]));
      const gain = Math.round(Math.cos(phase)) * line.slope / root.slope;
      return withSinc(product([constant(gain ** exponent), power(sinc, exponent), ...e.parts.filter((part) => part !== swing && part !== below)]));
    }
  }
  return e;
}

/** The same signal in the other variable, or null when the table does not have it. */
export function partnerLatex(node: Node, values: Values, from: 'time' | 'omega', digits: number): string | null {
  const { smooth, impulses } = takeImpulses(simplify(node, values, from === 'time' ? 't' : '\\omega'));
  const known = isConstantZero(smooth) ? { density: smooth, spikes: [] } : knownTransform(withSinc(smooth), from === 'omega');
  if (!known || known.spikes.some(({ order }) => order > 0)) return null;
  // The way back is the same integral with t reversed, over 2π.
  const [sign, gain] = from === 'time' ? [1, 1] : [-1, 1 / (2 * Math.PI)];
  const density = distribute(product([constant(gain), substitute(known.density, sign, 0)]));
  const writer = new Writer(from === 'time' ? '\\omega' : 't', digits);
  const parts = density.kind === 'sum' ? density.parts : [density];
  const terms = parts.map((part) => writer.term(part));
  if (!terms.every((term) => term !== null)) return null;
  const spikes = known.spikes.map(({ at, weight }) => writer.impulse(sign * at, scale(weight, gain)));
  const waves = impulses.map(({ at, weight }) => writer.tone(-sign * at, scale(weight, gain)));
  const joined = writer.joinHalves([...terms, ...spikes, ...waves].filter(({ c }) => c.re || c.im));
  return joined.length > 6 ? null : writer.write(joined);
}
