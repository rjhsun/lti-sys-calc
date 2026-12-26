import { describe, expect, it } from 'vitest';
import { decibelNeed, finiteRange, logTicks, phaseRange, sameOmega, stepTicks } from '../src/views/frequency';
import { dragWindow, draw, dropSlivers, extent, fitRange, placeLabel, principal, refine, runaway, sample, unwrap, zoomWindow } from '../src/views/plot';
import type { Curve, Samples } from '../src/views/plot';
import { timeSummary } from '../src/views/time';

const width = 300;
const height = 100;
const unit = { pixel: 0.02, within: [-2, 2] as const };
/** Samples and refines a curve whose values lie between −1 and 1, and draws it on 100 pixels. */
function trace(f: Curve, stops: readonly number[] = []) {
  const samples = refine(sample(f, width, stops), f, unit);
  return { samples, drawing: draw(samples, (y) => (1 - y) * height / 2, width, height) };
}
/** The curve at u by straight lines between samples, as the eye sees it. */
function between({ u, y }: Samples, at: number): number {
  const i = Math.max(1, u.findIndex((value) => value >= at));
  return y[i - 1] + (y[i] - y[i - 1]) * (at - u[i - 1]) / (u[i] - u[i - 1]);
}
const count = (d: string, letter: string) => d.split(letter).length - 1;

describe('sampling', () => {
  it('follows a smooth curve to a fraction of a pixel with few samples', () => {
    const f = (u: number) => Math.sin(u / 12);
    const { samples } = trace(f);
    for (let u = 1; u < width; u += 0.37) expect(Math.abs(between(samples, u) - f(u))).toBeLessThan(unit.pixel / 2);
    expect(samples.u.length).toBeLessThan(400);
  });

  it('keeps samples in order and inside the plot', () => {
    for (const stops of [[], [0, 10, 10, 299.9999999999, 300], [150], Array.from({ length: 5000 }, (_, i) => i * 0.06)]) {
      const { u, cuts } = refine(sample((x) => Math.sin(x), width, stops), (x) => Math.sin(x), unit);
      expect(u.every((value, i) => value > 0 && value < width && (i === 0 || value >= u[i - 1]))).toBe(true);
      expect(cuts.every(({ index, u: at }) => u[index - 1] <= at && u[index] >= at)).toBe(true);
    }
  });

  it('keeps both sides of a jump', () => {
    const { samples, drawing } = trace((u) => u < 100 ? 0 : 1, [100]);
    const [{ index }] = samples.cuts;
    expect(samples.y[index - 1]).toBe(0);
    expect(samples.y[index]).toBe(1);
    expect(drawing.jumps).toBe('M100 50L100 0');
    expect(count(drawing.line, 'M')).toBe(2);
  });

  it('does not break the line at a corner', () => {
    const { drawing } = trace((u) => Math.max(0, u - 100) / 200, [100]);
    expect(drawing.jumps).toBe('');
    expect(count(drawing.line, 'M')).toBe(1);
  });

  it('catches a transient far shorter than a pixel right after a jump', () => {
    const { samples, drawing } = trace((u) => u < 100 ? 0 : Math.exp(-(u - 100) / 0.05), [100]);
    expect(extent(samples)![1]).toBeCloseTo(1, 4);
    expect(drawing.top[100]).toBeCloseTo(0, 1);
  });

  it('reaches the true top of a peak with Q = 1000', () => {
    const q = 1000;
    const decibels = (u: number) => {
      const w = 10 ** (u / width * 4 - 2);
      return -10 * Math.log10((1 - w * w) ** 2 + (w / q) ** 2);
    };
    const samples = refine(sample(decibels, width, [150]), decibels, { pixel: 1, within: [-60, 80] });
    expect(extent(samples)![1]).toBeCloseTo(60, 6);
    const drawing = draw(samples, (y) => 80 - y, width, height);
    expect(drawing.jumps).toBe('');
    expect(drawing.line).toContain('L150 20');
  });

  it('draws the envelope when the curve is faster than the pixels', () => {
    for (const cycles of [120, 500, 777, 20000]) {
      const f = (u: number) => Math.exp(-u / 200) * Math.sin(2 * Math.PI * cycles * u / width);
      const { drawing } = trace(f);
      expect(drawing.band).not.toBe('');
      expect(count(drawing.line, 'L')).toBeLessThan(40);
      const upper = drawing.band.slice(1).split('L').map((point) => point.split(' ').map(Number)).slice(0, 250);
      for (const [x, y] of upper) expect(Math.abs(y - 50 * (1 - Math.exp(-x / 200)))).toBeLessThan(3.5);
    }
  });

  it('draws a line and no envelope for a slow oscillation', () => {
    const { drawing } = trace((u) => Math.sin(2 * Math.PI * 20 * u / width));
    expect(drawing.band).toBe('');
  });

  it('fills a square wave with more jumps than pixels', () => {
    const stops = Array.from({ length: 1500 }, (_, i) => i * 0.2);
    const { drawing } = trace((u) => Math.floor(u / 0.2) % 2 ? -1 : 1, stops);
    expect(drawing.jumps).toBe('');
    for (let c = 5; c < width - 5; c += 1) {
      expect(drawing.top[c]).toBeCloseTo(0, 9);
      expect(drawing.bottom[c]).toBeCloseTo(100, 9);
    }
  });

  it('leaves blanks where there is no value', () => {
    const { drawing } = trace((u) => u > 100 && u < 200 ? NaN : 0.5);
    expect(count(drawing.line, 'M')).toBe(2);
    expect(drawing.top[150]).toBe(Infinity);
    expect(drawing.line).not.toMatch(/NaN|Infinity/);
  });

  it('survives infinite values', () => {
    const f = (u: number) => 1 / Math.abs(u - 150);
    const { drawing } = trace(f, [150]);
    expect(drawing.line).not.toMatch(/NaN|Infinity/);
    expect(drawing.jumps).toBe('');
  });
});

