import { describe, expect, test } from 'vitest';
import { EntryError, parse } from '../src/entry/parse';
import { add, exp, magnitude, multiply, scale, subtract } from '../src/math/complex';
import type { Complex } from '../src/math/complex';
import { NotExact, constantOf, domainOf, fromLaplace, fromTime } from '../src/math/exact';
import type { Exact } from '../src/math/exact';
import { modeAt, valueAt } from '../src/math/rational';

const none = new Map<string, number>();
const c = (re: number, im = 0): Complex => ({ re, im });
const named = (latex: string) => latex.replace(/\b(rect|tri|sinc|square)\b/g, '\\operatorname{$1}');
const inTime = (latex: string, values = none) => fromTime(parse(named(latex))!, values, 'input');
const inS = (latex: string, values = none) => fromLaplace(parse(latex)!, values, 's', 'system');
const inOmega = (latex: string, values = none) => fromLaplace(parse(latex)!, values, 'omega', 'system');

/** Adds up the modes, without impulses. */
function valueOf({ everlasting, switched }: Exact, t: number): Complex {
  return [
    ...everlasting.map((mode) => modeAt(mode, t)),
    ...switched.filter(({ delay }) => delay <= t).flatMap(({ delay, modes }) => modes.map((mode) => modeAt(mode, t - delay))),
  ].reduce(add, c(0));
}
const transformOf = ({ pieces }: Exact, s: Complex) => pieces.map((piece) => valueAt(piece, s)).reduce(add, c(0));

const step = (t: number) => t >= 0 ? 1 : 0;

