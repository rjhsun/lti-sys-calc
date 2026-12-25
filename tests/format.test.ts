import { validateLatex } from 'mathlive/ssr';
import { describe, expect, it } from 'vitest';
import {
  axisTicks, entryLatex, entryNumber, entryRoots, numberText, rootText, rootsText, timeFormulaLatex, transformLatex,
} from '../src/entry/format';
import { parse, parseList } from '../src/entry/parse';
import type { Node } from '../src/entry/parse';
import { add, divide, exp, magnitude, multiply, real, subtract } from '../src/math/complex';
import type { Complex } from '../src/math/complex';
import { cascade, expand, factor, valueAt } from '../src/math/rational';
import type { Factored, Mode } from '../src/math/rational';
import type { TimeFormula } from '../src/model';

const c = (re: number, im = 0): Complex => ({ re, im });
const system = (gain: number | Complex, zeros: Complex[], poles: Complex[], delay = 0): Factored => ({
  delay,
  gain: typeof gain === 'number' ? real(gain) : gain,
  zeros,
  poles: poles.map((at) => ({ at, source: 'system' as const })),
  canceled: [],
});

/** Evaluates a parsed entry at a value of s. */
function evaluate(node: Node, s: Complex): Complex {
  switch (node.kind) {
    case 'number': return real(node.value);
    case 'euler': return real(Math.E);
    case 'imaginary': return c(0, 1);
    case 'name':
      if (node.name !== 's') throw new Error('unexpected name ' + node.name);
      return s;
    case 'sum': return node.parts.map((part) => evaluate(part, s)).reduce(add);
    case 'product': return node.parts.map((part) => evaluate(part, s)).reduce(multiply);
    case 'quotient': return divide(evaluate(node.top, s), evaluate(node.bottom, s));
    case 'power': {
      const exponent = evaluate(node.exponent, s);
      if (node.base.kind === 'euler') return exp(exponent);
      const base = evaluate(node.base, s);
      let value = real(1);
      for (let i = 0; i < Math.abs(exponent.re); i += 1) value = multiply(value, base);
      return exponent.re < 0 ? divide(real(1), value) : value;
    }
    default: throw new Error('unexpected ' + node.kind);
  }
}

const valid = (latex: string | null) => {
  expect(latex).not.toBeNull();
  expect(validateLatex(latex!), latex!).toEqual([]);
  expect(latex).not.toMatch(/\+-|-\+|--|\+\+|NaN|Infinity|undefined/);
};

describe('numberText', () => {
  it.each<[number, string]>([
    [0, '0'], [-0, '0'], [5.5e-17, '0'], [-5.5e-17, '0'],
    [1, '1'], [-2, '−2'], [0.05, '0.05'], [999, '999'], [12.3, '12.3'], [1.5, '1.5'], [0.01, '0.01'],
    [999.4, '999'], [999.6, '1 k'], [1000, '1 k'], [0.0099996, '0.01'], [0.00999, '9.99 m'],
    [4.7e-6, '4.7 μ'], [-2.5e6, '−2.5 M'], [999999, '1 M'], [123456, '123 k'],
    [3.2e-15, '3.2 × 10⁻¹⁵'], [1e-12, '1 p'], [999e12, '999 T'], [1e15, '1 × 10¹⁵'], [-2.5e300, '−2.5 × 10³⁰⁰'],
    [Infinity, '∞'], [-Infinity, '−∞'],
  ])('writes %s as %s', (value, text) => expect(numberText(value)).toBe(text));

  it('takes a digit count', () => expect(numberText(1234.4, 4)).toBe('1.234 k'));
});

describe('rootText and rootsText', () => {
  it('writes single roots', () => {
    expect(rootText(c(-2, 3))).toBe('−2 + 3j');
    expect(rootText(c(-2, -3))).toBe('−2 − 3j');
    expect(rootText(c(-1000))).toBe('−1 k');
    expect(rootText(c(0, 5))).toBe('5j');
    expect(rootText(c(0, -1))).toBe('−j');
    expect(rootText(c(1e-14, 5))).toBe('5j');
    expect(rootText(c(-3, 1e-14))).toBe('−3');
    expect(rootText(c(0))).toBe('0');
  });

  it('pairs conjugates and counts repeats', () => {
    expect(rootsText([])).toBe('');
    expect(rootsText([c(-2, 3), c(-2, -3)])).toBe('−2 ± 3j');
    expect(rootsText([c(-1), c(-1)])).toBe('−1 (twice)');
    expect(rootsText([c(-1), c(-1), c(-1)])).toBe('−1 (3 times)');
    expect(rootsText([c(0, -3), c(0, 3)])).toBe('±3j');
    expect(rootsText([c(-5), c(-2, -3), c(0), c(-2, 3)])).toBe('−5, −2 ± 3j and 0');
    expect(rootsText([c(-1, 1), c(-1, -1), c(-1, 1), c(-1, -1)])).toBe('−1 ± j (twice)');
    expect(rootsText([c(-1, 1), c(-1, 1), c(-1, -1)])).toBe('−1 ± j and −1 + j');
    expect(rootsText([c(-1), c(-2)])).toBe('−1 and −2');
  });
});

