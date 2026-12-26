import { afterEach, describe, expect, test, vi } from 'vitest';
import { EntryError, parse, parseList } from '../src/entry/parse';
import { add, divide, exp, magnitude, multiply, scale, subtract } from '../src/math/complex';
import type { Complex } from '../src/math/complex';
import * as numeric from '../src/math/numeric';
import type { NumericSide } from '../src/math/numeric';
import { valueAt } from '../src/math/rational';
import { addRoot, moveRoot, removeRoot, sliderNames, solve, systemFactored } from '../src/math/solve';
import { isMissing } from '../src/model';
import type { Entry, Missing, Side, Solution } from '../src/model';

vi.mock('../src/math/numeric', async (original) => {
  const actual = await original<typeof import('../src/math/numeric')>();
  return Object.fromEntries(Object.entries(actual).map(([name, value]) => [name, typeof value === 'function' ? vi.fn(value as () => unknown) : value]));
});
afterEach(() => { vi.mocked(numeric.numericInput).mockReset(); });

const c = (re: number, im = 0): Complex => ({ re, im });
const zero = c(0);
const total = (list: readonly Complex[]) => list.reduce(add, zero);
const entry = (latex: string): Entry => {
  try {
    const node = parse(latex.replace(/\b(rect|tri)\b/g, '\\operatorname{$1}'));
    return node ? { kind: 'formula', node } : { kind: 'empty' };
  } catch (error) {
    return { kind: 'error', message: (error as Error).message };
  }
};
const rootsEntry = (poles: string, zeros: string, gain: string): Entry =>
  ({ kind: 'roots', poles: parseList(poles), zeros: parseList(zeros), gain: parse(gain)! });
const run = (input: string, system: string | Entry, values: Record<string, number> = {}): Solution =>
  solve({ input: entry(input), system: typeof system === 'string' ? entry(system) : system, values: new Map(Object.entries(values)) });
function present<T extends object>(view: T | Missing): T {
  if (isMissing(view)) throw new Error('Missing: ' + view.missing);
  return view;
}
const why = (view: object) => isMissing(view) ? view.missing : null;
const y = (solution: Solution, t: number) => present(solution.output.picture.time).at(t);
const texts = (side: Side) => side.notices.map(({ text }) => text);
const notice = (side: Side, part: string | RegExp) => side.notices.find(({ text }) => typeof part === 'string' ? text.includes(part) : part.test(text));

test('impulses in ω give an exact output and no offer of u(t)', () => {
  const { input, output } = run('\\pi\\delta(\\omega-5)+\\pi\\delta(\\omega+5)', '\\frac{10}{s+10}');
  expect(output.timeFormula!.everlasting).toHaveLength(2);
  expect(input.notices.some(({ fix }) => fix)).toBe(false);
  expect(y(run('\\pi\\delta(\\omega-5)+\\pi\\delta(\\omega+5)', '\\frac{10}{s+10}'), 0.3).re)
    .toBeCloseTo(y(run('\\cos(5t)', '\\frac{10}{s+10}'), 0.3).re, 12);
  // A pole at the tone still leaves no output.
  expect(run('\\pi\\delta(\\omega-2)+\\pi\\delta(\\omega+2)', '\\frac{1}{s^2+4}').output.notices[0].level).toBe('stop');
});

test('a complex output that circles forever does not settle', () => {
  expect(texts(run('2\\pi\\delta(\\omega+5)', '\\frac{4}{s^2+s+4}').output)).toContain('Keeps oscillating at 5 rad/s.');
  expect(texts(run('u(t)', '\\frac{1}{s+j}').output)).toContain('Keeps oscillating at 1 rad/s around −j.');
});

