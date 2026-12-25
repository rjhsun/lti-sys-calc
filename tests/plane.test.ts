import { describe, expect, test } from 'vitest';
import { magnitude, multiply, polar, real, scale, subtract } from '../src/math/complex';
import type { Complex } from '../src/math/complex';
import { factor, fromRoots, one, valueAt } from '../src/math/rational';
import type { PlaneView } from '../src/model';
import { hatch, readColor } from '../src/views/plane-paint';
import { heightOf, Relief, steepness, traceContours } from '../src/views/plane-relief';
import {
  axisShare, besideLine, converges, countText, crosses, endlessZeros, fitLimit, frameOf, hiddenMarks, marksOf, nearestIndex, niceStep,
  planeSummary, Room, snapTo,
} from '../src/views/plane-roots';
import { project, stageOf } from '../src/views/surface';

const c = (re: number, im = 0): Complex => ({ re, im });
const pair = (re: number, im: number) => [c(re, im), c(re, -im)];

function viewFrom(zeros: Complex[], poles: Complex[], gain = 1, delay = 0): PlaneView {
  const system = factor(fromRoots(zeros, real(gain)), fromRoots(poles), delay, 'system');
  const lower = Math.max(-Infinity, ...system.poles.map(({ at }) => at.re));
  return { poles: system.poles, zeros: system.zeros, roc: { lower, upper: Infinity }, dots: [], at: (s) => valueAt(system, s) };
}
/** (1 − e^(−s)) / s, with a zero at each multiple of 2πj but none at the origin. */
const pulse: PlaneView = {
  poles: [], zeros: [], roc: { lower: -Infinity, upper: Infinity }, dots: [],
  at: (s) => {
    const size = magnitude(s) ** 2;
    return size ? multiply(subtract(one, polar(Math.exp(-s.re), -s.im)), scale(c(s.re, -s.im), 1 / size)) : one;
  },
  zerosWithin: (limit) => Array.from({ length: Math.floor(limit / 2 / Math.PI) }, (_, i) => pair(0, 2 * Math.PI * (i + 1))).flat(),
};
const decibels = (z: Complex) => 20 * Math.log10(magnitude(z));
const extent = { left: 4, right: 2, up: 1.2 };
const spots = [[-0.31, 0.42], [0.2, -0.77], [-3.1, 0.05], [1.4, 1.1], [0, 0.6]] as const;

describe('marks', () => {
  test('gather repeated roots and keep the first index', () => {
    const marks = marksOf(viewFrom([], [c(0), c(0), c(-2)]), 'system');
    expect(marks.map(({ at, count, index }) => [at.re, count, index])).toEqual([[0, 2, 0], [-2, 1, 2]]);
  });
  test('tell when the input and the system share a pole', () => {
    const view: PlaneView = {
      ...viewFrom([], []), zeros: [c(-3)],
      poles: [{ at: c(-1, 2), source: 'input' }, { at: c(-1, 2), source: 'system' }, { at: c(-5), source: 'input' }],
    };
    expect(marksOf(view, 'output').map(({ kind, origin, count }) => [kind, origin, count]))
      .toEqual([['zero', null, 1], ['pole', 'both', 2], ['pole', 'input', 1]]);
    expect(marksOf(view, 'input')[0].origin).toBe('input');
  });
  test('find a root by its place', () => {
    expect(nearestIndex([c(0), c(-2, 1), c(-2, -1)], c(-1.8, -0.7))).toBe(2);
    expect(nearestIndex([], c(1))).toBe(-1);
  });
  test('are counted in words', () => {
    expect(countText(marksOf(viewFrom([c(-9)], [c(0), c(0), c(-2)]), 'system'))).toBe('3 poles and 1 zero');
    expect(countText(marksOf(viewFrom([c(-9), c(-8)], [c(1)]), 'system'))).toBe('1 pole and 2 zeros');
  });
});

