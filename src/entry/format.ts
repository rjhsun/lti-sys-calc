/** Writes numbers and formulas for readouts, axis labels and the entry fields. */
import { multiply } from '../math/complex';
import type { Complex } from '../math/complex';
import type { Factored, Mode } from '../math/rational';
import type { SpectralLine, TimeFormula } from '../model';

const minus = '−';
const prefixNames: Record<number, string> = { [-12]: 'p', [-9]: 'n', [-6]: 'μ', [-3]: 'm', 3: 'k', 6: 'M', 9: 'G', 12: 'T' };
const raised: Record<string, string> = {
  '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹',
};
/** Anything smaller is what rounding leaves behind. */
const noise = 1e-16;

const round = (value: number, digits: number) => Number(value.toPrecision(digits));
/** Removes the error that scaling by a power of ten brings in. */
const tidy = (value: number) => String(round(value, 12));
/** The power of ten of a positive number, free of logarithm error. */
const decade = (value: number) => Number(value.toExponential().split('e')[1]);
const power = (exponent: number) => Number('1e' + exponent);

const superscript = (value: number) => Array.from(String(value), (letter) => raised[letter]).join('');

function scientificText(size: number): string {
  const [mantissa, exponent] = size.toExponential().split('e');
  return mantissa + ' × 10' + superscript(Number(exponent));
}

export function numberText(value: number, digits = 3): string {
  if (Number.isNaN(value)) return 'undefined';
  const sign = value < 0 ? minus : '';
  if (!Number.isFinite(value)) return sign + '∞';
  if (Math.abs(value) < noise) return '0';
  const size = round(Math.abs(value), digits);
  if (size >= 0.01 && size < 1000) return sign + tidy(size);
  const exponent = 3 * Math.floor(decade(size) / 3);
  const prefix = prefixNames[exponent];
  if (!prefix) return sign + scientificText(size);
  return sign + tidy(size / power(exponent)) + ' ' + prefix;
}

const distance = (a: Complex, b: Complex) => Math.hypot(a.re - b.re, a.im - b.im);
const conjugate = ({ re, im }: Complex): Complex => ({ re, im: -im });

/** Equal but for rounding. The floor allows for noise that comes from a larger number nearby. */
const sameValue = (a: Complex, b: Complex, floor = 0) =>
  distance(a, b) <= 1e-9 * Math.max(Math.hypot(a.re, a.im), Math.hypot(b.re, b.im)) + floor;

/** Formulas start at 3 digits and go up only to tell close values apart. */
const fewestDigits = 3;
const mostDigits = 7;

/** Sets a part to zero when it is only rounding noise beside the other. */
function cleanRoot({ re, im }: Complex): Complex {
  const limit = Math.max(noise, 1e-9 * Math.hypot(re, im));
  return { re: Math.abs(re) < limit ? 0 : re, im: Math.abs(im) < limit ? 0 : im };
}

/** |im| followed by j, with a lone j for one. */
function imaginaryText(im: number, digits: number): string {
  const size = numberText(Math.abs(im), digits);
  return size === '1' ? 'j' : size + 'j';
}

export function rootText(z: Complex, digits = 3): string {
  const { re, im } = cleanRoot(z);
  if (!im) return numberText(re, digits);
  const sign = im < 0 ? minus : '';
  if (!re) return sign + imaginaryText(im, digits);
  return numberText(re, digits) + (im < 0 ? ' − ' : ' + ') + imaginaryText(im, digits);
}

function pairText(z: Complex, digits: number): string {
  const { re, im } = cleanRoot(z);
  return re ? numberText(re, digits) + ' ± ' + imaginaryText(im, digits) : '±' + imaginaryText(im, digits);
}

const repeated = (text: string, count: number) =>
  count < 2 ? text : text + (count === 2 ? ' (twice)' : ' (' + count + ' times)');

export function rootsText(roots: readonly Complex[]): string {
  const groups: { root: Complex; count: number }[] = [];
  for (const root of roots) {
    const group = groups.find((other) => sameValue(other.root, root, noise));
    if (group) group.count += 1;
    else groups.push({ root, count: 1 });
  }
  let digits = fewestDigits;
  const blurred = () => new Set(groups.map(({ root }) => rootText(root, digits))).size < groups.length;
  while (digits < mostDigits && blurred()) digits += 1;

  const parts: string[] = [];
  for (const group of groups) {
    if (!group.count) continue;
    const { re, im } = cleanRoot(group.root);
    const limit = 1e-6 * Math.hypot(re, im);
    const mirror = im
      ? groups.find((other) => other !== group && other.count && distance(other.root, conjugate(group.root)) <= limit)
      : undefined;
    if (mirror) {
      const pairs = Math.min(group.count, mirror.count);
      parts.push(repeated(pairText(group.root, digits), pairs));
      group.count -= pairs;
      mirror.count -= pairs;
    }
    if (group.count) parts.push(repeated(rootText(group.root, digits), group.count));
    group.count = 0;
  }
  const last = parts.pop();
  if (last === undefined) return '';
  return parts.length ? parts.join(', ') + ' and ' + last : last;
}

