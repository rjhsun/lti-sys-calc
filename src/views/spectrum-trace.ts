/** The samples and the camera behind the 3D spectra. */
import { magnitude, subtract } from '../math/complex';
import type { Complex } from '../math/complex';
import type { SpectralLine, SpectrumView } from '../model';
import { finiteRange } from './frequency';

// Camera

export type Vec3 = readonly [omega: number, re: number, im: number];
export type Turn = readonly [w: number, x: number, y: number, z: number];
export type SpectrumAngle = 'angle' | 'real' | 'imaginary' | 'end';

function about(axis: Vec3, angle: number): Turn {
  const sine = Math.sin(angle / 2);
  return [Math.cos(angle / 2), axis[0] * sine, axis[1] * sine, axis[2] * sine];
}
function product([w, x, y, z]: Turn, [s, i, j, k]: Turn): Turn {
  return [w * s - x * i - y * j - z * k, w * i + x * s + y * k - z * j, w * j - x * k + y * s + z * i, w * k + x * j - y * i + z * s];
}
function unit(turn: Turn): Turn {
  const size = Math.hypot(...turn);
  return [turn[0] / size, turn[1] / size, turn[2] / size, turn[3] / size];
}
const [xAxis, yAxis, zAxis]: readonly Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

export const angles: Record<SpectrumAngle, Turn> = {
  angle: product(about(zAxis, 0.56), about(xAxis, 0.91)),
  real: [1, 0, 0, 0],
  imaginary: about(xAxis, Math.PI / 2),
  end: [0.5, 0.5, 0.5, 0.5],
};
export const turned = (camera: Turn, yaw: number, pitch: number): Turn =>
  unit(product(product(camera, about(yAxis, yaw)), about(xAxis, pitch)));

export function between(from: Turn, to: Turn, part: number): Turn {
  const dot = from.reduce((sum, value, i) => sum + value * to[i], 0);
  const angle = Math.acos(Math.min(1, Math.abs(dot)));
  const sine = Math.sin(angle);
  const a = sine < 1e-3 ? 1 - part : Math.sin((1 - part) * angle) / sine;
  const b = (dot < 0 ? -1 : 1) * (sine < 1e-3 ? part : Math.sin(part * angle) / sine);
  return unit([a * from[0] + b * to[0], a * from[1] + b * to[1], a * from[2] + b * to[2], a * from[3] + b * to[3]]);
}

/** Half the length of the ω axis, and how far Re and Im reach on either side of it. */
export const [along, around] = [1.9, 1.25];

/** Turns a point of the scene into pixels. The scene fills the plot from every side. */
export function projector(camera: Turn, width: number, height: number): (point: Vec3) => { x: number; y: number; depth: number } {
  const [w, x, y, z] = camera;
  const rotate = (point: Vec3): Vec3 => {
    const [, i, j, k] = product(product(camera, [0, ...point]), [w, -x, -y, -z]);
    return [i, j, k];
  };
  const [right, up, toward] = [rotate(xAxis), rotate(yAxis), rotate(zAxis)];
  // A wide plot has room for a longer ω axis.
  const stretch = Math.min(1.5, Math.max(1, width / height / 1.3));
  // Spectra are rarely large at both ends of the axis, so the corners get less room.
  const reach = (side: Vec3) => {
    const [far, near] = [along * stretch * Math.abs(side[0]), around * Math.sqrt(Math.max(0, 1 - side[0] ** 2))];
    return Math.max(near, far + 0.4 * near);
  };
  const scale = Math.max(1, Math.min((width - 44) / 2 / reach(right), (height - 34) / 2 / reach(up)));
  const dot = (a: Vec3, b: Vec3) => a[0] * stretch * b[0] + a[1] * b[1] + a[2] * b[2];
  return (point) => ({ x: width / 2 + scale * dot(point, right), y: height / 2 - scale * dot(point, up), depth: dot(point, toward) });
}

// Curve

export interface Point {
  omega: number;
  value: Complex;
}
export interface Trace {
  /** Pieces of the curve. It breaks at jumps and where it leaves the scale. */
  pieces: Point[][];
  lines: readonly SpectralLine[];
}
interface Rough {
  view: SpectrumView;
  limit: number;
  points: Point[];
  stops: ReadonlySet<number>;
  lines: readonly SpectralLine[];
  /** The largest value of the curve worth showing. Zero when there is no curve. */
  size: number;
  /** The largest impulse. Impulses are areas, so they get a scale of their own. */
  impulse: number;
}