describe('answers known by hand', () => {
  const cases: [string, string, (t: number) => number][] = [
    ['u(t)', '\\frac{1}{1+(1k)(1u)s}', (t) => 1 - Math.exp(-1000 * t)],
    ['e^{-t}u(t)', '\\frac{1}{s+1}', (t) => t * Math.exp(-t)],
    ['tu(t)', '\\frac{1}{s+1}', (t) => t - 1 + Math.exp(-t)],
    ['\\cos(5t)u(t)', '\\frac{25}{s^2+25}', (t) => 2.5 * t * Math.sin(5 * t)],
    ['u(t)-u(t-1)', '\\frac{1}{s+1}', (t) => t < 1 ? 1 - Math.exp(-t) : Math.exp(1 - t) - Math.exp(-t)],
    ['\\sin(2t)u(t)', 's', (t) => 2 * Math.cos(2 * t)],
    ['\\sin(2t)u(t)', '\\frac{1}{s}', (t) => (1 - Math.cos(2 * t)) / 2],
    ['\\frac{1}{s^2}', '\\frac{1}{s}', (t) => t * t / 2],
    ['\\delta(t)', '\\frac{1}{s^2+2s+5}', (t) => Math.exp(-t) * Math.sin(2 * t) / 2],
    ['u(t)', '\\frac{e^{-s}}{s+2}', (t) => t < 1 ? 0 : (1 - Math.exp(-2 * (t - 1))) / 2],
    ['3', '\\frac{2}{s+4}', () => 1.5],
    ['t', '\\frac{1-e^{-s}}{s}', (t) => t - 0.5],
    ['e^{-|t|}', '\\frac{1}{s+2}', (t) => Math.exp(-t) - 2 / 3 * Math.exp(-2 * t)],
    ['u(-t)', '\\frac{1}{s+2}', (t) => Math.exp(-2 * t) / 2],
    ['u(t)', 'te^{-t}u(t)', (t) => 1 - (1 + t) * Math.exp(-t)],
    ['u(t)', '\\frac{1}{1+j\\omega}', (t) => 1 - Math.exp(-t)],
    ['\\frac{1}{s-1}', '\\frac{s-1}{s+1}', (t) => Math.exp(-t)],
  ];
  test.each(cases)('%s through %s', (input, system, expected) => {
    const solution = run(input, system);
    const [, hi] = solution.fit.time;
    for (const part of [0.02, 0.1, 0.31, 0.55, 0.97]) {
      const t = part * hi;
      const { re, im } = y(solution, t);
      expect(Math.abs(re - expected(t)), 'at t = ' + t).toBeLessThan(1e-12 * (1 + Math.abs(expected(t))));
      expect(Math.abs(im)).toBeLessThan(1e-12);
    }
  });
  test('steady state of cos(5t)', () => {
    const solution = run('\\cos(5t)', '\\frac{1}{s+1}');
    for (const t of [-1000.3, -2, 0, 0.7, 50]) expect(y(solution, t).re).toBeCloseTo(Math.cos(5 * t - Math.atan(5)) / Math.sqrt(26), 11);
    expect(texts(solution.output)).toEqual(['Keeps oscillating at 5 rad/s.']);
    expect(notice(solution.input, 'steady state')).toMatchObject({ level: 'good', fix: 'switch-on' });
  });
  test('a zero of the system silences the input there', () => {
    const notch = run('\\cos(\\sqrt{2}t)', '\\frac{(s^2+2)(s^2+3s+7)(s+0.3)}{(s+1)^5}').output;
    expect(texts(notch)).toEqual(['The output is zero.']);
    const switched = run('\\cos(5t)u(t)', '\\frac{s^2+25}{(s+5)^2}').output;
    expect(texts(switched)).toEqual(['Decays to zero.', 'The system zeros at ±5j block the input there.']);
    // A moving average over one period
    expect(texts(run('\\cos(2\\pi t)', '\\frac{1-e^{-s}}{s}').output)).toEqual(['The output is zero.']);
  });
  test('an unstable mode that the input cancels stays gone', () => {
    const { output } = run('\\delta(t)-2.3e^{-1.3t}u(t)', '\\frac{1}{s-1}');
    expect(notice(output, 'hides the unstable pole at 1')?.level).toBe('caution');
    expect(present(output.picture.time).at(60).re).toBeCloseTo(0, 12);
  });
  test('the past of e^(−|t|)', () => {
    expect(y(run('e^{-|t|}', '\\frac{1}{s+2}'), -1.5).re).toBeCloseTo(Math.exp(-1.5) / 3, 14);
  });
  test('impulses', () => {
    const { impulses, at } = present(run('u(t)', 's').output.picture.time);
    expect(impulses).toEqual([{ t: 0, weight: c(1), order: 0 }]);
    expect(at(1).re).toBe(0);
    const twice = run('\\delta(t)', 's^2');
    expect(present(twice.output.picture.time).impulses).toEqual([{ t: 0, weight: c(1), order: 2 }]);
    expect(texts(twice.output)).toEqual(['The output contains δ″(t).']);
    expect(texts(run('\\delta(t)', '\\frac{s^2}{s+1}').output)).toEqual(['The output contains δ′(t).', 'Decays to zero.']);
    expect(texts(run('\\delta(t-1)', 's').output)).toEqual(['The output contains δ′(t − 1).']);
    expect(texts(run('\\delta(t)', 's^2+s').output)).toEqual(['The output contains derivatives of δ.']);
  });
  test('shares of input and system add up', () => {
    const view = present(run('\\cos(3t)u(t)', '\\frac{1}{(s+1)(s+2)}').output.picture.time);
    expect(view.parts.map(({ source }) => source)).toEqual(['input', 'system']);
    for (const t of [0.1, 1, 3]) expect(magnitude(subtract(total(view.parts.map((part) => part.at(t))), view.at(t)))).toBeLessThan(1e-14);
  });
  test('a finite growing pulse leaves no rounding error behind', () => {
    const view = present(run('e^{t}(u(t)-u(t-1))', '\\frac{1}{s+1}').output.picture.time);
    const end = (Math.exp(2) - 1) / 2;
    expect(view.at(60).re / (end * Math.exp(-60))).toBeCloseTo(1, 9);
  });
});

// An independent check: integrate the differential equation in small steps

