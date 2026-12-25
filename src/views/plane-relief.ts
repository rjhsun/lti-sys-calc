/** |H(s)| in decibels at any point, turned into heights and contour lines. */
import { magnitude } from '../math/complex';
import type { Complex } from '../math/complex';
import type { PlaneView } from '../model';
import { endlessZeros } from './plane-roots';

/** Decibels in one factor of e. Bending this slowly turns the logarithm at a root into a straight cone. */
const bend = 20 / Math.LN10;
const floorDb = -40;
/** Above this the height grows more slowly. Without high ground the top lies at 24 dB. */
const knee = 24 - bend;

/**
 * Decibels to a height from 0 to 1. A pole ends in a tip and a zero in a pit instead of growing without end.
 * A larger `soft` leaves room for a transform that climbs far above the jω axis, such as that of a pulse.
 */
export function heightOf(db: number, soft = bend): number {
  const bottom = floorDb + bend;
  if (db > knee) db = knee + soft - soft * Math.exp((knee - db) / soft);
  else if (db < bottom) db = floorDb + bend * Math.exp((db - bottom) / bend);
  return (db - floorDb) / (knee + soft - floorDb);
}
/** Change of height for one decibel. */
export function steepness(db: number, soft = bend): number {
  const bottom = floorDb + bend;
  const share = db > knee ? Math.exp((knee - db) / soft) : db < bottom ? Math.exp((db - bottom) / bend) : 1;
  return share / (knee + soft - floorDb);
}

/** Reach of a picture in units of the limit. */
export interface Extent {
  left: number;
  right: number;
  up: number;
}

interface Grid {
  columns: number;
  rows: number;
  values: Float64Array;
}

const levelOf = (value: Complex) => bend * Math.log(magnitude(value));

/**
 * |H(s)| in decibels for any point, fast enough to ask once per pixel.
 * The listed roots are worked out directly. What remains is a gain and a delay for a fraction, which is a tilted plane.
 * Anything else that remains comes from a table.
 */
export class Relief {
  /** Decibels of the largest value on the visible jω axis. Results count from here. A pole on the axis counts from a tenth of the limit away. */
  readonly reference: number = 0;
  /** For heightOf and steepness, so that high ground at the edge of the picture still shows its shape. */
  readonly soft: number = bend;
  /** Slope at the last point, in decibels per limit. */
  dx = 0;
  dy = 0;
  /** Pairs of real and imaginary parts, zeros first. */
  private readonly roots: Float64Array;
  private readonly firstPole: number;
  private readonly base: number = 0;
  private readonly tilt: number = 0;
  private readonly grid: Grid | null = null;
  private readonly extent: Extent;
  private readonly onAxis: (v: number) => number;

  constructor(view: PlaneView, limit: number, extent: Extent, samples: number) {
    this.extent = extent;
    // A root very far away only changes the gain.
    const scaled = (roots: readonly Complex[]) => roots.filter((root) => magnitude(root) < 1e6 * limit)
      .flatMap(({ re, im }) => [re / limit, im / limit]);
    // A few of endlessly many zeros make their pits sharp. The table holds the rest.
    const endless = endlessZeros(view, 1.3 * limit).flatMap(({ at, count }) => Array.from({ length: count }, () => at)).slice(0, 24);
    const zeros = scaled([...view.zeros, ...endless]);
    this.firstPole = zeros.length;
    this.roots = Float64Array.from([...zeros, ...scaled(view.poles.map(({ at }) => at))]);
    const value = view.at ?? (() => ({ re: 0, im: 0 }));
    const rest = (u: number, v: number) => levelOf(value({ re: u * limit, im: v * limit })) - this.level(u, v);
    const plane = fitPlane(rest);
    if (plane) {
      this.base = Math.max(-1e4, Math.min(1e4, plane.base));
      this.tilt = plane.tilt;
    } else this.grid = tabulate(rest, extent, samples);

    let largest = -Infinity;
    // Keep off the roots on the axis, so that the scale stays finite and moves smoothly.
    const look = (v: number) => { largest = Math.max(largest, this.level(0, v, 0.01)); };
    for (let i = -80; i <= 80; i += 1) look(i / 80);
    for (let i = 1; i < this.roots.length; i += 2) if (Math.abs(this.roots[i]) <= 1) look(this.roots[i]);
    this.reference = Number.isFinite(largest) ? largest : 0;
    // Stay off the roots here too, so that a pole near the edge does not count as high ground.
    const edges = [-1, -0.5, 0, 0.5, 1].flatMap((v) => [this.level(-extent.left, v, 0.04), this.level(extent.right, v, 0.04)]);
    this.soft = Math.max(bend, Math.min(90, (Math.max(...edges) - knee) / 2));
    this.onAxis = (v) => levelOf(value({ re: 0, im: v * limit }));
  }