describe('endlessly many zeros', () => {
  test('are found up to a size and cannot be moved', () => {
    const marks = endlessZeros(pulse, 20, 'system');
    expect(marks.map(({ at }) => Math.round(Math.abs(at.im) / 2 / Math.PI))).toEqual([1, 1, 2, 2, 3, 3]);
    expect(marks.every(({ index, origin }) => index === -1 && origin === 'system')).toBe(true);
    expect(endlessZeros(viewFrom([], [c(-1)]), 20)).toEqual([]);
  });
  test('keep their source and do not repeat the plain list', () => {
    const view: PlaneView = { ...pulse, zeros: [c(-3)], zerosWithin: () => [c(-3), { ...c(0, 5), source: 'input' }] };
    expect(endlessZeros(view, 9, 'output')).toMatchObject([{ at: { im: 5 }, origin: 'input' }]);
  });
  test('are put in words', () => {
    expect(planeSummary(pulse, 7)).toBe('No poles. Zeros at ±6.28j and further out. Converges everywhere.');
    expect(planeSummary(pulse, 13)).toContain('Zeros at ±6.28j, ±12.6j and further out.');
    expect(planeSummary(pulse, 3)).toBe('No poles. Zeros further out. Converges everywhere.');
    expect(planeSummary({ ...pulse, zerosWithin: undefined, zerosUnlisted: true }, 3)).toBe('No poles. Some zeros are not shown. Converges everywhere.');
  });
  test('make their pits sharp', () => {
    const field = new Relief(pulse, 8, { left: 1, right: 1, up: 1 }, 4000);
    expect(field.level(0, 2 * Math.PI / 8)).toBeLessThan(-80);
  });
});

describe('words', () => {
  test('name the origin where both can meet', () => {
    const view: PlaneView = {
      ...viewFrom([], []), zeros: [{ ...c(-3), source: 'system' }], roc: null,
      poles: [{ at: c(0), source: 'input' }, { at: c(-1, 2), source: 'system' }, { at: c(-1, -2), source: 'system' }],
    };
    expect(planeSummary(view, 5, 'output')).toBe('Poles from the input at 0. Poles from the system at −1 ± 2j. Zeros from the system at −3.');
    expect(planeSummary(view, 5, 'system')).toBe('Poles at 0 and −1 ± 2j. Zeros at −3.');
  });
  test('list the roots and the region of convergence', () => {
    expect(planeSummary(viewFrom([c(-900)], pair(-250, 1000)))).toBe('Poles at −250 ± 1 kj. Zeros at −900. Converges where σ is above −250.');
  });
  test('cover pictures without roots', () => {
    expect(planeSummary(viewFrom([], [], 1, 2))).toBe('No poles. No zeros. Converges everywhere.');
    expect(planeSummary(viewFrom([], [], 1, 2), 5, 'system')).toContain('Converges');
    for (const tone of ['input', 'output'] as const) expect(planeSummary(viewFrom([], [], 1, 2), 5, tone)).not.toContain('Converges');
    expect(planeSummary({ poles: [], zeros: [], roc: null, dots: pair(0, 5), at: null })).toBe('No poles. No zeros. Everlasting exponentials at ±5j.');
  });
  test('know the inside of the region', () => {
    const view = viewFrom([], [c(0)]);
    expect([converges(view, 0), converges(view, 0.1)]).toEqual([false, true]);
    expect(converges({ ...view, roc: null }, 1)).toBe(false);
  });
});

