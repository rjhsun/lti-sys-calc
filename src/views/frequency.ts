/** A spectrum or frequency response over ω. Three of these share one window and one probe. */
import { axisTicks, numberText } from '../entry/format';
import type { Tick } from '../entry/format';
import { magnitude } from '../math/complex';
import type { Complex } from '../math/complex';
import type { Interval, SpectralLine, SpectrumView, Tone } from '../model';
import {
  arrowStep, axesMarkup, clamp, digitsFor, dragWindow, draw, drawingMarkup, dropSlivers, extent, fitRange, highestLabel, mountFrame, path,
  principal, refine, sample, schedule, segment, text, textWidth, unwrap, valueTicks, zoomWindow,
} from './plot';
import type { Area, Curve, Drawing, Moves, Samples } from './plot';

export interface FrequencyState {
  view: SpectrumView;
  window: Interval;
  scale: 'log' | 'linear';
  quantity: 'magnitude' | 'phase';
  cursor: number | null;
  /** The spectrum from before a drag, drawn faintly behind. */
  past: SpectrumView | null;
}

export interface FrequencyOptions {
  name: string;
  tone: Tone;
  onCursor: (omega: number | null) => void;
  onWindow: (window: Interval) => void;
}

const degrees = 180 / Math.PI;
const fullTurn = 360;

export const decibels = (value: Complex) => 20 * Math.log10(magnitude(value));

/** Decades, or steps of 1, 3 or 1, 2, 5 inside them when few decades are in view. */
export function logTicks(lo: number, hi: number, count: number): { ticks: Tick[]; lines: number[] } {
  const first = Math.floor(Math.log10(lo));
  const decades = Array.from({ length: Math.ceil(Math.log10(hi)) - first + 1 }, (_, i) => first + i);
  const inside = (value: number) => value >= lo * (1 - 1e-9) && value <= hi * (1 + 1e-9);
  const multiples = (leads: readonly number[]) => decades.flatMap((n) => leads.map((lead) => Number(lead + 'e' + n))).filter(inside);
  const named = (values: number[]) => values.map((value) => ({ value, label: numberText(value) }));
  const whole = multiples([1]);
  if (whole.length > count) {
    // Skip decades evenly, counted from ω = 1.
    const stride = Math.ceil(whole.length / count);
    return { ticks: named(whole.filter((value) => Math.round(Math.log10(value)) % stride === 0)), lines: whole.length > 16 ? [] : whole };
  }
  for (const leads of [[1], [1, 3], [1, 2, 5]]) {
    const values = multiples(leads);
    if (values.length >= 3) return { ticks: named(values), lines: values };
  }
  const ticks = axisTicks(lo, hi, count);
  return { ticks, lines: ticks.map(({ value }) => value) };
}

/** Multiples of a round step inside the range. */
export function stepTicks([lo, hi]: Interval, steps: readonly number[], count: number, unit: string): Tick[] {
  const step = steps.find((size) => (hi - lo) / size <= count) ?? steps[steps.length - 1];
  const first = Math.ceil(lo / step - 1e-9);
  return Array.from({ length: Math.max(0, Math.floor(hi / step + 1e-9) - first + 1) }, (_, i) => {
    const value = (first + i) * step;
    return { value, label: (value < 0 ? '−' : '') + Math.abs(value) + unit };
  });
}
const angleSteps = [5, 15, 45, 90, 180, 360, 720, 1440, 3600, 7200, 18000, 36000, 72000];

/** The range of a phase curve, collected outward from the anchor until it is too tall to read. */
export function phaseRange(samples: Samples, anchor: number, tallest: number, margin = 0.07): Interval {
  let lo = Infinity;
  let hi = -Infinity;
  const { u, y } = samples;
  let right = u.findIndex((value) => value >= anchor);
  if (right < 0) right = u.length;
  let left = right - 1;
  while (left >= 0 || right < u.length) {
    const takeRight = left < 0 || (right < u.length && u[right] - anchor <= anchor - u[left]);
    const value = takeRight ? y[right] : y[left];
    if (takeRight) right += 1;
    else left -= 1;
    if (Number.isNaN(value)) continue;
    if (Math.max(hi, value) - Math.min(lo, value) > tallest) break;
    lo = Math.min(lo, value);
    hi = Math.max(hi, value);
  }
  if (lo > hi) return [-90, 90];
  // Round out to multiples of 45°, so that the scale holds still while a slider moves.
  let low = 45 * Math.floor(lo / 45 + 0.02);
  let high = 45 * Math.ceil(hi / 45 - 0.02);
  while (high - low < 90) {
    if (low > -high || (low === -high && low === 0)) low -= 45;
    if (high - low < 90) high += 45;
  }
  const air = margin * (high - low);
  return [low - air, high + air];
}