  /** Decibels at jv straight from the transform, sharper than a table can be. */
  axis(v: number): number {
    const db = this.onAxis(v) - this.reference;
    return Number.isFinite(db) ? db : this.level(0, v, 1e-12);
  }

  /** Decibels at u + jv, both in units of the limit. Roots act as if at least the square root of `least` away. */
  level(u: number, v: number, least = 1e-16): number {
    const { roots, firstPole } = this;
    let above = 1;
    let below = 1;
    for (let i = 0; i < roots.length; i += 2) {
      const x = u - roots[i];
      const y = v - roots[i + 1];
      const exact = x * x + y * y;
      const square = exact < least ? least : exact;
      if (i < firstPole) above *= square;
      else below *= square;
    }
    const db = 0.5 * bend * Math.log(above / below) + this.base + this.tilt * u - this.reference;
    return this.grid ? db + this.lookUp(this.grid, u, v) : db;
  }

  /** Like level, and also leaves the slope in dx and dy. */
  at(u: number, v: number, least = 1e-16): number {
    const { roots, firstPole } = this;
    let above = 1;
    let below = 1;
    let dx = 0;
    let dy = 0;
    for (let i = 0; i < roots.length; i += 2) {
      const x = u - roots[i];
      const y = v - roots[i + 1];
      const exact = x * x + y * y;
      const square = exact < least ? least : exact;
      if (i < firstPole) {
        above *= square;
        dx += x / square;
        dy += y / square;
      } else {
        below *= square;
        dx -= x / square;
        dy -= y / square;
      }
    }
    this.dx = bend * dx + this.tilt;
    this.dy = bend * dy;
    const db = 0.5 * bend * Math.log(above / below) + this.base + this.tilt * u - this.reference;
    return this.grid ? db + this.lookUp(this.grid, u, v) : db;
  }

  private lookUp({ columns, rows, values }: Grid, u: number, v: number): number {
    const { left, right, up } = this.extent;
    const perColumn = (columns - 1) / (left + right);
    const perRow = (rows - 1) / (2 * up);
    const x = Math.max(0, Math.min(columns - 1.001, (u + left) * perColumn));
    const y = Math.max(0, Math.min(rows - 1.001, (v + up) * perRow));
    const i = Math.floor(x);
    const j = Math.floor(y);
    const p = x - i;
    const q = y - j;
    const k = j * columns + i;
    const a = values[k];
    const b = values[k + 1];
    const c = values[k + columns];
    const d = values[k + columns + 1];
    this.dx += ((b - a) * (1 - q) + (d - c) * q) * perColumn;
    this.dy += ((c - a) * (1 - p) + (d - b) * p) * perRow;
    return (a * (1 - p) + b * p) * (1 - q) + (c * (1 - p) + d * p) * q;
  }
}