export interface Tick {
  value: number;
  label: string;
}

/** The multiples of a step that fall inside the interval. */
function multiples(lo: number, hi: number, step: number): number[] {
  const first = Math.ceil(lo / step - 1e-9);
  const last = Math.floor(hi / step + 1e-9);
  const length = Math.max(0, Math.min(last - first + 1, 100));
  return Array.from({ length }, (_, i) => round((first + i) * step, 12) || 0);
}

function tickValues(lo: number, hi: number, count: number): number[] {
  const wanted = Math.min(5, Math.max(3, Math.round(count)));
  const top = decade(hi - lo);
  // The steps 2.5 and 4 serve only where 1, 2 and 5 cannot give 3 to 5 ticks.
  for (const leads of [[1, 2, 5], [2.5, 4]]) {
    let best: number[] | null = null;
    for (let exponent = top - 2; exponent <= top + 1; exponent += 1) {
      for (const lead of leads) {
        const found = multiples(lo, hi, lead * power(exponent));
        if (found.length < 3 || found.length > 5) continue;
        if (!best || Math.abs(found.length - wanted) < Math.abs(best.length - wanted)) best = found;
      }
    }
    if (best) return best;
  }
  return [lo, (lo + hi) / 2, hi];
}

export function axisTicks(lo: number, hi: number, count: number): Tick[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [];
  const [low, high] = lo <= hi ? [lo, hi] : [hi, lo];
  if (high - low <= 1e-12 * Math.max(Math.abs(low), Math.abs(high))) return [{ value: low, label: numberText(low) }];
  const values = tickValues(low, high, count);
  const largest = Math.max(...values.map(Math.abs));
  const exponent = largest >= 1000 || largest < 0.01 ? 3 * Math.floor(decade(largest) / 3) : 0;
  const prefix = prefixNames[exponent];
  const suffix = !exponent ? '' : prefix ? ' ' + prefix : ' × 10' + superscript(exponent);
  return values.map((value) => {
    if (!value) return { value, label: '0' };
    const size = tidy(Math.abs(value) / power(exponent));
    return { value, label: (value < 0 ? minus : '') + size + suffix };
  });
}

/** entry: LaTeX for the parser to read back. display: LaTeX to look at. */
type Style = 'entry' | 'display';

const entryPrefixes: Record<number, string> = {
  [-12]: '\\mathrm{p}', [-9]: '\\mathrm{n}', [-6]: '\\mu', [-3]: '\\mathrm{m}',
  3: '\\mathrm{k}', 6: '\\mathrm{M}', 9: '\\mathrm{G}', 12: '\\mathrm{T}',
};

/** Puts pieces of LaTeX together without letting a command swallow the letter after it. */
function join(...pieces: string[]): string {
  return pieces.reduce((all, next) => all + (/\\[a-zA-Z]+$/.test(all) && /^[a-zA-Z]/.test(next) ? ' ' : '') + next, '');
}

/** A positive number. */
function sizeLatex(value: number, digits: number, style: Style): string {
  const size = round(value, digits);
  const [low, high] = [0.001, 10000];
  if (size >= low && size < high) return tidy(size);
  if (style === 'entry') {
    const exponent = 3 * Math.floor(decade(size) / 3);
    const prefix = entryPrefixes[exponent];
    if (prefix) return tidy(size / power(exponent)) + prefix;
  }
  const [mantissa, exponent] = size.toExponential().split('e');
  const tens = '10^{' + Number(exponent) + '}';
  return mantissa === '1' ? tens : mantissa + (style === 'entry' ? '\\cdot' : '\\times') + tens;
}

export function entryNumber(value: number, digits = 4): string {
  if (!value) return '0';
  return (value < 0 ? '-' : '') + sizeLatex(Math.abs(value), digits, 'entry');
}

/** Sets a part to zero when it is only rounding noise beside the other. */
function relativeClean({ re, im }: Complex): Complex {
  const limit = 1e-9 * Math.hypot(re, im);
  return { re: Math.abs(re) <= limit ? 0 : re, im: Math.abs(im) <= limit ? 0 : im };
}

