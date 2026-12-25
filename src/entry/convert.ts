/** Rewrites the input from a time function to a transform and back. */
import { subtract, magnitude } from '../math/complex';
import { solve } from '../math/solve';
import { isMissing } from '../model';
import type { Entry, InputForm, Side, Solution, TimeView } from '../model';
import { linesEntry, timeFormulaLatex, transformEntry } from './format';
import { EntryError, parse } from './parse';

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
function writings({ timeFormula, transform, picture: { spectrum } }: Side, to: InputForm): ((digits: number) => string | null)[] {
  // A spectrum with nothing between its lines is a sum of everlasting tones.
  const lines = !isMissing(spectrum) && !spectrum.at ? spectrum.lines(Infinity) : null;
  if (to === 'transform') {
    if (transform) return [(digits) => transformEntry(transform, 's', digits), (digits) => transformEntry(transform, 'jω', digits)];
    return lines ? [(digits) => linesEntry(lines, digits)] : [];
  }
  if (timeFormula) return [(digits) => timeFormulaLatex(timeFormula, digits)];
  if (!lines || lines.length > 12) return [];
  const everlasting = lines.map(({ omega, weight }) => ({ c: weight, n: 0, a: { re: 0, im: omega }, source: 'input' as const }));
  return [(digits) => timeFormulaLatex({ everlasting, switched: [] }, digits)];
}

/**
 * The same signal in the other form, or null when it has no short formula there.
 * Every result is read back and compared, so what comes out always stands for the signal that went in.
 */
export function convertInput(latex: string, from: InputForm, to: InputForm, values: ReadonlyMap<string, number>): string | null {
  const before = solved(latex, from, values);
  if (!before || isMissing(before.input.picture.time)) return null;
  for (const write of writings(before.input, to)) {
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
