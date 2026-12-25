import { describe, expect, it } from 'vitest';
import { magnitude } from '../src/math/complex';
import type { Complex } from '../src/math/complex';
import type { SpectrumView } from '../src/model';
import { along, angles, around, projector, rough, trace, turned } from '../src/views/spectrum-trace';
import { project, stageOf } from '../src/views/surface';

const view = (at: ((omega: number) => Complex) | null, more: Partial<SpectrumView> = {}): SpectrumView =>
  ({ at, lines: () => [], knots: () => [], approximate: false, ...more });
const lowPass = (omega: number) => ({ re: 1 / (1 + omega ** 2), im: -omega / (1 + omega ** 2) });

describe('spectrum trace', () => {
  it('follows a curve closely between its samples', () => {
    const draft = rough(view(lowPass), 200);
    expect(draft.size).toBeCloseTo(1, 6);
    const { pieces } = trace(draft, 1.12);
    expect(pieces).toHaveLength(1);
    const [points] = pieces;
    points.slice(1).forEach((point, i) => {
      const before = points[i];
      const middle = lowPass((before.omega + point.omega) / 2);
      expect(Math.hypot(middle.re - (before.value.re + point.value.re) / 2, middle.im - (before.value.im + point.value.im) / 2)).toBeLessThan(0.005);
    });
  });

  it('cuts a pole on the axis off at the end of the scale', () => {
    const draft = rough(view((omega) => ({ re: 0, im: -1 / omega }), { singular: [0] }), 5);
    expect(Number.isFinite(draft.size) && draft.size > 0).toBe(true);
    const { pieces } = trace(draft, draft.size);
    expect(pieces).toHaveLength(2);
    expect(magnitude(pieces[0][pieces[0].length - 1].value)).toBeCloseTo(draft.size, 4);
    expect(magnitude(pieces[1][0].value)).toBeCloseTo(draft.size, 4);
    expect(pieces[0].every(({ omega }) => omega < 0)).toBe(true);
  });

  it('breaks at a jump and not at a corner', () => {
    const jump = view((omega) => ({ re: Math.abs(omega) < 1 ? 1 : 0, im: 0 }), { knots: () => [-1, 1] });
    expect(trace(rough(jump, 3), 1.1).pieces).toHaveLength(3);
    const corner = view((omega) => ({ re: Math.max(0, 1 - Math.abs(omega)), im: 0 }), { knots: () => [-1, 0, 1] });
    expect(trace(rough(corner, 3), 1.1).pieces).toHaveLength(1);
  });

  it('gives impulses a scale of their own', () => {
    const lines = [{ omega: -2, weight: { re: 0, im: 3 } }, { omega: 2, weight: { re: 0, im: -3 } }];
    const draft = rough(view(null, { lines: () => lines }), 4);
    expect(draft.impulse).toBe(3);
    expect(draft.size).toBe(0);
    expect(trace(draft, 3)).toEqual({ pieces: [], lines });
    // Beside a curve they leave its scale alone.
    const both = rough(view(lowPass, { lines: () => lines }), 4);
    expect(both.impulse).toBe(3);
    expect(both.size).toBeCloseTo(rough(view(lowPass), 4).size, 12);
  });

  it('draws a spectrum that is zero without dividing by zero', () => {
    const draft = rough(view(() => ({ re: 0, im: 0 })), 4);
    expect(draft.size).toBe(0);
    expect(trace(draft, 1).pieces).toHaveLength(1);
  });
});

describe('turning by hand', () => {
  it('keeps the spectra inside the plot from every side', () => {
    let camera = angles.angle;
    for (let i = 0; i < 60; i += 1) {
      camera = turned(camera, 0.37, 0.23);
      const at = projector(camera, 300, 160);
      for (const end of [[along, 0, 0], [-along, 0, 0], [0, around, 0], [0, 0, -around]] as const) {
        const { x, y } = at(end);
        expect(x > 0 && x < 300 && y > 0 && y < 160).toBe(true);
      }
    }
  });

  it('moves the near side of a spectrum with the pointer', () => {
    // A drag to the right and down gives a negative yaw and pitch. At this angle Im points at the reader.
    const near = (yaw: number, pitch: number) => projector(turned(angles.real, yaw, pitch), 300, 200)([0, 0, 1]);
    expect(near(-0.2, 0).x).toBeGreaterThan(near(0, 0).x);
    expect(near(0, -0.2).y).toBeGreaterThan(near(0, 0).y);
  });

  it('moves the near side of the surface to the right as the azimuth grows', () => {
    const near = (azimuth: number) => project(stageOf(300, 200, { azimuth, elevation: 0.5 }, 1, 1), 1, 0);
    expect(near(0.1).x).toBeGreaterThan(near(0).x);
  });
});
