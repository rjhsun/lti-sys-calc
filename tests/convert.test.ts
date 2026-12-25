import { describe, expect, test } from 'vitest';
import { convertInput } from '../src/entry/convert';

const convert = (latex: string, to: 'time' | 'transform', values: Record<string, number> = {}) =>
  convertInput(latex, to === 'time' ? 'transform' : 'time', to, new Map(Object.entries(values)));

describe('x(t) to a transform', () => {
  const cases: [string, string][] = [
    ['u(t)', '\\frac{1}{s}'],
    ['\\delta(t)', '1'],
    ['5u(t)', '\\frac{5}{s}'],
    ['tu(t)', '\\frac{1}{s^2}'],
    ['e^{-2t}u(t)', '\\frac{1}{s+2}'],
    ['\\cos(5t)u(t)', '\\frac{s}{s^2+25}'],
    ['u(t-2)', 'e^{-2s}\\frac{1}{s}'],
    ['\\operatorname{rect}(t)', 'e^{0.5s}\\frac{1}{s}-e^{-0.5s}\\frac{1}{s}'],
    ['1', '2\\pi\\delta\\left(\\omega\\right)'],
    ['\\cos(5t)', '\\pi\\delta\\left(\\omega-5\\right)+\\pi\\delta\\left(\\omega+5\\right)'],
    ['\\sin(3t)', '-j\\pi\\delta\\left(\\omega-3\\right)+j\\pi\\delta\\left(\\omega+3\\right)'],
    ['e^{-|t|}', '\\frac{-2}{\\left(j\\omega+1\\right)\\left(j\\omega-1\\right)}'],
  ];
  test.each(cases)('%s', (from, to) => { expect(convert(from, 'transform')).toBe(to); });
  test('letters take the values of their sliders', () => {
    expect(convert('e^{-at}u(t)', 'transform', { a: 3 })).toBe('\\frac{1}{s+3}');
  });
  test.each(['e^{-t^2}', '\\operatorname{square}(t)', 'e^{t}', 'u(-t)', 't', 'cos(', ''])('%s has no short transform', (from) => {
    expect(convert(from, 'transform')).toBeNull();
  });
});

describe('a transform to x(t)', () => {
  const cases: [string, string][] = [
    ['\\frac{1}{s}', 'u\\left(t\\right)'],
    ['1', '\\delta\\left(t\\right)'],
    ['\\frac{s}{s+1}', '\\delta\\left(t\\right)-e^{-t}u\\left(t\\right)'],
    ['\\frac{1}{s^2+2s+5}', '0.5e^{-t}\\sin\\left(2t\\right)u\\left(t\\right)'],
    ['\\frac{1}{(s+1)(s+2)}', '\\left(e^{-t}-e^{-2t}\\right)u\\left(t\\right)'],
    ['\\frac{e^{-2s}}{s+1}', 'e^{-\\left(t-2\\right)}u\\left(t-2\\right)'],
    ['\\frac{s+2}{s^2+4}', '1.41421\\cos\\left(2t-\\frac{\\pi}{4}\\right)u\\left(t\\right)'],
    ['\\frac{1}{j\\omega+2}', 'e^{-2t}u\\left(t\\right)'],
    ['\\pi\\delta(\\omega-3)+\\pi\\delta(\\omega+3)', '\\cos\\left(3t\\right)'],
  ];
  test.each(cases)('%s', (from, to) => { expect(convert(from, 'time')).toBe(to); });
  test.each(['s', '\\operatorname{rect}(\\omega)', 'e^{-\\omega^2}'])('%s has no short x(t)', (from) => {
    expect(convert(from, 'time')).toBeNull();
  });
});

test('awkward signals survive a round trip', () => {
  for (const from of [
    '3.7e^{-0.123t}\\cos(17.77t+0.4)u(t)', '4.7k e^{-1000t}u(t)', '0.0002u(t-0.003)', 't^2e^{-t}u(t)', '(1-e^{-0.001t})u(t)',
    '\\operatorname{tri}(t)', 'e^{0.3t}u(t)', '(e^{-t}-e^{-1.0001t})u(t)', 'e^{jt}u(t)', '2\\cos(5t+1)+3',
  ]) {
    const there = convert(from, 'transform');
    expect(there, from).not.toBeNull();
    expect(convert(there!, 'time'), from + ' as ' + there).not.toBeNull();
  }
});
