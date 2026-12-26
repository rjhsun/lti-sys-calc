import { describe, expect, test } from 'vitest';
import { parse } from '../src/entry/parse';
import { add, divide, exp, multiply, real, scale } from '../src/math/complex';
import type { Complex } from '../src/math/complex';
import { fromFrequency, numericInput, numericOutput, throughFrequency } from '../src/math/numeric';
import type { NumericSide, Spectral } from '../src/math/numeric';
import { erf } from '../src/math/numeric-inverse';
import { fitPanels, legendreAt, solveLinear } from '../src/math/quadrature';
import { factor, valueAt } from '../src/math/rational';
import type { Factored } from '../src/math/rational';
import { isMissing } from '../src/model';
import type { PlaneView, SpectrumView, TimeView } from '../src/model';

type Known = (x: number) => number | Complex;

const read = (latex: string) => parse(latex)!;
const valuesOf = (k?: number) => new Map<string, number>(k === undefined ? [] : [['k', k]]);
const inputOf = (latex: string, k?: number) => numericInput(read(latex), valuesOf(k));
const response = (latex: string, k?: number) => fromFrequency(read(latex), valuesOf(k), 'system');

function present<T extends object>(view: T | { missing: string }): T {
  if (isMissing(view)) throw new Error('Missing. ' + view.missing);
  return view as T;
}
const timeOf = (side: NumericSide) => present<TimeView>(side.picture.time);
const spectrumOf = (side: NumericSide) => present<SpectrumView>(side.picture.spectrum);
const planeOf = (side: NumericSide) => present<PlaneView>(side.picture.plane);
const missingOf = (view: object) => isMissing(view) ? view.missing : null;
const levels = (side: NumericSide) => side.notices.map(({ level }) => level);
const saysOf = (side: NumericSide) => side.notices.map(({ text }) => text).join(' ');

/** Fractions from real coefficients, constant term first. */
const fraction = (top: number[], bottom: number[], delay = 0): Factored => factor(top.map(real), bottom.map(real), delay, 'system');
const firstOrder = (pole: number, gain = 1) => [fraction([gain], [-pole, 1])];

/** An exact switched input, the way the solver hands it over. */
function switched(
  pieces: Factored[], modes: { c: number; omega: number; n?: number; delay?: number }[], lines: { omega: number; weight: number }[],
): Spectral {
  return {
    spectrum: {
      at: (omega) => pieces.map((piece) => valueAt(piece, { re: 0, im: omega })).reduce(add),
      lines: (limit) => lines.filter(({ omega }) => Math.abs(omega) <= limit).map(({ omega, weight }) => ({ omega, weight: real(weight) })),
      knots: () => [],
      approximate: false,
    },
    onAxis: modes.map(({ c, omega, n = 0, delay = 0 }) => ({ delay, mode: { c: real(c), n, a: { re: 0, im: omega }, source: 'input' } })),
    transform: pieces,
  };
}
const step = switched([fraction([1], [0, 1])], [{ c: 1, omega: 0 }], [{ omega: 0, weight: 0.5 }]);
const plain = (side: NumericSide): Spectral => ({ spectrum: spectrumOf(side), onAxis: [] });

const grid = (lo: number, hi: number, count = 80) => Array.from({ length: count }, (_, i) => lo + (hi - lo) * (i + 0.5) / count);
const measured: string[] = [];
/** Expects the largest error, beside the largest value, to stay below a limit. */
function expectClose(name: string, curve: ((x: number) => Complex) | null, known: Known, places: number[], limit: number) {
  let [worst, peak] = [0, 0];
  for (const x of places) {
    const value = curve!(x);
    const wanted = known(x);
    const { re, im } = typeof wanted === 'number' ? real(wanted) : wanted;
    const error = Math.hypot(value.re - re, value.im - im);
    if (!(error <= worst)) worst = error;
    peak = Math.max(peak, Math.hypot(re, im));
  }
  measured.push(name + ' ' + (worst / peak).toExponential(1));
  expect(worst / peak, name).toBeLessThan(limit);
}

/** Sine integral. */
function si(x: number): number {
  if (x < 0) return -si(-x);
  const count = Math.ceil(x) + 4;
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    const { panels } = fitPanels([{ rate: real(0), g: (t) => real(t ? Math.sin(t) / t : 1) }], [x * i / count, x * (i + 1) / count], 0, 0);
    total += 2 * panels[0].half * panels[0].shares[0].re[0];
  }
  return total;
}
const idealStep = (t: number) => 0.5 + si(10 * t) / Math.PI;
/** Output of 1/(s + 1) for e^(−t²). */
const smeared = (t: number) => Math.sqrt(Math.PI) / 2 * Math.exp(0.25 - t) * (1 + erf(t - 0.5));

