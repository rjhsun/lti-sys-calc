/** A signal over time. Three of these share one window and one cursor. */
import { axisTicks, numberText, rootText } from '../entry/format';
import type { Complex } from '../math/complex';
import type { Impulse, Interval, TimeView, Tone } from '../model';
import {
  arrowStep, axesMarkup, clamp, digitsFor, dragWindow, draw, drawingMarkup, extent, fitRange, mountFrame, path, placeLabel,
  refine, runaway, sample, schedule, segment, text, textWidth, valueTicks, zoomWindow,
} from './plot';
import type { Area, Curve, Drawing, LegendItem, Moves, Samples, Spot } from './plot';

export interface TimeState {
  view: TimeView;
  window: Interval;
  cursor: number | null;
  parts: boolean;
  /** The signal from before a drag, drawn faintly behind. */
  past: TimeView | null;
}

export interface TimeOptions {
  name: string;
  tone: Tone;
  onCursor: (t: number | null) => void;
  onWindow: (window: Interval) => void;
}

interface CurveSpec {
  key: string;
  of: (t: number) => number;
  label?: string;
  className: string;
}

const partLabels = { input: 'from input', system: 'from system', both: 'from both' } as const;

function curvesOf({ view, parts }: Pick<TimeState, 'view' | 'parts'>): CurveSpec[] {
  const curves: CurveSpec[] = [];
  if (parts) {
    for (const { source, at } of view.parts) {
      curves.push({ key: source, of: (t) => at(t).re, label: partLabels[source], className: 'plot-part plot-from-' + source });
    }
  }
  if (view.complex) curves.push({ key: 'im', of: (t) => view.at(t).im, label: 'imaginary', className: 'plot-imaginary' });
  // The signal itself goes on top.
  curves.push({ key: 're', of: (t) => view.at(t).re, className: 'plot-main', ...(view.complex ? { label: 'real' } : {}) });
  return curves;
}

/** The range that the signal, its impulses and its shares ask for. */
function wantedRange(main: readonly Samples[], shares: readonly Samples[], impulses: readonly Impulse[]): Interval {
  let [lo, hi] = [0, 0];
  const include = (range: Interval | null, most = Infinity) => {
    if (range) [lo, hi] = [Math.min(lo, Math.max(range[0], -most)), Math.max(hi, Math.min(range[1], most))];
  };
  for (const samples of main) include(extent(samples));
  // Shares can be huge and cancel each other. Do not let them flatten the sum.
  const size = Math.max(hi, -lo);
  for (const samples of shares) include(extent(samples), size > 0 ? 4 * size : Infinity);
  for (const { weight, order } of impulses) {
    const tall = size > 0 ? 1.5 * size : Infinity;
    if (order === 0) for (const part of [weight.re, weight.im]) include([Math.min(0, part), Math.max(0, part)], tall);
    else {
      const reach = size || Math.hypot(weight.re, weight.im);
      include([-reach, reach]);
    }
  }
  return [lo, hi];
}

const raisedDigits = '⁰¹²³⁴⁵⁶⁷⁸⁹';
/** The weight alone, or with δ where different kinds stand together. */
function impulseLabel(weight: Complex, order: number, named: boolean): string {
  const size = rootText(weight);
  if (order === 0 && !named) return size === '1' ? '' : size;
  const mark = order === 0 ? '' : order === 1 ? '′' : order === 2 ? '″' : '⁽' + Array.from(String(order), (digit) => raisedDigits[Number(digit)]).join('') + '⁾';
  const front = size === '1' ? '' : size === '−1' ? '−' : weight.re && weight.im ? '(' + size + ')' : size;
  return front + 'δ' + mark;
}

const head = (x: number, tip: number, base: number) => {
  const back = tip + (tip < base ? 6.5 : -6.5);
  return 'M' + (x - 3.6) + ' ' + back + 'L' + x + ' ' + tip + 'L' + (x + 3.6) + ' ' + back + 'Z';
};

/** Pixels between arrows for δ and its derivatives at the same time. */
const aside = 10;