describe('axisTicks', () => {
  const labels = (lo: number, hi: number, count = 4) => axisTicks(lo, hi, count).map(({ label }) => label);

  it('shares one prefix', () => {
    expect(labels(0, 0.004, 3)).toEqual(['0', '2 m', '4 m']);
    expect(labels(0, 2000, 5)).toEqual(['0', '0.5 k', '1 k', '1.5 k', '2 k']);
    expect(labels(-10, 10, 5)).toEqual(['−10', '−5', '0', '5', '10']);
    expect(labels(0, 4e-15, 3)).toEqual(['0', '2 × 10⁻¹⁵', '4 × 10⁻¹⁵']);
  });

  it('gives 3 to 5 short labels inside any interval', () => {
    let seed = 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 2000; i += 1) {
      const scale = 10 ** Math.floor(random() * 30 - 15);
      const lo = (random() * 20 - 10) * scale;
      const hi = lo + (0.5 + random() * 20) * scale;
      const ticks = axisTicks(lo, hi, 3 + (i % 3));
      expect(ticks.length).toBeGreaterThanOrEqual(3);
      expect(ticks.length).toBeLessThanOrEqual(5);
      for (const { value, label } of ticks) {
        expect(value).toBeGreaterThanOrEqual(lo - 1e-9 * (hi - lo));
        expect(value).toBeLessThanOrEqual(hi + 1e-9 * (hi - lo));
        expect(label.split(' ')[0].replace(/[−.]/g, '').length).toBeLessThanOrEqual(5);
      }
    }
  });

  it('copes with empty and reversed intervals', () => {
    expect(axisTicks(1, 1, 4)).toEqual([{ value: 1, label: '1' }]);
    expect(labels(10, -10, 5)).toEqual(labels(-10, 10, 5));
    expect(axisTicks(0, Infinity, 4)).toEqual([]);
  });
});

describe('entryNumber', () => {
  it.each<[number, string]>([
    [0, '0'], [-0, '0'], [2500, '2500'], [12500, '12.5\\mathrm{k}'], [4.7e-6, '4.7\\mu'], [0.35, '0.35'],
    [-3, '-3'], [9999.6, '10\\mathrm{k}'], [0.00099999, '0.001'], [0.0005, '500\\mu'],
    [3.2e-18, '3.2\\cdot10^{-18}'], [1e18, '10^{18}'],
  ])('writes %s as %s', (value, latex) => expect(entryNumber(value)).toBe(latex));

  it('reads back', () => {
    for (let exponent = -30; exponent <= 30; exponent += 1) {
      for (const lead of [1, -2.345, 9.9999, 4.7]) {
        const value = lead * 10 ** exponent;
        const latex = entryNumber(value);
        valid(latex);
        const back = evaluate(parse(latex)!, c(0)).re;
        expect(Math.abs(back / value - 1), latex).toBeLessThan(6e-4);
      }
    }
  });
});

describe('entryRoots', () => {
  const read = (latex: string) => parseList(latex).map((node) => evaluate(node, c(0)));

  it('writes lists', () => {
    expect(entryRoots([c(-1000), c(-10000), c(-2, 3), c(-2, -3)])).toBe('-1000,-10\\mathrm{k},-2\\pm3j');
    expect(entryRoots([c(0, 1), c(0, -1), c(0), c(-1, 1), c(-1, -1)])).toBe('\\pm j,0,-1\\pm j');
    expect(entryRoots([])).toBe('');
  });

  it('reads back', () => {
    const lists = [
      [c(-1000), c(-2, 3), c(-2, -3)], [c(0, 4.7e-6), c(0, -4.7e-6)], [c(-4.7e-6, 1), c(-4.7e-6, -1)],
      [c(2, 5)], [c(0, -1)], [c(1e-6, 1e-6), c(1e-6, -1e-6)], [c(-5), c(-5)],
    ];
    for (const roots of lists) {
      const latex = entryRoots(roots);
      const back = read(latex);
      expect(back.length, latex).toBe(roots.length);
      for (const root of roots) {
        expect(back.some((other) => magnitude(subtract(other, root)) <= 1e-3 * magnitude(root)), latex).toBe(true);
      }
    }
  });
});