/** The j part of a number, without its sign. */
function imaginaryLatex(im: number, digits: number, style: Style): string {
  const size = sizeLatex(Math.abs(im), digits, style);
  return size === '1' ? 'j' : join(size, 'j');
}

/** A sign to be merged with what stands before, and the rest. */
interface Signed {
  negative: boolean;
  text: string;
}

function complexLatex(z: Complex, digits: number, style: Style): Signed {
  const { re, im } = relativeClean(z);
  if (!im) return { negative: re < 0, text: re ? sizeLatex(Math.abs(re), digits, style) : '0' };
  if (!re) return { negative: im < 0, text: imaginaryLatex(im, digits, style) };
  const first = (re < 0 ? '-' : '') + sizeLatex(Math.abs(re), digits, style);
  const second = (im < 0 ? '-' : '+') + imaginaryLatex(im, digits, style);
  return { negative: false, text: '\\left(' + first + second + '\\right)' };
}

const signedSum = (terms: readonly Signed[]) =>
  terms.map(({ negative, text }, i) => (negative ? '-' : i ? '+' : '') + text).join('');

const raise = (n: number) => (n === 1 ? '' : n < 10 ? '^' + n : '^{' + n + '}');

/** Notes what each printed number stands for, to catch different values that print alike. */
class Printed {
  private readonly seen = new Map<string, Complex>();
  blurred = false;

  note(text: string, value: Complex, floor = 0): void {
    const before = this.seen.get(text);
    if (!before) this.seen.set(text, value);
    else if (!sameValue(before, value, floor)) this.blurred = true;
  }
}

/** True when two amounts that nearly cancel would print as exact opposites. */
function hidesRemainder(x: Complex, y: Complex, digits: number): boolean {
  const [first, second] = [Math.hypot(x.re, x.im), Math.hypot(y.re, y.im)];
  const size = Math.max(first, second);
  const rest = Math.hypot(x.re + y.re, x.im + y.im);
  if (rest > 0.01 * size || rest <= 1e-9 * size) return false;
  if (round(first, digits) !== round(second, digits)) return false;
  const turn = Math.abs(Math.atan2(x.im * y.re - x.re * y.im, -(x.re * y.re + x.im * y.im))) * 180 / Math.PI;
  return turn < 0.05 * power(fewestDigits - digits);
}

interface Attempt {
  text: string | null;
  /** Rates, frequencies, delays or roots that differ print alike. */
  blurredRates: boolean;
  blurredAmplitudes: boolean;
}

/** Writes with more digits until nothing that differs prints alike. */
function legible(write: (rate: number, amplitude: number) => Attempt): string | null {
  let rate = fewestDigits;
  let amplitude = fewestDigits;
  while (rate <= mostDigits && amplitude <= mostDigits) {
    const { text, blurredRates, blurredAmplitudes } = write(rate, amplitude);
    if (!blurredRates && !blurredAmplitudes) return text;
    if (blurredRates) rate += 1;
    if (blurredAmplitudes) amplitude += 1;
  }
  return null;
}

/** Takes the partner of a complex root out of the list. */
function takePartner(waiting: Complex[], root: Complex): boolean {
  const mirror = conjugate(root);
  const limit = 1e-6 * Math.hypot(root.re, root.im);
  const found = waiting.findIndex((other) => distance(other, mirror) <= limit);
  if (found < 0) return false;
  waiting.splice(found, 1);
  return true;
}

export function entryRoots(roots: readonly Complex[], digits = 4): string {
  const waiting = roots.map(relativeClean);
  const entries: string[] = [];
  while (waiting.length) {
    const { re, im } = waiting.shift()!;
    const real = re ? entryNumber(re, digits) : '';
    if (!im) entries.push(real || '0');
    else if (takePartner(waiting, { re, im })) entries.push(join(real, '\\pm', imaginaryLatex(im, digits, 'entry')));
    else entries.push(real + (im < 0 ? '-' : real ? '+' : '') + imaginaryLatex(im, digits, 'entry'));
  }
  return entries.join(',');
}

interface Factor {
  text: string;
  power: number;
  /** Reads as one thing without parentheses. */
  bare: boolean;
}