describe('phase', () => {
  const turn = 360;
  const wrapped = (f: Curve): Curve => (u) => principal(f(u), turn);
  const follow = (f: Curve, stops: readonly number[], anchor = 0, twoSided = false) =>
    unwrap(refine(sample(f, width, stops), f, { pixel: 3.6, within: [-Infinity, Infinity], turn }), turn, anchor, twoSided);

  it('unwraps a delay', () => {
    const line = (u: number) => -9 * u;
    const { u, y } = follow(wrapped(line), []);
    u.forEach((at, i) => expect(y[i]).toBeCloseTo(line(at), 4));
  });

  it('unwraps outward from ω = 0', () => {
    const line = (u: number) => -9 * (u - 150);
    const { u, y } = follow(wrapped(line), [], 150, true);
    u.forEach((at, i) => expect(y[i]).toBeCloseTo(line(at), 4));
  });

  it('stays near zero across the nulls of a pulse', () => {
    const nulls = [60, 120, 180, 240];
    const { y } = follow((u) => -180 * (u / 60 % 1), nulls);
    expect(Math.min(...y)).toBeGreaterThanOrEqual(-180.001);
    expect(Math.max(...y)).toBeLessThanOrEqual(0.001);
  });

  it('reads an undamped pole as a lag', () => {
    const { u, y } = follow((at) => at < 100 ? 0 : 180, [100]);
    expect(y[u.findIndex((at) => at > 110)]).toBe(-180);
  });

  it('is odd around ω = 0 for a negative real value', () => {
    const { u, y } = follow((at) => at > 150 ? 179 : -179, [150], 150, true);
    expect(y[0]).toBe(-179);
    expect(y[u.length - 1]).toBe(179);
  });

  it('goes blank on a log axis and stays wrapped on a linear one when the angle turns too fast', () => {
    const fast = wrapped((u) => -(u ** 3) / 500);
    expect(follow(fast, []).y.at(-1)).toBeNaN();
    const both = follow(fast, [], 150, true).y;
    expect(both.every((value) => Math.abs(value) <= 180)).toBe(true);
  });

  it('takes the full turns from a phase that is known', () => {
    const line = (u: number) => -180 - u;
    const { u, y } = unwrap(sample(wrapped(line), width, []), turn, 0, false, (at) => line(at) + 20);
    u.forEach((at, i) => expect(y[i]).toBeCloseTo(line(at), 9));
  });

  it('drops specks between blanks and keeps the rest', () => {
    const u = [0, 1, 2, 3, 3.5, 4, 5, 6];
    const y = [1, 1, NaN, 5, 5, NaN, 2, 2];
    expect(dropSlivers({ u, y, cuts: [] }, 3).y).toEqual([1, 1, NaN, NaN, NaN, NaN, 2, 2]);
  });

  it('limits the range to what is readable', () => {
    const [lo, hi] = phaseRange(follow(wrapped((u) => -9 * u), []), 0, 720);
    expect(hi).toBeGreaterThan(0);
    expect(hi - lo).toBeLessThan(850);
    expect(phaseRange({ u: [1, 2], y: [0, -89.9], cuts: [] }, 0, 720)).toEqual([-90 - 6.3, 6.3].map((value) => expect.closeTo(value, 9)));
  });
});