test('panels follow y′ = a·y + g, short and long', () => {
  const g = fitPanels([{ rate: real(0), g: (t) => real(Math.cos(t)) }], [-1, 1], 0, 0).panels[0].shares[0];
  for (const a of [real(-0.001), real(-2.4), real(-2.6), real(-500), { re: 0, im: Math.PI }, { re: -0.1, im: 40 }]) {
    const found = solveLinear(g, a, 1);
    const particular = (t: number) => [1, -1]
      .map((sign) => divide(scale(exp({ re: 0, im: sign * t }), 0.5), { re: -a.re, im: sign - a.im })).reduce(add);
    const gap = (t: number) => add(legendreAt(found, t), scale(particular(t), -1));
    const start = gap(-1);
    for (const t of [-0.5, 0.2, 1]) {
      // Two solutions differ by a multiple of e^(at).
      const rest = add(gap(t), scale(multiply(start, exp(scale(a, t + 1))), -1));
      expect(Math.hypot(rest.re, rest.im)).toBeLessThan(1e-11);
    }
  }
});

describe('inputs in time', () => {
  test('a Gaussian has a closed form', () => {
    const x = inputOf('e^{-t^2}');
    expectClose('Gaussian spectrum', spectrumOf(x).at, (w) => Math.sqrt(Math.PI) * Math.exp(-w * w / 4), grid(-12, 12), 1e-14);
    expect(spectrumOf(x).approximate).toBe(false);
    const plane = planeOf(x);
    expect(plane.roc).toEqual({ lower: -Infinity, upper: Infinity });
    expect(plane.at!({ re: 2, im: 0 }).re).toBeCloseTo(Math.sqrt(Math.PI) * Math.E, 12);
  });

  test('spectra match known ones', () => {
    const known: [string, Known, number][] = [
      ['e^{-|t|}', (w) => 2 / (1 + w * w), 1e-14],
      ['t^2e^{-|t|}', (w) => 4 * (1 - 3 * w * w) / (1 + w * w) ** 3, 1e-13],
      ['\\operatorname{sinc}(5t)', (w) => Math.abs(w) < 5 ? Math.PI / 5 : 0, 1e-14],
      ['\\frac{\\sin(5t)}{t}', (w) => Math.abs(w) < 5 ? Math.PI : 0, 1e-14],
      ['\\operatorname{sinc}(5t)^2', (w) => Math.PI / 5 * Math.max(0, 1 - Math.abs(w) / 10), 1e-13],
      ['\\frac{1}{1+t^2}', (w) => Math.PI * Math.exp(-Math.abs(w)), 1e-14],
      ['\\frac{1}{\\cosh(t)}', (w) => Math.PI / Math.cosh(Math.PI * w / 2), 1e-13],
      ['\\operatorname{rect}(t)', (w) => Math.sin(w / 2) / (w / 2), 1e-14],
    ];
    for (const [latex, exact, limit] of known) expectClose('spectrum of ' + latex, spectrumOf(inputOf(latex)).at, exact, grid(-20, 20), limit);
  });

  test('waves have lines at their harmonics', () => {
    const square = inputOf('\\operatorname{square}(5t)');
    const { at, lines } = spectrumOf(square);
    expect(at).toBeNull();
    const list = lines(26);
    expect(list.map(({ omega }) => Math.round(omega))).toEqual([-25, -15, -5, 5, 15, 25]);
    for (const { omega, weight } of list) {
      expect(weight.re).toBeCloseTo(0, 13);
      expect(weight.im).toBeCloseTo(-2 / Math.PI * 5 / omega, 13);
    }
    expect(planeOf(square).dots.length).toBeGreaterThan(4);
    const value = (latex: string, t: number) => timeOf(inputOf(latex)).at(t).re;
    expect(value('\\operatorname{saw}(t)', 0.001)).toBeCloseTo(-1, 2);
    expect(value('\\operatorname{saw}(t)', Math.PI)).toBeCloseTo(0, 12);
    expect(value('\\operatorname{triangle}(t)', 0)).toBe(1);
    // The gap in sin(x)/x closes, and a step stays ahead of what overflows.
    expect(value('\\frac{\\sin(5t)}{t}', 0)).toBeCloseTo(5, 6);
    expect(value('e^{t^2}u(-t)', 40)).toBe(0);
    expect(value('\\operatorname{triangle}(t)', Math.PI)).toBeCloseTo(-1, 12);
    const rectified = spectrumOf(inputOf('|\\cos(5t)|')).lines(12);
    expect(rectified.map(({ omega }) => Math.round(omega))).toEqual([-10, 0, 10]);
    expect(rectified[1].weight.re).toBeCloseTo(2 / Math.PI, 12);
  });

  test('a switched wave has its transform to the right of the axis', () => {
    const { roc, at } = planeOf(inputOf('\\operatorname{square}(5t)u(t)'));
    expect(roc).toEqual({ lower: 0, upper: Infinity });
    expectClose('transform of a switched square wave', (x) => at!({ re: 0.4, im: x }), (x) => {
      const s = { re: 0.4, im: x };
      const half = exp(scale(s, -Math.PI / 5));
      return divide(divide(add(real(1), scale(half, -1)), add(real(1), half)), s);
    }, grid(0, 12), 1e-13);
  });

  test('breaks come from the expression', () => {
    const breaks = (latex: string, lo: number, hi: number) => timeOf(inputOf(latex)).breaks(lo, hi);
    expect(breaks('\\operatorname{rect}(t-1)', -5, 5)).toEqual([0.5, 1.5]);
    expect(breaks('\\operatorname{square}(5t)', 0.1, 1.3)).toHaveLength(2);
    expect(breaks('|\\cos(5t)|', 0, 1)[0]).toBeCloseTo(Math.PI / 10, 12);
    expect(breaks('e^{-t^2}', -5, 5)).toEqual([]);
  });

  test('says why a view is missing', () => {
    expect(missingOf(inputOf('\\sqrt{t}u(t)').picture.spectrum)).toMatch(/grows/);
    expect(missingOf(inputOf('\\cos(t^2)').picture.spectrum)).toMatch(/no period/);
    expect(missingOf(inputOf('\\frac{1}{1+t^2}').picture.plane)).toMatch(/only on the jω axis/);
    expect(missingOf(inputOf('e^{t^2}').picture.plane)).toMatch(/too fast/);
    expect(levels(inputOf('\\frac{1}{t}'))).toEqual(['stop']);
    expect(() => inputOf('|\\delta(t)|')).toThrow(/δ/);
  });
});