/** Finds base + tilt·u, or null when the values do not follow a tilted plane. */
function fitPlane(rest: (u: number, v: number) => number): { base: number; tilt: number } | null {
  // Transforms stop short of overflow far from the axis when the delay is long. Move the points closer until none is near that.
  for (const reach of [1, 0.05, 1e-3, 1e-5, 1e-7]) {
    const points = [[-0.213, 0.377], [0.187, 0.377], [-0.55, -0.31], [0.21, 0.83], [-0.047, 0.053], [-0.83, 0.91], [0.31, -0.127]]
      .map(([u, v]) => ({ u: u * reach, value: rest(u * reach, v) }));
    if (points.every(({ value }) => value === -Infinity)) return { base: -1e4, tilt: 0 };
    if (!points.every(({ value }) => Math.abs(value) < 2000)) continue;
    const [a, b] = points;
    const slope = (b.value - a.value) / (b.u - a.u);
    const tilt = Math.abs(slope) < 1e-6 / reach ? 0 : slope;
    const base = a.value - tilt * a.u;
    return points.every(({ u, value }) => Math.abs(base + tilt * u - value) < 0.02) ? { base, tilt } : null;
  }
  return null;
}

function tabulate(rest: (u: number, v: number) => number, { left, right, up }: Extent, samples: number): Grid {
  const value = (u: number, v: number) => {
    const found = rest(u, v);
    return Number.isNaN(found) ? 0 : Math.max(-400, Math.min(400, found));
  };
  // A slow transform gets a coarser table, so that the page keeps moving.
  const start = performance.now();
  for (let i = 0; i < 12; i += 1) value(-left * i / 12, up * (i / 6 - 1));
  const each = Math.max(1e-4, (performance.now() - start) / 12);
  const count = Math.max(600, Math.min(samples, samples / 500 / each));
  const columns = Math.max(16, Math.round(Math.sqrt(count * (left + right) / (2 * up))));
  const rows = Math.max(16, Math.round(count / columns));
  const values = new Float64Array(columns * rows);
  for (let j = 0; j < rows; j += 1) {
    for (let i = 0; i < columns; i += 1) {
      values[j * columns + i] = value(-left + (left + right) * i / (columns - 1), up * (2 * j / (rows - 1) - 1));
    }
  }
  return { columns, rows, values };
}

/** Visits a short line for each place where a 10 dB level crosses a cell of the grid. `offset` turns the values into true decibels. */
export function traceContours(
  values: Float32Array, columns: number, rows: number, offset: number,
  visit: (x1: number, y1: number, x2: number, y2: number) => void,
) {
  const [lowest, highest] = [offset - 70, offset + 250];
  const xs = [0, 1, 1, 0];
  const ys = [0, 0, 1, 1];
  const corner = new Float64Array(4);
  const found = new Float64Array(8);
  for (let j = 0; j + 1 < rows; j += 1) {
    for (let i = 0; i + 1 < columns; i += 1) {
      const k = j * columns + i;
      corner[0] = values[k] + offset;
      corner[1] = values[k + 1] + offset;
      corner[2] = values[k + columns + 1] + offset;
      corner[3] = values[k + columns] + offset;
      const low = Math.max(lowest, Math.min(corner[0], corner[1], corner[2], corner[3]));
      const high = Math.min(highest, Math.max(corner[0], corner[1], corner[2], corner[3]));
      for (let level = Math.ceil(low / 10) * 10; level < high; level += 10) {
        let count = 0;
        for (let side = 0; side < 4; side += 1) {
          const next = (side + 1) % 4;
          const part = (level - corner[side]) / (corner[next] - corner[side]);
          if (!(part >= 0 && part < 1)) continue;
          found[2 * count] = i + xs[side] + (xs[next] - xs[side]) * part;
          found[2 * count + 1] = j + ys[side] + (ys[next] - ys[side]) * part;
          count += 1;
        }
        for (let pair = 0; pair + 1 < count; pair += 2) {
          visit(found[2 * pair], found[2 * pair + 1], found[2 * pair + 2], found[2 * pair + 3]);
        }
      }
    }
  }
}