describe('entryLatex', () => {
  it('writes the factored form', () => {
    expect(entryLatex(system(4, [c(-1)], [c(-2), c(-1, 2), c(-1, -2)])))
      .toBe('\\frac{4\\left(s+1\\right)}{\\left(s+2\\right)\\left(s^2+2s+5\\right)}');
    expect(entryLatex(system(1, [], [c(-1)]))).toBe('\\frac{1}{s+1}');
    expect(entryLatex(system(1, [c(0)], [c(-1), c(-1)]))).toBe('\\frac{s}{\\left(s+1\\right)^2}');
    expect(entryLatex(system(-1, [c(1)], [c(0), c(0)]))).toBe('\\frac{-\\left(s-1\\right)}{s^2}');
    expect(entryLatex(system(2, [], [c(0, 3), c(0, -3)], 2))).toBe('e^{-2s}\\frac{2}{s^2+9}');
    expect(entryLatex(system(1, [c(-1)], []))).toBe('s+1');
    expect(entryLatex(system(-1, [c(-1)], []))).toBe('-\\left(s+1\\right)');
    expect(entryLatex(system(4, [], [], 1))).toBe('4e^{-s}');
    expect(entryLatex(system(1, [], []))).toBe('1');
    expect(entryLatex(system(-1, [], []))).toBe('-1');
    expect(entryLatex(system(0, [], []))).toBe('0');
    expect(entryLatex(system(4.7e-6, [c(0)], [c(-1)]))).toBe('\\frac{4.7\\mu s}{s+1}');
  });

  const same = (f: Factored, tolerance: number, size: number) => {
    const latex = entryLatex(f);
    valid(latex);
    const node = parse(latex)!;
    for (const s of [c(0.3, 1.7), c(1.1, -0.4), c(0.05, 3)]) {
      const at = c(s.re * size, s.im * size);
      const point = f.delay ? c(at.re / size / f.delay * 0.2, at.im / size / f.delay * 0.2) : at;
      const expected = valueAt(f, point);
      expect(magnitude(subtract(evaluate(node, point), expected)), latex).toBeLessThanOrEqual(tolerance * magnitude(expected));
    }
  };

  it('parses back to the same system', () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < 600; i += 1) {
      const size = 10 ** Math.floor(random() * 19 - 9);
      const roots = () => {
        const found: Complex[] = [];
        const count = Math.floor(random() * 4);
        for (let k = 0; k < count; k += 1) {
          const kind = random();
          const re = -(0.2 + random() * 3) * size;
          const im = (0.2 + random() * 3) * size;
          if (kind < 0.35) found.push(c(re));
          else if (kind < 0.6) found.push(c(re, im), c(re, -im));
          else if (kind < 0.7) found.push(c(0));
          else if (kind < 0.8) found.push(c(0, im), c(0, -im));
          else if (kind < 0.9) found.push(c(re), c(re));
          else found.push(c(-re));
        }
        return found;
      };
      const gain = (random() < 0.3 ? -1 : 1) * (random() < 0.2 ? 1 : 10 ** (random() * 24 - 12));
      same(system(gain, roots(), roots(), random() < 0.3 ? random() * 5 * (random() < 0.5 ? 1 : 1e-6) : 0), 0.02, size);
    }
  });

  it('parses back with huge and tiny gains', () => {
    for (const gain of [1e-24, -1e-18, 4.7e-12, 9999.6, 1e15, 2.5e21]) {
      same(system(gain, [c(-1)], [c(-2), c(-3)]), 2e-3, 1);
      same(system(gain, [c(0)], []), 2e-3, 1);
      same(system(gain, [], []), 2e-3, 1);
    }
  });
});

