import { describe, expect, test } from 'vitest';
import { add, magnitude, multiply, real, scale, subtract } from '../src/math/complex';
import type { Complex } from '../src/math/complex';
import {
  addFactored, cascade, expand, factor, fromRoots, modeAt, polyAdd, polyAt, polyMultiply, roots, series, valueAt,
} from '../src/math/rational';
import type { Factored, Source } from '../src/math/rational';

const c = (re: number, im = 0): Complex => ({ re, im });
const poly = (...coefficients: number[]) => coefficients.map((x) => real(x));
const distance = (a: Complex, b: Complex) => magnitude(subtract(a, b));

/** Pairs each expected root with the nearest one found, and gives the largest relative error. */
function worst(found: readonly Complex[], expected: readonly Complex[]): number {
  expect(found).toHaveLength(expected.length);
  const waiting = [...found];
  return Math.max(0, ...expected.map((z) => {
    waiting.sort((a, b) => distance(a, z) - distance(b, z));
    return distance(waiting.shift()!, z) / (magnitude(z) || 1);
  }));
}

/** Repeatable random numbers. */
function randomizer(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

describe('roots', () => {
  test('repeated roots come out exact', () => {
    for (const times of [2, 3, 4, 5, 6]) {
      for (const at of [-1, -1000, -0.3, 2.5e-9, -7e11]) {
        const found = roots(fromRoots(Array.from({ length: times }, () => c(at))));
        expect(worst(found, Array.from({ length: times }, () => c(at)))).toBeLessThan(1e-13);
        // They must be equal to each other, so that partial fractions treat them as one.
        expect(found.every((z) => z.re === found[0].re && z.im === 0)).toBe(true);
      }
    }
  });
  test('repeated conjugate pairs', () => {
    const expected = [c(-1, 3), c(-1, -3), c(-1, 3), c(-1, -3), c(-2)];
    expect(worst(roots(fromRoots(expected)), expected)).toBeLessThan(1e-12);
  });
  test('poles on the jω axis have no real part', () => {
    const p = polyMultiply(polyMultiply(poly(25, 0, 1), poly(1, 1)), poly(3, 0.7, 1));
    const axis = roots(p).filter((z) => Math.abs(Math.abs(z.im) - 5) < 1e-6);
    expect(axis).toHaveLength(2);
    expect(axis.every((z) => z.re === 0)).toBe(true);
    const repeated = roots(polyMultiply(polyMultiply(poly(49, 0, 1), poly(49, 0, 1)), poly(2, 1)));
    expect(repeated.filter((z) => z.re === 0)).toHaveLength(4);
  });
  test('slight damping survives', () => {
    const [z] = roots(poly(1, 1e-10, 1));
    expect(z.re).toBeCloseTo(-5e-11, 15);
    expect(roots(polyMultiply(poly(1, 1e-9, 1), poly(3, 1))).some((w) => Math.abs(w.re + 5e-10) < 1e-14)).toBe(true);
  });
  test('close roots stay apart', () => {
    const expected = [c(-1), c(-1.0001), c(-3)];
    expect(worst(roots(fromRoots(expected)), expected)).toBeLessThan(1e-9);
  });
  test('from picoseconds to hours', () => {
    const expected = [c(-1 / 3600), c(-1), c(-2e6, 5e6), c(-2e6, -5e6), c(-1e12)];
    expect(worst(roots(fromRoots(expected)), expected)).toBeLessThan(1e-12);
    const tiny = [c(-1e12), c(-3e12), c(-2e12, 1e12), c(-2e12, -1e12)];
    expect(worst(roots(fromRoots(tiny)), tiny)).toBeLessThan(1e-12);
  });
  test('roots at zero are exact', () => {
    expect(roots(poly(0, 0, 3, 1)).filter((z) => z.re === 0 && z.im === 0)).toHaveLength(2);
  });
  test('random polynomials', () => {
    const random = randomizer(7);
    for (let i = 0; i < 300; i += 1) {
      const expected: Complex[] = [];
      while (expected.length < 1 + i % 8) {
        const size = 10 ** (4 * random() - 2);
        if (random() < 0.5) expected.push(c(-size));
        else {
          const angle = Math.PI * (0.52 + 0.46 * random());
          expected.push(c(size * Math.cos(angle), size * Math.sin(angle)), c(size * Math.cos(angle), -size * Math.sin(angle)));
        }
      }
      const p = fromRoots(expected);
      const found = roots(p);
      expect(found).toHaveLength(expected.length);
      // Judge by the polynomial that the roots make, since close roots are sensitive.
      const again = fromRoots(found);
      p.forEach((coefficient, k) => expect(distance(again[k], coefficient)).toBeLessThan(1e-10 * magnitude(coefficient)));
      // Every root is real or has an exact mirror image.
      for (const z of found) expect(found.some((w) => w.re === z.re && w.im === -z.im || z.im === 0)).toBe(true);
    }
  });
  test('complex coefficients', () => {
    const expected = [c(-1, 2), c(-3, -1), c(0, 4)];
    expect(worst(roots(fromRoots(expected)), expected)).toBeLessThan(1e-13);
  });
});

test('adding polynomials drops what rounding leaves', () => {
  expect(polyAdd(poly(1, 0.1 + 0.2), poly(1, -0.3))).toEqual(poly(2));
});

const pole = (at: Complex, source: Source = 'system') => ({ at, source });
const plain = (gain: number, zeros: Complex[], poles: Complex[]): Factored =>
  ({ delay: 0, gain: real(gain), zeros, poles: poles.map((at) => pole(at)), canceled: [] });
const inTime = (f: Factored, t: number) => expand(f).modes.map((mode) => modeAt(mode, t)).reduce(add, c(0));

describe('factored fractions', () => {
  test('factor cancels common roots and remembers them', () => {
    const f = factor(poly(-1, 1), polyMultiply(poly(-1, 1), poly(2, 1)), 0, 'system');
    expect(f.zeros).toEqual([]);
    expect(f.poles.map(({ at }) => at.re)).toEqual([-2]);
    expect(f.canceled).toHaveLength(1);
  });
  test('value, delay and a pole', () => {
    const f = { ...plain(6, [c(-1)], [c(-2), c(-3)]), delay: 0.5 };
    const s = c(0.3, 2);
    const expected = multiply(multiply(scale(c(1.3, 2), 6 * Math.exp(-0.15)), c(Math.cos(1), -Math.sin(1))),
      (() => {
        const bottom = multiply(c(2.3, 2), c(3.3, 2));
        const size = bottom.re ** 2 + bottom.im ** 2;
        return c(bottom.re / size, -bottom.im / size);
      })());
    expect(distance(valueAt(f, s), expected)).toBeLessThan(1e-14);
    expect(valueAt(f, c(-2)).re).toBe(Infinity);
  });
  test('partial fractions known by hand', () => {
    // 1/((s + 1)(s + 2)) gives e^(−t) − e^(−2t)
    expect(inTime(plain(1, [], [c(-1), c(-2)]), 0.7).re).toBeCloseTo(Math.exp(-0.7) - Math.exp(-1.4), 14);
    // 1/(s + 1)³ gives t²·e^(−t)/2
    expect(inTime(plain(1, [], [c(-1), c(-1), c(-1)]), 2).re).toBeCloseTo(2 * Math.exp(-2), 14);
    // s/(s² + 25) gives cos(5t)
    expect(inTime(plain(1, [c(0)], [c(0, 5), c(0, -5)]), 0.3).re).toBeCloseTo(Math.cos(1.5), 14);
  });
  test('impulses from long division', () => {
    // (s + 1)²/(s + 3) = s − 1 + 4/(s + 3)
    const { impulses, modes } = expand(plain(1, [c(-1), c(-1)], [c(-3)]));
    expect(impulses.map(({ re }) => re)).toEqual([-1, 1]);
    expect(modes).toHaveLength(1);
    expect(modes[0].c.re).toBeCloseTo(4, 14);
  });
  test('nearly equal poles act like a repeated pole', () => {
    for (const times of [2, 3, 4, 5]) {
      for (const gap of [0, 1e-12, 1e-9, 1e-7, 1e-6, 1e-5, 1e-4, 1e-3, 3e-3, 0.01, 0.03]) {
        const poles = Array.from({ length: times }, (_, i) => c(-1 - i * gap));
        const factorial = [1, 1, 2, 6, 24][times - 1];
        for (const t of [0.5, 2, 6]) {
          // The terms of evenly spaced poles add up to a power of one difference.
          const exact = Math.exp(-t) * (gap ? -Math.expm1(-gap * t) / gap : t) ** (times - 1) / factorial;
          expect(Math.abs(inTime(plain(1, [], poles), t).re / exact - 1), times + ' poles ' + gap + ' apart').toBeLessThan(1e-8);
        }
      }
    }
  });
  test('close poles that are only partly within one group', () => {
    for (const gap of [0.005, 0.01, 0.015, 0.02, 0.03, 0.05]) {
      const poles = Array.from({ length: 6 }, (_, i) => c(-1 - i * gap));
      for (const t of [2, 5, 12]) {
        const exact = Math.exp(-t) * (-Math.expm1(-gap * t) / gap) ** 5 / 120;
        expect(Math.abs(inTime(plain(1, [], poles), t).re / exact - 1), gap + ' apart').toBeLessThan(1e-6);
      }
    }
  });
  test('a sum of fractions has the right values, zeros and poles', () => {
    const total = addFactored([plain(1, [], [c(-1)]), plain(1, [], [c(-1), c(-2)]), plain(-3, [c(0)], [c(-5)])]);
    expect(total.poles).toHaveLength(3);
    const s = c(0.4, 1.7);
    const parts = [plain(1, [], [c(-1)]), plain(1, [], [c(-1), c(-2)]), plain(-3, [c(0)], [c(-5)])].map((f) => valueAt(f, s));
    expect(distance(valueAt(total, s), parts.reduce(add))).toBeLessThan(1e-13);
    expect(addFactored([plain(1, [], [c(-1)]), plain(-1, [], [c(-1)])]).gain).toEqual(real(0));
  });
  test('a cascade keeps track of whose pole is whose', () => {
    const y = cascade({ ...plain(1, [], []), poles: [pole(c(0), 'input')] }, plain(1, [], [c(0)]));
    expect(y.poles.map(({ source }) => source)).toEqual(['input', 'system']);
    expect(expand(y).modes).toEqual([{ c: real(1), n: 1, a: c(0), source: 'both' }]);
  });
  test('series around a point', () => {
    // 1/(1 − s) around 0
    series(real(-1), [], [c(1)], c(0), 6).forEach((term) => expect(term.re).toBeCloseTo(1, 14));
    const [value, slope] = series(real(2), [c(-3)], [c(-1), c(-4)], c(1), 2);
    const f = (s: number) => 2 * (s + 3) / ((s + 1) * (s + 4));
    expect(value.re).toBeCloseTo(f(1), 14);
    expect(slope.re).toBeCloseTo((f(1 + 1e-5) - f(1 - 1e-5)) / 2e-5, 8);
  });
  test('polyAt agrees with the roots', () => {
    const at = c(1.5, -2);
    const p = fromRoots([c(-1), c(-2, 1), c(-2, -1)], real(4));
    expect(p.every(({ im }) => im === 0)).toBe(true);
    const expected = [c(-1), c(-2, 1), c(-2, -1)].map((z) => subtract(at, z)).reduce(multiply, real(4));
    expect(distance(polyAt(p, at), expected)).toBeLessThan(1e-12);
  });
});
