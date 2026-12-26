/** Sampling, drawing and pointing shared by the time and frequency plots. */
import { axisTicks } from '../entry/format';
import type { Interval, Tone } from '../model';

export const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

// Sampling

/** A curve sampled across the plot. u counts pixels from the left edge. y is in axis units, NaN where there is no value. */
export interface Samples {
  u: number[];
  y: number[];
  /** Places where the curve may jump or peak, with the value right there. The first sample after it has this index. */
  cuts: { index: number; u: number; exact: number }[];
}

export type Curve = (u: number) => number;

const golden = 0.6180339887498949;
/** Pixels between the first samples, and the distance where refining ends. */
const spacing = 2;
const finest = 0.25;

interface Stops {
  cuts: number[];
  /** Columns with more stops than the pixels can show, and some of the stops there. */
  crowded: Uint8Array;
  extras: number[];
}
function sortStops(stops: readonly number[], width: number): Stops {
  const kept: number[] = [];
  const least = width * 1e-8;
  for (const stop of stops) {
    if (stop > least && stop < width - least && stop - (kept[kept.length - 1] ?? -1) > least) kept.push(stop);
  }
  const crowded = new Uint8Array(Math.ceil(width) + 1);
  let packed = 0;
  const cuts: number[] = [];
  const extras: number[] = [];
  kept.forEach((stop, i) => {
    if (kept[i + 10] - stop < 16) packed = i + 11;
    if (i >= packed) cuts.push(stop);
    else {
      if (i + 1 < packed) crowded.fill(1, Math.floor(stop), Math.floor(kept[i + 1]) + 1);
      if (stop - (extras[extras.length - 1] ?? -1) > 0.5) extras.push(stop);
    }
  });
  return { cuts, crowded, extras };
}

export function sample(f: Curve, width: number, stops: readonly number[]): Samples {
  const { cuts: kept, crowded, extras } = sortStops(stops, width);
  const edge = width * 1e-9;
  // Take more samples around each stop, where fast transients and sharp peaks sit.
  const near = clamp(Math.floor(width / (kept.length + 1) / 4), 1, 8);
  const u: number[] = [];
  const cuts: Samples['cuts'] = [];
  const places = [0, ...kept, width];
  let nextExtra = 0;
  for (let i = 1; i < places.length; i += 1) {
    const from = places[i - 1] + edge;
    const to = places[i] - edge;
    const step = (to - from) / Math.max(1, Math.ceil((to - from) / spacing));
    if (i > 1) cuts.push({ index: u.length, u: places[i - 1], exact: f(places[i - 1]) });
    u.push(from);
    if (i > 1) for (let k = near; k > 0; k -= 1) u.push(from + step * 2 ** -k);
    let place = from;
    for (let n = 1; ; n += 1) {
      const gap = crowded[Math.floor(place)] ? Math.min(step, 0.3) : step;
      place += gap;
      if (place > to - gap / 2) break;
      // Uneven steps keep a fast oscillation from posing as a slow one.
      const next = place + gap * (0.5 * (n * golden % 1) - 0.25);
      for (; extras[nextExtra] < next; nextExtra += 1) if (extras[nextExtra] > u[u.length - 1]) u.push(extras[nextExtra]);
      if (next > u[u.length - 1]) u.push(next);
    }
    if (i < places.length - 1) for (let k = 1; k <= near; k += 1) u.push(Math.max(u[u.length - 1], to - step * 2 ** -k));
    u.push(to);
  }
  return { u, y: u.map(f), cuts };
}

/** The same angle between −turn/2 and turn/2. */
export const principal = (angle: number, turn: number) => angle - turn * Math.round(angle / turn);

export interface Detail {
  /** Axis units for one pixel of height. */
  pixel: number;
  /** Values outside look the same, so they need no detail. */
  within: Interval;
  /** The size of a full turn when y is an angle. */
  turn?: number;
}