/** The magnitude range before the plots agree on one height. Null when everything is zero. */
interface DecibelNeed {
  top: number;
  tall: number;
}
/** The curve shows down to 80 dB below its peak, or further when a corner of the response lies deeper. */
export function decibelNeed(range: Interval | null, corner = Infinity): DecibelNeed | null {
  if (!range) return null;
  const [lo, peak] = range;
  // The top is always 10 dB above a multiple of 20, so grid lines still meet across plots.
  const top = 20 * Math.ceil((peak - 7) / 20) + 10;
  const bottom = 20 * Math.floor(Math.max(lo, Math.min(peak - 80, corner - 12)) / 20 + 0.05);
  return { top, tall: clamp(top - bottom, 70, corner - 12 < peak - 80 ? 170 : 110) };
}

const plain = (value: number, unit: string) => {
  if (!Number.isFinite(value)) return (value < 0 ? '−' : '') + '∞' + unit;
  const size = Math.abs(value);
  const rounded = Number(size.toFixed(size < 9.995 ? 2 : size < 99.95 ? 1 : 0));
  return (value < 0 && rounded ? '−' : '') + rounded + unit;
};

/** The ω axis of one plot at one size. */
interface Axis {
  toU(omega: number): number;
  omegaAt(u: number): number;
}
function makeAxis({ window: [lo, hi], scale }: Pick<FrequencyState, 'window' | 'scale'>, width: number): Axis {
  if (scale === 'linear') {
    return {
      toU: (omega) => (omega / hi + 1) / 2 * width,
      omegaAt: (u) => hi * (2 * u / width - 1),
    };
  }
  const start = Math.log(lo);
  const span = Math.log(hi) - start;
  return {
    // Zero sits at the left edge, and a negative ω at its mirror image.
    toU: (omega) => omega ? (Math.log(Math.abs(omega)) - start) / span * width : 0,
    omegaAt: (u) => Math.exp(start + u / width * span),
  };
}

/** One spectral line, placed on the plot. */
interface Stem {
  omega: number;
  u: number;
  value: number;
}

interface Sketch {
  axis: Axis;
  f: Curve | null;
  samples: Samples | null;
  stops: number[];
  lines: readonly SpectralLine[];
  /** Pixels where the curve goes to infinity. */
  poles: number[];
  /** Those too close together to draw one by one. */
  packed: ReadonlySet<number>;
  /** The phase with its full turns, where the view knows it. */
  phase: Curve | null;
  /** The highest level in dB, or −∞. */
  peak: number;
  need: DecibelNeed | null;
}

interface Scene {
  axis: Axis;
  toY: (y: number) => number;
  stems: Stem[];
  samples: Samples | null;
  drawing: Drawing | null;
  stops: number[];
  marks: { u: number; content: string }[];
}

/** Finds the stops where the curve grows without bound, for views that do not name them. */
function findPoles({ y, cuts }: Samples, inDecibels: boolean): number[] {
  // A finite peak is flat this close to its top. A pole still grows a thousandfold over the last step.
  const rises = (beside: number, away: number) => inDecibels ? beside - away > 60 : beside > 1e3 * away;
  return cuts.filter(({ index }) => rises(y[index - 1], y[index - 2]) || rises(y[index], y[index + 1])).map(({ u }) => u);
}

/** The size a curve reaches aside from its poles on the jω axis. Values near poles count, but cannot dwarf everything else. */
export function finiteRange(samples: Samples, poles: readonly number[], lines: readonly number[], width: number, inDecibels: boolean): Interval | null {
  if (!poles.length) return extent(samples);
  const far = 0.04 * width;
  const reaches = poles.map((u, i) => poles.reduce((least, other, k) => k === i ? least : Math.min(least, Math.abs(other - u) / 3), far));
  const range = extent(samples, (u) => poles.some((place, i) => Math.abs(place - u) < reaches[i]));
  if (!range) return null;
  const calm = Math.max(extent(samples, (u) => poles.some((place) => Math.abs(place - u) < far))?.[1] ?? -Infinity, ...lines);
  if (!Number.isFinite(calm) || (!inDecibels && calm <= 0)) return range;
  const cap = Math.max(range[0], inDecibels ? calm + 18 : 8 * calm);
  return [range[0], Math.min(range[1], cap)];
}

/** Whether a line is the one at ω. Rounding is the only difference allowed. */
export const sameOmega = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));