describe('relief', () => {
  test.each([
    ['first order', viewFrom([], [c(-1000)], 1000), 2500],
    ['pair and zero', viewFrom([c(-900)], pair(-250, 1000), 1100), 1400],
    ['tiny gain', viewFrom([], [c(-1), c(-2), ...pair(-0.1, 3)], 1e-9), 4],
    ['delay', viewFrom([], [], 1, 0.4), 8],
    ['longer delay', viewFrom([], [c(-1e4)], 1e4, 0.05), 2e4],
    ['very long delay', viewFrom([], [c(-1e4)], 1e4, 3), 2e4],
    ['double integrator', viewFrom([], [c(0), c(0)], 1), 3],
    ['derivative', viewFrom([c(0)], [], 2), 5],
    ['root far away', viewFrom([], [c(-1), c(-1e9)], 1e9), 3],
  ])('agrees with the transform: %s', (_, view, limit) => {
    const relief = new Relief(view, limit, extent, 4000);
    for (const [u, v] of spots) {
      const exact = decibels(view.at!(c(u * limit, v * limit)));
      // The transform itself stops growing at about 2600 dB.
      if (Math.abs(exact) < 2000) expect(relief.level(u, v) + relief.reference).toBeCloseTo(exact, 1);
      expect(relief.at(u, v)).toBe(relief.level(u, v));
    }
  });
  test('gives the slope', () => {
    const relief = new Relief(viewFrom([c(-0.4)], pair(-0.3, 0.8), 2, 0.7), 1, extent, 4000);
    const step = 1e-5;
    relief.at(0.1, 0.2);
    const { dx, dy } = relief;
    expect(dx).toBeCloseTo((relief.level(0.1 + step, 0.2) - relief.level(0.1 - step, 0.2)) / 2 / step, 3);
    expect(dy).toBeCloseTo((relief.level(0.1, 0.2 + step) - relief.level(0.1, 0.2 - step)) / 2 / step, 3);
  });
  test('counts from the largest value on the jω axis', () => {
    expect(new Relief(viewFrom([], [c(-1)], 1), 5, extent, 4000).reference).toBeCloseTo(0, 1);
    // A pole on the axis must not lift the scale to infinity.
    expect(new Relief(viewFrom([], [c(0)], 1), 1, extent, 4000).reference).toBeCloseTo(20, 1);
  });
  test('uses a table for a transform that is no fraction', () => {
    // (1 − e^(−s)) / s
    const at = (s: Complex) => {
      const size = magnitude(s) ** 2;
      return size ? multiply(subtract(one, polar(Math.exp(-s.re), -s.im)), scale(c(s.re, -s.im), 1 / size)) : one;
    };
    const view: PlaneView = { poles: [], zeros: [], roc: { lower: -Infinity, upper: Infinity }, dots: [], at };
    const relief = new Relief(view, 4, { left: 1, right: 1, up: 1 }, 20000);
    expect(relief.reference).toBeCloseTo(0, 1);
    for (const [u, v] of [[-0.31, 0.42], [0.2, -0.77], [0.9, 0.1]]) {
      expect(Math.abs(relief.level(u, v) + relief.reference - decibels(at(c(4 * u, 4 * v))))).toBeLessThan(0.1);
    }
  });
  test('survives a gain of zero', () => {
    const relief = new Relief({ ...viewFrom([], []), at: () => real(0) }, 1, extent, 4000);
    expect(heightOf(relief.level(0.3, 0.4))).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(relief.reference)).toBe(true);
  });
});

describe('heights', () => {
  test('run from the floor to the tip without a jump', () => {
    expect(heightOf(-Infinity)).toBeCloseTo(0, 9);
    expect(heightOf(Infinity)).toBeCloseTo(1, 9);
    expect(heightOf(0)).toBeCloseTo(40 / 64, 9);
    let last = -1;
    for (let db = -120; db <= 120; db += 0.5) {
      const height = heightOf(db);
      expect(height).toBeGreaterThanOrEqual(last);
      expect(height - last).toBeLessThan(last < 0 ? 2 : 0.0079);
      last = height;
    }
  });
  test('have the slope that steepness gives', () => {
    for (const db of [-60, -36, -5, 14, 30]) expect(steepness(db)).toBeCloseTo((heightOf(db + 0.001) - heightOf(db - 0.001)) / 0.002, 6);
  });
  test('rise to a pole in a straight cone', () => {
    const [near, twice] = [0.001, 0.002].map((radius) => 1 - heightOf(-20 * Math.log10(radius)));
    expect(twice / near).toBeCloseTo(2, 6);
  });
});