/** One factor for each real root, conjugate pair or root at zero. Equal ones gather into powers. */
function factorsOf(
  roots: readonly Complex[], variable: 's' | 'jω', digits: number, style: Style, printed?: Printed,
): Factor[] {
  const x = variable === 's' ? 's' : 'j\\omega';
  const square = variable === 's' ? 's^2' : '\\left(j\\omega\\right)^2';
  const found = new Map<string, Factor>();
  const put = (text: string, bare: boolean) => {
    const factor = found.get(text);
    if (factor) factor.power += 1;
    else found.set(text, { text, bare, power: 1 });
  };
  const size = (value: number) => sizeLatex(Math.abs(value), digits, style);
  const times = (value: number) => {
    const text = size(value);
    return (value < 0 ? '-' : '+') + (text === '1' ? x : join(text, x));
  };
  const constant = (value: number) => (value < 0 ? '-' : '+') + size(value);

  const waiting = roots.map(relativeClean);
  // Roots at zero go in front.
  for (const { re, im } of waiting) if (!re && !im) put(x, variable === 's');
  const rest = waiting.filter(({ re, im }) => re || im);
  while (rest.length) {
    const { re, im } = rest.shift()!;
    const paired = im !== 0 && takePartner(rest, { re, im });
    let text: string;
    if (!im) text = x + constant(-re);
    else if (paired) text = square + (re ? times(-2 * re) : '') + constant(re * re + im * im);
    else text = x + (re ? constant(-re) : '') + (im > 0 ? '-' : '+') + imaginaryLatex(im, digits, style);
    put(text, false);
    printed?.note(text, { re, im: paired ? Math.abs(im) : im });
    // A pair must not read as a repeated real root.
    if (printed && paired && re && round(re * re + im * im, digits) === round(re * re, digits)) printed.blurred = true;
  }
  return [...found.values()];
}

const wrapped = ({ text, power, bare }: Factor) =>
  (bare && (power === 1 || text === 's') ? text : '\\left(' + text + '\\right)') + raise(power);

/** A product of factors after a number. A lone factor drops its parentheses where that is safe. */
function productLatex(lead: string, factors: readonly Factor[], loose: boolean): string {
  if (!factors.length) return lead || '1';
  if (!lead && loose && factors.length === 1 && factors[0].power === 1) return factors[0].text;
  return join(lead, ...factors.map(wrapped));
}

/** The size of a rate, frequency or delay, noted so that different ones cannot print alike. */
function markedSize(kind: string, value: number, digits: number, { printed, style }: Writing, floor = 0): string {
  const size = sizeLatex(Math.abs(value), digits, style);
  printed.note(kind + Math.sign(value) + size, { re: value, im: 0 }, floor);
  return size;
}

function delayLatex(delay: number, variable: 's' | 'jω', digits: number, style: Style, printed?: Printed): string {
  if (!delay) return '';
  const size = sizeLatex(Math.abs(delay), digits, style);
  printed?.note('delay' + Math.sign(delay) + size, { re: delay, im: 0 });
  const x = variable === 's' ? 's' : 'j\\omega';
  return 'e^{' + (delay > 0 ? '-' : '') + (size === '1' ? x : join(size, x)) + '}';
}

interface FractionOptions {
  variable: 's' | 'jω';
  digits: number;
  gainDigits: number;
  style: Style;
  /** The term stands by itself, so its sign can sit on the numerator. */
  alone: boolean;
  printed?: Printed;
}

function fractionLatex(system: Factored, options: FractionOptions): Signed {
  const { variable, digits, gainDigits, style, alone, printed } = options;
  const gain = complexLatex(system.gain, gainDigits, style);
  if (gain.text === '0') return { negative: false, text: '0' };
  const lead = gain.text === '1' ? '' : gain.text;
  const delay = delayLatex(system.delay, variable, digits, style, printed);
  const zeros = factorsOf(system.zeros, variable, digits, style, printed);
  const poles = factorsOf(system.poles.map(({ at }) => at), variable, digits, style, printed);

  if (!poles.length) {
    const loose = alone && !gain.negative && !lead && !delay;
    const product = zeros.length ? productLatex('', zeros, loose) : '';
    return { negative: gain.negative, text: join(lead, delay, product) || '1' };
  }
  const inside = alone && gain.negative;
  const top = (inside ? '-' : '') + productLatex(lead, zeros, !inside);
  const text = delay + '\\frac{' + top + '}{' + productLatex('', poles, true) + '}';
  return { negative: gain.negative && !inside, text };
}

export function entryLatex(system: Factored, digits = 4): string {
  const options: FractionOptions = { variable: 's', digits, gainDigits: digits, style: 'entry', alone: true };
  return signedSum([fractionLatex(system, options)]);
}

/** A transform for the entry field. */
export function transformEntry(pieces: readonly Factored[], variable: 's' | 'jω', digits: number): string | null {
  const present = pieces.filter(({ gain }) => gain.re || gain.im);
  if (present.length > 4) return null;
  const options: FractionOptions = { variable, digits, gainDigits: digits, style: 'entry', alone: present.length === 1 };
  return signedSum(present.map((piece) => fractionLatex(piece, options))) || '0';
}