describe('ranges', () => {
  it('holds still while the need changes a little, then follows', () => {
    const first = fitRange([0, 1], null);
    expect(first[1]).toBeGreaterThan(1.05);
    expect(first[0]).toBeLessThan(0);
    expect(fitRange([0, 0.9], first)).toEqual(first);
    expect(fitRange([0, 0.4], first)[1]).toBeLessThan(0.6);
    expect(fitRange([0, 1.4], first)[1]).toBeGreaterThan(1.4);
  });

  it('changes scale only a few times during a slow sweep', () => {
    let held = fitRange([-0.2, 1], null);
    let changes = 0;
    for (let peak = 1; peak < 4; peak += 0.01) {
      const next = fitRange([-0.2, peak + 0.02 * Math.sin(peak * 60)], held);
      expect(next[1]).toBeGreaterThan(peak);
      if (next[1] !== held[1]) changes += 1;
      held = next;
    }
    expect(changes).toBeLessThan(10);
  });

  it('gives a zero signal a plain range', () => {
    expect(fitRange([0, 0], null)).toEqual([-1, 1]);
  });

  it('cuts off a signal that runs away, but not a gentle rise or a late pulse', () => {
    const samples = (f: Curve) => sample(f, width, []);
    const away = runaway(samples((u) => u < 30 ? 0 : Math.exp((u - 30) / 9)), width)!;
    expect(away.end).toBe('right');
    expect(away.limit).toBeLessThan(away.peak / 5);
    expect(runaway(samples((u) => Math.exp(-u / 9)), width)!.end).toBe('left');
    expect(runaway(samples((u) => Math.exp(u / 200)), width)).toBeNull();
    expect(runaway(samples((u) => u > 285 ? 1 : 0.001), width)).toBeNull();
    expect(runaway(samples(() => 0), width)).toBeNull();
  });

  it('shows about 80 dB below the peak', () => {
    expect(decibelNeed([-40, 0])).toEqual({ top: 10, tall: 70 });
    expect(decibelNeed([-300, 0])).toEqual({ top: 10, tall: 90 });
    expect(decibelNeed([-80, 60])).toEqual({ top: 70, tall: 90 });
    expect(decibelNeed(null)).toBeNull();
  });

  it('reaches a corner that lies further down', () => {
    expect(decibelNeed([-300, 100], -4)).toEqual({ top: 110, tall: 130 });
    expect(decibelNeed([-300, 0], -40)).toEqual({ top: 10, tall: 90 });
    expect(decibelNeed([-300, 0], -400)!.tall).toBe(170);
  });

  it('spends no extra step on a peak at a multiple of 20 dB', () => {
    for (const peak of [-20, 0, 20, 60]) expect(decibelNeed([peak - 50, peak])!.top - peak).toBe(10);
    for (let peak = -50; peak < 50; peak += 0.7) {
      const { top, tall } = decibelNeed([-300, peak])!;
      expect(top - peak).toBeGreaterThanOrEqual(3 - 1e-9);
      expect((top - 10) % 20).toBeCloseTo(0, 12);
      expect((top - tall) % 20).toBeCloseTo(0, 12);
    }
  });

  it('keeps a readable scale around poles on the jω axis', () => {
    // Poles at ±1 and ±10 on an axis from −100 to 100.
    const f = (u: number) => {
      const w = 200 * u / width - 100;
      return Math.abs(1 / (1 - w * w) + 10 / (100 - w * w));
    };
    const poles = [-10, -1, 1, 10].map((w) => (w + 100) / 200 * width);
    const [, most] = finiteRange(sample(f, width, poles), poles, [0.5], width, false)!;
    expect(most).toBeGreaterThan(0.5);
    expect(most).toBeLessThan(5);
    const [, peak] = finiteRange(sample((u) => 20 * Math.log10(f(u)), width, poles), poles, [-6], width, true)!;
    expect(peak).toBeLessThan(15);
  });

  it('counts a finite peak in full when there is no pole', () => {
    const f = (u: number) => 1 / Math.hypot(u - 150, 1e-3);
    expect(finiteRange(sample(f, width, [150]), [], [], width, false)![1]).toBeCloseTo(1000, 6);
  });
});