describe('transformLatex', () => {
  it('writes sums and delays', () => {
    const first = system(1, [], [c(-1)]);
    const later = system(-1, [], [c(-1)], 2);
    expect(transformLatex([first, later])).toBe('\\frac{1}{s+1}-e^{-2s}\\frac{1}{s+1}');
    expect(transformLatex([system(-2.3456, [], [c(0)])])).toBe('\\frac{-2.35}{s}');
    expect(transformLatex([])).toBe('0');
    expect(transformLatex(Array.from({ length: 5 }, () => first))).toBeNull();
    for (const variable of ['s', 'jω'] as const) {
      valid(transformLatex([first, later], variable));
      valid(transformLatex([system(c(1, 2), [c(0), c(0)], [c(0, 5), c(-1, 2), c(-1, -2)], 3)], variable));
      valid(transformLatex([system(1.5e7, [c(-2e6)], [], 1e-9)], variable));
    }
    expect(transformLatex([system(1, [], [c(-1)])], 'jω')).toBe('\\frac{1}{j\\omega+1}');
    expect(transformLatex([system(1, [c(0)], [c(-1, 2), c(-1, -2)])], 'jω'))
      .toBe('\\frac{j\\omega}{\\left(j\\omega\\right)^2+2j\\omega+5}');
  });
});

describe('timeFormulaLatex', () => {
  const mode = (value: Complex, a: Complex, n = 0): Mode => ({ c: value, a, n, source: 'system' });
  const pair = (value: Complex, a: Complex, n = 0) => [mode(value, a, n), mode(c(value.re, -value.im), c(a.re, -a.im), n)];
  const switched = (modes: Mode[], delay = 0, impulses: Complex[] = []): TimeFormula =>
    ({ everlasting: [], switched: [{ delay, modes, impulses }] });
  const write = (formula: TimeFormula) => {
    const latex = timeFormulaLatex(formula);
    valid(latex);
    return latex;
  };

  it('combines conjugate modes', () => {
    expect(write(switched(pair(c(0.5, -1), c(-1, 2))))).toBe('2.24e^{-t}\\cos\\left(2t-63.4^\\circ\\right)u\\left(t\\right)');
    expect(write(switched(pair(c(-0.5, 1), c(-1, 2))))).toBe('-2.24e^{-t}\\cos\\left(2t-63.4^\\circ\\right)u\\left(t\\right)');
    expect(write(switched(pair(c(0, -0.5), c(0, 3))))).toBe('\\sin\\left(3t\\right)u\\left(t\\right)');
    expect(write(switched(pair(c(0, 0.5), c(0, 3))))).toBe('-\\sin\\left(3t\\right)u\\left(t\\right)');
    expect(write(switched(pair(c(-0.5), c(0, 1))))).toBe('-\\cos\\left(t\\right)u\\left(t\\right)');
    expect(write({ everlasting: pair(c(0.5), c(0, 5)), switched: [] })).toBe('\\cos\\left(5t\\right)');
  });

  it('writes constants, powers and brackets', () => {
    expect(write(switched([mode(c(1), c(0))]))).toBe('u\\left(t\\right)');
    expect(write(switched([mode(c(1), c(0)), mode(c(-1), c(-1))])))
      .toBe('\\left[1-e^{-t}\\right]u\\left(t\\right)');
    expect(write(switched([mode(c(-2), c(-3), 2)]))).toBe('-2t^2e^{-3t}u\\left(t\\right)');
    expect(write({ everlasting: [mode(c(2), c(0))], switched: [] })).toBe('2');
  });

  it('writes delays and impulses', () => {
    expect(write(switched([mode(c(3), c(-1), 1)], 2))).toBe('3\\left(t-2\\right)e^{-\\left(t-2\\right)}u\\left(t-2\\right)');
    expect(write(switched(pair(c(0.5), c(0, 1)), 2))).toBe('\\cos\\left(t-2\\right)u\\left(t-2\\right)');
    expect(write(switched([], 0, [c(1)]))).toBe('\\delta\\left(t\\right)');
    expect(write(switched([mode(c(-1), c(-1))], 0, [c(2), c(-1), c(1)])))
      .toBe('2\\delta\\left(t\\right)-\\delta\'\\left(t\\right)+\\delta\'\'\\left(t\\right)-e^{-t}u\\left(t\\right)');
    write(switched([], 1, [c(0), c(0), c(0), c(4)]));
  });

  it('groups equal delays and merges equal modes', () => {
    const formula: TimeFormula = {
      everlasting: [],
      switched: [
        { delay: 1, modes: [mode(c(-1), c(0))], impulses: [] },
        { delay: 0, modes: [mode(c(1), c(0))], impulses: [] },
        { delay: 1, modes: [mode(c(1), c(-1))], impulses: [] },
      ],
    };
    expect(write(formula)).toBe('u\\left(t\\right)+\\left[-1+e^{-\\left(t-1\\right)}\\right]u\\left(t-1\\right)');
    expect(write(switched([mode(c(1), c(-1)), mode(c(-1), c(-1))]))).toBe('0');
  });

  it('drops noise, keeps complex modes and bounds the length', () => {
    expect(write(switched([mode(c(1), c(-1)), mode(c(1e-12), c(-2))]))).toBe('e^{-t}u\\left(t\\right)');
    expect(write({ everlasting: [mode(c(1), c(0, 5))], switched: [] })).toBe('e^{j5t}');
    write({ everlasting: [mode(c(1, 1), c(-1, 2))], switched: [] });
    expect(write(switched([mode(c(2.5e7), c(-4e-6))]))).toBe('2.5\\times10^{7}e^{-4\\times10^{-6}t}u\\left(t\\right)');
    const many = Array.from({ length: 11 }, (_, i) => mode(c(1), c(-i - 1)));
    expect(timeFormulaLatex(switched(many))).toBeNull();
  });

  it('matches its modes numerically for random pairs', () => {
    for (let degrees = -180; degrees <= 180; degrees += 7.5) {
      const angle = degrees * Math.PI / 180;
      const latex = write(switched(pair(c(Math.cos(angle), Math.sin(angle)), c(0, 1))))!;
      const decaying = write(switched(pair(c(Math.cos(angle), Math.sin(angle)), c(-1, 1))))!;
      const parts = /^(-?)2e\^\{-t\}\\(cos|sin)\\left\(t(?:([+-][\d.]+)\^\\circ)?\\right\)/.exec(decaying)!;
      expect((parts[1] ? -2 : 2) * (parts[2] === 'cos' ? Math.cos : Math.sin)(0.4 + Number(parts[3] ?? 0) * Math.PI / 180))
        .toBeCloseTo(2 * Math.cos(0.4 + angle), 1);
      expect(Math.abs(Number(parts[3] ?? 0))).toBeLessThanOrEqual(90);
      const found = /^(-?)2\\(cos|sin)\\left\(t(?:([+-][\d.]+)\^\\circ)?\\right\)/.exec(latex)!;
      expect(found, latex).not.toBeNull();
      const wave = found[2] === 'cos' ? Math.cos : Math.sin;
      const value = (found[1] ? -2 : 2) * wave(0.4 + Number(found[3] ?? 0) * Math.PI / 180);
      expect(value).toBeCloseTo(2 * Math.cos(0.4 + angle), 1);
    }
  });
});