function randomizer(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

interface Term {
  latex: string;
  /** The regular part. */
  at: (t: number) => number;
  impulse?: { t: number; weight: number };
}

const number = (x: number) => '(' + x + ')';

/** Runs an input through first order sections, y = (s − z)/(s − p)·u or 1/(s − p)·u, with fourth order Runge Kutta steps. */
function integrate(gain: number, zeros: readonly Complex[], poles: readonly Complex[], terms: readonly Term[], times: readonly number[], h: number): Complex[] {
  const sections = poles.map((p, i) => ({ p, z: zeros[i] ?? null }));
  const flow = (w: readonly Complex[], u: number): Complex[] => {
    let signal = c(gain * u);
    return sections.map(({ p, z }, i) => {
      const rate = add(multiply(p, w[i]), signal);
      signal = z ? add(signal, multiply(subtract(p, z), w[i])) : w[i];
      return rate;
    });
  };
  const outputOf = (w: readonly Complex[], u: number) => {
    let signal = c(gain * u);
    sections.forEach(({ p, z }, i) => { signal = z ? add(signal, multiply(subtract(p, z), w[i])) : w[i]; });
    return signal;
  };
  const plus = (w: readonly Complex[], k: readonly Complex[], by: number) => w.map((x, i) => add(x, scale(k[i], by)));
  // Evaluate just inside each step, so that a switch on the grid counts for the right side.
  const inside = 1e-9 * h;
  const drive = (t: number) => terms.reduce((all, term) => all + term.at(t), 0);
  let w: Complex[] = sections.map(() => zero);
  const results: Complex[] = [];
  const last = Math.round(Math.max(...times) / h);
  const wanted = new Map(times.map((t) => [Math.round(t / h), t]));
  for (let n = 0; n <= last; n += 1) {
    const t = n * h;
    for (const { impulse } of terms) {
      if (!impulse || Math.round(impulse.t / h) !== n) continue;
      let weight = c(gain * impulse.weight);
      w = w.map((x, i) => {
        const next = add(x, weight);
        if (!sections[i].z) weight = zero;
        return next;
      });
    }
    if (wanted.has(n)) results.push(outputOf(w, drive(t + inside)));
    const [a, b, d] = [drive(t + inside), drive(t + h / 2), drive(t + h - inside)];
    const k1 = flow(w, a);
    const k2 = flow(plus(w, k1, h / 2), b);
    const k3 = flow(plus(w, k2, h / 2), b);
    const k4 = flow(plus(w, k3, h), d);
    w = w.map((x, i) => add(x, scale(total([k1[i], scale(k2[i], 2), scale(k3[i], 2), k4[i]]), h / 6)));
  }
  return results;
}

describe('against a brute force integration', () => {
  const random = randomizer(20261224);
  const between = (lo: number, hi: number) => lo + (hi - lo) * random();
  const pick = (n: number) => Math.floor(random() * n);

  /** Poles in the left half plane, some repeated and some nearly so. */
  function randomPoles(order: number): Complex[] {
    const poles: Complex[] = [];
    while (poles.length < order) {
      const room = order - poles.length;
      const before = poles[poles.length - 1];
      const nudge = random() < 0.5 ? 1 : 1 + 10 ** between(-9, -1.5);
      if (before && random() < 0.45 && room >= (before.im ? 2 : 1)) {
        const again = c(before.re * nudge, before.im);
        poles.push(...before.im ? [c(again.re, -again.im), again] : [again]);
      } else if (room >= 2 && random() < 0.5) {
        const z = c(-between(0.2, 3), between(0.3, 5));
        poles.push(z, c(z.re, -z.im));
      } else poles.push(c(-between(0.2, 4)));
    }
    return poles;
  }
  const factors = (list: readonly Complex[]) => {
    const waiting = [...list];
    const parts: string[] = [];
    while (waiting.length) {
      const { re, im } = waiting.shift()!;
      if (im) waiting.splice(waiting.findIndex((z) => z.re === re && z.im === -im), 1);
      parts.push(im ? '(s^2+' + number(-2 * re) + 's+' + number(re * re + im * im) + ')' : '(s+' + number(-re) + ')');
    }
    return parts.join('') || '1';
  };
  /** The same polynomial multiplied out. */
  const expanded = (list: readonly Complex[]) => {
    let p = [c(1)];
    for (const z of list) p = Array.from({ length: p.length + 1 }, (_, i) => subtract(p[i - 1] ?? zero, multiply(z, p[i] ?? zero)));
    return p.map(({ re }, i) => number(re) + (i ? 's^{' + i + '}' : '')).join('+');
  };
  const h = 1 / 1024;
  function randomTerm(): Term {
    const delay = pick(4) * 64 * h;
    const step = (t: number) => t >= delay ? 1 : 0;
    const size = between(-3, 3);
    const kind = pick(6);
    if (kind === 0) return { latex: number(size) + '\\delta(t-' + delay + ')', at: () => 0, impulse: { t: delay, weight: size } };
    if (kind === 1) return { latex: number(size) + 'u(t-' + delay + ')', at: (t) => size * step(t) };
    const [a, b] = [between(0.1, 3), between(0.5, 5)];
    if (kind === 2) return { latex: number(size) + 't\\cdot e^{-' + number(a) + 't}u(t-' + delay + ')', at: (t) => size * t * Math.exp(-a * t) * step(t) };
    if (kind === 3) return { latex: number(size) + '\\cos(' + number(b) + 't+1)u(t-' + delay + ')', at: (t) => size * Math.cos(b * t + 1) * step(t) };
    if (kind === 4) return { latex: number(size) + 'tri(t-1)', at: (t) => size * Math.max(0, 1 - Math.abs(t - 1)) };
    return {
      latex: number(size) + 'e^{-' + number(a) + 't}\\sin(' + number(b) + 't)(u(t-' + delay + ')-u(t-2))',
      at: (t) => size * Math.exp(-a * t) * Math.sin(b * t) * (step(t) - (t >= 2 ? 1 : 0)),
    };
  }

  const times = [32, 200, 700, 1500, 2600, 4500, 8000].map((n) => n * h);
  test.each(Array.from({ length: 60 }, (_, i) => i))('system %i', (index) => {
    const poles = randomPoles(1 + index % 5);
    const zeros: Complex[] = [];
    const most = poles.length - pick(2);
    while (zeros.length < most && random() < 0.6) {
      if (random() < 0.4 && zeros.length + 2 <= most) {
        const z = c(between(-2, 2), between(0.5, 5));
        zeros.push(z, c(z.re, -z.im));
      } else zeros.push(c(between(-4, 4)));
    }
    const gain = between(0.5, 5);
    const terms = Array.from({ length: 1 + pick(3) }, randomTerm);
    const write = index % 2 ? expanded : factors;
    const system = '\\frac{' + number(gain) + (index % 2 ? '(' + write(zeros) + ')' : write(zeros)) + '}{' + write(poles) + '}';
    const input = terms.map(({ latex }) => latex).join('+');
    const solution = run(input, system);
    const view = present(solution.output.picture.time);
    const expected = integrate(gain, zeros, poles, terms, times, h);
    const largest = Math.max(...expected.map(magnitude), 1e-3);
    times.forEach((t, i) => {
      const error = magnitude(subtract(view.at(t), expected[i]));
      expect(error, input + ' through ' + system + ' at t = ' + t).toBeLessThan(1e-7 * largest);
    });
    // The transform of the output is the product of the other two.
    const s = c(0.6, 1.4);
    const at = (side: Side) => present(side.picture.plane).at!(s);
    const product = multiply(at(solution.input), at(solution.system));
    expect(magnitude(subtract(at(solution.output), product))).toBeLessThan(1e-7 * (magnitude(product) + 1e-6));
  });

  test('a delay only shifts', () => {
    for (let i = 0; i < 20; i += 1) {
      const term = randomTerm().latex;
      const poles = factors(randomPoles(3));
      const now = present(run(term, '\\frac{1}{' + poles + '}').output.picture.time);
      const later = present(run(term, '\\frac{e^{-0.7s}}{' + poles + '}').output.picture.time);
      for (const t of [0.4, 1.3, 2.9]) expect(magnitude(subtract(later.at(t + 0.7), now.at(t)))).toBeLessThan(1e-11);
    }
  });

  test('time scales from picoseconds to hours', () => {
    for (const scaleOf of [1e-12, 1e-9, 1e-3, 1, 3600, 86400]) {
      const k = number(1 / scaleOf);
      const solution = run('u(t)\\cos(' + number(3 / scaleOf) + 't)', '\\frac{' + k + '^2}{(s+' + k + ')^2}');
      const reference = run('u(t)\\cos(3t)', '\\frac{1}{(s+1)^2}');
      for (const t of [0.1, 1, 4]) expect(y(solution, t * scaleOf).re).toBeCloseTo(y(reference, t).re, 11);
      expect(solution.fit.time[1] / scaleOf).toBeGreaterThan(4);
      expect(solution.fit.time[1] / scaleOf).toBeLessThan(20);
    }
  });

  test('an everlasting input equals one that began long ago', () => {
    for (let i = 0; i < 12; i += 1) {
      const poles = randomPoles(1 + i % 4).map((z) => c(Math.min(z.re, -0.5), z.im));
      const [a, b] = [between(0.5, 4), between(-0.2, 0.3)];
      const body = '(e^{' + number(b) + 't}\\cos(' + number(a) + 't)+t)';
      const always = run(body, '\\frac{s+3}{' + factors(poles) + '}');
      const began = run(body + 'u(t+80)', '\\frac{s+3}{' + factors(poles) + '}');
      const view = present(always.output.picture.time);
      for (const t of [-1, 0.3, 5]) {
        const size = 1 + magnitude(view.at(t));
        expect(magnitude(subtract(view.at(t), y(began, t))) / size, body + ' ' + factors(poles) + ' at ' + t).toBeLessThan(1e-8);
      }
    }
  });
});

describe('transforms on the page', () => {
  test('a pulse has a removable pole', () => {
    const { input } = run('u(t)-u(t-1)', '\\frac{1}{s+1}');
    const plane = present(input.picture.plane);
    expect(plane.poles).toEqual([]);
    expect(plane.roc).toEqual({ lower: -Infinity, upper: Infinity });
    for (const size of [0, 1e-14, 1e-9, 1e-5, 1e-2, 0.7, 1.9, 2.1, 5]) {
      const s = c(size * 0.6, size * 0.8);
      let expected = zero;
      // (1 − e^(−s))/s as a power series
      for (let k = 0, term = c(1); k < 40; k += 1, term = scale(multiply(term, s), -1 / k)) expected = add(expected, scale(term, 1 / (k + 1)));
      expect(magnitude(subtract(plane.at!(s), expected)), 'at size ' + size).toBeLessThan(1e-14);
    }
    expect(present(input.picture.spectrum).at!(0)).toEqual(c(1));
  });
  test('higher order removable poles, far from zero time', () => {
    const plane = present(run('t^2\\cos(3t)(u(t-10)-u(t-12))', '1').input.picture.plane);
    expect(plane.poles).toEqual([]);
    for (const s of [c(0, 3), c(1e-4, 3), c(1e-7, -3), c(0.2, 2.9), c(-0.5, 1)]) {
      let expected = zero;
      const h = 1e-3;
      for (let t = 10 + h / 2; t < 12; t += h) expected = add(expected, scale(exp(scale(s, -t)), h * t * t * Math.cos(3 * t)));
      expect(magnitude(subtract(plane.at!(s), expected)) / magnitude(expected)).toBeLessThan(2e-6);
    }
  });
  test('a pole that cancels in part counts once', () => {
    // A ramp that stops at 1 leaves a step.
    const { poles, roc } = present(run('tu(t)-(t-1)u(t-1)', '1').input.picture.plane);
    expect(poles).toEqual([{ at: zero, source: 'input' }]);
    expect(roc).toEqual({ lower: 0, upper: Infinity });
  });
  test('region of convergence between two poles', () => {
    const { input } = run('e^{-|t|}', '\\frac{1}{s+2}');
    const { poles, roc, at } = present(input.picture.plane);
    expect(roc).toEqual({ lower: -1, upper: 1 });
    expect(poles.map((pole) => pole.at.re).sort()).toEqual([-1, 1]);
    expect(at!(c(0, 2)).re).toBeCloseTo(2 / 5, 14);
    expect(present(input.picture.spectrum).at!(2).re).toBeCloseTo(2 / 5, 14);
  });
  test('everlasting signals are lines and dots', () => {
    const { input, output } = run('3+\\cos(5t)', '\\frac{1}{s+1}');
    const spectrum = present(input.picture.spectrum);
    expect(spectrum.at).toBeNull();
    expect(spectrum.lines(100).map(({ omega, weight }) => [omega, weight.re])).toEqual([[-5, 0.5], [0, 3], [5, 0.5]]);
    expect(spectrum.lines(1)).toHaveLength(1);
    expect(present(input.picture.plane)).toMatchObject({ at: null, roc: null, poles: [] });
    expect(present(input.picture.plane).dots).toHaveLength(3);
    const line = present(output.picture.spectrum).lines(100)[2];
    expect(magnitude(subtract(line.weight, scale(divide(c(1), c(1, 5)), 0.5)))).toBeLessThan(1e-15);
  });
  test('a switched wave has half of each line', () => {
    const spectrum = present(run('\\cos(5t)u(t)', '1').input.picture.spectrum);
    expect(spectrum.lines(10).map(({ weight }) => weight.re)).toEqual([0.25, 0.25]);
    expect(spectrum.at!(3).im).toBeCloseTo(3 / 16, 14);
  });
  test('nulls and peaks are knots', () => {
    const pulse = present(run('u(t)-u(t-2)', '1').input.picture.spectrum).knots(0.1, 10);
    expect(pulse).toHaveLength(3);
    pulse.forEach((omega, i) => expect(omega).toBeCloseTo(Math.PI * (i + 1), 12));
    expect(present(run('u(t)', '\\frac{s^2+4}{s^2+0.01s+9}').system.picture.spectrum).knots(0, 10).map((x) => Math.round(1000 * x) / 1000)).toEqual([2, 3]);
    // Windowed cosine: the nulls need a search.
    const windowed = present(run('rect(t)\\cos(5t)', '1').input.picture.spectrum);
    const nulls = windowed.knots(6, 30);
    expect(nulls.length).toBeGreaterThan(2);
    for (const omega of nulls) expect(magnitude(windowed.at!(omega))).toBeLessThan(1e-6);
  });
  test('missing transforms say why', () => {
    expect(why(run('tu(t)', '\\frac{1}{s+1}').input.picture.spectrum)).toBe('x(t) grows, so it has no Fourier transform.');
    expect(why(run('u(t)', '\\frac{1}{s-1}').system.picture.spectrum)).toContain('unstable');
    expect(why(run('u(t)', '\\frac{1}{s-1}').output.picture.spectrum)).toBe('y(t) grows, so it has no Fourier transform.');
  });
});

describe('notices', () => {
  const first = (side: Side) => side.notices[0];
  test('stable systems', () => {
    expect(texts(run('u(t)', '\\frac{1}{1+(1k)(1u)s}').system)).toEqual(['Stable. Pole at −1 k.']);
    expect(texts(run('u(t)', '\\frac{1}{s^2+2s+10}').system)).toEqual(['Stable. Poles at −1 ± 3j.']);
    expect(texts(run('u(t)', '2').system)).toEqual(['Multiplies by 2.']);
    expect(texts(run('u(t)', '\\frac{1-e^{-s}}{s}').system)).toEqual(['Stable. h(t) ends at 1 s.']);
  });
  test('good outcomes', () => {
    expect(texts(run('u(t)', '\\frac{1}{s+1}').output)).toEqual(['Settles to 1.']);
    expect(texts(run('\\delta(t)', '\\frac{1}{s+1}').output)).toEqual(['Decays to zero.']);
    expect(texts(run('\\cos(5000t)u(t)', '\\frac{1}{s+1}').output)).toEqual(['Keeps oscillating at 5 krad/s.']);
    expect(texts(run('3', '\\frac{2}{s+4}').output)).toEqual(['Stays at 1.5.']);
    expect(texts(run('u(t)-u(t-1)', '\\frac{1-e^{-s}}{s}').output)).toEqual(['Ends at 2 s.']);
  });
  test('trouble in the system', () => {
    expect(first(run('u(t)', '\\frac{1}{s-2}').system)).toMatchObject({ level: 'caution', text: expect.stringContaining('pole at 2') });
    expect(first(run('u(t)', '\\frac{1}{s-2}').output).text).toBe('The system pole at 2 makes the output grow without bound.');
    expect(first(run('u(t)', '\\frac{1}{s^2+25}').system).text).toContain('±5j');
    expect(first(run('u(t)', '\\frac{1}{s(s+1)}').system).text).toContain('pole at 0');
    expect(first(run('u(t)', '\\frac{s-1}{(s-1)(s+1)}').system).text).toBe('A zero cancels the unstable pole at 1, so a hidden mode remains.');
  });
  test('resonance', () => {
    const { output } = run('\\cos(5t)u(t)', '\\frac{1}{s^2+25}');
    expect(first(output)).toMatchObject({ level: 'caution', text: expect.stringMatching(/drives the system at its own .*±5j/) });
  });
  test('an input that the system never settles for', () => {
    const { input, output } = run('\\cos(3t)', '\\frac{1}{s^2+25}');
    expect(first(output)).toMatchObject({ level: 'stop', text: expect.stringContaining('±5j') });
    expect(first(input)).toMatchObject({ level: 'stop', fix: 'switch-on' });
    expect(why(output.picture.time)).toBe(first(output).text);
    expect(why(output.picture.plane)).toBe(first(output).text);
    // The past of the input is to blame here, not the stable system.
    for (const signal of ['e^{-t}', 'e^{t^2}', 'e^{-t^3}']) {
      const past = run(signal, '\\frac{1}{s+1}');
      expect(first(past.input), signal).toMatchObject({ level: 'stop', fix: 'switch-on', text: expect.stringContaining('infinitely large in the distant past') });
      expect(texts(past.output), signal).toEqual([first(past.input).text]);
      expect(why(past.output.picture.plane), signal).toBe(first(past.input).text);
    }
    for (const signal of ['e^{-t}', 'e^{-t^3}']) expect(first(run(signal, '\\frac{1}{s}').output).text, signal).toContain('distant past');
    const wave = run('\\operatorname{square}(5t)', '\\frac{1}{s}');
    expect(first(wave.input)).toMatchObject({ level: 'stop', fix: 'switch-on', text: expect.stringContaining('never settles') });
    expect(first(wave.output).text).toContain('pole at 0');
    // Nothing would be left after a product with u(t).
    expect(first(run('u(-t)', '\\frac{1}{s}').input).fix).toBeUndefined();
    expect(run('e^{-t}', '\\frac{1}{s+3}').output.notices.some(({ level }) => level === 'stop')).toBe(false);
  });
  test('h(t) must switch on', () => {
    const { system, output } = run('u(t)', 'e^{-t}');
    expect(first(system)).toMatchObject({ level: 'stop', fix: 'switch-on' });
    expect(first(output).level).toBe('stop');
  });
  test('noncausal and complex', () => {
    expect(notice(run('u(t)', 'rect(t)').system, 'noncausal')?.level).toBe('caution');
    expect(notice(run('u(t)', rootsEntry('-1+j', '', '1')).system, 'complex')?.level).toBe('caution');
    expect(notice(run('u(t)', rootsEntry('-1\\pm j', '', '1')).system, 'complex')).toBeUndefined();
  });
  test('entries that cannot work', () => {
    expect(first(run('t+s', '1').input).text).toBe('Use one variable. This entry mixes t and s.');
    expect(first(run('', '1').output)).toMatchObject({ level: 'stop' });
    expect(first(run('u(t)', '1+').output)).toMatchObject({ level: 'stop' });
    expect(present(run('', '\\frac{1}{s+1}').system.picture.time).at(0).re).toBe(1);
    expect(first(run('u(t)', '\\frac{1}{\\sqrt{s}}').system).text).toContain('Numerical math does not cover this system yet.');
    expect(first(run('u(t)', 'e^{-t^2}u(t)').system).text).toContain('Numerical math does not cover this system yet.');
    expect(first(run('u(t)', '\\frac{1}{s-s}').system).text).toBe('This divides by zero.');
  });
  test('at most three, and never empty text', () => {
    for (const [input, system] of [['e^{jt}u(t)', '\\frac{s-1}{(s-1)(s-2-j)s^2}e^{s}'], ['\\delta(t)', 's^3'], ['0', '0']]) {
      const solution = run(input, system);
      for (const side of [solution.input, solution.system, solution.output]) {
        expect(side.notices.length).toBeLessThanOrEqual(3);
        for (const { text } of side.notices) expect(text).toMatch(/^[A-Zxyhδ].*\.$/);
      }
    }
  });
});

describe('zeros, poles on the axis and noncausal systems', () => {
  const plane = (side: Side) => present(side.picture.plane);
  const spectrum = (side: Side) => present(side.picture.spectrum);
  test('zeros keep their owner', () => {
    const { output, system } = run('\\cos(5t)u(t)', '\\frac{s+3}{(s+1)(s+2)}');
    expect(plane(output).zeros).toEqual([{ ...c(0), source: 'input' }, { ...c(-3), source: 'system' }]);
    expect(plane(output).zerosWithin).toBeUndefined();
    expect(plane(system).zeros).toEqual([c(-3)]);
  });
  test('a pulse lists its zeros without end', () => {
    const { input, output } = run('u(t)-u(t-1)', '\\frac{s+3}{s+1}');
    const sizes = (list: readonly Complex[]) => list.map(({ im }) => im / (2 * Math.PI)).sort((a, b) => a - b);
    const found = plane(input).zerosWithin!(13);
    expect(sizes(found)).toEqual([-2, -1, 1, 2].map((k) => expect.closeTo(k, 12)));
    expect(found.every(({ re }) => re === 0)).toBe(true);
    expect(plane(input).zerosUnlisted).toBe(false);
    expect(plane(output).zeros).toEqual([{ ...c(-3), source: 'system' }]);
    expect(plane(output).zerosWithin!(7).map(({ source }) => source)).toEqual(['input', 'input']);
    expect(plane(input).zerosWithin!(1e9).length).toBeLessThanOrEqual(401);
  });
  test('every listed zero is one', () => {
    for (const [input, system] of [['e^{-t}(u(t)-u(t-1))', '1'], ['tri(t)', '\\frac{1}{s+1}'], ['u(t)-u(t-2)', '\\frac{1-e^{-3s}}{s}'], ['rect(t)\\cos(5t)', '\\frac{1}{s+1}'],
      ['u(t)-3u(t-1)+2u(t-2)', '1'], ['t(u(t)-u(t-1))', '\\frac{1-e^{-s}}{s}']]) {
      for (const side of [run(input, system).input, run(input, system).output]) {
        const { zerosWithin, at } = plane(side);
        const zeros = zerosWithin!(20);
        if (input !== 't(u(t)-u(t-1))' || side.domain === null) expect(zeros.length, input).toBeGreaterThan(0);
        for (const z of zeros) expect(magnitude(at!(z)), input + ' at ' + JSON.stringify(z)).toBeLessThan(1e-7 * (1 + magnitude(at!(add(z, c(0, 0.3))))));
      }
    }
    expect(plane(run('rect(t)\\cos(5t)', '1').input).zerosUnlisted).toBe(true);
  });
  test('a zero that a pole takes away is not listed', () => {
    // sin(2πt) over one period has no zero at ±2πj
    const window = plane(run('u(t)-u(t-1)', '\\frac{1}{s^2+4\\pi^2}').output);
    expect(window.zerosWithin!(7)).toEqual([]);
    expect(window.zerosWithin!(13)).toHaveLength(2);
  });
  test('the phase counts its full turns from ω = 0', () => {
    const phase = (system: string) => spectrum(run('u(t)', system).system).phase;
    expect(phase('\\frac{100}{s^2(s+10)}')!(10)).toBeCloseTo(-225, 9);
    expect(phase('\\frac{1}{(s+1)^5}')!(1e6)).toBeCloseTo(-450, 2);
    expect(phase('\\frac{-1}{s}')!(1)).toBeCloseTo(90, 9);
    expect(phase('\\frac{1-s}{1+s}')!(1)).toBeCloseTo(-90, 9);
    expect(phase('\\frac{1}{s^2+4}')!(3)).toBeCloseTo(-180, 9);
    // Either sign fits a negative constant.
    expect(phase('\\frac{-1}{s+1}')).toBeUndefined();
    for (const system of ['\\frac{s-3}{s^2(s^2+s+9)}', '\\frac{-2s(s+4)}{(s+1)^4}', '\\frac{e^{-2s}}{s(s+1)}', '\\frac{s^2+4}{s^2+0.1s+9}']) {
      const { at, phase: known } = spectrum(run('u(t)', system).system);
      for (const omega of [-7, -0.3, 0.01, 1, 2.5, 40]) {
        const { re, im } = at!(omega);
        expect(Math.sin(known!(omega) * Math.PI / 180 - Math.atan2(im, re)), system + ' at ' + omega).toBeCloseTo(0, 9);
        expect(Math.cos(known!(omega) * Math.PI / 180 - Math.atan2(im, re)), system + ' at ' + omega).toBeCloseTo(1, 9);
      }
    }
  });
  test('singular frequencies', () => {
    const { input, output, system } = run('\\sin(5t)u(t)', '\\frac{1}{s(s+1)}');
    expect([...spectrum(input).singular!].sort()).toEqual([-5, 5]);
    expect(spectrum(system).singular).toEqual([0]);
    expect([...spectrum(output).singular!].sort((a, b) => a - b)).toEqual([-5, 0, 5]);
    expect(spectrum(run('u(t)-u(t-1)', '1').input).singular).toEqual([]);
  });
  test('the offset is only removed when it really is', () => {
    for (const [input, system] of [['tu(t)', '\\frac{s}{s+1}'], ['t^2u(t)', '\\frac{s^2}{s+1}'], ['rect(t)', 's'], ['tri(t)', 's^2']]) {
      expect(notice(run(input, system).output, 'zero at 0'), input).toBeUndefined();
    }
    expect(notice(run('u(t)', '\\frac{s}{s+1}').output, 'The system zero at 0 removes the offset.')).toBeDefined();
  });
  test('ω with a pole on the axis takes the exact path', () => {
    const { system, output } = run('u(t)', '\\frac{1}{j\\omega}');
    expect(texts(system)).toEqual(['An offset from the pole at 0 never dies out.']);
    expect(y(run('u(t)', '\\frac{1}{j\\omega}'), 3).re).toBeCloseTo(3, 13);
    expect(texts(output)[0]).toContain('keeps growing');
    expect(output.transform).not.toBeNull();
    expect(systemFactored(entry('\\frac{1}{4-\\omega^2}'), new Map())?.poles).toHaveLength(2);
    expect(texts(run('\\cos(2t)u(t)', '\\frac{1}{4-\\omega^2}').output)[0]).toContain('±2j');
    for (const [spectral, laplace] of [['\\frac{1}{j\\omega}', '\\frac{1}{s}']]) expect(texts(run('1', spectral).output)).toEqual(texts(run('1', laplace).output));
    expect(run('1', '\\frac{1}{j\\omega}').output.notices[0].level).toBe('stop');
    expect(texts(run('\\frac{1}{j\\omega}', '1').input)).toEqual(['The pole at ω = 0 is read as causal.']);
  });
  test('close frequencies read differently', () => {
    expect(texts(run('\\cos(t)u(t)', '\\frac{1}{s^2+1.0001}').output)).toContain('Keeps oscillating at 1 rad/s and 1.00005 rad/s.');
    expect(notice(run('\\cos(t)u(t)', '\\frac{1}{s^2+1.00000001}').output, 'Keeps')?.text).toContain('two frequencies very close to 1 rad/s');
  });
  describe('h(t) from the past', () => {
    const e = Math.exp;
    const cases: [string, string, (t: number) => number][] = [
      ['u(t)', 'e^{-|t|}', (t) => t < 0 ? e(t) : 2 - e(-t)],
      ['e^{-t}u(t)', 'e^{-|t|}', (t) => t < 0 ? e(t) / 2 : (t + 0.5) * e(-t)],
      ['\\delta(t-1)', 'e^{2t}u(-t)', (t) => t < 1 ? e(2 * (t - 1)) : 0],
      ['u(t)-u(t-1)', 'e^{2t}u(-t)', (t) => t > 1 ? 0 : (e(2 * Math.min(t, 0)) - e(2 * (t - 1))) / 2],
      ['3', 'e^{-|t|}', () => 6],
      ['\\cos(5t)', 'e^{-|t|}', (t) => Math.cos(5 * t) / 13],
      ['e^{-|t|}', 'e^{-|t|}', (t) => (1 + Math.abs(t)) * e(-Math.abs(t))],
      ['e^{-|t|}', 'e^{0.5t}u(-t)', (t) => t < 0 ? 2 * e(t / 2) * (1 + 1 / 3) - 2 * e(t) + 0 * t : 2 / 3 * e(-t)],
      ['e^{0.5t}u(t)', 'e^{-|t|}', (t) => t < 0 ? 2 * e(t) : 8 / 3 * e(t / 2) - 2 / 3 * e(-t)],
    ];
    test.each(cases)('%s through %s', (input, system, expected) => {
      const solution = run(input, system);
      expect(notice(solution.system, 'noncausal')?.level).toBe('caution');
      expect(notice(solution.system, 'Unstable')).toBeUndefined();
      for (const t of [-2.3, -0.4, 0.3, 0.9, 1.4, 4]) expect(magnitude(subtract(y(solution, t), c(expected(t)))), 'at t = ' + t).toBeLessThan(1e-12 * (1 + Math.abs(expected(t))));
    });
    test('works with a numerical input too', () => {
      let sum = 0;
      for (let u = -8; u < 8; u += 1e-3) sum += 1e-3 * e(-u * u) * e(-Math.abs(0.7 - u));
      expect(y(run('e^{-t^2}', 'e^{-|t|}'), 0.7).re).toBeCloseTo(sum, 5);
    });
    test('cannot be dragged, since a formula in s would be causal', () => {
      expect(systemFactored(entry('e^{-|t|}'), new Map())).toBeNull();
    });
    test('has limits', () => {
      expect(run('e^{2t}u(t)', 'e^{-|t|}').output.notices[0]).toMatchObject({ level: 'stop', text: expect.stringContaining('grows too fast') });
      for (const latex of ['e^{-t}', '\\cos(t)', 'e^{t}']) expect(run('u(t)', latex).system.notices[0], latex).toMatchObject({ level: 'stop', fix: 'switch-on' });
      expect(run('u(t)', 'e^{2t}u(-t)+e^{3t}u(t)').system.notices[0].text).toContain('no transfer function');
    });
  });
  test('growth toward the past is named', () => {
    expect(why(run('e^{-0.5t}', '\\frac{1}{s+1}').input.picture.spectrum)).toBe('x(t) grows toward the past, so it has no Fourier transform.');
    expect(why(run('e^{0.5t}', '\\frac{1}{s+1}').input.picture.spectrum)).toBe('x(t) grows, so it has no Fourier transform.');
  });
  test('δ with a factor of zero', () => {
    expect(texts(run('\\delta(at)', '1', { a: 0 }).input)).toEqual(['The factor of t inside δ is zero.']);
  });
});

describe('axis ranges', () => {
  test('linear frequency and s-plane', () => {
    const size = (input: string, system: string) => { const { linear, plane } = run(input, system).fit; return [linear, plane]; };
    expect(size('u(t)', '\\frac{4}{s^2+2s+4}')).toEqual([7, 3]);
    expect(size('u(t)-u(t-1)', '1')[1]).toBe(7);
    expect(size('u(t)-u(t-1)', '\\frac{1}{s+1}')[1]).toBe(7);
    expect(size('\\cos(t)+\\cos(20t)', '\\frac{1}{s+5}')[0]).toBe(70);
    expect(size('\\cos(t)+\\cos(20t)', '\\frac{1}{0.001s+1}')[0]).toBe(70);
    expect(size('u(t)', '1')).toEqual([5, 1.5]);
  });
  const fit = (input: string, system: string, values = {}) => run(input, system, values).fit;
  test('transients', () => {
    expect(fit('u(t)', '\\frac{1}{1+(1k)(1u)s}')).toEqual({ time: [-0.0005, 0.005], omega: [100, 10000], linear: 5000, plane: 1500 });
    const [lo, hi] = fit('u(t)', '\\frac{1}{(s+1)(s+100)}').time;
    expect(lo).toBeLessThan(0);
    expect(hi).toBe(5);
  });
  test('everlasting inputs show some past', () => {
    const [lo, hi] = fit('\\cos(5t)', '\\frac{1}{s+1}').time;
    expect(lo).toBeLessThan(-0.2 * hi);
    expect(hi).toBeGreaterThanOrEqual(5);
  });
  test('never hundreds of periods', () => {
    const [, hi] = fit('\\sin(1Mt)u(t)', '\\frac{1}{1+0.001s}').time;
    expect(hi * 1e6 / (2 * Math.PI)).toBeLessThanOrEqual(41);
    expect(fit('u(t)', '\\frac{1}{s^2+0.0001s+1}').time[1]).toBeLessThanOrEqual(41 * 2 * Math.PI);
  });
  test('a far pole that hardly shows does not set the s-plane', () => {
    expect(fit('u(t)', '\\frac{1}{(s+1)(s+1M)}').plane).toBe(1.5);
  });
  test('a small change rarely moves the axes', () => {
    const seen = new Set<string>();
    for (let a = 1; a < 2; a += 0.001) seen.add(JSON.stringify(fit('u(t)', '\\frac{1}{s+a}', { a })));
    expect(seen.size).toBeLessThan(8);
  });
  test('always a usable range', () => {
    for (const input of ['0', '1', 't', 'u(t)', '\\delta(t)', 'e^{t}', 'u(-t)', 'e^{-t}', '\\delta(t-3)', '', 'u(t+5)']) {
      for (const system of ['0', '1', 's', '\\frac{1}{s}', '\\frac{1}{s-3}', 'e^{-s}', '1+', '']) {
        const { time, omega, plane } = fit(input, system);
        expect(time[0]).toBeLessThan(0);
        expect(time[1]).toBeGreaterThan(0);
        expect(Number.isFinite(time[1] - time[0])).toBe(true);
        expect(omega[1] / omega[0]).toBeGreaterThanOrEqual(10);
        expect(omega[0]).toBeGreaterThan(0);
        expect(plane).toBeGreaterThan(0);
      }
    }
  });
});

describe('numerical neighbors', () => {
  const side = (name: string): NumericSide => ({
    picture: {
      time: { at: () => c(1), breaks: () => [], impulses: [], complex: false, approximate: true, parts: [] },
      spectrum: { missing: name }, plane: { missing: name },
    },
    notices: [{ level: 'good', text: name }],
    fit: { time: [-2, 30], omega: [0.01, 10] },
  });
  test('an input without an exact form goes to the numerical path', () => {
    vi.mocked(numeric.numericInput).mockReturnValueOnce(side('input'));
    vi.mocked(numeric.numericOutput).mockReturnValueOnce(side('output'));
    const solution = run('e^{-t^2}', '\\frac{1}{s+1}');
    expect(texts(solution.output)).toEqual(['output']);
    expect(solution.input).toMatchObject({ domain: 'time', timeFormula: null, transform: null });
    expect(vi.mocked(numeric.numericOutput).mock.lastCall![1]).toHaveLength(1);
    expect(solution.fit.time[1]).toBeGreaterThanOrEqual(30);
  });
  test('its errors reach the page', () => {
    vi.mocked(numeric.numericInput).mockImplementationOnce(() => { throw new EntryError('Not this one.'); });
    const solution = run('e^{-t^2}', '\\frac{1}{s+1}');
    expect(texts(solution.input)).toEqual(['Not this one.']);
    expect(solution.output.notices[0].level).toBe('stop');
  });
  test('spectra multiply when the system is given in ω', () => {
    const spectrum = { at: () => c(1), lines: () => [], knots: () => [], approximate: true };
    vi.mocked(numeric.fromFrequency).mockReturnValueOnce({ ...side('system'), picture: { ...side('system').picture, spectrum } });
    vi.mocked(numeric.throughFrequency).mockReturnValueOnce(side('output'));
    const solution = run('u(t)', '\\frac{1}{1+\\omega^2}');
    expect(texts(solution.output)).toEqual(['output']);
    const [input] = vi.mocked(numeric.throughFrequency).mock.lastCall!;
    expect(input.onAxis).toMatchObject([{ delay: 0, mode: { n: 0, a: zero, c: c(1) } }]);
  });
  test('a growing input has no spectrum to multiply', () => {
    const spectrum = { at: () => c(1), lines: () => [], knots: () => [], approximate: true };
    vi.mocked(numeric.fromFrequency).mockReturnValueOnce({ ...side('system'), picture: { ...side('system').picture, spectrum } });
    expect(texts(run('e^{t}u(t)', '\\frac{1}{1+\\omega^2}').output)[0]).toContain('no Fourier transform');
  });
});

describe('through a frequency response, with the real numerical math', () => {
  // The step response of 1/(1 + ω²)
  const smooth = (t: number) => t < 0 ? Math.exp(t) / 2 : 1 - Math.exp(-t) / 2;
  const cases: [string, string, (t: number) => number][] = [
    ['u(t)', '\\frac{1}{1+\\omega^2}', smooth],
    ['u(-t)', '\\frac{1}{1+\\omega^2}', (t) => 1 - smooth(t)],
    ['1+u(t)', '\\frac{1}{1+\\omega^2}', (t) => 1 + smooth(t)],
    ['rect(t)', '\\frac{1}{1+\\omega^2}', (t) => smooth(t + 0.5) - smooth(t - 0.5)],
    ['tu(t)', '\\frac{1}{1+\\omega^2}', (t) => t < 0 ? Math.exp(t) / 2 : t + Math.exp(-t) / 2],
    ['\\cos(5t)', '\\frac{1}{1+\\omega^2}', (t) => Math.cos(5 * t) / 26],
    ['e^{-|t|}', '\\frac{1}{1+\\omega^2}', (t) => (1 + Math.abs(t)) * Math.exp(-Math.abs(t)) / 2],
    ['\\frac{1}{1+\\omega^2}', '\\frac{1}{s+1}', (t) => t < 0 ? Math.exp(t) / 4 : Math.exp(-t) * (t / 2 + 0.25)],
  ];
  test.each(cases)('%s through %s', (input, system, expected) => {
    const solution = run(input, system);
    for (const t of [-2.3, -0.7, 0.3, 1.1, 4]) expect(magnitude(subtract(y(solution, t), c(expected(t)))), 'at t = ' + t).toBeLessThan(1e-8);
  });
});

describe('sliders and dragging', () => {
  test('names in reading order', () => {
    expect(sliderNames(entry('Be^{-at}u(t)'), entry('\\frac{k}{s+a+\\omega_0}'))).toEqual(['B', 'a', 'k', '\\omega_{0}']);
    expect(sliderNames(rootsEntry('-a', '', 'K'), { kind: 'empty' })).toEqual(['a', 'K']);
  });
  test('which systems can be dragged', () => {
    const factored = (latex: string) => systemFactored(entry(latex), new Map());
    expect(factored('\\frac{s+1}{s^2+2s+5}')?.poles).toHaveLength(2);
    expect(factored('\\frac{e^{-s}}{s+1}')?.delay).toBe(1);
    for (const latex of ['\\frac{1-e^{-s}}{s}', '\\frac{1}{s+j}', '\\frac{1}{\\sqrt{s}}', '', '1+', '0', 'e^{-t}']) expect(factored(latex), latex).toBeNull();
    expect(systemFactored(rootsEntry('-1,-2', '3', '4'), new Map())?.poles.map(({ at }) => at.re)).toEqual([-1, -2]);
  });
  const dc = (system: NonNullable<ReturnType<typeof systemFactored>>) => valueAt(system, zero).re;
  test('a pair moves together and holds H(0)', () => {
    const system = systemFactored(entry('\\frac{3(s+2)}{(s^2+2s+5)(s+4)}'), new Map())!;
    const index = system.poles.findIndex(({ at }) => at.im < 0);
    const moved = moveRoot(system, 'pole', index, c(-2, -7));
    expect(moved.poles.map(({ at }) => at).filter(({ im }) => im !== 0).sort((a, b) => a.im - b.im)).toEqual([c(-2, -7), c(-2, 7)]);
    expect(dc(moved)).toBeCloseTo(dc(system), 14);
    expect(moved.gain.im).toBe(0);
  });
  test('a real root stays real', () => {
    const system = systemFactored(entry('\\frac{3(s+2)}{s+4}'), new Map())!;
    const moved = moveRoot(system, 'zero', 0, c(-5, 3));
    expect(moved.zeros).toEqual([c(-5)]);
    expect(dc(moved)).toBeCloseTo(1.5, 14);
  });
  test('roots at zero hold the leading gain', () => {
    const system = systemFactored(entry('\\frac{3}{s+4}'), new Map())!;
    expect(moveRoot(system, 'pole', 0, zero).gain).toEqual(system.gain);
    const integrator = systemFactored(entry('\\frac{3}{s(s+4)}'), new Map())!;
    expect(moveRoot(integrator, 'pole', integrator.poles.findIndex(({ at }) => at.re !== 0), c(-9)).gain.re).toBe(3);
  });
  test('adding and removing', () => {
    const system = systemFactored(entry('\\frac{3}{s+4}'), new Map())!;
    const added = addRoot(system, 'pole', c(-1, 2));
    expect(added.poles).toHaveLength(3);
    expect(dc(added)).toBeCloseTo(0.75, 14);
    const back = removeRoot(added, 'pole', 2);
    expect(back.poles).toHaveLength(1);
    expect(back.gain.re).toBeCloseTo(3, 13);
    expect(addRoot(system, 'zero', zero).gain.re).toBe(3);
    expect(removeRoot(system, 'zero', 5)).toBe(system);
  });
});

test('ordinary entries take well under 5 ms', () => {
  const pairs = [['\\cos(5t)u(t)', '\\frac{a}{s^2+as+25}'], ['u(t)-u(t-1)', '\\frac{1}{(s+a)^3}'], ['tri(t)', '\\frac{s+a}{(s+1)(s^2+2s+9)(s^2+as+1)}']]
    .map(([input, system]) => [entry(input), entry(system)]);
  const pass = (count: number) => {
    const start = performance.now();
    for (let i = 0; i < count; i += 1) for (const [input, system] of pairs) solve({ input, system, values: new Map([['a', 1 + i / 100]]) });
    return (performance.now() - start) / count / pairs.length;
  };
  pass(50);
  // Other programs slow down some passes, so the fastest one counts.
  expect(Math.min(...Array.from({ length: 8 }, () => pass(25)))).toBeLessThan(2.5);
});