describe('high ground', () => {
  test('keeps its shape beside a pulse', () => {
    const field = new Relief(pulse, 20, { left: 2, right: 2, up: 1 }, 4000);
    expect(field.soft).toBeGreaterThan(40);
    const heights = [-2, -1.5, -1, -0.5, 0].map((u) => heightOf(field.level(u, 0), field.soft));
    // Each step up the slope still shows.
    for (let i = 1; i < heights.length; i += 1) expect(heights[i - 1] - heights[i]).toBeGreaterThan(0.01);
    expect(heights[0]).toBeLessThan(1);
  });
  test('leaves ordinary systems as they were', () => {
    expect(new Relief(viewFrom([], pair(-250, 1000)), 1400, extent, 4000).soft).toBeCloseTo(20 / Math.LN10, 6);
  });
});

describe('hatch', () => {
  const lines = (path: string) => path.split('M').slice(1).map((line) => line.split(/[L ]/).map(Number));
  test('fills a strip and stays inside it', () => {
    const drawn = lines(hatch(40, 130, 200));
    expect(drawn.length).toBeGreaterThan(20);
    for (const [x1, y1, x2, y2] of drawn) {
      expect(Math.min(x1, x2)).toBeGreaterThanOrEqual(40);
      expect(Math.max(x1, x2)).toBeLessThanOrEqual(130);
      expect(Math.min(y1, y2)).toBeGreaterThanOrEqual(0);
      expect(Math.max(y1, y2)).toBeLessThanOrEqual(200);
      expect(x1 + y1).toBeCloseTo(x2 + y2, 6);
    }
    expect(Math.min(...drawn.map((line) => line[0]))).toBe(40);
    expect(Math.max(...drawn.map((line) => line[2]))).toBe(130);
  });
  test('is empty without a region', () => { expect(hatch(130, 130, 200)).toBe(''); });
});

describe('contours', () => {
  test('follow a level around a peak', () => {
    const size = 41;
    const values = Float32Array.from({ length: size * size }, (_, k) => 20 - Math.hypot(k % size - 20, Math.floor(k / size) - 20));
    const radii: number[] = [];
    traceContours(values, size, size, 0, (x1, y1, x2, y2) => {
      radii.push(Math.hypot(x1 - 20, y1 - 20), Math.hypot(x2 - 20, y2 - 20));
    });
    expect(radii.length).toBeGreaterThan(100);
    // Levels 0 and 10 lie 20 and 10 cells from the top.
    for (const radius of radii) expect(Math.min(Math.abs(radius - 10), Math.abs(radius - 20))).toBeLessThan(0.05);
  });
  test('shift with the offset', () => {
    let count = 0;
    traceContours(Float32Array.of(1, 1, 2, 2), 2, 2, 0, () => { count += 1; });
    expect(count).toBe(0);
    traceContours(Float32Array.of(1, 1, 2, 2), 2, 2, 8.5, () => { count += 1; });
    expect(count).toBe(1);
  });
});