describe('outputs of fractions in s', () => {
  test('a Gaussian through first order systems', () => {
    const x = inputOf('e^{-t^2}');
    expectClose('Gaussian through 1/(s+1)', timeOf(numericOutput(x, firstOrder(-1))).at, smeared, grid(-3, 12), 1e-12);
    expectClose('Gaussian through 1/s', timeOf(numericOutput(x, firstOrder(0))).at, (t) => Math.sqrt(Math.PI) / 2 * (1 + erf(t)), grid(-3, 12), 1e-12);
    const growing = numericOutput(x, firstOrder(3));
    expect(timeOf(growing).at(8).re / (Math.sqrt(Math.PI) * Math.exp(2.25 + 24))).toBeCloseTo(1, 11);
    expect(saysOf(growing)).toMatch(/pole at 3 makes the output grow/);
  });

  test('a square wave settles to its periodic steady state', () => {
    const period = 2 * Math.PI / 5;
    const level = Math.tanh(period / 4);
    const known = (t: number) => {
      const place = t - period * Math.floor(t / period);
      return (place < period / 2 ? 1 : -1) * (1 - (1 + level) * Math.exp(-(place % (period / 2))));
    };
    const forever = timeOf(numericOutput(inputOf('\\operatorname{square}(5t)'), firstOrder(-1)));
    expectClose('square wave through 1/(s+1)', forever.at, known, grid(-300, 400, 300), 1e-12);
    const late = timeOf(numericOutput(inputOf('\\operatorname{square}(5t)u(t)'), firstOrder(-1)));
    expectClose('the same switched on, up to 90000 s', late.at, known, grid(50, 90000, 300), 1e-10);
    expect(late.at(-1).re).toBe(0);
  });

  test('two sided and slowly fading inputs', () => {
    expectClose('e^(−|t|) through 1/(s+2)', timeOf(numericOutput(inputOf('e^{-|t|}'), firstOrder(-2))).at,
      (t) => t < 0 ? Math.exp(t) / 3 : Math.exp(-t) - 2 / 3 * Math.exp(-2 * t), grid(-10, 15), 1e-13);
    expectClose('1/(1+t²) through 1/s', timeOf(numericOutput(inputOf('\\frac{1}{1+t^2}'), firstOrder(0))).at,
      (t) => Math.atan(t) + Math.PI / 2, grid(-9, 9), 1e-12);
    expectClose('sinc through 1/s', timeOf(numericOutput(inputOf('\\operatorname{sinc}(5t)'), firstOrder(0))).at,
      (t) => (si(5 * t) + Math.PI / 2) / 5, grid(-9, 9), 1e-11);
  });

  test('a fast pole over a long window', () => {
    const y = timeOf(numericOutput(inputOf('\\operatorname{triangle}(t)u(t)'), firstOrder(-1e6, 1e6)));
    const triangle = (t: number) => Math.abs(4 * (t / (2 * Math.PI) % 1) - 2) - 1;
    // The output follows the ramps with a lag of one time constant.
    expectClose('triangle wave through a pole at −1e6', y.at, (t) => triangle(t - 1e-6), grid(1, 1000, 200), 1e-10);
  });

  test('delay, feedthrough and impulses', () => {
    const y = timeOf(numericOutput(inputOf('e^{-t^2}+\\delta(t-1)'), [fraction([0, 1], [1, 1], 2)]));
    expect(y.impulses).toEqual([{ t: 3, weight: real(1), order: 0 }]);
    // s/(s + 1) is 1 − 1/(s + 1).
    expectClose('s·e^(−2s)/(s+1) with an impulse', y.at,
      (t) => Math.exp(-((t - 2) ** 2)) - smeared(t - 2) - (t > 3 ? Math.exp(3 - t) : 0), grid(-3, 12), 1e-12);
    expect(y.breaks(0, 5)).toContain(3);
    const slope = timeOf(numericOutput(inputOf('\\operatorname{rect}(t)e^{-t^2}'), [fraction([0, 1], [1])]));
    expect(slope.at(0.25).re).toBeCloseTo(-0.5 * Math.exp(-0.0625), 12);
    expect(slope.impulses.map(({ t }) => t)).toEqual([-0.5, 0.5]);
    expect(slope.impulses[0].weight.re).toBeCloseTo(Math.exp(-0.25), 7);
  });

  test('names the pole when the past never settles', () => {
    const stuck: [string, Factored[]][] = [
      ['\\operatorname{square}(5t)', firstOrder(0)], ['\\operatorname{square}(5t)', firstOrder(2)], ['e^{-|t|}', firstOrder(2)],
      ['\\frac{1}{1+t^2}', [fraction([1], [0, 0, 1])]],
    ];
    for (const [latex, system] of stuck) {
      const y = numericOutput(inputOf(latex), system);
      expect(Object.values(y.picture).every(isMissing), latex).toBe(true);
      expect(y.notices[0].level).toBe('stop');
      expect(y.notices[0].text).toMatch(/pole at/);
    }
    expect(missingOf(numericOutput(inputOf('e^{-3|t|}'), firstOrder(2)).picture.time)).toBeNull();
  });

  test('works at every time scale', () => {
    const dawson = (x: number) => {
      let [term, total] = [x, x];
      for (let n = 1; n < 150; n += 1) {
        term *= -2 * x * x / (2 * n + 1);
        total += term;
      }
      return total;
    };
    for (const k of [1e-9, 1e3]) {
      const y = numericOutput(inputOf('e^{-(\\frac{t}{k})^2}', k), firstOrder(-1 / k, 1 / k));
      expectClose('Gaussian through first order at scale ' + k, timeOf(y).at, (t) => smeared(t / k), grid(-3 * k, 12 * k), 1e-12);
      expect(y.fit!.time[1] / k).toBeGreaterThan(2);
      expect(y.fit!.time[1] / k).toBeLessThan(30);
      // √t has no size of its own, so the system sets it.
      const root = timeOf(numericOutput(inputOf('\\sqrt{t}u(t)'), firstOrder(-1 / k, 1 / k)));
      expectClose('√t through first order at scale ' + k, root.at,
        (t) => Math.sqrt(k) * (Math.sqrt(t / k) - dawson(Math.sqrt(t / k))), grid(0, 4 * k), 1e-11);
    }
  });
});