/** Takes the first samples and finds the size of the spectrum. Two curves can then share one scale. */
export function rough(view: SpectrumView, limit: number): Rough {
  const lines = view.lines(limit);
  const { at } = view;
  const impulse = Math.max(0, ...lines.map(({ weight }) => magnitude(weight)));
  if (!at) return { view, limit, points: [], stops: new Set(), lines, size: 0, impulse };
  const singular = (view.singular ?? []).filter((omega) => Math.abs(omega) <= limit);
  const stops = new Set([...view.knots(-limit, limit), ...singular, ...lines.map(({ omega }) => omega)]);
  const places = new Set(Array.from({ length: 129 }, (_, i) => (i / 64 - 1) * limit));
  for (const stop of stops) {
    places.delete(stop);
    for (const side of [-1, 1]) if (Math.abs(stop + side * 1e-9 * limit) <= limit) places.add(stop + side * 1e-9 * limit);
  }
  const points = [...places].sort((a, b) => a - b).map((omega) => ({ omega, value: at(omega) }));
  const toU = (omega: number) => (omega / limit + 1) * 150;
  const range = finiteRange({ u: points.map(({ omega }) => toU(omega)), y: points.map(({ value }) => magnitude(value)), cuts: [] },
    singular.map(toU).sort((a, b) => a - b), [], 300, false);
  return { view, limit, points, stops, lines, size: Math.max(0, range?.[1] ?? 0), impulse };
}

const mixed = (a: number, b: number, part: number) => a + (b - a) * part;

/** Adds samples where the curve bends and cuts it off beyond the largest value. */
export function trace({ view: { at }, limit, points, stops, lines }: Rough, most: number): Trace {
  if (!at || !(most > 0)) return { pieces: at ? [points] : [], lines };
  const inside = ({ value }: Point) => magnitude(value) <= most;
  const fine: Point[] = [];
  let left = 900;
  const add = (a: Point, b: Point, depth: number) => {
    if (depth && left > 0 && (inside(a) || inside(b))) {
      left -= 1;
      const omega = (a.omega + b.omega) / 2;
      const middle = { omega, value: at(omega) };
      const straight = { re: (a.value.re + b.value.re) / 2, im: (a.value.im + b.value.im) / 2 };
      if (!(magnitude(subtract(middle.value, straight)) < 0.004 * most)) {
        add(a, middle, depth - 1);
        add(middle, b, depth - 1);
        return;
      }
    }
    fine.push(b);
  };
  if (points.length) fine.push(points[0]);
  const isJump = (a: Point, b: Point) => b.omega - a.omega < 3e-9 * limit && [...stops].some((stop) => stop > a.omega && stop < b.omega)
    && !(magnitude(subtract(a.value, b.value)) < 0.01 * most);
  const breaks = new Set<Point>();
  for (let i = 1; i < points.length; i += 1) {
    if (isJump(points[i - 1], points[i])) {
      breaks.add(points[i]);
      fine.push(points[i]);
    } else add(points[i - 1], points[i], 9);
  }

  const pieces: Point[][] = [];
  let piece: Point[] = [];
  const finish = () => {
    if (piece.length > 1) pieces.push(piece);
    piece = [];
  };
  /** Where the way out of the scale crosses its edge. */
  const crossing = (from: Point, to: Point): Point => {
    if (!Number.isFinite(magnitude(to.value))) return from;
    let [near, far] = [0, 1];
    const pointAt = (part: number) => ({
      omega: mixed(from.omega, to.omega, part),
      value: { re: mixed(from.value.re, to.value.re, part), im: mixed(from.value.im, to.value.im, part) },
    });
    for (let i = 0; i < 24; i += 1) {
      const middle = (near + far) / 2;
      if (inside(pointAt(middle))) near = middle;
      else far = middle;
    }
    return pointAt(near);
  };
  fine.forEach((point, i) => {
    const before = i ? fine[i - 1] : null;
    if (breaks.has(point)) finish();
    else if (before && inside(before) !== inside(point)) {
      piece.push(inside(before) ? crossing(before, point) : crossing(point, before));
      if (inside(before)) finish();
    }
    if (inside(point)) piece.push(point);
  });
  finish();
  return { pieces, lines };
}
