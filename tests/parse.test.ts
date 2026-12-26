import { describe, expect, test } from 'vitest';
import { EntryError, namesIn, parse, parseList } from '../src/entry/parse';
import { constantOf } from '../src/math/exact';

const none = new Map<string, number>();
const value = (latex: string, values: ReadonlyMap<string, number> = none) => {
  const { re, im } = constantOf(parse(latex)!, values);
  return im ? [re, im] : re;
};
const problem = (latex: string) => {
  try {
    parse(latex);
  } catch (error) {
    if (error instanceof EntryError) return error.message;
    throw error;
  }
  return null;
};

describe('numbers', () => {
  test('SI prefixes', () => {
    expect(value('1k')).toBe(1000);
    expect(value('(1k)(1u)')).toBeCloseTo(1e-3, 18);
    expect(value('4.7\\mu')).toBeCloseTo(4.7e-6, 18);
    expect(value('2M+3m')).toBe(2000000.003);
    expect(value('10\\mathrm{n}')).toBeCloseTo(1e-8, 20);
  });
  test('a prefix only counts right after a number', () => {
    expect(value('2\\cdot k', new Map([['k', 7]]))).toBe(14);
    expect(value('k', new Map([['k', 7]]))).toBe(7);
    expect(value('2k_1', new Map([['k_{1}', 5]]))).toBe(10);
  });
  test('scientific notation and plain e', () => {
    expect(value('3e-3')).toBe(0.003);
    expect(value('2e^{0}')).toBe(2);
    expect(value('2.5\\cdot10^{3}')).toBe(2500);
  });
  test('2u(t) is twice a step', () => {
    expect(value('2u(3)')).toBe(2);
    expect(value('2u(-3)')).toBe(0);
  });
});

describe('arithmetic', () => {
  test('signs, order and implicit products', () => {
    expect(value('-2^2')).toBe(-4);
    expect(value('1-2-3')).toBe(-4);
    expect(value('2(3+4)5')).toBe(70);
    expect(value('6/2(3)')).toBe(9);
    expect(value('\\frac{1}{1+\\frac{1}{2}}')).toBeCloseTo(2 / 3, 15);
    expect(value('3\\cdot-2')).toBe(-6);
    expect(value('2^{3^{2}}')).toBe(512);
  });
  test('functions', () => {
    expect(value('\\cos0')).toBe(1);
    expect(value('\\sin^2(1)+\\cos^2(1)')).toBeCloseTo(1, 15);
    expect(value('\\sqrt{16}')).toBe(4);
    expect(value('|{-3}|+|2|')).toBe(5);
    expect(value('\\left|-3\\right|')).toBe(3);
    expect(value('e^{j\\pi}')).toEqual([-1, expect.closeTo(0, 15)]);
    expect(value('\\exp(1)')).toBeCloseTo(Math.E, 15);
    expect(value('\\sqrt{-4}')).toEqual([0, 2]);
  });
  test('names in reading order', () => {
    expect([...namesIn(parse('b\\cos(at)+\\tau_{1}b')!)]).toEqual(['b', 'a', 't', '\\tau_{1}']);
  });
});

describe('unfinished or wrong entries', () => {
  test('empty', () => {
    expect(parse('')).toBeNull();
    expect(parse('\\,')).toBeNull();
  });
  test('each has a sentence', () => {
    for (const latex of ['1+', '\\frac{1}{}', '\\frac{}{s}', '()', 's^{}', 's^', '1..2', '\\foo', 'u', '\\delta', '\\cos', '=3', '1)', '\\sqrt{}', '1\\pm2', 'abc(\\placeholder{})']) {
      expect(problem(latex), latex).toMatch(/\.$/);
    }
  });
  test('a dangling product', () => {
    expect(problem('2\\cdot')).toContain('missing after the ·');
  });
  test('an open parenthesis counts as closed at the end', () => {
    expect(value('2(3+4')).toBe(14);
  });
});

describe('lists of roots', () => {
  const list = (latex: string) => parseList(latex).map((node) => constantOf(node, none));
  test('pairs and commas', () => {
    expect(list('-1,-2\\pm3j')).toEqual([{ re: -1, im: 0 }, { re: -2, im: 3 }, { re: -2, im: -3 }]);
    expect(list('\\pm5j')).toEqual([{ re: 0, im: 5 }, { re: expect.closeTo(0), im: -5 }]);
    expect(list('')).toEqual([]);
    expect(list('-1k,')).toEqual([{ re: -1000, im: expect.closeTo(0) }]);
  });
  test('wrong use', () => {
    expect(() => parseList('1 2;3')).toThrow(EntryError);
    expect(() => parseList('(1\\pm2)j')).toThrow(EntryError);
  });
});

test('U and H of t are steps, and a decimal comma is named', () => {
  expect(parse('U(t-1)')).toEqual(parse('u(t-1)'));
  expect(parse('H(t)')).toEqual(parse('u(t)'));
  expect(parse('U(s+1)')).not.toEqual(parse('u(s+1)'));
  for (const latex of ['0,5', '\\frac{1}{s+0,5}', '(s+0,5)']) expect(() => parse(latex)).toThrow('Use a point for decimals.');
});

test('an angle in degrees and a character without a meaning', () => {
  expect(value('\\cos(60deg)')).toBeCloseTo(0.5, 12);
  expect(() => parse('2\\operatorname{unreadable}t')).toThrow('A character here has no meaning.');
});

describe('commas', () => {
  test.each(['u(t),', ',u(t)', 'u(t,1)', '\\frac{1,}{s}'])('asks to take one out of %s', (latex) => {
    expect(() => parse(latex)).toThrow('Take out the comma.');
  });
  test('knows a decimal comma', () => { expect(() => parse('0,5')).toThrow('Use a point for decimals.'); });
});