describe('entries in ω', () => {
  test('time functions with a closed form', () => {
    const known: [string, Known][] = [
      ['\\operatorname{rect}(\\frac{\\omega}{20})', (t) => Math.sin(10 * t) / (Math.PI * t)],
      ['e^{-\\omega^2}', (t) => Math.exp(-t * t / 4) / 2 / Math.sqrt(Math.PI)],
      ['\\frac{1}{1-j\\omega}', (t) => t < 0 ? Math.exp(t) : 0],
      ['\\frac{1}{1+\\omega^2}', (t) => Math.exp(-Math.abs(t)) / 2],
      ['e^{-j2\\omega}\\operatorname{rect}(\\frac{\\omega}{10})', (t) => Math.sin(5 * (t - 2)) / (Math.PI * (t - 2))],
      ['\\frac{e^{-j3\\omega}}{1+j\\omega}', (t) => t < 3 ? 0 : Math.exp(3 - t)],
    ];
    for (const [latex, exact] of known) {
      const h = timeOf(response(latex));
      expectClose('time function of ' + latex, h.at, exact, grid(-9, 9), 1e-13);
      expect(h.approximate, latex).toBe(false);
    }
  });

  test('time functions by quadrature', () => {
    const root = response('\\frac{1}{\\sqrt{1+j\\omega}}');
    expectClose('time function of 1/√(1+jω)', timeOf(root).at, (t) => t < 0 ? 0 : Math.exp(-t) / Math.sqrt(Math.PI * t), grid(-5, 8), 1e-11);
    expect(timeOf(root).approximate).toBe(true);
    expect(saysOf(root)).not.toMatch(/Noncausal/);
    expectClose('time function of |ω|', timeOf(response('|\\omega|')).at, (t) => -1 / (Math.PI * t * t), grid(-5, 5), 1e-11);
  });

  test('impulses, lines and the noncausal warning', () => {
    expect(timeOf(response('3')).impulses).toEqual([{ t: 0, order: 0, weight: real(3) }]);
    const line = fromFrequency(read('\\delta(\\omega-5)'), valuesOf(), 'input');
    expectClose('δ(ω − 5)', timeOf(line).at, (t) => scale(exp({ re: 0, im: 5 * t }), 1 / (2 * Math.PI)), grid(-5, 5), 1e-14);
    expect(timeOf(line).complex).toBe(true);
    expect(spectrumOf(line).lines(6)[0].weight.re).toBeCloseTo(1 / (2 * Math.PI), 14);
    const warning = 'Noncausal. The response starts before the input.';
    expect(saysOf(response('\\operatorname{rect}(\\frac{\\omega}{10})'))).toContain(warning);
    expect(saysOf(response('\\frac{1}{1-j\\omega}'))).toContain(warning);
    expect(saysOf(response('\\frac{1}{1+j\\omega}'))).not.toContain(warning);
    expect(saysOf(fromFrequency(read('\\operatorname{rect}(\\omega)'), valuesOf(), 'input'))).not.toContain(warning);
  });
});

