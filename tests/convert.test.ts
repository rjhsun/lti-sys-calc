import { describe, expect, test } from 'vitest';
import { convertInput, withFewestDigits } from '../src/entry/convert';
import { entryLatex, entryNumber, entryRoots } from '../src/entry/format';
import { parse, parseList } from '../src/entry/parse';
import { systemFactored } from '../src/math/solve';
import type { Entry } from '../src/model';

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
    ['e^{-|t|}', '\\frac{2}{\\omega^2+1}'],
    ['\\operatorname{sinc}(t)', '\\pi\\operatorname{rect}\\left(\\frac{\\omega}{2}\\right)'],
    ['\\frac{\\sin(5t)}{\\pi t}', '\\operatorname{rect}\\left(\\frac{\\omega}{10}\\right)'],
    ['\\operatorname{sinc}(t)^2', '\\pi\\operatorname{tri}\\left(\\frac{\\omega}{2}\\right)'],
    ['e^{-t^2}', '\\sqrt{\\pi}e^{-\\frac{\\omega^2}{4}}'],
    ['\\frac{1}{1+t^2}', '\\pi e^{-\\left|\\omega\\right|}'],
    ['1+\\operatorname{sinc}(t)', '\\pi\\operatorname{rect}\\left(\\frac{\\omega}{2}\\right)+2\\pi\\delta\\left(\\omega\\right)'],
  ];
  test.each(cases)('%s', (from, to) => { expect(convert(from, 'transform')).toBe(to); });
  test('letters take the values of their sliders', () => {
    expect(convert('e^{-at}u(t)', 'transform', { a: 3 })).toBe('\\frac{1}{s+3}');
  });
  test.each(['e^{-t^2}u(t)', '\\frac{1}{t}', '\\operatorname{square}(t)', 'e^{t}', 'u(-t)', 't', 'cos(', ''])('%s has no short transform', (from) => {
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
    ['\\frac{2}{1+\\omega^2}', 'e^{-\\left|t\\right|}'],
    ['e^{-2j\\omega}\\frac{2}{1+\\omega^2}', 'e^{-\\left|t-2\\right|}'],
    ['\\frac{1}{j\\omega-1}', '-e^{t}u\\left(-t\\right)'],
    ['\\operatorname{rect}(\\omega)', '\\frac{1}{2\\pi}\\operatorname{sinc}\\left(\\frac{t}{2}\\right)'],
    ['\\operatorname{rect}(\\omega-5)+\\operatorname{rect}(\\omega+5)', '\\frac{1}{\\pi}\\cos\\left(5t\\right)\\operatorname{sinc}\\left(\\frac{t}{2}\\right)'],
    ['\\operatorname{rect}(\\omega-5)', '\\frac{1}{2\\pi}e^{5jt}\\operatorname{sinc}\\left(\\frac{t}{2}\\right)'],
    ['e^{-\\omega^2}', '\\frac{1}{2\\sqrt{\\pi}}e^{-\\frac{t^2}{4}}'],
    ['e^{-|\\omega|}', '\\frac{1}{\\pi\\left(t^2+1\\right)}'],
  ];
  test.each(cases)('%s', (from, to) => { expect(convert(from, 'time')).toBe(to); });
  test.each(['s', '|\\omega|', '\\frac{1}{\\sqrt{1+\\omega^2}}'])('%s has no short x(t)', (from) => {
    expect(convert(from, 'time')).toBeNull();
  });
});

test('awkward signals survive a round trip', () => {
  for (const from of [
    '3.7e^{-0.123t}\\cos(17.77t+0.4)u(t)', '4.7k e^{-1000t}u(t)', '0.0002u(t-0.003)', 't^2e^{-t}u(t)', '(1-e^{-0.001t})u(t)',
    '\\operatorname{tri}(t)', 'e^{0.3t}u(t)', '(e^{-t}-e^{-1.0001t})u(t)', 'e^{jt}u(t)', '2\\cos(5t+1)+3',
    '3\\operatorname{sinc}(2.7(t-1.3))', 'e^{-0.37(t+2)^2}\\cos(4t)', 'e^{-|t|}\\cos(3t)', '\\frac{\\sin(3t)^2}{t^2}', '\\delta(t-1)+e^{-t^2}', '\\frac{1}{(t-1)^2+4}',
  ]) {
    const there = convert(from, 'transform');
    expect(there, from).not.toBeNull();
    expect(convert(there!, 'time'), from + ' as ' + there).not.toBeNull();
  }
});

describe('a system in its other form', () => {
  const read = (latex: string): Entry => ({ kind: 'formula', node: parse(latex)! });
  const readRoots = ({ poles, zeros, gain }: { poles: string; zeros: string; gain: string }): Entry =>
    ({ kind: 'roots', poles: parseList(poles), zeros: parseList(zeros), gain: parse(gain)! });
  const roots = (latex: string) => {
    const system = systemFactored(read(latex), new Map())!;
    return withFewestDigits(system, (digits) => ({
      poles: entryRoots(system.poles.map(({ at }) => at), digits), zeros: entryRoots(system.zeros, digits), gain: entryNumber(system.gain.re, digits),
    }), readRoots);
  };
  const formula = (from: Entry) => {
    const system = systemFactored(from, new Map())!;
    return withFewestDigits(system, (digits) => entryLatex(system, digits), read);
  };
  test('takes no more digits than it needs', () => {
    const list = roots('\\frac{4}{s^2+s+4}');
    expect(list.poles).toBe('-0.5\\pm1.9365j');
    expect(formula(readRoots(list))).toBe('\\frac{4}{s^2+s+4}');
    expect(roots('\\frac{1}{s+1.23456}').poles).toBe('-1.23456');
  });
  test('keeps poles apart that nearly meet', () => {
    const list = roots('\\frac{1}{s^2+2s+1.000025}');
    expect(list.poles).toBe('-1\\pm0.005j');
    expect(formula(readRoots(list))).toBe('\\frac{1}{s^2+2s+1.000025}');
  });
});
