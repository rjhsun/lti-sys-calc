/** Rewrites the input from a time function to a transform and back. */
import { subtract, magnitude } from '../math/complex';
import type { Complex } from '../math/complex';
import type { Factored } from '../math/rational';
import { solve, systemFactored } from '../math/solve';
import { isMissing } from '../model';
import type { Entry, InputForm, Side, Solution, TimeView } from '../model';
import { linesEntry, timeFormulaLatex, transformEntry } from './format';
import { partnerLatex } from './pairs';
import { EntryError, parse } from './parse';
import type { Node } from './parse';

const through: Entry = { kind: 'formula', node: { kind: 'number', value: 1 } };

function solved(latex: string, inputAs: InputForm, values: ReadonlyMap<string, number>): Solution | null {
  try {
    const node = parse(latex);
    return node && solve({ input: { kind: 'formula', node }, system: through, values, inputAs });
  } catch (error) {
    if (error instanceof EntryError) return null;
    throw error;
  }
}

/** Compares over the plotted range and a stretch before it, where a transform that is read as causal goes wrong. */
function sameSignal(a: TimeView, b: TimeView, [lo, hi]: readonly [number, number]): boolean {
  const span = hi - lo;
  const count = 160;
  // An uneven step stays clear of jumps, which tend to sit at round times.
  const times = Array.from({ length: count }, (_, i) => lo - 0.4137 * span + 1.4119 * span * (i + 0.317) / count);
  const values = times.map((t) => a.at(t));
  const peak = Math.max(...values.map(magnitude));
  const close = a.approximate || b.approximate ? 1e-3 : 1e-5;
  if (!Number.isFinite(peak) || !times.every((t, i) => magnitude(subtract(values[i], b.at(t))) <= close * peak)) return false;
  return a.impulses.length === b.impulses.length && a.impulses.every(({ t, weight, order }, i) => {
    const other = b.impulses[i];
    return order === other.order && Math.abs(t - other.t) <= 1e-5 * span && magnitude(subtract(weight, other.weight)) <= 1e-5 * magnitude(weight);
  });
}

/** Ways to write the signal in the other form, best first. */
function writings({ domain, timeFormula, transform, picture: { spectrum } }: Side, to: InputForm, node: Node, values: ReadonlyMap<string, number>): ((digits: number) => string | null)[] {
  const pair = (digits: number) => domain === 'time' || domain === 'omega' ? partnerLatex(node, values, domain, digits) : null;
  // A spectrum with nothing between its lines is a sum of everlasting tones.
  const lines = !isMissing(spectrum) && !spectrum.at ? spectrum.lines(Infinity) : null;
  if (to === 'transform') {
    if (transform) return [(digits) => transformEntry(transform, 's', digits), pair, (digits) => transformEntry(transform, 'jω', digits)];
    return lines ? [(digits) => linesEntry(lines, digits)] : [pair];
  }
  if (timeFormula) return [(digits) => timeFormulaLatex(timeFormula, digits)];
  if (!lines || lines.length > 12) return [pair];
  const everlasting = lines.map(({ omega, weight }) => ({ c: weight, n: 0, a: { re: 0, im: omega }, source: 'input' as const }));
  return [(digits) => timeFormulaLatex({ everlasting, switched: [] }, digits)];
}

/**
 * The same signal in the other form, or null when it has no short formula there.
 * Every result is read back and compared, so what comes out always stands for the signal that went in.
 */
export function convertInput(latex: string, from: InputForm, to: InputForm, values: ReadonlyMap<string, number>): string | null {
  const before = solved(latex, from, values);
  const node = before && parse(latex);
  if (!node || isMissing(before.input.picture.time)) return null;
  for (const write of writings(before.input, to, node, values)) {
    for (const digits of [6, 9, 12]) {
      const text = write(digits);
      const after = text && solved(text, to, new Map());
      if (!after) break;
      const { domain, picture: { time } } = after.input;
      if ((domain === 'time') !== (to === 'time') || isMissing(time)) break;
      if (sameSignal(before.input.picture.time, time, before.fit.time)) return text;
    }
  }
  return null;
}

/** True when no plot could show the difference. */
function sameSystem(a: Factored, b: Factored): boolean {
  const near = (x: number, y: number, part: number) => Math.abs(x - y) <= part * Math.abs(x);
  const sameRoots = (list: readonly Complex[], others: readonly Complex[]) => {
    const left = [...others];
    return list.length === others.length && list.every((root) => {
      const found = left.findIndex((other) => magnitude(subtract(root, other)) <= 2e-5 * magnitude(root) && near(root.im, other.im, 1e-3));
      if (found >= 0) left.splice(found, 1);
      return found >= 0;
    });
  };
  const places = ({ poles }: Factored) => poles.map(({ at }) => at);
  return near(a.gain.re, b.gain.re, 2e-5) && near(a.delay, b.delay, 2e-5) && sameRoots(a.zeros, b.zeros) && sameRoots(places(a), places(b));
}

/** Writes a system with the fewest digits that keep it the same. */
export function withFewestDigits<T>(system: Factored, write: (digits: number) => T, read: (written: T) => Entry): T {
  for (const digits of [4, 5, 6]) {
    const written = write(digits);
    const again = systemFactored(read(written), new Map());
    if (again && sameSystem(system, again)) return written;
  }
  return write(7);
}