describe('products of spectra', () => {
  const ideal = plain(response('\\operatorname{rect}(\\frac{\\omega}{20})'));

  test('the step response of the ideal low-pass rings by 9 percent', () => {
    const y = timeOf(throughFrequency(step, ideal));
    expectClose('ideal low-pass step', y.at, idealStep, grid(-6, 6), 1e-12);
    expect(Math.max(...grid(0, 1, 4000).map((t) => y.at(t).re))).toBeCloseTo(1.08949, 5);
    // The same from values and modes alone.
    const values = timeOf(throughFrequency({ spectrum: step.spectrum, onAxis: step.onAxis }, ideal));
    expectClose('ideal low-pass step without a formula', values.at, idealStep, grid(-6, 6), 1e-12);
  });

  test('the pulse response of the ideal low-pass', () => {
    const pulse = switched([fraction([1], [0, 1]), fraction([-1], [0, 1], 1)], [{ c: 1, omega: 0 }, { c: -1, omega: 0, delay: 1 }], []);
    expectClose('ideal low-pass pulse', timeOf(throughFrequency(pulse, ideal)).at, (t) => idealStep(t) - idealStep(t - 1), grid(-6, 6), 1e-12);
  });

  test('a ramp needs a double pole', () => {
    const ramp = switched([fraction([1], [0, 0, 1])], [{ c: 1, omega: 0, n: 1 }], []);
    expectClose('ideal low-pass ramp', timeOf(throughFrequency(ramp, ideal)).at,
      (t) => t * idealStep(t) + Math.cos(10 * t) / (10 * Math.PI), grid(-6, 6), 1e-9);
  });

  test('sinc keeps the lower of two band edges', () => {
    const x = plain(inputOf('\\operatorname{sinc}(5t)'));
    expectClose('sinc through a wide band', timeOf(throughFrequency(x, ideal)).at, (t) => Math.sin(5 * t) / (5 * t), grid(-20, 20), 1e-13);
    const narrow = plain(response('\\operatorname{rect}(\\frac{\\omega}{4})'));
    expectClose('sinc through a narrow band', timeOf(throughFrequency(x, narrow)).at, (t) => Math.sin(2 * t) / (5 * t), grid(-20, 20), 1e-13);
  });

  test('a slow decay at high frequencies', () => {
    const root = plain(response('\\frac{1}{\\sqrt{1+j\\omega}}'));
    expectClose('step through 1/√(1+jω)', timeOf(throughFrequency(step, root)).at, (t) => t < 0 ? 0 : erf(Math.sqrt(t)), grid(-3, 8, 111), 1e-9);
    // e^(−t²)·u(t) jumps, so its spectrum fades like 1/jω too.
    const y = timeOf(throughFrequency(plain(inputOf('e^{-t^2}u(t)')), plain(response('\\frac{1}{1-j\\omega}'))));
    expectClose('e^(−t²)·u(t) through 1/(1−jω)', y.at,
      (t) => Math.exp(t + 0.25) * Math.sqrt(Math.PI) / 2 * (1 - erf(Math.max(0, t) + 0.5)), grid(-4, 4), 1e-7);
  });

  test('lines pass one by one', () => {
    const square = plain(inputOf('\\operatorname{square}(5t)'));
    const tone = (t: number) => 4 / Math.PI * Math.sin(5 * t);
    expectClose('square wave through a low-pass', timeOf(throughFrequency(square, ideal)).at, tone, grid(-4, 4), 1e-13);
    const rest = plain(response('1-\\operatorname{rect}(\\frac{\\omega}{20})'));
    expectClose('square wave through a high-pass', timeOf(throughFrequency(square, rest)).at,
      (t) => Math.sign(Math.sin(5 * t)) - tone(t), grid(-4, 4), 1e-13);
  });

  test('keeps everlasting lines beside an exact transform', () => {
    // 1 + u(t), and u(−t) = 1 − u(t).
    const both = { ...step, spectrum: { ...step.spectrum, lines: () => [{ omega: 0, weight: real(1.5) }] } };
    expectClose('1 + u(t) through the ideal low-pass', timeOf(throughFrequency(both, ideal)).at, (t) => 1 + idealStep(t), grid(-5, 5), 1e-12);
    const before = switched([fraction([-1], [0, 1])], [{ c: -1, omega: 0 }], [{ omega: 0, weight: 0.5 }]);
    expectClose('u(−t) through the ideal low-pass', timeOf(throughFrequency(before, ideal)).at, (t) => 1 - idealStep(t), grid(-5, 5), 1e-12);
  });

  test('says why an output is infinite', () => {
    const tone = switched([fraction([0, 1], [25, 0, 1])], [{ c: 0.5, omega: 5 }, { c: 0.5, omega: -5 }],
      [{ omega: 5, weight: 0.25 }, { omega: -5, weight: 0.25 }]);
    const edge = throughFrequency(tone, plain(response('\\operatorname{rect}(\\frac{\\omega}{10})')));
    expect(missingOf(edge.picture.time)).toMatch(/jumps, so the output is infinite/);
    expect(edge.notices[0].level).toBe('stop');
    expect(missingOf(throughFrequency(tone, ideal).picture.time)).toBeNull();
  });

  test('works at every time scale', () => {
    for (const k of [1e-9, 1e3]) {
      const low = throughFrequency(step, plain(response('\\operatorname{rect}(\\frac{k\\omega}{20})', k)));
      expectClose('ideal low-pass step at scale ' + k, timeOf(low).at, (t) => idealStep(t / k), grid(-6 * k, 6 * k), 1e-12);
      const root = throughFrequency(step, plain(response('\\frac{1}{\\sqrt{1+jk\\omega}}', k)));
      expectClose('step through 1/√(1+jkω) at scale ' + k, timeOf(root).at,
        (t) => t < 0 ? 0 : erf(Math.sqrt(t / k)), grid(-3 * k, 8 * k, 111), 1e-9);
    }
  });
});