describe('geometry', () => {
  test.each([[260, 130], [340, 340], [340, 200], [1600, 900], [200, 500]])('shows every root inside the limit in %i × %i', (width, height) => {
    const { scale: size, x0, y0 } = frameOf(width, height, 50);
    for (const [re, im] of [[-50, 0], [50, 0], [0, 50], [0, -50], [-50, 50]]) {
      expect(x0 + re * size).toBeGreaterThanOrEqual(5);
      expect(x0 + re * size).toBeLessThanOrEqual(width - 5);
      expect(y0 - im * size).toBeGreaterThanOrEqual(5);
      expect(y0 - im * size).toBeLessThanOrEqual(height - 5);
    }
    expect(x0).toBeGreaterThanOrEqual(width / 2);
  });
  test('gives a picture without poles more room on the right', () => {
    expect(axisShare(pulse)).toBe(0.4);
    expect(axisShare(viewFrom([], [c(-1)]))).toBe(0.62);
    const { x0, scale: size } = frameOf(440, 170, 10, 0.4);
    expect(x0).toBe(176);
    expect(x0 - 10 * size).toBeGreaterThan(0);
    // A narrow box keeps the axis where both sides still fit.
    expect(frameOf(200, 200, 10, 0.4).x0).toBe(100);
  });
  test('finds room for text beside a line', () => {
    const box = { left: 10, right: 20, top: 10, bottom: 20 };
    expect(crosses(box, { x: 0, y: 0 }, { x: 30, y: 30 })).toBe(true);
    expect(crosses(box, { x: 0, y: 15 }, { x: 5, y: 15 })).toBe(false);
    expect(crosses(box, { x: 25, y: 0 }, { x: 25, y: 30 })).toBe(false);
    const room = new Room({ left: 0, right: 200, top: 0, bottom: 200 });
    const [from, to] = [{ x: 100, y: 20 }, { x: 100, y: 180 }];
    room.draw(from, to);
    const first = room.claim(besideLine(from, to, 12, 5));
    const second = room.claim(besideLine(from, to, 12, 5));
    expect(first && second && (first.right < 100 || first.left > 100)).toBe(true);
    expect(second).not.toEqual(first);
    room.take({ left: 0, right: 200, top: 0, bottom: 200 });
    expect(room.claim(besideLine(from, to, 12, 5))).toBeNull();
  });
  test('notices roots out of view and roots on top of each other', () => {
    const frame = frameOf(340, 170, 40);
    const marks = marksOf(viewFrom([c(-90)], [c(-1), c(-1.4), c(-500)]), 'system');
    const { far, arrow, crowd } = hiddenMarks(marks, frame);
    expect(far.map(({ at }) => at.re)).toEqual([-500]);
    expect(arrow).toBe('←');
    expect(crowd).toHaveLength(2);
    expect(hiddenMarks(marksOf(viewFrom([], pair(-10, 300)), 'system'), frame).arrow).toBe('↕');
    expect(hiddenMarks(marksOf(viewFrom([], [c(-10)]), 'system'), frame)).toMatchObject({ far: [], crowd: [] });
  });
  test('rounds to steps that read well', () => {
    expect([0.012, 7, 34, 1].map(niceStep)).toEqual([0.01, 5, 20, 1]);
    expect(snapTo(0.29, 0.1)).toBe(0.3);
    expect(Object.is(snapTo(-0.01, 0.1), 0)).toBe(true);
  });
  test('fits the largest root', () => {
    expect(fitLimit(viewFrom([], pair(-3, 8)))).toBe(10);
    expect(fitLimit(viewFrom([], [c(0)]))).toBeNull();
  });
  test('seen from above, σ runs right and jω runs up', () => {
    const stage = stageOf(400, 300, { azimuth: Math.PI / 2, elevation: Math.PI / 2 }, 0.3, 0);
    const [origin, right, up] = [project(stage, 0, 0), project(stage, 0.3, 0), project(stage, 0, 1)];
    expect(right.x - origin.x).toBeCloseTo(0.3 * stage.scale, 6);
    expect(right.y).toBeCloseTo(origin.y, 6);
    expect(origin.y - up.y).toBeCloseTo(stage.scale, 6);
    expect(up.x).toBeCloseTo(origin.x, 6);
  });
  test.each([[0, 0.0001], [0.52, 0.5], [2.4, 0.9], [-1, 1.5]])('keeps the floor in the box at %d, %d', (azimuth, elevation) => {
    const stage = stageOf(260, 130, { azimuth, elevation }, 1, 1, 1);
    for (const [u, v] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
      const { x, y } = project(stage, u, v);
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThan(260);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(130);
    }
  });
});

test('reads the colors that a browser reports', () => {
  expect(readColor('rgb(1, 2, 3)')).toEqual([1, 2, 3]);
  expect(readColor('color(srgb 1 0.5 0)')).toEqual([255, 127.5, 0]);
});