/** Adds samples wherever straight lines would miss the curve by a visible amount. */
export function refine(samples: Samples, f: Curve, { pixel, within: [lo, hi], turn }: Detail): Samples {
  const tolerance = 0.2 * pixel;
  /** How far b lies from the straight line between a and c. */
  const bend = (a: number, b: number, c: number, share: number) => {
    const blanks = Number(Number.isNaN(a)) + Number(Number.isNaN(b)) + Number(Number.isNaN(c));
    if (blanks) return blanks === 3 ? 0 : Infinity;
    if (turn) return Math.abs(principal(b - a - share * principal(c - a, turn), turn));
    const start = clamp(a, lo, hi);
    return Math.abs(clamp(b, lo, hi) - start - share * (clamp(c, lo, hi) - start));
  };
  const u: number[] = [];
  const y: number[] = [];
  const split = (ua: number, ya: number, ub: number, yb: number, early: boolean) => {
    if (ub - ua < finest) return;
    const share = early ? 0.43 : 0.57;
    const middle = ua + (ub - ua) * share;
    const value = f(middle);
    const bent = bend(ya, value, yb, share) > tolerance;
    if (bent) split(ua, ya, middle, value, !early);
    u.push(middle);
    y.push(value);
    if (bent) split(middle, value, ub, yb, !early);
  };
  const count = samples.u.length;
  const cuts: Samples['cuts'] = [];
  let bentBefore = count < 3;
  let nextCut = 0;
  for (let i = 0; i < count; i += 1) {
    if (samples.cuts[nextCut]?.index === i) {
      cuts.push({ ...samples.cuts[nextCut], index: u.length });
      nextCut += 1;
    }
    u.push(samples.u[i]);
    y.push(samples.y[i]);
    if (i === count - 1) break;
    const bentAfter = i + 2 < count && bend(samples.y[i], samples.y[i + 1], samples.y[i + 2],
      (samples.u[i + 1] - samples.u[i]) / (samples.u[i + 2] - samples.u[i])) > 2 * tolerance;
    if (bentBefore || bentAfter) split(samples.u[i], samples.y[i], samples.u[i + 1], samples.y[i + 1], i % 2 === 0);
    bentBefore = bentAfter;
  }
  return { u, y, cuts };
}

/**
 * Removes the full turns between neighbors, working outward from the anchor.
 * Where the angle turns too fast to follow it stays between −turn/2 and turn/2, or goes blank once it has left that range.
 * When the angle is known roughly, that settles the full turns everywhere.
 * A two sided curve belongs to an axis with zero in the middle. It stays whole there: when one side is lost, both stay wrapped.
 */
export function unwrap(samples: Samples, turn: number, anchor: number, twoSided = false, known: Curve | null = null): Samples {
  if (known) return { ...samples, y: samples.y.map((value, i) => value + turn * Math.round((known(samples.u[i]) - value) / turn)) };
  const y = [...samples.y];
  const size = y.length;
  let start = samples.u.findIndex((u, i) => u >= anchor && !Number.isNaN(y[i]));
  if (start < 0) start = y.findIndex((value) => !Number.isNaN(value));
  if (start < 0) return samples;
  // Read a half turn as a lag.
  if (y[start] > turn * (0.5 - 1e-9)) y[start] -= turn;
  const cutBefore = new Set(samples.cuts.map(({ index }) => index));

  /** Returns false when the angle turns too fast. */
  const walk = (direction: 1 | -1): boolean => {
    let last = y[start];
    // A negative real value has the phase −180° on one side of zero and 180° on the other.
    if (twoSided && direction < 0 && Math.abs(last) > 0.497 * turn) last = -last;
    let gap = false;
    const strikes: number[] = [];
    for (let i = start + direction; i >= 0 && i < size; i += direction) {
      if (Number.isNaN(y[i])) {
        gap = true;
        continue;
      }
      const step = principal(y[i] - last, turn);
      let next = last + step;
      if (gap || cutBefore.has(direction > 0 ? i : i + 1)) {
        // A sign change is a half turn either way. Stay near zero, or else lag.
        if (Math.abs(step) > 0.4 * turn) {
          const other = next - Math.sign(step) * turn;
          const gain = Math.abs(next) - Math.abs(other);
          if (gain > turn / 18 || (Math.abs(gain) <= turn / 18 && direction * (next - other) > 0)) next = other;
        }
      } else if (Math.abs(step) > 0.33 * turn) {
        strikes.push(i);
        const first = strikes[strikes.length - 3];
        if (first !== undefined && Math.abs(i - first) < 40) {
          const lost = Math.abs(y[first]) > turn;
          for (let k = first; k >= 0 && k < size; k += direction) y[k] = lost ? NaN : samples.y[k];
          return false;
        }
      }
      y[i] = next;
      last = next;
      gap = false;
    }
    return true;
  };
  const followed = walk(1) && walk(-1);
  return twoSided && !followed ? samples : { ...samples, y };
}

/** Blanks pieces narrower than a few pixels that stand alone between blanks. They look like marks and mean nothing. */
export function dropSlivers(samples: Samples, least: number): Samples {
  const { u } = samples;
  const y = [...samples.y];
  let from = 0;
  while (from < y.length) {
    if (Number.isNaN(y[from])) {
      from += 1;
      continue;
    }
    let to = from;
    while (to + 1 < y.length && !Number.isNaN(y[to + 1])) to += 1;
    const alone = from > 0 && to < y.length - 1;
    if (alone && u[to] - u[from] < least) y.fill(NaN, from, to + 1);
    from = to + 1;
  }
  return { ...samples, y };
}

// Ranges