describe('lines', () => {
  it('match by ω alone', () => {
    expect(sameOmega(5, 5 * (1 + 1e-12))).toBe(true);
    expect(sameOmega(1, -1)).toBe(false);
    expect(sameOmega(0, 1e-6)).toBe(false);
    expect(sameOmega(0, 0)).toBe(true);
    expect(sameOmega(1000, 1000.01)).toBe(false);
  });
});

describe('axes', () => {
  const labels = (lo: number, hi: number, most = 5) => logTicks(lo, hi, most).ticks.map(({ label }) => label);
  it('labels a log axis with few round numbers', () => {
    expect(labels(10, 1e5)).toEqual(['10', '100', '1 k', '10 k', '100 k']);
    expect(labels(10, 1e5, 4)).toEqual(['100', '10 k']);
    expect(labels(1, 100, 3)).toEqual(['1', '10', '100']);
    expect(labels(5, 40)).toEqual(['5', '10', '20']);
    expect(labels(90, 140).length).toBeGreaterThanOrEqual(3);
  });

  it('labels angles in natural steps', () => {
    expect(stepTicks([-96, 6], [45, 90, 180], 3, '°').map(({ label }) => label)).toEqual(['−90°', '−45°', '0°']);
  });

  it('keeps the point under the pointer in place', () => {
    const zoomed = zoomWindow([-1, 5], width, 50, 0.5);
    expect(zoomed[0] + 50 / width * (zoomed[1] - zoomed[0])).toBeCloseTo(0, 12);
    expect(dragWindow([0, 3], width, [[100, 150]])).toEqual([-0.5, 2.5]);
    const pinched = dragWindow([0, 3], width, [[100, 50], [200, 250]]);
    expect(pinched[1] - pinched[0]).toBeCloseTo(1.5, 12);
    expect(pinched[0] + 50 / width * 1.5).toBeCloseTo(1, 12);
  });
});

describe('labels', () => {
  it('sits beside its own curve and clear of the others', () => {
    const own = trace((u) => u < 60 ? 0 : 0.6).drawing;
    const other = trace((u) => u < 60 ? 0 : -0.6).drawing;
    const spot = placeLabel('from input', own, [other], [], width, height, undefined)!;
    expect(spot.x).toBeGreaterThan(60);
    expect(spot.y).toBeLessThan(45);
  });

  it('stays away where curves coincide', () => {
    const flat = trace(() => 0).drawing;
    expect(placeLabel('from input', flat, [flat], [], width, height, undefined)).toBeNull();
  });
});

describe('timeSummary', () => {
  const samples = (y: number[]): Samples => ({ u: y.map((_, i) => i * 10), y, cuts: [] });
  it('names the extremes and the end', () => {
    expect(timeSummary(samples([0, 0, 1.5, 1, 1]), [], [-1, 3], 40, false)).toBe('Shown from −1 to 3 s. Highest 1.5 at 1 s, lowest 0 at −1 s, last 1.');
  });
  it('is short for a constant and names impulses', () => {
    const impulse = { t: 0, weight: { re: 1, im: 0 }, order: 0 };
    expect(timeSummary(samples([0, 0, 0]), [impulse], [0, 2], 20, false)).toBe('Shown from 0 to 2 s. Constant at 0. Impulse at 0 s.');
  });
});