function phaseCurve(at: (omega: number) => Complex, axis: Axis, approximate: boolean, width: number): Curve {
  // The usual size around each place. Beside it, a value next to a null is only rounding noise.
  const step = 2;
  const sizes = Array.from({ length: Math.ceil(width / step) + 1 }, (_, i) => {
    const size = magnitude(at(axis.omegaAt(Math.min(width, step * (i + 0.3 * (i % 2))))));
    return Number.isFinite(size) ? size : 0;
  });
  // Numerical integration leaves noise where the spectrum is zero.
  const quiet = approximate ? 1e-9 * Math.max(...sizes) : 1e-300;
  const floors = sizes.map((_, i) => Math.max(quiet, 1e-10 * Math.max(...sizes.slice(Math.max(0, i - 4), i + 5))));
  return (u) => {
    const value = at(axis.omegaAt(u));
    const floor = floors[clamp(Math.round(u / step), 0, floors.length - 1)];
    return magnitude(value) > floor ? Math.atan2(value.im, value.re) * degrees : NaN;
  };
}

function sketch({ view, window: [lo, hi], scale, quantity }: FrequencyState, { width }: Area, past: Sketch | null): Sketch {
  const axis = makeAxis({ window: [lo, hi], scale }, width);
  const from = scale === 'linear' ? -hi : lo;
  const visible = (omega: number) => omega <= hi * (1 + 1e-9) && (omega >= from * (1 - 1e-9) || omega === 0);
  const all = view.lines(hi);
  // A log axis never reaches ω = 0, so DC only shows there when it is all there is.
  const showsZero = scale === 'linear' || (!view.at && all.every(({ omega }) => omega === 0));
  const lines = all.filter(({ omega }) => visible(omega) && (omega !== 0 || showsZero));
  const singular = view.singular?.filter((omega) => omega >= from && omega <= hi).map(axis.toU).sort((a, b) => a - b);
  const packed = new Set(singular?.filter((u, i) => singular[i + 5] - u < 18 || u - singular[i - 5] < 18));
  // A pole often sits right under a line. Where poles crowd together, every column would reach to infinity, so only the curve between them is drawn.
  const stops = [...view.knots(from, hi).map(axis.toU), ...singular ?? lines.slice(0, 40).map(({ omega }) => axis.toU(omega))]
    .filter((stop) => !packed.has(stop));
  // The phase may change sides at ω = 0.
  if (quantity === 'phase' && scale === 'linear' && !stops.includes(width / 2)) stops.push(width / 2);
  stops.sort((a, b) => a - b);
  const { at } = view;
  let f: Curve | null = null;
  let samples: Samples | null = null;
  let poles: number[] = [];
  let need: DecibelNeed | null = null;
  let peak = -Infinity;
  if (at) {
    f = quantity === 'phase' ? phaseCurve(at, axis, view.approximate, width)
      : scale === 'log' ? (u) => decibels(at(axis.omegaAt(u))) : (u) => magnitude(at(axis.omegaAt(u)));
    samples = sample(f, width, stops);
    if (quantity === 'magnitude') poles = singular ?? findPoles(samples, scale === 'log');
    // The value right at a null or a pole has no phase.
    else samples.cuts = samples.cuts.map((cut) => ({ ...cut, exact: NaN }));
  }
  if (quantity === 'magnitude' && scale === 'log') {
    const levels = lines.map(({ weight }) => decibels(weight)).filter(Number.isFinite);
    const density = samples && finiteRange(samples, poles, levels, width, true);
    peak = Math.max(density?.[1] ?? -Infinity, ...levels);
    // Stems need some length above the bottom.
    const low = Math.min(density?.[0] ?? Infinity, ...levels.filter((level) => level > peak - 60).map((level) => level - 20));
    const corner = !at ? Infinity : Math.min(...(view.corners ?? []).filter((omega) => omega >= lo && omega <= hi)
      .flatMap((omega) => [omega / 1.5, omega * 1.5]).map((beside) => decibels(at(beside))));
    // Keep the top of the old curve in view, unless it is far above the new one.
    need = decibelNeed(peak > -Infinity ? [low, Math.max(peak, Math.min(past?.peak ?? peak, peak + 20))] : null, corner);
  }
  const { phase } = view;
  return { axis, f, samples, stops, lines, poles, packed, phase: phase ? (u) => phase(axis.omegaAt(u)) : null, peak, need };
}


function stemValue({ weight }: SpectralLine, { quantity, scale }: FrequencyState): number {
  if (quantity === 'phase') return magnitude(weight) ? Math.atan2(weight.im, weight.re) * degrees : NaN;
  return scale === 'log' ? decibels(weight) : magnitude(weight);
}