/** Smallest and largest value, or null when there is none. Skips infinite values and the pixels that avoid() rules out. */
export function extent(samples: Samples, avoid?: (u: number) => boolean): Interval | null {
  let lo = Infinity;
  let hi = -Infinity;
  const take = (u: number, value: number) => {
    if (!Number.isFinite(value) || avoid?.(u)) return;
    lo = Math.min(lo, value);
    hi = Math.max(hi, value);
  };
  samples.u.forEach((u, i) => take(u, samples.y[i]));
  for (const { u, exact } of samples.cuts) take(u, exact);
  return lo <= hi ? [lo, hi] : null;
}

const roundSteps = [1, 1.2, 1.4, 1.7, 2, 2.4, 2.8, 3.4, 4, 4.8, 5.7, 6.8, 8, 10];
function roundUp(value: number): number {
  const unit = 10 ** Math.floor(Math.log10(value));
  return unit * roundSteps.find((step) => step * unit >= value * (1 - 1e-9))!;
}

/** A range around zero that grows in steps and shrinks late, so that the scale holds still while a slider moves. */
export function fitRange([min, max]: Interval, held: Interval | null): Interval {
  const side = (need: number, before: number) => {
    if (!(need > 1e-300)) return 0;
    const wanted = roundUp(need * 1.08);
    return before >= need * 1.03 && before <= wanted * 1.3 ? before : wanted;
  };
  const up = side(max, held?.[1] ?? 0);
  const down = side(-min, held ? -held[0] : 0);
  if (!up && !down) return [-1, 1];
  // Leave some air on the empty side of zero.
  return [-Math.max(down, up * 0.08), Math.max(up, down * 0.08)];
}

/** Finds a signal that runs away at one end of the plot, and the size at which to cut it off. */
export function runaway(samples: Samples, width: number): { limit: number; peak: number; end: 'left' | 'right' } | null {
  const size = (from: number, to: number) => {
    let most = 0;
    samples.u.forEach((u, i) => {
      const value = Math.abs(samples.y[i]);
      if (u >= from * width && u <= to * width && value > most) most = value;
    });
    return most;
  };
  const peak = size(0, 1);
  for (const end of ['right', 'left'] as const) {
    const part = (from: number, to: number) => end === 'right' ? size(from, to) : size(1 - to, 1 - from);
    const quiet = part(0, 0.6);
    const quarters = [part(0, 0.25), part(0.25, 0.5), part(0.5, 0.75), part(0.75, 1)];
    const grows = quarters.every((value, i) => i === 0 || value > 1.5 * quarters[i - 1]);
    if (quiet > 0 && grows && peak > 25 * quiet && part(0.96, 1) > 0.5 * peak) return { limit: 3 * quiet, peak, end };
  }
  return null;
}

// Drawing

const round = (value: number) => Math.round(value * 20) / 20;
export const segment = (x1: number, y1: number, x2: number, y2: number) =>
  'M' + round(x1) + ' ' + round(y1) + 'L' + round(x2) + ' ' + round(y2);
export const path = (className: string, d: string) => d ? '<path class="' + className + '" d="' + d + '"/>' : '';
export function text(x: number, y: number, content: string, className: string, anchor: 'start' | 'middle' | 'end' = 'middle') {
  return '<text class="' + className + '" x="' + round(x) + '" y="' + round(y) + '" text-anchor="' + anchor + '">' + content + '</text>';
}
/** About how wide a label will be at the size of the axis text. */
export const textWidth = (content: string) => 6.1 * content.length;

export interface Drawing {
  line: string;
  /** Vertical strokes where the curve jumps. */
  jumps: string;
  /** Filled envelope and its outline where the curve is faster than the pixels. */
  band: string;
  rim: string;
  /** Highest and lowest pixel of the curve in each column. Infinite where the column is empty. */
  top: Float64Array;
  bottom: Float64Array;
}

/** Pixel columns where the curve turns around more often than every other pixel. */
function fastRuns(turns: Float64Array): [number, number][] {
  const total = new Float64Array(turns.length + 1);
  turns.forEach((count, i) => { total[i + 1] = total[i] + count; });
  const runs: [number, number][] = [];
  for (let column = 0; column < turns.length; column += 1) {
    const from = Math.max(0, column - 5);
    const to = Math.min(turns.length, column + 6);
    if (total[to] - total[from] < 0.5 * (to - from)) continue;
    const last = runs[runs.length - 1];
    if (last && column - last[1] <= 5) last[1] = column;
    else runs.push([column, column]);
  }
  return runs.map(([from, to]): [number, number] => {
    while (from < to && !turns[from]) from += 1;
    while (to > from && !turns[to]) to -= 1;
    // The last bit at the edge of the plot belongs to the same oscillation.
    const last = turns.length - 1;
    return [from < 5 ? 0 : from, to > last - 6 ? last : to];
  }).filter(([from, to]) => to - from >= 7);
}