export function transformLatex(pieces: readonly Factored[], variable: 's' | 'jω' = 's'): string | null {
  const present = pieces.filter(({ gain }) => gain.re || gain.im);
  if (present.length > 4) return null;
  if (!present.length) return '0';
  return legible((digits, gainDigits) => {
    const printed = new Printed();
    const options: FractionOptions = { variable, digits, gainDigits, style: 'display', alone: present.length === 1, printed };
    const text = signedSum(present.map((piece) => fractionLatex(piece, options)));
    const blurredAmplitudes = present.some((piece, i) => present.slice(i + 1).some((other) =>
      sameValue({ re: piece.delay, im: 0 }, { re: other.delay, im: 0 }) && hidesRemainder(piece.gain, other.gain, gainDigits)));
    return { text, blurredRates: printed.blurred, blurredAmplitudes };
  });
}

/** What one attempt at y(t) is written with. */
interface Writing {
  /** Digits for rates, frequencies and delays. */
  rate: number;
  /** Digits for amplitudes and phases. */
  amplitude: number;
  printed: Printed;
  blurredAmplitudes: boolean;
  style: Style;
}

/** Adds up modes that share their exponent and power of t. */
function mergeModes(modes: readonly Mode[]): Mode[] {
  const merged: Mode[] = [];
  for (const mode of modes) {
    const a = relativeClean(mode.a);
    const same = merged.find((other) => other.n === mode.n && distance(other.a, a) <= 1e-7 * Math.hypot(a.re, a.im));
    if (same) same.c = { re: same.c.re + mode.c.re, im: same.c.im + mode.c.im };
    else merged.push({ ...mode, a });
  }
  return merged;
}

/** t, or t − delay. The wrapped form is for use inside a product. */
function timeLatex(delay: number, writing: Writing): { plain: string; wrapped: string } {
  if (!delay) return { plain: 't', wrapped: 't' };
  const plain = 't' + (delay > 0 ? '-' : '+') + markedSize('delay', delay, writing.rate, writing);
  return { plain, wrapped: '\\left(' + plain + '\\right)' };
}

/** A decay rate or a frequency times the time. */
function scaledTime(kind: string, factor: number, delay: number, writing: Writing, floor: number): string {
  const size = markedSize(kind, factor, writing.rate, writing, floor);
  return join(size === '1' ? '' : size, timeLatex(delay, writing).wrapped);
}

/** Rounding noise in one part of an exponent grows with the size of the whole. */
const noiseFloor = ({ re, im }: Complex) => 1e-12 * Math.hypot(re, im);

/** A phase without its sign. Entries take radians, with the common angles as fractions of π. */
function phaseLatex(degrees: number, digits: number, style: Style): string {
  if (style === 'display') return sizeLatex(degrees, digits, style) + '^\\circ';
  for (const part of [2, 3, 4, 6]) {
    const times = Math.round(degrees * part / 180);
    if (times && Math.abs(degrees - times * 180 / part) < 1e-9) return '\\frac{' + (times === 1 ? '' : times) + '\\pi}{' + part + '}';
  }
  return sizeLatex(degrees * Math.PI / 180, digits, style);
}

/** 2·|c|·cos(ωt + angle of c), which is what a conjugate pair adds up to. */
function wave(c: Complex, a: Complex, delay: number, writing: Writing): { negative: boolean; text: string } {
  const angle = Math.atan2(c.im, c.re) * 180 / Math.PI;
  // A transient reads best with a small phase and a sign. A lasting tone keeps its phase, since that is the lag to read off.
  const flipped = a.re !== 0 && Math.abs(angle) > 90.05;
  const degrees = flipped ? angle - 180 * Math.sign(angle) : angle;
  // Phases that round to a multiple of 90° change the function or the sign instead.
  const within = 0.05 * power(fewestDigits - writing.amplitude);
  const near = (target: number) => Math.abs(degrees - target) < within;
  const quarter = near(90) || near(-90);
  const half = near(180) || near(-180);
  const negative = (half || near(90)) !== flipped;
  const phase = quarter || half || near(0)
    ? ''
    : (degrees < 0 ? '-' : '+') + phaseLatex(Math.abs(degrees), writing.amplitude, writing.style);
  const scaled = scaledTime('frequency', a.im, delay, writing, noiseFloor(a));
  const time = timeLatex(delay, writing);
  const argument = scaled === time.wrapped && !phase ? time.plain : scaled + phase;
  return { negative, text: (quarter ? '\\sin' : '\\cos') + '\\left(' + argument + '\\right)' };
}