/** Lines closer than a pixel share the tallest stem. */
function stemMarkup(stems: readonly Stem[], base: number, { width, height }: Area, toY: (y: number) => number): string {
  const tallest = new Map<number, Stem>();
  for (const stem of stems) {
    const column = Math.round(stem.u);
    const other = tallest.get(column);
    if (!other || Math.abs(stem.value) > Math.abs(other.value)) tallest.set(column, stem);
  }
  let d = '';
  let tips = '';
  const radius = clamp(width / tallest.size / 3, 1.2, 3.2);
  for (const { u, value } of tallest.values()) {
    const v = toY(value);
    if (!(v < height + 3)) continue;
    d += segment(u, base, u, v);
    tips += '<circle class="plot-tip" cx="' + u.toFixed(1) + '" cy="' + v.toFixed(1) + '" r="' + radius.toFixed(1) + '"/>';
  }
  return path('plot-stem', d) + tips;
}

function stemsOf(lines: readonly SpectralLine[], axis: Axis, shown: FrequencyState): Stem[] {
  return lines.map((line): Stem => ({ omega: line.omega, u: axis.toU(line.omega), value: stemValue(line, shown) })).filter(({ value }) => !Number.isNaN(value));
}

/** The curve and lines from before a drag, on the scale of the new ones. */
function pastMarkup({ axis, f, samples, lines, phase }: Sketch, shown: FrequencyState, area: Area, [low, high]: Interval, toY: (y: number) => number, base: number, now: Samples | null, counted: boolean): string {
  let curve = samples;
  if (curve && f) {
    const pixel = (high - low) / area.height;
    if (shown.quantity === 'phase') {
      const linear = shown.scale === 'linear';
      const anchor = linear ? area.width / 2 : 0;
      curve = dropSlivers(unwrap(refine(curve, f, { pixel, within: [-Infinity, Infinity], turn: fullTurn }), fullTurn, anchor, linear, phase), 3);
      // Unless both know their full turns, they count from their own start. Bring them side by side then.
      const start = ({ u, y }: Samples) => y.find((value, i) => u[i] >= anchor && !Number.isNaN(value)) ?? 0;
      const turns = now && !(counted && phase) ? fullTurn * Math.round((start(now) - start(curve)) / fullTurn) : 0;
      if (turns) curve = { ...curve, y: curve.y.map((value) => value + turns), cuts: curve.cuts.map((cut) => ({ ...cut, exact: cut.exact + turns })) };
    } else curve = refine(curve, f, { pixel, within: [low - 0.3 * (high - low), high + 0.3 * (high - low)] });
  }
  return '<g class="plot-past">' + (curve ? drawingMarkup(draw(curve, toY, area.width, area.height), 'plot-main') : '')
    + stemMarkup(stemsOf(lines, axis, shown), base, area, toY) + '</g>';
}

/** Marks for poles on the jω axis. Neighbors that would touch share one. */
function poleMarks(poles: readonly number[]): { u: number; content: string }[] {
  const groups: number[][] = [];
  for (const u of poles) {
    const last = groups[groups.length - 1];
    if (last && u - last[last.length - 1] < 14) last.push(u);
    else groups.push([u]);
  }
  return groups.map((group) => ({ u: (group[0] + group[group.length - 1]) / 2, content: '∞' }));
}

/** Says what a phase curve does after it has left the plot for good. */
function turningNote({ u, y }: Samples, { top, bottom }: Drawing, { width, height }: Area): string {
  let column = Math.floor(width);
  while (column > 0 && !(top[column] < height && bottom[column] > 0)) column -= 1;
  const falls = bottom[column] > height / 2;
  const words = falls ? 'keeps falling' : 'keeps rising';
  const goesOn = u.some((each, i) => each > column + 1 && !Number.isNaN(y[i]));
  if (!goesOn || column === 0) return '';
  const v = falls ? height - 6 : 13;
  // Small letters are narrower than the digits that textWidth allows for.
  const long = 0.85 * textWidth(words) + 9;
  if (width - column > long) return text(column + 9, v, words, 'plot-note', 'start');
  // Without room behind the curve, use the space that it left empty before.
  let clear = 0;
  for (let c = column - 6; c >= 0; c -= 1) {
    clear = top[c] < v + 3 && bottom[c] > v - 14 ? 0 : clear + 1;
    if (clear > long) return text(c + long - 3, v, words, 'plot-note', 'end');
  }
  return '';
}

/** A place for the DC label that is clear of the curve and, if possible, of the axis line. */
function dcNote(v: number, base: number, drawing: Drawing | null, height: number): string {
  const free = (y: number) => {
    if (y < 11 || y > height - 3) return false;
    for (let c = 5; drawing && c < 24; c += 1) if (drawing.top[c] < y + 2 && drawing.bottom[c] > y - 11) return false;
    return true;
  };
  const aside = Math.abs(v - base) >= 9;
  const y = (aside ? [v + 4, v + 14, v - 6] : [v - 6, v + 14, v + 4]).find(free) ?? clamp(v + 4, 11, height - 4);
  return text(7, y, 'DC', 'plot-note', 'start');
}