describe('digits for close values', () => {
  const mode = (value: Complex, a: Complex): Mode => ({ c: value, a, n: 0, source: 'system' });
  const pair = (value: Complex, a: Complex) => [mode(value, a), mode(c(value.re, -value.im), c(a.re, -a.im))];
  const switched = (modes: Mode[], delay = 0): TimeFormula =>
    ({ everlasting: [], switched: [{ delay, modes, impulses: [] }] });
  const write = (formula: TimeFormula) => {
    const latex = timeFormulaLatex(formula);
    valid(latex);
    return latex;
  };

  it('tells close frequencies apart', () => {
    const beat = [...pair(c(5000), c(0, 1)), ...pair(c(-5000), c(0, Math.sqrt(1.0001)))];
    expect(write(switched(beat)))
      .toBe('\\left[10^{4}\\cos\\left(t\\right)-10^{4}\\cos\\left(1.00005t\\right)\\right]u\\left(t\\right)');
  });

  it('keeps the response of a nearly resonant system from reading as zero', () => {
    const real3 = (...values: number[]) => values.map((value) => real(value));
    const y = cascade(factor(real3(0, 1), real3(1, 0, 1), 0, 'input'), factor(real3(1), real3(1.0001, 0, 1), 0, 'system'));
    expect(write(switched(expand(y).modes)))
      .toBe('\\left[10^{4}\\cos\\left(t\\right)-10^{4}\\cos\\left(1.00005t\\right)\\right]u\\left(t\\right)');
    const x = factor(real3(-1, 1), real3(-1.0001, 1), 0, 'system');
    expect(transformLatex([x])).toBe('\\frac{s-1}{s-1.0001}');
  });

  it('tells close decay rates and delays apart', () => {
    expect(write(switched([mode(c(100), c(-1)), mode(c(-100), c(-1.001))])))
      .toBe('\\left[100e^{-t}-100e^{-1.001t}\\right]u\\left(t\\right)');
    const steps: TimeFormula = {
      everlasting: [],
      switched: [
        { delay: 2, modes: [mode(c(1), c(0))], impulses: [] },
        { delay: 2.0001, modes: [mode(c(-1), c(0))], impulses: [] },
      ],
    };
    expect(write(steps)).toBe('u\\left(t-2\\right)-u\\left(t-2.0001\\right)');
  });

  it('shows amplitudes that nearly cancel', () => {
    expect(write(switched([mode(c(10000), c(-1)), mode(c(-9999), c(-1.001))])))
      .toBe('\\left[10^{4}e^{-t}-9999e^{-1.001t}\\right]u\\left(t\\right)');
    expect(write(switched([mode(c(1000.4), c(-1)), mode(c(-1000), c(-1.001))])))
      .toBe('\\left[1000.4e^{-t}-1000e^{-1.001t}\\right]u\\left(t\\right)');
  });

  it('leaves ordinary formulas at 3 digits', () => {
    expect(write(switched([mode(c(1.23456), c(-1.23456)), mode(c(-1.23456), c(-7.6543))])))
      .toBe('\\left[1.23e^{-1.23t}-1.23e^{-7.65t}\\right]u\\left(t\\right)');
    expect(transformLatex([system(1.23456, [c(-1.23456)], [c(-7.6543), c(-7.6543)])]))
      .toBe('\\frac{1.23\\left(s+1.23\\right)}{\\left(s+7.65\\right)^2}');
    // Noise between equal values asks for nothing.
    expect(transformLatex([system(1, [], [c(-1.23456), c(-1.23456 * (1 + 1e-12))])]))
      .toBe('\\frac{1}{\\left(s+1.23\\right)^2}');
  });

  it('gives up when 7 digits do not tell values apart', () => {
    expect(timeFormulaLatex(switched([mode(c(1), c(-1)), mode(c(-1), c(-1.0000003))]))).toBeNull();
    expect(transformLatex([system(1, [c(-1)], [c(-1.0000001)])])).toBeNull();
  });

  it('tells close roots apart in transforms', () => {
    expect(transformLatex([system(1, [c(1)], [c(1.0001)])])).toBe('\\frac{s-1}{s-1.0001}');
    expect(transformLatex([system(1, [], [c(-1)]), system(-1, [], [c(-1.001)])]))
      .toBe('\\frac{1}{s+1}-\\frac{1}{s+1.001}');
    expect(transformLatex([system(1, [], [c(0, 1), c(0, -1)]), system(1, [], [c(0, 1.00005), c(0, -1.00005)])]))
      .toBe('\\frac{1}{s^2+1}+\\frac{1}{s^2+1.0001}');
    expect(transformLatex([system(1, [], [c(-1, 0.01), c(-1, -0.01)])])).toBe('\\frac{1}{s^2+2s+1.0001}');
    expect(transformLatex([system(10000, [], [c(-1)]), system(-10000.4, [], [c(-2)])]))
      .toBe('\\frac{10^{4}}{s+1}-\\frac{1.00004\\times10^{4}}{s+2}');
  });

  it('tells close roots apart in text', () => {
    expect(rootsText([c(-1), c(-1.0001)])).toBe('−1 and −1.0001');
    expect(rootsText([c(-1, 2), c(-1, -2), c(-1.001, 2), c(-1.001, -2)])).toBe('−1 ± 2j and −1.001 ± 2j');
    expect(rootsText([c(-1.23456), c(-7.6543)])).toBe('−1.23 and −7.65');
    expect(rootsText([c(-1), c(-1 - 1e-12)])).toBe('−1 (twice)');
    expect(rootsText([c(-1), c(-1.00000001)])).toBe('−1 and −1');
  });
});