/** Turns samples into paths. toY gives pixels from the top of the plot. */
export function draw(samples: Samples, toY: (y: number) => number, width: number, height: number): Drawing {
  const columns = Math.ceil(width) + 1;
  const top = new Float64Array(columns).fill(Infinity);
  const bottom = new Float64Array(columns).fill(-Infinity);
  const turns = new Float64Array(columns);
  const count = samples.u.length;
  const v = new Float64Array(count);
  for (let i = 0; i < count; i += 1) v[i] = clamp(toY(samples.y[i]), -40, height + 40);

  const cover = (column: number, a: number, b: number) => {
    top[column] = Math.min(top[column], a, b);
    bottom[column] = Math.max(bottom[column], a, b);
  };
  /** Sample where each unbroken stroke starts, and the point to pass through on the way if there is one. */
  const starts = new Set<number>([0]);
  const through = new Map<number, { u: number; v: number }>();
  let jumps = '';
  for (const { index, u, exact } of samples.cuts) {
    const [before, after] = [v[index - 1], v[index]];
    if (Number.isNaN(before) || Number.isNaN(after)) continue;
    if (Math.abs(before - after) > 1) {
      jumps += segment(u, before, u, after);
      starts.add(index);
      cover(Math.floor(u), before, after);
    } else if (!Number.isNaN(exact)) {
      const peak = { u, v: clamp(toY(exact), -40, height + 40) };
      through.set(index, peak);
      cover(Math.floor(u), before, peak.v);
    }
  }

  let direction = 0;
  let extreme = 0;
  let extremeAt = 0;
  for (let i = 0; i < count; i += 1) {
    if (Number.isNaN(v[i])) continue;
    const column = Math.floor(samples.u[i]);
    if (starts.has(i) || i === 0 || Number.isNaN(v[i - 1])) {
      cover(column, v[i], v[i]);
      direction = 0;
      extreme = v[i];
      extremeAt = column;
      continue;
    }
    const before = Math.floor(samples.u[i - 1]);
    if (before === column) cover(column, v[i - 1], v[i]);
    else {
      const slope = (v[i] - v[i - 1]) / (samples.u[i] - samples.u[i - 1]);
      let from = v[i - 1];
      for (let c = before; c <= column; c += 1) {
        const to = c === column ? v[i] : v[i - 1] + slope * (c + 1 - samples.u[i - 1]);
        cover(c, from, to);
        from = to;
      }
    }
    // Count turning points that are tall enough to see.
    const move = v[i] - extreme;
    if (direction === 0 ? Math.abs(move) > 0.5 : move * direction >= 0) {
      if (direction === 0) direction = Math.sign(move);
      extreme = v[i];
      extremeAt = column;
    } else if (direction !== 0 && Math.abs(move) > 0.5) {
      turns[extremeAt] += 1;
      direction = -direction;
      extreme = v[i];
      extremeAt = column;
    }
  }

  const runs = fastRuns(turns);
  const inRun = new Uint8Array(columns);
  let band = '';
  let rim = '';
  let line = '';
  for (const [from, to] of runs) {
    inRun.fill(1, from, to + 1);
    /** The outer edge, with the gaps between peaks filled in. */
    const over = (edge: Float64Array, outer: (...values: number[]) => number, inner: (...values: number[]) => number) => {
      const slide = (values: Float64Array, pick: (...values: number[]) => number) =>
        values.map((_, i) => pick(...values.subarray(Math.max(0, i - 6), i + 7)));
      const filled = slide(slide(edge.slice(from, to + 1), outer), inner);
      return Array.from(filled, (value, i) => {
        const beside = filled.subarray(Math.max(0, i - 2), i + 3);
        // Smooth ripples, not peaks.
        return clamp(beside.reduce((sum, each) => sum + each, 0) / beside.length, value - 2, value + 2);
      });
    };
    const upper = over(top, Math.min, Math.max);
    const lower = over(bottom, Math.max, Math.min);
    const side = (edge: number[]) => edge.map((value, i) => {
      const x = i === 0 ? from : i === edge.length - 1 ? to + 1 : from + i + 0.5;
      return round(x) + ' ' + round(value);
    });
    const [above, below] = [side(upper), side(lower)];
    band += 'M' + above.join('L') + 'L' + below.reverse().join('L') + 'Z';
    rim += 'M' + above.join('L') + 'M' + below.join('L');
    // Where the envelope is as thin as a line, draw a line.
    let thin = false;
    upper.forEach((value, i) => {
      const middle = round(from + i + 0.5) + ' ' + round((value + lower[i]) / 2);
      const wasThin = thin;
      thin = lower[i] - value < 2.5;
      if (thin) line += (wasThin ? 'L' : 'M') + middle;
    });
  }

  let pen = false;
  let lastU = 0;
  let lastV = 0;
  for (let i = 0; i < count; i += 1) {
    const u = samples.u[i];
    if (Number.isNaN(v[i]) || inRun[Math.floor(u)]) {
      pen = false;
      continue;
    }
    if (starts.has(i)) pen = false;
    const peak = through.get(i);
    if (peak && pen) line += 'L' + round(peak.u) + ' ' + round(peak.v);
    if (pen && !peak && i + 1 < count && Math.abs(u - lastU) < 0.08 && Math.abs(v[i] - lastV) < 0.08) continue;
    line += (pen ? 'L' : 'M') + round(u) + ' ' + round(v[i]);
    pen = true;
    lastU = u;
    lastV = v[i];
  }
  return { line, jumps, band, rim, top, bottom };
}