describe('poles that cancel, and poles that do not', () => {
  const window = [fraction([1], [0, 1]), fraction([-1], [0, 1], 1)];

  test('a line on a pole of the response has no output', () => {
    const integrator = plain(response('\\frac{1}{j\\omega}'));
    const resonator = plain(response('\\frac{1}{4-\\omega^2}'));
    const line = (latex: string) => plain(fromFrequency(read(latex), valuesOf(), 'input'));
    const pairs: [Spectral, Spectral][] = [
      [line('2\\pi\\delta(\\omega)'), integrator], [line('\\pi(\\delta(\\omega-2)+\\delta(\\omega+2))'), resonator],
      [plain(inputOf('e^{-t^2}+1')), integrator], [plain(inputOf('\\operatorname{square}(t)+1')), integrator],
      [plain(inputOf('\\operatorname{square}(2t)')), resonator],
      [line('2\\pi\\delta(\\omega)'), { ...step, spectrum: { ...step.spectrum, lines: () => [] } }],
    ];
    for (const [x, h] of pairs) {
      const y = throughFrequency(x, h);
      expect(missingOf(y.picture.time)).toMatch(/infinite at ω = [02], where the input never dies out/);
      expect(y.notices[0].level).toBe('stop');
    }
    // A square wave has no share at 0, and a canceled pole stops nothing.
    expect(missingOf(throughFrequency(plain(inputOf('\\operatorname{square}(t)')), integrator).picture.time)).toBeNull();
    const moving = throughFrequency(plain(inputOf('\\operatorname{square}(t)+1')), plain(response('\\frac{1-e^{-j\\omega}}{j\\omega}')));
    const still = throughFrequency(line('2\\pi\\delta(\\omega)'), plain(response('\\frac{1-e^{-j\\omega}}{j\\omega}')));
    expectClose('moving mean of 1', timeOf(still).at, () => 1, grid(-3, 3), 1e-8);
    expectClose('moving mean of 1 + square wave', timeOf(moving).at, (t) => 1 + slidingMean(t), grid(-9, 9), 1e-3);
  });

  const slidingMean = (t: number) => {
    const area = (x: number) => { const late = x - 2 * Math.PI * Math.floor(x / (2 * Math.PI)); return Math.min(late, 2 * Math.PI - late); };
    return area(t) - area(t - 1);
  };

  test('a finite window forgets the past, whatever the input did', () => {
    const through = (latex: string) => numericOutput(inputOf(latex), window);
    const known: [string, Known][] = [
      ['\\operatorname{square}(t)', slidingMean],
      ['\\frac{1}{1+|t|}', (t) => { const area = (x: number) => Math.sign(x) * Math.log(1 + Math.abs(x)); return area(t) - area(t - 1); }],
      ['\\sqrt{|t|}', (t) => { const area = (x: number) => 2 / 3 * x * Math.sqrt(Math.abs(x)); return area(t) - area(t - 1); }],
      ['e^{-(1000t)^2}', (t) => Math.sqrt(Math.PI) / 2000 * (erf(1000 * t) - erf(1000 * (t - 1)))],
    ];
    for (const [latex, exact] of known) {
      const y = through(latex);
      expectClose('window over ' + latex, timeOf(y).at, exact, grid(-7, 7), 1e-9);
      expect(saysOf(y)).not.toMatch(/pole/);
    }
    for (const latex of ['|\\sin(t)|', '\\sin(t^2)', 'e^{t^2}']) expect(missingOf(through(latex).picture.time), latex).toBeNull();
    expect(planeOf(numericOutput(inputOf('e^{-t^2}'), window)).poles).toEqual([]);
  });

  test('an unstable pole that cancels does not count', () => {
    const system = [fraction([1], [-1, 1]), fraction([-Math.E], [-1, 1], 1)];
    const known = (t: number) => Math.exp(t + 0.25) * Math.sqrt(Math.PI) / 2 * (erf(0.5 - t) + erf(t + 0.5));
    for (const y of [numericOutput(inputOf('e^{-t^2}'), system, []), numericOutput(inputOf('e^{-t^2}'), system)]) {
      expectClose('window with an unstable pole', timeOf(y).at, known, grid(-4, 6), 1e-12);
      expect(saysOf(y)).not.toMatch(/grow/);
      expect(planeOf(y).poles).toEqual([]);
      const { at, singular } = spectrumOf(y);
      expect(singular).toEqual([]);
      expect(at!(0).re).toBeCloseTo(Math.sqrt(Math.PI) * (Math.E - 1), 10);
    }
  });

  test('one pole of two may cancel', () => {
    // (1 − e^(−s))/s² ramps up for one second and then stays at 1.
    const system = [fraction([1], [0, 0, 1]), fraction([-1], [0, 0, 1], 1)];
    const twice = (x: number) => Math.sqrt(Math.PI) / 2 * x * (1 + erf(x)) + Math.exp(-x * x) / 2;
    const y = numericOutput(inputOf('e^{-t^2}'), system);
    expectClose('Gaussian through (1 − e^(−s))/s²', timeOf(y).at, (t) => twice(t) - twice(t - 1), grid(-4, 9), 1e-11);
    expect(planeOf(y).poles).toHaveLength(1);
    expect(missingOf(numericOutput(inputOf('\\operatorname{square}(t)'), system).picture.time)).toMatch(/pole at 0/);
  });

  test('a pole beside a δ is a principal value', () => {
    const textbook = fromFrequency(read('\\pi\\delta(\\omega)+\\frac{1}{j\\omega}'), valuesOf(), 'input');
    expectClose('πδ(ω) + 1/(jω)', timeOf(textbook).at, (t) => t > 0 ? 1 : 0, grid(-4, 4), 1e-14);
    expect(spectrumOf(textbook).lines(1)[0].weight.re).toBeCloseTo(0.5, 14);
    expect(spectrumOf(textbook).singular).toEqual([0]);
    expect(saysOf(textbook)).not.toMatch(/causal/);
    expectClose('the same through the ideal low-pass',
      timeOf(throughFrequency(plain(textbook), plain(response('\\operatorname{rect}(\\frac{\\omega}{20})')))).at, idealStep, grid(-5, 5), 1e-12);
    const alone = fromFrequency(read('\\frac{1}{j\\omega}'), valuesOf(), 'input');
    expectClose('1/(jω) alone', timeOf(alone).at, (t) => t > 0 ? 1 : 0, grid(-4, 4), 1e-14);
    expect(saysOf(alone)).toMatch(/causal/);
  });

  test('blames the input when it was too large in the past', () => {
    for (const [latex, pole] of [['e^{t^2}', -1], ['\\frac{e^{-2t}}{1+t^2}', -1], ['e^{-t^3}', 0]] as const) {
      const y = numericOutput(inputOf(latex), firstOrder(pole));
      expect(y.notices[0]).toEqual({ level: 'stop', fix: 'switch-on', text: 'The input was infinitely large in the distant past, so the output is infinite.' });
    }
    expect(missingOf(numericOutput(inputOf('\\frac{e^{-2t}}{1+t^2}'), firstOrder(-3)).picture.time)).toBeNull();
    expect(missingOf(inputOf('\\frac{e^{-2t}}{1+t^2}').picture.spectrum)).toBe('x(t) grows toward the past, so it has no Fourier transform.');
    expect(missingOf(inputOf('\\sqrt{t}u(t)').picture.spectrum)).toBe('x(t) grows, so it has no Fourier transform.');
  });

  test('resonance grows, and says so', () => {
    const resonator = plain(response('\\frac{1}{4-\\omega^2}'));
    const tone = switched([fraction([2], [4, 0, 1])], [{ c: 1, omega: 2 }, { c: 1, omega: -2 }], []);
    for (const y of [throughFrequency(tone, resonator), throughFrequency(step, plain(response('\\frac{1}{j\\omega}'))),
      numericOutput(inputOf('\\operatorname{square}(2t)u(t)'), [fraction([1], [4, 0, 1])])]) {
      expect(saysOf(y)).toMatch(/keeps growing/);
      expect(missingOf(y.picture.spectrum)).toMatch(/y\(t\) grows/);
      expect(missingOf(y.picture.time)).toBeNull();
    }
    expectClose('sin(2t)·u(t) at resonance', timeOf(throughFrequency(tone, resonator)).at,
      (t) => t < 0 ? 0 : (Math.sin(2 * t) - 2 * t * Math.cos(2 * t)) / 8, grid(-3, 12), 1e-12);
  });

  test('densities are infinite at their poles', () => {
    const h = spectrumOf(response('\\frac{1}{4-\\omega^2}'));
    expect([...h.singular!].sort()).toEqual([-2, 2]);
    expect(h.at!(2).re).toBe(Infinity);
    expect(h.at!(1).re).toBeCloseTo(1 / 3, 14);
    const y = spectrumOf(throughFrequency(step, plain(response('\\frac{1}{4-\\omega^2}'))));
    expect([...y.singular!].sort()).toEqual([-2, 0, 2]);
    // y(t) is (1 − cos(2t))/4 from zero on, and each line holds half of it.
    expect(y.lines(3).map(({ omega, weight }) => [omega, Number(weight.re.toFixed(9))])).toEqual([[-2, -0.0625], [0, 0.125], [2, -0.0625]]);
    const square = spectrumOf(inputOf('\\operatorname{square}(t)u(t)'));
    expect(square.singular!.filter((omega) => omega > 0 && omega < 6).map((omega) => Math.round(omega))).toEqual([1, 3, 5]);
    // A pole that is not listed would set the scale of the plot.
    const known = new Set(square.singular);
    const others = square.knots(0, 300).filter((omega) => !known.has(omega));
    expect(square.singular!.length).toBeGreaterThan(300);
    expect(Math.max(...others.map((omega) => Math.hypot(square.at!(omega).re, square.at!(omega).im)))).toBeLessThan(10);
    expect(square.at!(3).re).toBe(Infinity);
    expect(Number.isFinite(square.at!(2).im)).toBe(true);
    const kept = spectrumOf(numericOutput(inputOf('e^{-t^2}u(t)'), firstOrder(0)));
    expect(kept.singular).toEqual([0]);
    expect(kept.lines(1)[0].weight.re).toBeCloseTo(Math.sqrt(Math.PI) / 4, 12);
  });
});

