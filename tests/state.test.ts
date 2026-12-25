import { expect, test } from 'vitest';
import { parse } from '../src/entry/parse';
import { examples, fromHash, History, starting, toHash } from '../src/state';

test('a link brings back the same entries', () => {
  expect(fromHash(toHash(starting))).toEqual(starting);
  const roots = { ...starting, system: '', mode: 'roots' as const, poles: '-1\\mathrm{k},-2\\pm3j', zeros: '0', gain: '2.5', values: { '\\omega_{n}': -4.7e-6 } };
  expect(fromHash(toHash(roots))).toEqual(roots);
  const impulse = { ...starting, input: '1', form: 'transform' as const };
  expect(fromHash(toHash(impulse))).toEqual(impulse);
});

test('a link without entries is ignored', () => {
  expect(fromHash('')).toBeNull();
  expect(fromHash('#plots')).toBeNull();
});

test('a link cannot bring markup or broken numbers', () => {
  const state = fromHash('#x=%5Chref%7Bjavascript%3Aalert(1)%7D%7Bt%7D&h=%5Cfrac%7B1%7D%7Bs%7D&v.a=NaN&v.b=2&v.c=')!;
  expect(state.input).toBe('');
  expect(state.system).toBe('\\frac{1}{s}');
  expect(state.values).toEqual({ b: 2 });
});

test('a link cannot overload the page', () => {
  const state = fromHash('#x=t&h=' + '('.repeat(100) + 's' + ')'.repeat(100) + '&v.a=1e308&v.b=1e-300&v.c=0&v.d=-1e12')!;
  expect(state.input).toBe('t');
  expect(state.system).toBe('');
  expect(state.values).toEqual({ c: 0, d: -1e12 });
});

test('undo and redo walk through recorded states', () => {
  const history = new History(starting);
  history.record(starting);
  expect(history.canUndo).toBe(false);
  history.record({ ...starting, input: 't' });
  history.record({ ...starting, input: 't^2' });
  expect(history.undo()!.input).toBe('t');
  expect(history.undo()!.input).toBe(starting.input);
  expect(history.undo()).toBeNull();
  expect(history.redo()!.input).toBe('t');
  history.record({ ...starting, input: '5' });
  expect(history.canRedo).toBe(false);
});

test('every example can be read', () => {
  for (const { name, state } of examples) {
    expect(parse(state.input!), name).not.toBeNull();
    expect(parse(state.system!), name).not.toBeNull();
  }
});