export const drawingMarkup = ({ line, jumps, band, rim }: Drawing, className: string) =>
  path('plot-band ' + className, band) + path('plot-rim ' + className, rim)
  + path('plot-jump ' + className, jumps) + path('plot-line ' + className, line);

/** Center and baseline of a label. */
export interface Spot {
  x: number;
  y: number;
}

/** Finds a place next to its own curve where a label covers nothing. The last place wins ties, so labels stay put. */
export function placeLabel(content: string, own: Drawing, others: readonly Drawing[], taken: readonly Spot[],
  width: number, height: number, before: Spot | undefined): Spot | null {
  const half = textWidth(content) / 2 + 2;
  const tall = 13;
  let best: Spot | null = null;
  let bestScore = 0;
  for (let x = half + 2; x <= width - half - 2; x += Math.max(6, width / 30)) {
    const [from, to] = [Math.floor(x - half), Math.ceil(x + half)];
    let high = Infinity;
    let low = -Infinity;
    for (let c = from; c <= to; c += 1) {
      high = Math.min(high, own.top[c] ?? Infinity);
      low = Math.max(low, own.bottom[c] ?? -Infinity);
    }
    if (high === Infinity) continue;
    // Where curves run together a label could mean any of them.
    const middle = Math.round(x);
    if (others.some((other) => other.top[middle] - own.bottom[middle] < 2 && own.top[middle] - other.bottom[middle] < 2)) continue;
    for (const y of [high - 5, low + tall + 2]) {
      if (y < tall || y > height - 3) continue;
      let clearance = 24;
      for (const other of others) {
        for (let c = from; c <= to; c += 2) {
          if (!(other.top[c] <= other.bottom[c])) continue;
          clearance = Math.min(clearance, Math.max(other.top[c] - y, y - tall - other.bottom[c]));
        }
      }
      for (const spot of taken) {
        if (Math.abs(spot.x - x) < 2 * half + 8 && Math.abs(spot.y - y) < tall + 2) clearance = 0;
      }
      if (clearance < 3) continue;
      const stay = before && Math.hypot(before.x - x, before.y - y) < 25 ? 12 : 0;
      const score = 100 + clearance + stay - 0.6 * (low - high);
      if (score > bestScore) [best, bestScore] = [{ x, y }, score];
    }
  }
  return best;
}

// Frame

export interface Area {
  width: number;
  height: number;
}

/** Space around the plot area. The top holds the name of the plot and the readout, so neither covers a curve. */
const inset = { left: 44, right: 12, top: 23, bottom: 18 };
/** Room kept free in the top strip for the name on the left and a button on the right. */
const strip = { left: { time: 60, frequency: 76 }, right: 34 };
/** On a very large plot everything grows together, text from 11 to 13 pixels. */
const largeZoom = 13 / 11;
const isLarge = (width: number, height: number) => width >= 640 && height >= 260;

/** Names a curve in the strip above the plot, after a short sample of its line. */
export interface LegendItem {
  label: string;
  className: string;
}
const keyWidth = 20;
const legendWidth = (items: readonly LegendItem[]) => items.reduce((sum, { label }) => sum + keyWidth + textWidth(label) + 10, 0);
function legendMarkup(items: readonly LegendItem[], end: number): string {
  let x = end - legendWidth(items) + 10;
  return items.map(({ label, className }) => {
    const markup = path('plot-line ' + className, segment(x, -12, x + keyWidth - 5, -12)) + text(x + keyWidth, -8, label, 'plot-key', 'start');
    x += keyWidth + textWidth(label) + 10;
    return markup;
  }).join('');
}

export interface FrameOptions {
  name: string;
  tone: Tone;
  kind: 'time' | 'frequency';
  gestures: Gestures;
}

const layers = ['grid', 'data', 'cursor', 'labels'] as const;
type Layer = typeof layers[number];
let frames = 0;

export interface StripContent {
  /** Values at the cursor, centered above it as far as there is room. */
  readout?: { u: number; lead: string; value: string };
  /** Single signs above a place in the plot. They make way for the readout. */
  marks?: readonly { u: number; content: string }[];
  /** Sits at the right end. It makes way for the readout when both do not fit. */
  legend?: readonly LegendItem[];
}