/** Arrows with their weights. Labels that would touch the one before are left out. */
function impulseMarkup(impulses: readonly Impulse[], curve: Drawing, { width, height }: Area, toU: (t: number) => number, toY: (y: number) => number): { marks: string; labels: string } {
  const base = toY(0);
  let stems = '';
  let imaginary = '';
  let heads = '';
  let labels = '';
  let free = -Infinity;
  const drawn = new Set<number>();
  const derivatives: string[] = [];
  const visible = impulses.filter(({ t }) => toU(t) >= -0.5 && toU(t) <= width + 0.5).sort((a, b) => a.t - b.t || a.order - b.order);
  /** Orders of δ at each pixel. */
  const orders = new Map<number, number[]>();
  for (const { t, order } of visible) {
    const column = Math.round(toU(t));
    const found = orders.get(column) ?? [];
    if (!found.includes(order)) orders.set(column, [...found, order].sort((a, b) => a - b));
  }
  /** Pixel of the tip. An arrow is always long enough to see and never leaves the plot. */
  const tipFor = (weight: number) => weight > 0 ? clamp(toY(weight), 4, Math.max(4, base - 16)) : clamp(toY(weight), Math.min(height - 4, base + 16), height - 4);
  for (const { t, weight, order } of visible) {
    const together = orders.get(Math.round(toU(t)))!;
    // Impulses closer than a pixel share one arrow.
    const column = Math.round(toU(t)) + order * 1e6 + (weight.re < 0 ? 0.5 : 0);
    if (drawn.has(column)) continue;
    drawn.add(column);
    const atEnd = toU(t) + aside * (together.length - 1) > width - 4;
    const u = toU(t) + aside * together.indexOf(order) * (atEnd ? -1 : 1);
    let tip = base;
    if (order > 0) {
      const reach = Math.min(base, height - base) * 0.75;
      tip = base - reach;
      stems += segment(u, base + reach - 5, u, tip + 5);
      heads += head(u, tip, base) + head(u, base + reach, base);
    } else {
      const size = Math.hypot(weight.re, weight.im);
      if (Math.abs(weight.re) > 1e-9 * size) {
        tip = tipFor(weight.re);
        stems += segment(u, base, u, tip + (tip < base ? 5 : -5));
        heads += head(u, tip, base);
      }
      if (Math.abs(weight.im) > 1e-9 * size) {
        const x = tip === base ? u : u + 5;
        const end = tipFor(weight.im);
        imaginary += segment(x, base, x, end + (end < base ? 5 : -5));
        heads += head(x, end, base);
        if (tip === base) tip = end;
      }
    }
    let label = impulseLabel(weight, order, together.length > 1);
    if (order > 0) {
      derivatives.push(label);
      // The last arrow of the group names all derivatives, since the others have no room beside them.
      if (order !== together[together.length - 1]) continue;
      label = derivatives.splice(0).join(', ');
    }
    const wide = textWidth(label) + 9;
    // The first of several arrows has its label on the outside.
    const left = u + wide > width || (together.length > 1 && order === together[0] && !atEnd && u > wide);
    if (!label || (left ? u - wide : u) < free) continue;
    const covered = (y: number) => {
      for (let c = Math.floor(left ? u - wide : u + 6); c < (left ? u - 6 : u + wide); c += 1) if (curve.top[c] < y + 2 && curve.bottom[c] > y - 11) return true;
      return false;
    };
    // A double arrow can take its name at either end.
    if (order > 0 && covered(tip + 8) && !covered(2 * base - tip)) tip = 2 * base - tip - 8;
    labels += text(left ? u - 7 : u + 7, clamp(tip + 8, 11, height - 3), label, 'plot-note', left ? 'end' : 'start');
    free = left ? u : u + wide;
  }
  return { marks: path('plot-line plot-main', stems) + path('plot-line plot-imaginary', imaginary) + path('plot-head', heads), labels };
}

/** Names the size of a signal that was cut off, on the quiet side of where it leaves the plot. */
function runawayMarkup(samples: Samples, away: NonNullable<ReturnType<typeof runaway>>, range: Interval, { height }: Area): string {
  const outside = (i: number) => samples.y[i] > range[1] ? 1 : samples.y[i] < range[0] ? -1 : 0;
  const order = samples.u.map((_, i) => i);
  if (away.end === 'left') order.reverse();
  const exit = order.find((i) => outside(i));
  if (exit === undefined) return '';
  const right = away.end === 'right';
  return text(samples.u[exit] + (right ? -8 : 8), outside(exit) > 0 ? 11 : height - 4, 'reaches ' + numberText(away.peak, 2), 'plot-note', right ? 'end' : 'start');
}