/** e^(at), with the oscillation left in for a mode that has no partner. */
function exponential(a: Complex, delay: number, writing: Writing): string {
  const { re, im } = a;
  if (!re && !im) return '';
  const floor = noiseFloor(a);
  const sign = (value: number) => (value < 0 ? '-' : '');
  if (!im) return 'e^{' + sign(re) + scaledTime('decay', re, delay, writing, floor) + '}';
  if (!re) return 'e^{' + sign(im) + join('j', scaledTime('frequency', im, delay, writing, floor)) + '}';
  markedSize('decay', re, writing.rate, writing, floor);
  markedSize('frequency', im, writing.rate, writing, floor);
  return 'e^{' + complexLatex(a, writing.rate, writing.style).text + timeLatex(delay, writing).wrapped + '}';
}

/** What a term adds up, kept to find the ones that nearly cancel. */
interface Share {
  amplitude: Complex;
  a: Complex;
  n: number;
  paired: boolean;
}

function hasHiddenRemainder(shares: readonly Share[], digits: number): boolean {
  return shares.some((first, i) => shares.slice(i + 1).some((second) => {
    const size = Math.max(Math.hypot(first.a.re, first.a.im), Math.hypot(second.a.re, second.a.im));
    return first.n === second.n && first.paired === second.paired && distance(first.a, second.a) <= 0.01 * size
      && hidesRemainder(first.amplitude, second.amplitude, digits);
  }));
}

/** An empty text stands for 1. */
function modeTerms(modes: readonly Mode[], delay: number, writing: Writing): Signed[] {
  const waiting = [...modes];
  const terms: Signed[] = [];
  const shares: Share[] = [];
  while (waiting.length) {
    let mode = waiting.shift()!;
    const size = Math.hypot(mode.c.re, mode.c.im);
    const partner = mode.a.im ? waiting.findIndex((other) => other.n === mode.n
      && distance(other.a, conjugate(mode.a)) <= 1e-7 * Math.hypot(mode.a.re, mode.a.im)
      && distance(other.c, conjugate(mode.c)) <= 1e-6 * size) : -1;
    const t = mode.n ? timeLatex(delay, writing).wrapped + raise(mode.n) : '';
    if (partner >= 0) {
      const other = waiting.splice(partner, 1)[0];
      if (mode.a.im < 0) mode = other;
      const amplitude = sizeLatex(2 * size, writing.amplitude, writing.style);
      const { negative, text } = wave(mode.c, mode.a, delay, writing);
      const { re } = mode.a;
      const decay = re ? 'e^{' + (re < 0 ? '-' : '') + scaledTime('decay', re, delay, writing, noiseFloor(mode.a)) + '}' : '';
      terms.push({ negative, text: join(amplitude === '1' ? '' : amplitude, t, decay, text) });
      shares.push({ amplitude: { re: 2 * mode.c.re, im: 2 * mode.c.im }, a: mode.a, n: mode.n, paired: true });
    } else {
      const c = complexLatex(mode.c, writing.amplitude, writing.style);
      terms.push({ negative: c.negative, text: join(c.text === '1' ? '' : c.text, t, exponential(mode.a, delay, writing)) });
      shares.push({ amplitude: mode.c, a: mode.a, n: mode.n, paired: false });
    }
  }
  if (hasHiddenRemainder(shares, writing.amplitude)) writing.blurredAmplitudes = true;
  return terms;
}

interface Weight {
  weight: Complex;
  order: number;
}

function impulseTerms(weights: readonly Weight[], delay: number, writing: Writing): Signed[] {
  return weights.map(({ weight, order }) => {
    const c = complexLatex(weight, writing.amplitude, writing.style);
    const delta = '\\delta' + (order < 3 ? '\'\''.slice(0, order) : '^{(' + order + ')}');
    const text = (c.text === '1' ? '' : c.text) + delta + '\\left(' + timeLatex(delay, writing).plain + '\\right)';
    return { negative: c.negative, text };
  });
}

/** Puts switched parts with the same delay together, earliest first. */
function groupByDelay(parts: TimeFormula['switched']) {
  const groups: { delay: number; modes: Mode[]; impulses: Complex[] }[] = [];
  for (const { delay, modes, impulses } of [...parts].sort((a, b) => a.delay - b.delay)) {
    let group = groups[groups.length - 1];
    if (!group || Math.abs(delay - group.delay) > 1e-9 * Math.abs(delay)) {
      group = { delay, modes: [], impulses: [] };
      groups.push(group);
    }
    group.modes.push(...modes);
    impulses.forEach((weight, i) => {
      const before = group.impulses[i] ?? { re: 0, im: 0 };
      group.impulses[i] = { re: before.re + weight.re, im: before.im + weight.im };
    });
  }
  return groups;
}