/** Names lines that lie too far down to see. Weak harmonics beside visible lines need no name. */
function buriedNotes(stems: readonly Stem[], toY: (y: number) => number, { width, height }: Area): string {
  const buried = stems.filter(({ value }) => Number.isFinite(value) && toY(value) > height);
  const all = buried.length === stems.length;
  let free = -Infinity;
  return buried.filter(({ omega }) => all || omega === 0).map(({ omega, u, value }) => {
    const words = (omega === 0 ? 'DC ' : '') + '↓ ' + plain(value, ' dB');
    const wide = textWidth(words) + 7;
    const left = u + wide > width;
    if ((left ? u - wide : u) < free) return '';
    free = left ? u : u + wide + 6;
    return text(u + (left ? -6 : 6), height - 6, words, 'plot-note', left ? 'end' : 'start');
  }).join('');
}

interface Plot {
  dirty: boolean;
  /** Reads the view. Returns the height in dB that the plot asks for, if it shows dB. */
  prepare(): void;
  need(): DecibelNeed | null;
  paint(tall: number): void;
}
/** Every frequency plot on the page. Those in dB use one scale, because the values add from plot to plot. */
const group = new Set<Plot>();
let tallBefore = 0;
function paintGroup() {
  for (const plot of group) if (plot.dirty) plot.prepare();
  const tall = Math.max(0, ...[...group].map((plot) => plot.need()?.tall ?? 0));
  for (const plot of group) {
    if (tall !== tallBefore && plot.need()) plot.dirty = true;
    plot.paint(tall);
  }
  tallBefore = tall;
}