/** The shape of the curve in words. */
export function timeSummary({ u, y }: Samples, impulses: readonly Impulse[], [lo, hi]: Interval, width: number, complex: boolean): string {
  const step = (hi - lo) / width;
  const place = (t: number) => numberText(Math.abs(t) < step ? 0 : t, digitsFor(t, step));
  let [least, most, last] = [-1, -1, -1];
  for (let i = 0; i < y.length; i += 1) {
    if (Number.isNaN(y[i])) continue;
    // A later point has to be clearly higher or lower, so that ripples do not count.
    const slack = 1e-6 * Math.max(Math.abs(y[i]), most < 0 ? 0 : Math.abs(y[most]), least < 0 ? 0 : Math.abs(y[least]));
    if (most < 0 || y[i] > y[most] + slack) most = i;
    if (least < 0 || y[i] < y[least] - slack) least = i;
    last = i;
  }
  const facts = [(complex ? 'Real part shown from ' : 'Shown from ') + place(lo) + ' to ' + place(hi) + ' s.'];
  if (last < 0) facts.push('No values.');
  else if (most === least) facts.push('Constant at ' + numberText(y[last]) + '.');
  else {
    const at = (i: number) => numberText(y[i]) + ' at ' + place(lo + u[i] * step) + ' s';
    facts.push('Highest ' + at(most) + ', lowest ' + at(least) + ', last ' + numberText(y[last]) + '.');
  }
  const times = [...new Set(impulses.map(({ t }) => place(t)))];
  if (times.length > 3) facts.push(times.length + ' impulses.');
  else if (times.length) facts.push((times.length > 1 ? 'Impulses' : 'Impulse') + ' at ' + times.join(' and ') + ' s.');
  return facts.join(' ');
}