describe('everlasting terms that a step cancels', () => {
  const mode = (value: number, rate: number, n = 0): Mode => ({ c: real(value), a: real(rate), n, source: 'system' });

  /** The value of a printed y(t) at one time. */
  function printedAt(latex: string, t: number): number {
    const value = (node: Node): number => {
      switch (node.kind) {
        case 'number': return node.value;
        case 'euler': return Math.E;
        case 'name': return t;
        case 'sum': return node.parts.reduce((sum, part) => sum + value(part), 0);
        case 'product': return node.parts.reduce((product, part) => product * value(part), 1);
        case 'power': return value(node.base) ** value(node.exponent);
        case 'call':
          if (node.name === 'u') return value(node.argument) > 0 ? 1 : 0;
          if (node.name === 'cos') return Math.cos(value(node.argument));
          throw new Error('unexpected ' + node.name);
        default: throw new Error('unexpected ' + node.kind);
      }
    };
    return value(parse(latex)!);
  }

  const matches = (formula: TimeFormula, exact: (t: number) => number) => {
    const latex = timeFormulaLatex(formula);
    valid(latex);
    for (const t of [-20, -3, -0.5, 0.5, 1.5, 3, 10, 25, 40]) {
      expect(Math.abs(printedAt(latex!, t) - exact(t)), latex + ' at ' + t).toBeLessThanOrEqual(0.0101 * Math.abs(exact(t)) + 1e-300);
    }
    return latex;
  };

  it('writes the past of e^(−|t|) through 1/(s+2) with u(−t)', () => {
    const formula: TimeFormula = {
      everlasting: [mode(1 / 3, 1)],
      switched: [{ delay: 0, modes: [mode(-1 / 3, 1), mode(1, -1), mode(-2 / 3, -2)], impulses: [] }],
    };
    expect(matches(formula, (t) => (t < 0 ? Math.exp(t) / 3 : Math.exp(-t) - 2 / 3 * Math.exp(-2 * t))))
      .toBe('0.333e^{t}u\\left(-t\\right)+\\left[e^{-t}-0.667e^{-2t}\\right]u\\left(t\\right)');
  });

  it('cancels at another moment, powers of t included', () => {
    // (t + 1)·e^t until t = 2, then e^(−(t − 2)).
    const e2 = Math.exp(2);
    const formula: TimeFormula = {
      everlasting: [mode(1, 1, 1), mode(1, 1)],
      switched: [{ delay: 2, modes: [mode(-e2, 1, 1), mode(-3 * e2, 1), mode(1, -1)], impulses: [] }],
    };
    expect(matches(formula, (t) => (t < 2 ? (t + 1) * Math.exp(t) : Math.exp(2 - t))))
      .toBe('\\left[te^{t}+e^{t}\\right]u\\left(2-t\\right)+e^{-\\left(t-2\\right)}u\\left(t-2\\right)');
  });

  it('groups terms that share u(−t)', () => {
    const formula: TimeFormula = {
      everlasting: [mode(1, 0), mode(2, 1)],
      switched: [{ delay: 0, modes: [mode(-1, 0), mode(-2, 1)], impulses: [] }],
    };
    expect(matches(formula, (t) => (t < 0 ? 1 + 2 * Math.exp(t) : 0))).toBe('\\left[1+2e^{t}\\right]u\\left(-t\\right)');
  });

  it('shows a part that stays, with enough digits for it', () => {
    const half: TimeFormula = { everlasting: [mode(1, 1)], switched: [{ delay: 0, modes: [mode(-0.5, 1)], impulses: [] }] };
    matches(half, (t) => (t < 0 ? Math.exp(t) : 0.5 * Math.exp(t)));
    const trace: TimeFormula = { everlasting: [mode(1 / 3, 1)], switched: [{ delay: 0, modes: [mode(-0.3333, 1)], impulses: [] }] };
    matches(trace, (t) => (t < 0 ? 1 / 3 : 1 / 3 - 0.3333) * Math.exp(t));
  });

  it('gives up when rounding would leave a growing trace', () => {
    // A growing exponential cut off after t = 1.
    const cut: TimeFormula = {
      everlasting: [],
      switched: [{ delay: 0, modes: [mode(1, 1)], impulses: [] }, { delay: 1, modes: [mode(-Math.E, 1)], impulses: [] }],
    };
    expect(timeFormulaLatex(cut)).toBeNull();
    // Canceled only in two steps.
    const twice: TimeFormula = {
      everlasting: [mode(1 / 3, 1)],
      switched: [{ delay: 0, modes: [mode(-0.1, 1)], impulses: [] }, { delay: 1, modes: [mode((0.1 - 1 / 3) * Math.E, 1)], impulses: [] }],
    };
    expect(timeFormulaLatex(twice)).toBeNull();
  });
});