export interface Frame {
  element: HTMLElement;
  /** Null while the plot is hidden or too small. */
  area(): Area | null;
  put(layer: Layer, markup: string): void;
  /** The strip above the plot area. */
  strip(content: StripContent): string;
  announce(range: Interval, now: number | null, words: string): void;
  /** Adds what the curve looks like to the name of the plot. */
  describe(words: string): void;
}

export function mountFrame(host: HTMLElement, { name, tone, kind, gestures }: FrameOptions, repaint: () => void): Frame {
  const clip = 'plot-clip-' + ++frames;
  const element = document.createElement('div');
  element.className = 'plot';
  element.dataset.tone = tone;
  element.dataset.kind = kind;
  element.tabIndex = 0;
  element.setAttribute('role', 'slider');
  const label = name + (kind === 'time' ? ', time cursor' : ', frequency probe');
  element.setAttribute('aria-label', label);
  element.setAttribute('aria-description', 'Arrow keys move the ' + (kind === 'time' ? 'cursor' : 'probe') + '. Shift moves it farther. '
    + 'Home and End go to the ends. ' + (kind === 'time' ? '' : 'On the log scale, ') + 'Page Up and Page Down move the range. Plus and minus zoom.');
  element.setAttribute('aria-valuemin', '0');
  element.setAttribute('aria-valuemax', '0');
  element.setAttribute('aria-valuenow', '0');
  const origin = '" transform="translate(' + inset.left + ' ' + inset.top + ')"';
  element.innerHTML = '<svg aria-hidden="true"><defs><clipPath id="' + clip + '"><rect x="-4" y="-4"/></clipPath></defs>'
    + layers.map((layer) => '<g class="plot-' + layer + origin + (layer === 'data' ? ' clip-path="url(#' + clip + ')"' : '') + '></g>').join('')
    + '</svg>';
  host.append(element);
  const svg = element.querySelector('svg')!;
  const opening = element.querySelector('rect')!;
  const groups = new Map(layers.map((layer) => [layer, element.querySelector('.plot-' + layer)!]));
  const drawn = new Map<Layer, string>();
  let size: Area | null = null;
  let zoom = 1;

  new ResizeObserver(() => {
    zoom = isLarge(element.clientWidth, element.clientHeight) ? largeZoom : 1;
    const [width, height] = [element.clientWidth / zoom, element.clientHeight / zoom];
    const inner = { width: width - inset.left - inset.right, height: height - inset.top - inset.bottom };
    size = inner.width >= 60 && inner.height >= 20 ? inner : null;
    if (!size) return;
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    opening.setAttribute('width', String(inner.width + 8));
    opening.setAttribute('height', String(inner.height + 5.5));
    repaint();
  }).observe(element);
  attachGestures(element, gestures, () => zoom);

  return {
    element,
    area: () => size,
    put(layer, markup) {
      if (drawn.get(layer) === markup) return;
      drawn.set(layer, markup);
      groups.get(layer)!.innerHTML = markup;
    },
    strip({ readout, marks = [], legend = [] }) {
      const from = strip.left[kind] - inset.left;
      const end = size!.width + inset.right - strip.right;
      const half = readout ? textWidth(readout.lead + readout.value) / 2 + 9 : 0;
      const long = legendWidth(legend);
      const fits = long > 0 && from + 2 * half + long < end;
      const to = fits ? end - long : end;
      const x = readout ? clamp(readout.u, from + half, Math.max(from + half, to - half)) : -Infinity;
      let markup = fits ? legendMarkup(legend, end) : '';
      for (const mark of marks) {
        if (mark.u > from + 4 && mark.u < to - 4 && Math.abs(mark.u - x) > half + 6) markup += text(mark.u, -7, mark.content, 'plot-note');
      }
      if (!readout) return markup;
      return markup + '<text class="plot-readout" x="' + round(x) + '" y="-8" text-anchor="middle"><tspan>' + readout.lead
        + '</tspan><tspan class="plot-value" dx="9">' + readout.value + '</tspan></text>';
    },
    announce([lo, hi], now, words) {
      element.setAttribute('aria-valuemin', String(lo));
      element.setAttribute('aria-valuemax', String(hi));
      element.setAttribute('aria-valuenow', String(now ?? (lo + hi) / 2));
      element.setAttribute('aria-valuetext', words);
    },
    describe(words) {
      const next = label + '. ' + words;
      if (element.getAttribute('aria-label') !== next) element.setAttribute('aria-label', next);
    },
  };
}

interface AxisTick {
  value: number;
  label: string;
}

/** Numbers closer to the top than this would touch the name of the plot. */
export const highestLabel = 6;

/** Numbers for a linear vertical axis. Asks for more when too few of them have room. */
export function valueTicks([lo, hi]: Interval, height: number): AxisTick[] {
  const wanted = clamp(Math.round(height / 32), 3, 5);
  const roomy = (ticks: readonly AxisTick[]) => ticks.filter(({ value }) => (hi - value) / (hi - lo) * height >= highestLabel).length >= 3;
  const options = [3, 4, 5].filter((count) => count >= wanted).map((count) => axisTicks(lo, hi, count));
  return options.find(roomy) ?? options[0];
}