const orOne = (term: Signed): Signed => ({ ...term, text: term.text || '1' });

/** Terms that are switched by one step function. Several share a bracket. */
function stepped(terms: readonly Signed[], argument: string, style: Style): Signed {
  const step = 'u\\left(' + argument + '\\right)';
  if (terms.length === 1) return { negative: terms[0].negative, text: join(terms[0].text, step) };
  const [open, close] = style === 'entry' ? '()' : '[]';
  return { negative: false, text: '\\left' + open + signedSum(terms.map(orOne)) + '\\right' + close + step };
}

const sameExponent = (a: Complex, b: Complex) => distance(a, b) <= 1e-7 * Math.hypot(a.re, a.im);

/** Coefficients, by power of t − to, of c·(t − from)ⁿ·e^(a(t − from)) written around another moment. */
function movedCoefficients({ n, a }: Mode, c: Complex, from: number, to: number): Complex[] {
  const shift = to - from;
  const size = Math.exp(a.re * shift);
  const turned = multiply(c, { re: size * Math.cos(a.im * shift), im: size * Math.sin(a.im * shift) });
  let binomial = 1;
  const found: Complex[] = [];
  for (let k = 0; k <= n; k += 1) {
    const factor = binomial * shift ** k;
    found[n - k] = { re: factor * turned.re, im: factor * turned.im };
    binomial = binomial * (n - k) / (k + 1);
  }
  return found;
}

function addInto(sums: Complex[], values: readonly Complex[]): void {
  values.forEach((value, i) => {
    const before = sums[i] ?? { re: 0, im: 0 };
    sums[i] = { re: before.re + value.re, im: before.im + value.im };
  });
}

interface Group {
  delay: number;
  modes: Mode[];
  impulses: Weight[];
}

/** Everlasting modes that a switched part ends for good at one moment. */
interface Ending {
  delay: number;
  modes: Mode[];
}

/** Takes out each everlasting mode that is canceled exactly, so that it can be written as ending there. */
function takeEndings(lasting: readonly Mode[], groups: readonly Group[]): { lasting: Mode[]; groups: Group[]; endings: Ending[] } {
  let remaining = [...lasting];
  const endings: Ending[] = [];
  const left = groups.map((group) => {
    let modes = group.modes;
    const ended: Mode[] = [];
    for (const { a } of remaining) {
      if (ended.some((mode) => sameExponent(mode.a, a))) continue;
      const alike = remaining.filter((mode) => sameExponent(mode.a, a));
      const before: Complex[] = [];
      for (const mode of alike) addInto(before, movedCoefficients(mode, mode.c, 0, group.delay));
      const opposite = modes.filter((mode) => sameExponent(mode.a, a) && mode.n < before.length);
      const cancels = before.every((_, n) => {
        const value = before[n] ?? { re: 0, im: 0 };
        const other = opposite.find((mode) => mode.n === n)?.c ?? { re: 0, im: 0 };
        return sameValue(value, { re: -other.re, im: -other.im });
      });
      // The array has holes where no power reaches, and nothing may stand against those.
      if (!cancels || opposite.some((mode) => !before[mode.n])) continue;
      ended.push(...alike);
      modes = modes.filter((mode) => !opposite.includes(mode));
    }
    if (ended.length) {
      remaining = remaining.filter((mode) => !ended.includes(mode));
      endings.push({ delay: group.delay, modes: ended });
    }
    return { ...group, modes };
  });
  return { lasting: remaining, groups: left, endings };
}

/** A coefficient as it comes out of the rounding on the page. */
function roundedCoefficient(c: Complex, a: Complex, digits: number): Complex {
  if (!a.im) return { re: round(c.re, digits), im: round(c.im, digits) };
  const degrees = Math.atan2(c.im, c.re) * 180 / Math.PI;
  const turn = a.re && Math.abs(degrees) > 90.05 ? 180 * Math.sign(degrees) : 0;
  const angle = (round(degrees - turn, digits) + turn) * Math.PI / 180;
  const size = round(2 * Math.hypot(c.re, c.im), digits) / 2;
  return { re: size * Math.cos(angle), im: size * Math.sin(angle) };
}

/**
 * A growing mode magnifies any error. True when the rounded terms in force at some time
 * add up to something else than the exact ones, above all to a trace where nothing remains.
 */