export function mountFrequencyPlot(host: HTMLElement, { name, tone, onCursor, onWindow }: FrequencyOptions): { update(state: FrequencyState): void } {
  let state: FrequencyState | null = null;
  /** The window last asked for, which the page may not have sent back yet. */
  let latest: Interval = [0.1, 10];
  let started: Interval = latest;
  let held: Interval | null = null;
  let draft: Sketch | null = null;
  let past: Sketch | null = null;
  let scene: Scene | null = null;
  /** The ω that the probe would take, while the mouse is close enough to the curve to pick it up. */
  let ghost: number | null = null;

  const width = () => frame.area()?.width ?? 1;
  const setWindow = (next: Interval) => {
    if (!(next[0] >= 0 && next[1] > 1e-12 && next[1] < 1e15)) return;
    if (state?.scale !== 'linear' && !(next[0] > 1e-12 && next[1] > next[0] * 1.2 && next[1] < next[0] * 1e14)) return;
    latest = next;
    onWindow(next);
  };
  const stretch = ([lo, hi]: Interval, factor: number) => setWindow([lo * factor, hi * factor]);
  const inLogs = (window: Interval, change: (logs: Interval) => Interval) => {
    const next = change([Math.log(window[0]), Math.log(window[1])]);
    setWindow([Math.exp(next[0]), Math.exp(next[1])]);
  };

  /** Prefers a line or a sharp feature that is within reach. */
  const snap = (u: number, settled: boolean): number => {
    const place = clamp(u, 0, width());
    if (!scene) return 0;
    const nearest = scene.stems.reduce<Stem | null>((best, stem) => !best || Math.abs(stem.u - place) < Math.abs(best.u - place) ? stem : best, null);
    if (nearest && Math.abs(nearest.u - place) < (settled ? 9 : 4)) return nearest.omega;
    const stop = scene.stops.reduce((best, each) => Math.abs(each - place) < Math.abs(best - place) ? each : best, Infinity);
    const omega = scene.axis.omegaAt(Math.abs(stop - place) < (settled ? 4 : 2) ? stop : place);
    return Math.abs(omega) < 1e-9 * latest[1] ? 0 : omega;
  };
  const nearProbe = (u: number) => state !== null && state.cursor !== null && scene !== null && Math.abs(scene.axis.toU(state.cursor) - u) < 9;
  const nearCurve = (u: number, v: number) => {
    if (!scene || u < 0 || u > width()) return false;
    const column = Math.floor(u);
    const { drawing, stems, toY } = scene;
    if (drawing && v > drawing.top[column] - 10 && v < drawing.bottom[column] + 10) return true;
    return stems.some((stem) => Math.abs(stem.u - u) < 7 && v > toY(stem.value) - 9);
  };

  const frame = mountFrame(host, {
    name, tone, kind: 'frequency',
    gestures: {
      hover(u, v) {
        const next = nearCurve(u, v) ? snap(u, true) : null;
        const ready = next !== null || nearProbe(u);
        frame.element.classList.toggle('plot-ready', ready);
        if (next === ghost) return;
        ghost = next;
        schedule(paintGroup);
      },
      leave() {
        if (ghost === null) return;
        ghost = null;
        schedule(paintGroup);
      },
      grab(u, v) {
        ghost = null;
        return nearProbe(u) || nearCurve(u, v) ? 'cursor' : 'window';
      },
      point: (u, settled) => onCursor(snap(u, settled)),
      begin: () => { started = latest; },
      drag(moves: Moves) {
        if (state?.scale !== 'linear') {
          inLogs(started, (logs) => dragWindow(logs, width(), moves));
          return;
        }
        // Zero stays in the middle, so a drag stretches the axis like a rubber band.
        const [from, to] = moves[0];
        const middle = width() / 2;
        const [before, after] = moves[1] ? [moves[1][0] - from, moves[1][1] - to]
          : [from - middle, Math.sign(from - middle) * Math.max(0, (to - middle) * Math.sign(from - middle))];
        stretch(started, clamp((Math.abs(before) + 12) / (Math.abs(after) + 12), 0.1, 10));
      },
      zoom(u, factor) {
        if (state?.scale === 'linear') stretch(latest, factor);
        else inLogs(latest, (logs) => zoomWindow(logs, width(), clamp(u, 0, width()), factor));
      },
      key,
    },
  }, () => {
    plot.dirty = true;
    schedule(paintGroup);
  });

  function key(event: KeyboardEvent): boolean {
    if (!state || !scene) return false;
    const linear = state.scale === 'linear';
    const step = arrowStep(event);
    if (step !== null) {
      const place = scene.axis.toU(state.cursor ?? scene.axis.omegaAt(width() / 2));
      if (!state.view.at && scene.stems.length) {
        // Between lines there is nothing to see.
        const ahead = scene.stems.filter(({ u }) => (u - place) * step > 0.01 * Math.abs(step));
        if (ahead.length) onCursor(ahead.reduce((best, stem) => Math.abs(stem.u - place) < Math.abs(best.u - place) ? stem : best).omega);
        return true;
      }
      const next = place + step * width();
      if (!linear && (next < 0 || next > width())) inLogs(latest, ([lo, hi]) => [lo + step * (hi - lo), hi + step * (hi - lo)]);
      const omega = scene.axis.omegaAt(linear ? clamp(next, 0, width()) : next);
      onCursor(Math.abs(omega) < 1e-9 * latest[1] ? 0 : omega);
    } else if (event.key === 'Home') onCursor(linear ? -latest[1] : latest[0]);
    else if (event.key === 'End') onCursor(latest[1]);
    else if ((event.key === 'PageUp' || event.key === 'PageDown') && !linear) {
      const shift = event.key === 'PageUp' ? 0.5 : -0.5;
      inLogs(latest, ([lo, hi]) => [lo + shift * (hi - lo), hi + shift * (hi - lo)]);
    } else if (event.key === '+' || event.key === '=' || event.key === '-') {
      const factor = event.key === '-' ? 1.25 : 0.8;
      if (linear) stretch(latest, factor);
      else inLogs(latest, (logs) => zoomWindow(logs, width(), width() / 2, factor));
    } else return false;
    return true;
  }

  function paintCurves(shown: FrequencyState, area: Area, { axis, f, samples, stops, lines, poles, packed, phase, need }: Sketch, tall: number) {
    const { scale, quantity, view } = shown;
    const linear = scale === 'linear';
    const stems = stemsOf(lines, axis, shown);
    const anchor = linear ? area.width / 2 : 0;
    let curve = samples;
    let range: Interval;
    if (quantity === 'phase') {
      if (curve && f) {
        // A first guess at the scale is enough to find the bends.
        curve = unwrap(refine(curve, f, { pixel: fullTurn / area.height, within: [-Infinity, Infinity], turn: fullTurn }), fullTurn, anchor, linear, phase);
        curve = dropSlivers(curve, 3);
      }
      const angles = stems.map(({ value }) => value);
      range = phaseRange(curve ?? { u: stems.map(({ u }) => u), y: angles, cuts: [] }, anchor, linear ? 36000 : 720,
        // Leave room for the topmost number.
        Math.max(0.07, 6.3 / Math.max(20, area.height - 12.6)));
      if (stems.length) range = [Math.min(range[0], ...angles.map((value) => value - 10), -10), Math.max(range[1], ...angles.map((value) => value + 10), 10)];
    } else if (linear) {
      const pastLevels = past ? stemsOf(past.lines, axis, shown).map(({ value }) => value) : [];
      const pastDensity = past?.samples && finiteRange(past.samples, past.poles, pastLevels, area.width, false);
      const pastSize = Math.max(0, pastDensity?.[1] ?? 0, ...pastLevels);
      const fit = (): Interval => {
        const levels = stems.map(({ value }) => value);
        const density = curve && finiteRange(curve, poles, levels, area.width, false);
        const most = Math.max(density?.[1] ?? 0, ...levels);
        return [0, fitRange([0, Math.max(most, Math.min(pastSize, 4 * most))], held)[1]];
      };
      // The first samples give a scale that is good enough to find the bends. The rest of the samples settle it.
      const [, most] = fit();
      if (curve && f) curve = refine(curve, f, { pixel: most / area.height, within: [0, 1.3 * most] });
      range = held = fit();
    } else {
      range = need ? [need.top - tall, need.top] : [-60, 20];
      if (curve && f) curve = refine(curve, f, { pixel: tall / area.height, within: [range[0] - 20, range[1] + 20] });
    }
    const [low, high] = range;
    const toY = (y: number) => (high - y) / (high - low) * area.height;
    const drawing = curve && draw(curve, toY, area.width, area.height);
    const base = quantity === 'magnitude' && !linear ? area.height : toY(0);
    frame.put('data', (past ? pastMarkup(past, shown, area, range, toY, base, curve, phase !== null) : '') + (drawing ? drawingMarkup(drawing, 'plot-main') : '') + stemMarkup(stems, base, area, toY));

    let notes = '';
    if (drawing && curve && quantity === 'phase') notes += turningNote(curve, drawing, area);
    const zero = linear ? undefined : stems.find(({ omega }) => omega === 0);
    if (zero && toY(zero.value) <= area.height) notes += dcNote(toY(zero.value), base, drawing, area.height);
    if (quantity === 'magnitude' && !linear) notes += buriedNotes(stems, toY, area);
    const nothing = quantity === 'magnitude' && !linear && !need;
    if (nothing) {
      const hidden = view.at ? [] : view.lines(latest[1]);
      const words = !hidden.length ? 'Zero at every ω' : hidden.some(({ omega }) => omega > 0) ? 'No lines in view' : 'Only negative ω. See the linear scale.';
      notes += text(area.width / 2, area.height / 2 + 4, words, 'plot-note');
    }

    const count = clamp(Math.round(area.width / 70), 3, 5);
    const x = linear ? { ticks: axisTicks(-latest[1], latest[1], count), lines: undefined } : logTicks(latest[0], latest[1], count);
    const rows = clamp(Math.round(area.height / 24), 2, 5);
    let y: Tick[];
    let yLines: number[] | undefined;
    if (nothing) [y, yLines] = [[], []];
    else if (quantity === 'phase') y = stepTicks(range, angleSteps, rows, '°');
    else if (linear) y = valueTicks(range, area.height);
    else {
      y = stepTicks(range, [20, 40], rows, '');
      yLines = stepTicks(range, [20], 9, '').map(({ value }) => value);
      const first = y.filter(({ value }) => toY(value) >= highestLabel).pop();
      if (first) first.label += ' dB';
    }
    const axes = axesMarkup(area, {
      x: x.ticks, xLines: x.lines, toU: axis.toU, xName: area.width > 230 ? 'ω (rad/s)' : 'ω',
      y, yLines, toY, yZero: nothing ? undefined : quantity === 'magnitude' && !linear ? low : 0, xZero: linear ? 0 : undefined,
    });
    frame.put('grid', axes.grid);
    frame.put('labels', axes.labels + notes);
    frame.describe(quantity === 'phase' ? 'Phase in degrees.' : linear ? 'Magnitude.' : 'Magnitude in dB.');
    scene = { axis, toY, stems, samples: curve, drawing, stops, marks: poleMarks(poles.filter((u) => !packed.has(u))) };
  }

  /** The line right at ω. A log scale shows a negative ω at its mirror image. */
  const stemAt = (omega: number, scale: FrequencyState['scale'], { stems }: Scene) => {
    const place = scale === 'log' ? Math.abs(omega) : omega;
    return stems.find((stem) => sameOmega(stem.omega, place));
  };
  const isDrawn = (omega: number, u: number, scale: FrequencyState['scale'], drawn: Scene) => {
    const column = Math.floor(u);
    const { drawing } = drawn;
    return stemAt(omega, scale, drawn) !== undefined || (drawing !== null && drawing.top[column] <= drawing.bottom[column]);
  };
  /** The drawn value at a place, with the same number of full turns as the curve there. */
  function valueAt(omega: number, u: number, shown: FrequencyState, drawn: Scene): number {
    const stem = stemAt(omega, shown.scale, drawn);
    if (stem) return stem.value;
    const { samples } = drawn;
    const { at } = shown.view;
    if (!at) return shown.quantity === 'phase' ? NaN : shown.scale === 'log' ? -Infinity : 0;
    const value = at(shown.scale === 'log' ? Math.abs(omega) : omega);
    if (shown.quantity === 'magnitude') return shown.scale === 'log' ? decibels(value) : magnitude(value);
    // The phase jumps at a pole on the axis, so it has no value there.
    if (!(magnitude(value) > 1e-300 && magnitude(value) < Infinity) || (shown.view.singular ?? []).some((pole) => sameOmega(Math.abs(pole), Math.abs(omega)))) return NaN;
    const angle = Math.atan2(value.im, value.re) * degrees;
    const index = samples ? samples.u.findIndex((each) => each >= u) : -1;
    const near = samples && index >= 0 ? samples.y[index] : NaN;
    return Number.isNaN(near) ? angle : near + principal(angle - near, fullTurn);
  }

  function paintCursor(shown: FrequencyState, area: Area, drawn: Scene) {
    const { cursor, quantity, scale } = shown;
    const { axis, toY } = drawn;
    const limits: Interval = scale === 'linear' ? [-latest[1], latest[1]] : latest;
    let markup = '';
    if (ghost !== null) {
      const place = axis.toU(ghost);
      const v = toY(valueAt(ghost, place, shown, drawn));
      if (v > -4 && v < area.height + 4) markup += '<circle class="plot-ghost" cx="' + place.toFixed(1) + '" cy="' + v.toFixed(1) + '" r="4"/>';
    }
    const u = cursor === null ? NaN : axis.toU(cursor);
    if (cursor === null || !(u >= -0.5 && u <= area.width + 0.5)) {
      frame.put('cursor', markup + frame.strip({ marks: drawn.marks }));
      frame.announce(limits, null, 'No frequency selected');
      return;
    }
    const value = valueAt(cursor, u, shown, drawn);
    const omega = scale === 'log' ? Math.abs(cursor) : cursor;
    const nearStep = Math.abs(axis.omegaAt(u + 1) - axis.omegaAt(u));
    const place = numberText(omega, digitsFor(omega, nearStep));
    const number = quantity === 'phase' ? Number.isNaN(value) ? 'no phase' : plain(value, '°')
      : scale === 'log' ? plain(value, ' dB') : numberText(value);
    // The spectrum holds 2π times the drawn size at an impulse, so the readout says so.
    const impulse = stemAt(cursor, scale, drawn) !== undefined;
    const size = !impulse ? number : quantity === 'phase' ? (shown.view.at ? 'δ ' : '') + number : number + ' · 2πδ';
    const v = toY(value);
    markup += path('plot-probe-line', segment(u, 0, u, area.height))
      + '<circle class="plot-grip" cx="' + u.toFixed(2) + '" cy="' + area.height + '" r="3.5"/>';
    if (v >= -4 && v <= area.height + 4 && isDrawn(cursor, u, scale, drawn)) markup += '<circle class="plot-dot plot-main" cx="' + u.toFixed(2) + '" cy="' + v.toFixed(2) + '" r="4"/>';
    frame.put('cursor', markup + frame.strip({ readout: { u, lead: 'ω = ' + place, value: size }, marks: drawn.marks }));
    frame.announce(limits, omega, 'ω = ' + place + ' rad/s, ' + (!impulse ? '' : quantity === 'phase' ? 'impulse ' : 'impulse of 2π times ') + number);
  }

  const plot: Plot = {
    dirty: false,
    prepare() {
      const area = frame.area();
      past = state?.past && area ? sketch({ ...state, view: state.past }, area, null) : null;
      draft = state && area ? sketch(state, area, past) : null;
    },
    need: () => frame.area() ? draft?.need ?? null : null,
    paint(tall) {
      const area = frame.area();
      if (!state || !area || !draft) return;
      if (plot.dirty) paintCurves(state, area, draft, tall);
      plot.dirty = false;
      if (scene) paintCursor(state, area, scene);
    },
  };
  group.add(plot);

  return {
    update(next) {
      const before = state;
      latest = next.window;
      plot.dirty ||= !before || before.view !== next.view || before.past !== next.past || before.scale !== next.scale || before.quantity !== next.quantity
        || before.window[0] !== next.window[0] || before.window[1] !== next.window[1];
      if (!plot.dirty && before?.cursor === next.cursor) return;
      state = next;
      schedule(paintGroup);
    },
  };
}