describe('expressions in t', () => {
  const cases: [string, (t: number) => number][] = [
    ['3', () => 3],
    ['t', (t) => t],
    ['(2t-1)^3', (t) => (2 * t - 1) ** 3],
    ['\\cos(5t)', (t) => Math.cos(5 * t)],
    ['\\sin(5t+1)u(t)', (t) => Math.sin(5 * t + 1) * step(t)],
    ['\\sin^2(t)\\cos(3t)', (t) => Math.sin(t) ** 2 * Math.cos(3 * t)],
    ['e^{-2t}u(t-1)', (t) => Math.exp(-2 * t) * step(t - 1)],
    ['t^2e^{-t}\\cos(4t)u(t+0.5)', (t) => t * t * Math.exp(-t) * Math.cos(4 * t) * step(t + 0.5)],
    ['u(-t)', (t) => t > 0 ? 0 : 1],
    ['u(3-2t)', (t) => t > 1.5 ? 0 : 1],
    ['(1+u(t))(2-u(t-1))', (t) => (1 + step(t)) * (2 - step(t - 1))],
    ['(u(t)-u(t-2))^2t', (t) => t * (step(t) - step(t - 2)) ** 2],
    ['rect(t)', (t) => Math.abs(t) < 0.5 ? 1 : 0],
    ['rect(3-2t)', (t) => Math.abs(3 - 2 * t) < 0.5 ? 1 : 0],
    ['tri(t)', (t) => Math.max(0, 1 - Math.abs(t))],
    ['tri(1-2t)\\cos(t)', (t) => Math.max(0, 1 - Math.abs(1 - 2 * t)) * Math.cos(t)],
    ['\\cosh(t)-\\sinh(2t)u(t)', (t) => Math.cosh(t) - Math.sinh(2 * t) * step(t)],
    ['\\exp(1-3t)', (t) => Math.exp(1 - 3 * t)],
    ['2^{-t}', (t) => 2 ** -t],
    ['\\frac{u(t)}{e^{2t}}', (t) => step(t) * Math.exp(-2 * t)],
    ['\\sqrt{2}t', (t) => Math.SQRT2 * t],
    ['(4e^{-2t})^{0.5}', (t) => 2 * Math.exp(-t)],
    ['|t|', (t) => Math.abs(t)],
    ['e^{-|2t-1|}', (t) => Math.exp(-Math.abs(2 * t - 1))],
    ['|t|-|t-1|u(t+2)', (t) => Math.abs(t) - Math.abs(t - 1) * step(t + 2)],
  ];
  test.each(cases)('%s', (latex, expected) => {
    const signal = inTime(latex);
    for (const t of [-3.1, -1.7, -0.6, -0.3, -0.01, 0.01, 0.2, 0.7, 1.2, 1.45, 1.9, 2.6, 4]) {
      const { re, im } = valueOf(signal, t);
      expect(Math.abs(re - expected(t)), 'at t = ' + t).toBeLessThan(1e-11 * (1 + Math.abs(expected(t))));
      expect(Math.abs(im)).toBeLessThan(1e-11);
    }
  });
  test('impulses take the value of the other factor', () => {
    expect(inTime('e^{-t}\\delta(t-2)').switched).toEqual([{ delay: 2, modes: [], impulses: [c(expect.closeTo(Math.exp(-2), 14) as unknown as number)] }]);
    expect(inTime('\\delta(4-2t)').switched[0]).toMatchObject({ delay: 2, impulses: [c(0.5)] });
    expect(inTime('u(t-1)\\delta(t)').switched).toEqual([]);
    expect(inTime('t\\delta(t)').switched).toEqual([]);
  });
  test('cancellation leaves nothing behind', () => {
    const one = inTime('\\sin^2(3t)+\\cos^2(3t)');
    expect(one.everlasting).toHaveLength(1);
    expect(one.everlasting[0].c.re).toBeCloseTo(1, 14);
    expect(inTime('(t-t)u(t)').switched).toEqual([]);
  });
  test('waves and pulses of a constant', () => {
    const values = ['square(1)', 'square(-1)', 'saw(\\pi)', 'triangle(0)', 'triangle(\\pi)', 'sinc(0)', 'u(0)', 'tri(0.25)'].map((latex) =>
      constantOf(parse(latex.replace(/^[a-z]{3,}/, '\\operatorname{$&}'))!, none).re);
    expect(values).toEqual([1, -1, 0, 1, -1, 1, 0.5, 0.75]);
  });
  test('sliders', () => {
    expect(valueOf(inTime('Ae^{-at}u(t)', new Map([['A', 3], ['a', 2]])), 0.5).re).toBeCloseTo(3 * Math.exp(-1), 14);
  });
  test('the transform matches the integral', () => {
    for (const latex of ['t^2e^{-t}\\cos(4t)u(t-0.5)', '\\sin(3t)(u(t)-u(t-2))', 'tri(t-1)', '\\delta(t-1)+e^{-2t}u(t)']) {
      const signal = inTime(latex);
      const s = c(0.8, 1.3);
      let integral = signal.switched.flatMap(({ delay, impulses }) => impulses.map((weight) => multiply(weight, exp(scale(s, -delay))))).reduce(add, c(0));
      // The switches are at multiples of 0.5, so the midpoint rule stays clear of them.
      const h = 1e-3;
      for (let t = h / 2; t < 40; t += h) integral = add(integral, multiply(valueOf(signal, t), scale(exp(scale(s, -t)), h)));
      expect(magnitude(subtract(integral, transformOf(signal, s))), latex).toBeLessThan(2e-6);
    }
  });
  test('outside the class', () => {
    for (const latex of ['e^{-t^2}', '\\cos(t^2)', '\\frac{1}{t}', '\\sqrt{t}', '|\\cos(t)|', 'sinc(t)', 'square(t)', 'u(\\cos(t))', 't^t', '\\frac{\\sin(t)}{t}', 't^{0.5}', 'e^{u(t)}']) {
      expect(() => inTime(latex), latex).toThrow(NotExact);
    }
  });
  test('never works', () => {
    for (const latex of ['\\frac{1}{t-t}', '\\delta(t)^2', '\\delta(3)', 'u(jt)', '0^{t}']) {
      expect(() => inTime(latex), latex).toThrow(EntryError);
    }
    expect(() => domainOf(parse('st')!)).toThrow('Use one variable. This entry mixes t and s.');
    expect(() => domainOf(parse('\\cos(\\omega t)')!)).toThrow('This entry mixes t and ω. Type w0 for a fixed frequency.');
    expect(domainOf(parse('\\cos(\\omega_0t)')!)).toBe('time');
  });
});