function roundingGrows(lasting: readonly Mode[], groups: readonly Group[], digits: number): boolean {
  const totals: { a: Complex; exact: Complex[]; shown: Complex[]; size: number }[] = [];
  const parts = [{ delay: 0, modes: lasting }, ...groups];
  for (const { delay, modes } of parts) {
    for (const mode of modes.filter(({ a }) => a.re > 0)) {
      let total = totals.find((other) => sameExponent(other.a, mode.a));
      if (!total) {
        total = { a: mode.a, exact: [], shown: [], size: 0 };
        totals.push(total);
      }
      const exact = movedCoefficients(mode, mode.c, delay, 0);
      addInto(total.exact, exact);
      addInto(total.shown, movedCoefficients(mode, roundedCoefficient(mode.c, mode.a, digits), delay, 0));
      total.size = Math.max(total.size, ...exact.map(({ re, im }) => Math.hypot(re, im)));
    }
    const wrong = totals.some(({ exact, shown, size }) => exact.some((value, n) => {
      const floor = 1e-9 * size;
      const length = Math.hypot(value.re, value.im);
      return !(distance(value, shown[n]) <= (length > floor ? 0.01 * length : 0) + floor);
    }));
    if (wrong) return true;
  }
  return false;
}

/** Without digits it takes as many as it needs to look at. An entry gets a fixed number, and the phases in radians. */
export function timeFormulaLatex(formula: TimeFormula, entryDigits?: number): string | null {
  const everlasting = mergeModes(formula.everlasting);
  const groups = groupByDelay(formula.switched).map(({ delay, modes, impulses }) => ({
    delay,
    modes: mergeModes(modes),
    impulses: impulses.map((weight, order) => ({ weight, order })),
  }));

  // Terms far below the largest are noise. Drop them before they can ask for more digits.
  const sizes = [
    ...[everlasting, ...groups.map(({ modes }) => modes)].flat().map(({ c }) => Math.hypot(c.re, c.im)),
    ...groups.flatMap(({ impulses }) => impulses.map(({ weight }) => Math.hypot(weight.re, weight.im))),
  ];
  const largest = sizes.reduce((most, size) => Math.max(most, size), 0);
  if (!Number.isFinite(largest)) return null;
  const counts = ({ re, im }: Complex) => Math.hypot(re, im) > 1e-9 * largest;
  const { lasting, groups: kept, endings } = takeEndings(everlasting.filter(({ c }) => counts(c)), groups.map(
    ({ delay, modes, impulses }) => ({
      delay,
      modes: modes.filter(({ c }) => counts(c)),
      impulses: impulses.filter(({ weight }) => counts(weight)),
    })));

  const style = entryDigits ? 'entry' : 'display';
  const write = (rate: number, amplitude: number): Attempt => {
    const writing: Writing = { rate, amplitude, printed: new Printed(), blurredAmplitudes: false, style };
    const terms = modeTerms(lasting, 0, writing).map(orOne);
    let count = terms.length;
    for (const { delay, modes } of endings) {
      const ended = modeTerms(modes, 0, writing);
      count += ended.length;
      const end = delay ? (delay < 0 ? '-' : '') + markedSize('delay', delay, rate, writing) : '';
      terms.push(stepped(ended, end + '-t', style));
    }
    for (const { delay, modes, impulses } of kept) {
      const shown = impulseTerms(impulses, delay, writing);
      const switched = modeTerms(modes, delay, writing);
      count += shown.length + switched.length;
      terms.push(...shown);
      if (!switched.length) continue;
      terms.push(stepped(switched, timeLatex(delay, writing).plain, style));
    }
    if (count > 10) return { text: null, blurredRates: false, blurredAmplitudes: false };
    if (roundingGrows(lasting, kept, amplitude)) writing.blurredAmplitudes = true;
    return { text: signedSum(terms) || '0', blurredRates: writing.printed.blurred, blurredAmplitudes: writing.blurredAmplitudes };
  };
  return entryDigits ? write(entryDigits, entryDigits).text : legible(write);
}

/** Everlasting tones as impulses in ω. W·e^(jω₀t) becomes 2πW·δ(ω − ω₀). */
export function linesEntry(lines: readonly SpectralLine[], digits: number): string | null {
  if (lines.length > 6) return null;
  return signedSum([...lines].sort((a, b) => b.omega - a.omega).map(({ omega, weight }) => {
    const c = complexLatex({ re: 2 * weight.re, im: 2 * weight.im }, digits, 'entry');
    const shift = omega ? (omega > 0 ? '-' : '+') + sizeLatex(Math.abs(omega), digits, 'entry') : '';
    return { negative: c.negative, text: join(c.text === '1' ? '' : c.text, '\\pi\\delta\\left(\\omega' + shift + '\\right)') };
  })) || '0';
}