test('stays quick while a slider moves', () => {
  const second = [fraction([9], [9, 0.6, 1])];
  const draw = (side: NumericSide) => {
    const [lo, hi] = side.fit!.time;
    const { at } = timeOf(side);
    for (let i = 0; i < 600; i += 1) at(lo + (hi - lo) * i / 599);
    const [from, to] = side.fit!.omega;
    const spectrum = spectrumOf(side);
    for (let i = 0; i < 400; i += 1) spectrum.at?.(from * (to / from) ** (i / 399));
    spectrum.lines(to);
  };
  const runs: Record<string, (k: number) => void> = {};
  const inputs = ['e^{-kt^2}', '\\operatorname{square}(5kt)', '\\operatorname{sinc}(5kt)', 'e^{-kt^2}u(t)', '\\operatorname{square}(5t)e^{-kt}u(t)'];
  for (const latex of inputs) {
    runs[latex] = (k) => {
      const x = inputOf(latex, k);
      draw(x);
      draw(numericOutput(x, second));
    };
  }
  runs['step through rect'] = (k) => {
    const h = response('\\operatorname{rect}(\\frac{\\omega}{20k})', k);
    draw(h);
    draw(throughFrequency(step, plain(h)));
  };
  for (const [name, run] of Object.entries(runs)) {
    const times = Array.from({ length: 15 }, (_, i) => {
      const start = performance.now();
      run(1 + i / 100);
      return performance.now() - start;
    }).sort((a, b) => a - b);
    measured.push(name + ' ' + times[7].toFixed(1) + ' ms');
    // The goal is 30 ms. The limit leaves room for a busy computer.
    expect(times[7], name).toBeLessThan(120);
  }
  if (process.env.SHOW_MEASURED) console.log(measured.join('\n'));
});