export function mountTimePlot(host: HTMLElement, { name, tone, onCursor, onWindow }: TimeOptions): { update(state: TimeState): void } {
  let state: TimeState | null = null;
  /** The window last asked for, which the page may not have sent back yet. */
  let latest: Interval = [0, 1];
  let started: Interval = latest;
  let range: Interval | null = null;
  let stale = true;
  const spots = new Map<string, Spot>();
  let legend: LegendItem[] = [];

  const width = () => frame.area()?.width ?? 1;
  const timeAt = (u: number) => {
    const [lo, hi] = latest;
    const step = (hi - lo) / width();
    const t = lo + clamp(u, 0, width()) * step;
    return Math.abs(t) < step / 2 ? 0 : t;
  };
  const setWindow = (next: Interval) => {
    const span = next[1] - next[0];
    const far = Math.max(Math.abs(next[0]), Math.abs(next[1]));
    if (!(span > 1e-13 && span < 1e13 && span > 1e-9 * far)) return;
    latest = next;
    onWindow(next);
  };

  const frame = mountFrame(host, {
    name, tone, kind: 'time',
    gestures: {
      hover: (u) => onCursor(u < 0 || u > width() ? null : timeAt(u)),
      leave: () => onCursor(null),
      grab: () => 'window',
      point: (u) => onCursor(timeAt(u)),
      begin: () => { started = latest; },
      drag: (moves: Moves) => setWindow(dragWindow(started, width(), moves)),
      zoom: (u, factor) => setWindow(zoomWindow(latest, width(), clamp(u, 0, width()), factor)),
      key(event) {
        const [lo, hi] = latest;
        const span = hi - lo;
        const step = arrowStep(event);
        if (step !== null) {
          const before = state?.cursor ?? (lo <= 0 && hi >= 0 ? 0 : (lo + hi) / 2);
          const next = before + step * span;
          const t = Math.abs(next) < 1e-9 * span ? 0 : next;
          // Follow the cursor past the edge.
          if (t < lo || t > hi) setWindow([lo + step * span, hi + step * span]);
          onCursor(t);
        } else if (event.key === 'Home') onCursor(lo);
        else if (event.key === 'End') onCursor(hi);
        else if (event.key === 'PageUp' || event.key === 'PageDown') {
          const shift = (event.key === 'PageUp' ? 0.5 : -0.5) * span;
          setWindow([lo + shift, hi + shift]);
        } else if (event.key === '+' || event.key === '=' || event.key === '-') {
          setWindow(zoomWindow(latest, width(), state?.cursor != null ? (state.cursor - lo) / span * width() : width() / 2, event.key === '-' ? 1.25 : 0.8));
        } else return false;
        return true;
      },
    },
  }, () => {
    stale = true;
    schedule(paint);
  });

  function paintCurves(shown: TimeState, area: Area) {
    const { view, window: [lo, hi] } = shown;
    const perPixel = (hi - lo) / area.width;
    const toU = (t: number) => (t - lo) / perPixel;
    const sampled = (from: Pick<TimeState, 'view' | 'parts'>) => {
      const stops = from.view.breaks(lo, hi).map(toU);
      return curvesOf(from).map((curve) => {
        const f: Curve = (u) => curve.of(lo + u * perPixel);
        return { ...curve, f, samples: sample(f, area.width, stops) };
      });
    };
    const curves = sampled(shown);
    const main = curves[curves.length - 1];
    const past = shown.past ? sampled({ view: shown.past, parts: false }) : [];
    // A signal that ran away would flatten the new one.
    const compared = past.length && !runaway(past[past.length - 1].samples, area.width) ? past.map(({ samples }) => samples) : [];
    const impulses = view.impulses.filter(({ t }) => t >= lo && t <= hi);
    const fit = (): [Interval, ReturnType<typeof runaway>] => {
      const pick = (shares: boolean) => curves.filter(({ key }) => (key !== 're' && key !== 'im') === shares).map(({ samples }) => samples);
      const [least, most] = wantedRange(pick(false), [...pick(true), ...compared], impulses);
      const away = runaway(main.samples, area.width);
      return [fitRange(away ? [Math.max(least, -away.limit), Math.min(most, away.limit)] : [least, most], range), away];
    };
    // The first samples give a scale that is good enough to find the bends. The rest of the samples settle it.
    const [[least, most]] = fit();
    const margin = 0.3 * (most - least);
    for (const curve of [...curves, ...past]) {
      curve.samples = refine(curve.samples, curve.f, { pixel: (most - least) / area.height, within: [least - margin, most + margin] });
    }
    const [settled, away] = fit();
    range = settled;
    const [low, high] = settled;
    const toY = (y: number) => (high - y) / (high - low) * area.height;
    const drawings = curves.map(({ samples }): Drawing => draw(samples, toY, area.width, area.height));
    const arrows = impulseMarkup(impulses, drawings[drawings.length - 1], area, toU, toY);
    frame.describe(timeSummary(main.samples, impulses, [lo, hi], area.width, view.complex));
    let behind = '';
    if (shown.past) {
      const before = past.map(({ samples }) => draw(samples, toY, area.width, area.height));
      behind = '<g class="plot-past">' + past.map((curve, i) => drawingMarkup(before[i], curve.className)).join('')
        + impulseMarkup(shown.past.impulses, before[before.length - 1], area, toU, toY).marks + '</g>';
    }
    frame.put('data', behind + curves.map((curve, i) => drawingMarkup(drawings[i], curve.className)).join('') + arrows.marks);
    let notes = arrows.labels;
    if (away) notes += runawayMarkup(main.samples, away, settled, area);
    const taken: Spot[] = [];
    let names = '';
    let placed = true;
    curves.forEach(({ key, label }, i) => {
      if (!label || !placed) return;
      const spot = placeLabel(label, drawings[i], drawings.filter((_, k) => k !== i), taken, area.width, area.height, spots.get(key));
      placed = spot !== null;
      if (!spot) return;
      spots.set(key, spot);
      taken.push(spot);
      names += text(spot.x, spot.y, label, 'plot-note plot-name-' + key);
    });
    // Name every curve in one place when one of them has no room for its name.
    legend = placed ? [] : curves.flatMap(({ label, className }) => label ? [{ label, className }] : []);
    if (placed) notes += names;

    const axes = axesMarkup(area, {
      x: axisTicks(lo, hi, Math.round(area.width / 75)), toU, xName: area.width > 230 ? 't (s)' : 't', xZero: 0,
      y: valueTicks(settled, area.height), toY, yZero: 0,
    });
    frame.put('grid', axes.grid);
    frame.put('labels', axes.labels + notes);
  }

  function paintCursor({ view, window: [lo, hi], cursor }: TimeState, area: Area) {
    if (cursor === null || cursor < lo || cursor > hi) {
      frame.put('cursor', frame.strip({ legend }));
      frame.announce([lo, hi], null, 'No time selected');
      return;
    }
    const u = (cursor - lo) / (hi - lo) * area.width;
    const value = view.at(cursor);
    const [low, high] = range!;
    const dot = (y: number, className: string) => {
      const v = (high - y) / (high - low) * area.height;
      return v >= -1 && v <= area.height + 1 ? '<circle class="plot-dot ' + className + '" cx="' + u.toFixed(2) + '" cy="' + v.toFixed(2) + '" r="4"/>' : '';
    };
    const time = numberText(cursor, digitsFor(cursor, (hi - lo) / area.width));
    const size = view.complex ? rootText(value) : numberText(value.re);
    frame.put('cursor', path('plot-cursor-line', segment(u, 0, u, area.height))
      + (view.complex ? dot(value.im, 'plot-imaginary') : '') + dot(value.re, 'plot-main')
      + frame.strip({ readout: { u, lead: 't = ' + time, value: size }, legend }));
    frame.announce([lo, hi], cursor, 't = ' + time + ' s, ' + name + ' = ' + size);
  }

  function paint() {
    const area = frame.area();
    if (!state || !area) return;
    if (stale) paintCurves(state, area);
    stale = false;
    paintCursor(state, area);
  }

  return {
    update(next) {
      const before = state;
      stale ||= !before || before.view !== next.view || before.parts !== next.parts || before.past !== next.past
        || before.window[0] !== next.window[0] || before.window[1] !== next.window[1];
      latest = next.window;
      if (!stale && before?.cursor === next.cursor) return;
      state = next;
      schedule(paint);
    },
  };
}