/** Grid lines and numbers. The name of the axis replaces a number that would touch it. */
export function axesMarkup({ width, height }: Area, options: {
  x: readonly AxisTick[]; toU: (value: number) => number; xLines?: readonly number[]; xName: string; xZero?: number;
  y: readonly AxisTick[]; toY: (value: number) => number; yLines?: readonly number[]; yZero?: number;
}): { grid: string; labels: string } {
  const { x, y, toU, toY, xName } = options;
  const inside = (value: number, limit: number) => value >= -0.5 && value <= limit + 0.5;
  let lines = '';
  for (const value of options.xLines ?? x.map((tick) => tick.value)) {
    const u = toU(value);
    if (inside(u, width)) lines += segment(u, 0, u, height);
  }
  for (const value of options.yLines ?? y.map((tick) => tick.value)) {
    const v = toY(value);
    if (inside(v, height)) lines += segment(0, v, width, v);
  }
  let axes = '';
  if (options.yZero !== undefined) {
    const v = toY(options.yZero);
    if (inside(v, height)) axes += segment(0, v, width, v);
  }
  if (options.xZero !== undefined) {
    const u = toU(options.xZero);
    if (inside(u, width)) axes += segment(u, 0, u, height);
  }

  // A number at the left end makes way for one at the foot of the other axis.
  const crowded = y.some(({ value }) => inside(toY(value), height) && toY(value) > height - 6);
  const numbers = x.map(({ value, label }) => ({ u: toU(value), label, half: textWidth(label) / 2 }))
    .filter(({ u }) => inside(u, width)).sort((a, b) => b.u - a.u)
    .map((each) => crowded ? { ...each, u: Math.max(each.u, each.half) } : each);
  const nameEnd = width + inset.right - 4;
  const nameStart = nameEnd - textWidth(xName) - 5;
  const blocked = numbers.filter(({ u, half }) => u + half > nameStart).length;
  const [last, before] = numbers;
  let labels = '';
  let free = nameStart;
  if (blocked && before && numbers.length - blocked < 3) {
    // Every number counts here, so the name moves in between the last two.
    const [from, to] = [before.u + before.half, last.u - last.half];
    const short = xName.split(' ')[0];
    const name = to - from > textWidth(xName) + 12 ? xName : short;
    if (to - from > textWidth(name) + 12) labels += text((from + to) / 2, height + 13, name, 'plot-axis-name');
    free = Infinity;
  } else labels += text(nameEnd, height + 13, xName, 'plot-axis-name', 'end');
  for (const { u, half, label } of numbers) {
    if (u + half > free) continue;
    labels += text(u, height + 13, label, 'plot-number');
    free = u - half - 6;
  }
  let above = height + 30;
  for (const tick of [...y].sort((a, b) => a.value - b.value)) {
    const v = toY(tick.value);
    if (!inside(v, height) || v < highestLabel || above - v < 13) continue;
    labels += text(-5, v + 4, tick.label, 'plot-number', 'end');
    above = v;
  }
  return { grid: path('plot-guide', lines) + path('plot-axis', axes), labels };
}

const waiting = new Set<() => void>();
/** Paints once in the next frame, however often it is asked. */
export function schedule(paint: () => void): void {
  if (!waiting.size) {
    requestAnimationFrame(() => {
      const paints = [...waiting];
      waiting.clear();
      for (const each of paints) each();
    });
  }
  waiting.add(paint);
}

// Pointing

/** Where each finger, or the mouse, was when the drag began and where it is now. */
export type Moves = readonly (readonly [from: number, to: number])[];

/** The window after the points under the fingers moved along. Two fingers also zoom. */
export function dragWindow([lo, hi]: Interval, width: number, moves: Moves): Interval {
  const span = hi - lo;
  const [from, to] = moves[0];
  const other = moves[1];
  const zoom = other ? Math.abs(other[0] - from) / Math.max(8, Math.abs(other[1] - to)) : 1;
  const start = lo + from / width * span - to / width * span * zoom;
  return [start, start + span * zoom];
}

/** The window made larger by a factor, with the point at u held in place. */
export function zoomWindow([lo, hi]: Interval, width: number, u: number, factor: number): Interval {
  const span = hi - lo;
  const start = lo + u / width * span * (1 - factor);
  return [start, start + span * factor];
}

/** All positions count pixels from the corner of the plot area. */
export interface Gestures {
  hover(u: number, v: number): void;
  leave(): void;
  /** Decides what a mouse drag that starts here moves. */
  grab(u: number, v: number): 'cursor' | 'window';
  /** Puts the cursor at u. A tap or click counts as settled. */
  point(u: number, settled: boolean): void;
  /** Remembers the window that a drag starts from. */
  begin(): void;
  drag(moves: Moves): void;
  zoom(u: number, factor: number): void;
  /** Returns true when the key was used. */
  key(event: KeyboardEvent): boolean;
}