describe('expressions in s', () => {
  const s = c(0.7, 1.9);
  const over = (a: Complex, b: Complex) => multiply(a, scale(c(b.re, -b.im), 1 / (b.re ** 2 + b.im ** 2)));
  const plus = (z: Complex, x: number) => c(z.re + x, z.im);
  const cases: [string, Complex][] = [
    ['\\frac{1}{1+(1k)(1u)s}', over(c(1000), plus(s, 1000))],
    ['(s+1)^{-2}', over(c(1), multiply(plus(s, 1), plus(s, 1)))],
    ['\\frac{1}{s}+\\frac{2}{s+1}-3', add(over(c(1), s), plus(over(c(2), plus(s, 1)), -3))],
    ['\\frac{s}{1+\\frac{1}{s+\\frac{1}{s}}}', over(s, plus(over(c(1), add(s, over(c(1), s))), 1))],
    ['e^{-2s+1}\\frac{1}{s}', multiply(exp(plus(scale(s, -2), 1)), over(c(1), s))],
    ['\\frac{1-e^{-s}}{s^2}', over(subtract(c(1), exp(scale(s, -1))), multiply(s, s))],
    ['(1+e^{-s})^2', multiply(plus(exp(scale(s, -1)), 1), plus(exp(scale(s, -1)), 1))],
    ['2^{-s}', exp(scale(s, -Math.LN2))],
    ['\\cosh(s)', scale(add(exp(s), exp(scale(s, -1))), 0.5)],
  ];
  test.each(cases)('%s', (latex, expected) => {
    expect(magnitude(subtract(transformOf(inS(latex), s), expected))).toBeLessThan(1e-12 * magnitude(expected));
  });
  test('typed powers keep exact repeated poles', () => {
    const [{ poles }] = inS('\\frac{1}{(3s+1)^5}').pieces;
    expect(poles).toHaveLength(5);
    expect(new Set(poles.map(({ at }) => at.re))).toEqual(new Set([-1 / 3]));
  });
  test('only real cancellations count as hidden', () => {
    const canceled = (latex: string) => inS(latex).pieces.flatMap((piece) => piece.canceled).map(({ re }) => Math.round(re * 1e6) / 1e6);
    expect(canceled('\\frac{s-1}{(s-1)(s+2)}')).toEqual([1]);
    expect(canceled('\\frac{s-1}{s^2+s-2}')).toEqual([1]);
    // Closing a loop around 3/(s − 1) hides nothing.
    expect(canceled('\\frac{\\frac{3}{s-1}}{1+\\frac{3}{s-1}}')).toEqual([]);
    expect(canceled('\\frac{\\frac{3}{(s-1)(s+2)}}{1+\\frac{3}{s^2+s-2}}')).toEqual([]);
    expect(canceled('\\frac{1}{s-1}+\\frac{1}{(s-1)(s+2)}')).toEqual([]);
    expect(canceled('\\frac{1}{s+1}+\\frac{1}{s^2+3s+2}')).toEqual([]);
  });
  test('ω is −j·s', () => {
    expect(inOmega('\\frac{1}{1+j\\omega}').pieces[0].poles.map(({ at }) => at)).toEqual([c(-1)]);
    expect(inOmega('\\frac{1}{4-\\omega^2+2j\\omega}').pieces[0].poles.every(({ at }) => Math.abs(at.re + 1) < 1e-14)).toBe(true);
    expect(inOmega('e^{-3j\\omega}').pieces[0].delay).toBe(3);
    expect(inOmega('\\frac{2\\sin(\\omega)}{\\omega}').switched.map(({ delay }) => delay)).toEqual([-1, 1]);
    expect(inOmega('\\operatorname{sinc}(\\omega)').switched).toMatchObject([{ delay: -1, modes: [{ c: c(0.5), n: 0 }] }, { delay: 1, modes: [{ c: c(-0.5), n: 0 }] }]);
    for (const latex of ['e^{-\\omega}', 'e^{-\\omega^2}', '|\\omega|', 'u(\\omega)', '\\delta(\\omega)']) expect(() => inOmega(latex), latex).toThrow(NotExact);
  });
  test('outside the class', () => {
    for (const latex of ['\\frac{1}{\\sqrt{s}}', 's^{0.5}', '\\frac{1}{1+e^{-s}}', 'e^{s^2}', 'e^{\\frac{1}{s}}', '|s|', '\\sin(s)', 'e^{js}']) {
      expect(() => inS(latex), latex).toThrow(NotExact);
    }
  });
  test('never works', () => {
    for (const latex of ['\\frac{1}{s-s}', '\\frac{1}{0}', 'u(s)', '(s+1)^{200}', '(s-s)^{-1}']) expect(() => inS(latex), latex).toThrow(EntryError);
  });
});