/** The last wheel event anywhere, and the plot that used it. */
const lastWheel = { watched: false, time: -Infinity, used: null as Element | null };

/** True when the page, or a box around the plot, could scroll instead. */
function canScroll(element: HTMLElement): boolean {
  for (let box = element.parentElement; box; box = box.parentElement) {
    if (box === document.documentElement || box.scrollHeight <= box.clientHeight + 1) continue;
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return true;
  }
  const page = document.documentElement;
  return page.scrollHeight > page.clientHeight + 1;
}

function attachGestures(element: HTMLElement, gestures: Gestures, zoomNow: () => number): void {
  if (!lastWheel.watched) {
    lastWheel.watched = true;
    window.addEventListener('wheel', (event) => {
      lastWheel.time = event.timeStamp;
      lastWheel.used = event.defaultPrevented ? (event.target as Element).closest('.plot') : null;
    }, { passive: true });
  }
  const spot = (event: MouseEvent) => {
    const box = element.getBoundingClientRect();
    return { u: (event.clientX - box.left) / zoomNow() - inset.left, v: (event.clientY - box.top) / zoomNow() - inset.top };
  };
  const pointers = new Map<number, { from: number; to: number; y: number }>();
  let mode: 'cursor' | 'window' = 'cursor';
  let moved = false;

  const restart = () => {
    for (const each of pointers.values()) each.from = each.to;
    gestures.begin();
  };
  element.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || pointers.size > 1) return;
    const { u, v } = spot(event);
    element.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { from: u, to: u, y: event.clientY });
    if (pointers.size === 1) {
      moved = false;
      // One finger moves the cursor. Two fingers move the window.
      mode = event.pointerType === 'touch' ? 'cursor' : gestures.grab(u, v);
    } else {
      moved = true;
      mode = 'window';
    }
    restart();
  });
  element.addEventListener('pointermove', (event) => {
    const { u, v } = spot(event);
    const pointer = pointers.get(event.pointerId);
    if (!pointer) {
      if (event.pointerType !== 'touch') gestures.hover(u, v);
      return;
    }
    pointer.to = u;
    if (!moved && Math.abs(pointer.to - pointer.from) < 4) return;
    moved = true;
    element.classList.toggle('plot-dragging', mode === 'window');
    if (mode === 'cursor') gestures.point(u, false);
    else gestures.drag([...pointers.values()].map(({ from, to }) => [from, to] as const));
  });
  const release = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId)) return;
    if (event.type === 'pointerup' && !moved) {
      element.focus({ preventScroll: true });
      gestures.point(spot(event).u, true);
    }
    if (pointers.size) restart();
    else element.classList.remove('plot-dragging');
  };
  element.addEventListener('pointerup', release);
  element.addEventListener('pointercancel', release);
  element.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'touch' && !pointers.size) gestures.leave();
  });
  // A second finger zooms the plot and not the page.
  element.addEventListener('touchmove', (event) => {
    if (event.touches.length > 1 && event.cancelable) event.preventDefault();
  }, { passive: false });

  element.addEventListener('wheel', (event) => {
    const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    // A scroll that began elsewhere goes on past the plot.
    const passing = event.timeStamp - lastWheel.time < 300 && lastWheel.used !== element;
    const wanted = event.ctrlKey || event.metaKey || sideways
      || (!passing && (document.activeElement === element || !canScroll(element)));
    // The browser has already scrolled when the event cannot be canceled.
    if (!wanted || !event.cancelable) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 30 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 300 : 1;
    if (sideways && !event.ctrlKey) {
      gestures.begin();
      gestures.drag([[0, -event.deltaX * unit / zoomNow()]]);
      return;
    }
    // Trackpads report a pinch as Ctrl with small steps.
    const exponent = event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.0025);
    gestures.zoom(spot(event).u, 2 ** clamp(exponent, -0.4, 0.4));
  }, { passive: false });

  element.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || !gestures.key(event)) return;
    event.preventDefault();
    event.stopPropagation();
  });
  element.addEventListener('blur', () => gestures.leave());
}

/** Steps for the arrow keys as a share of the width, or null for other keys. */
export function arrowStep({ key, shiftKey }: KeyboardEvent): number | null {
  const direction = key === 'ArrowRight' || key === 'ArrowUp' ? 1 : key === 'ArrowLeft' || key === 'ArrowDown' ? -1 : 0;
  return direction ? direction * (shiftKey ? 0.1 : 0.01) : null;
}

/** Digits that tell neighboring pixels apart. */
export const digitsFor = (value: number, step: number) =>
  value ? clamp(Math.ceil(Math.log10(Math.abs(value) / step)) + 1, 3, 8) : 3;
