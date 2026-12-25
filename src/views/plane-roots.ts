/** Poles and zeros as marks, in words, and in their place on the map. */
import { numberText, rootsText } from '../entry/format';
import { magnitude } from '../math/complex';
import type { Complex } from '../math/complex';
import type { Source } from '../math/rational';
import type { PlaneView, Tone, Zero } from '../model';

export type RootKind = 'pole' | 'zero';

/** Every root at one place, drawn as one mark. */
export interface Mark {
  kind: RootKind;
  at: Complex;
  count: number;
  /** Place of the first of them in the view's list, or −1 for one of endlessly many, which cannot be moved. */
  index: number;
  /** Null when nothing tells where a zero comes from. */
  origin: Source | 'both' | null;
}

export const isReal = (z: Complex) => Math.abs(z.im) <= 1e-9 * magnitude(z);
export const conjugate = ({ re, im }: Complex): Complex => ({ re, im: -im });
export const near = (a: Complex, b: Complex, share = 1e-6) =>
  Math.hypot(a.re - b.re, a.im - b.im) <= share * Math.max(magnitude(a), magnitude(b));

function put(marks: Mark[], kind: RootKind, at: Complex, index: number, origin: Mark['origin']) {
  const same = marks.find((mark) => mark.kind === kind && near(mark.at, at));
  if (!same) marks.push({ kind, at, count: 1, index, origin });
  else {
    same.count += 1;
    if (same.origin !== origin) same.origin = 'both';
  }
}
const zeroOrigin = (zero: Zero, tone: Tone | undefined): Source | null =>
  zero.source ?? (tone === 'input' || tone === 'system' ? tone : null);

export function marksOf(view: PlaneView, tone?: Tone): Mark[] {
  const marks: Mark[] = [];
  view.zeros.forEach((at, i) => put(marks, 'zero', at, i, zeroOrigin(at, tone)));
  view.poles.forEach(({ at, source }, i) => put(marks, 'pole', at, i, source));
  return marks;
}

/** The zeros up to a size of a transform that has endlessly many. Those in the plain list are left out. */
export function endlessZeros(view: PlaneView, radius: number, tone?: Tone): Mark[] {
  const marks: Mark[] = [];
  for (const at of view.zerosWithin?.(radius) ?? []) {
    if (marks.length >= 300) break;
    if (!view.zeros.some((zero) => near(zero, at))) put(marks, 'zero', at, -1, zeroOrigin(at, tone));
  }
  return marks;
}

export function nearestIndex(roots: readonly Complex[], to: Complex): number {
  let best = -1;
  let least = Infinity;
  roots.forEach(({ re, im }, i) => {
    const away = Math.hypot(re - to.re, im - to.im);
    if (away < least) [best, least] = [i, away];
  });
  return best;
}

// Words

/** Counts in words, such as "2 poles and 1 zero". */
export function countText(marks: readonly Mark[]): string {
  return (['pole', 'zero'] as const).flatMap((kind) => {
    const count = marks.filter((mark) => mark.kind === kind).reduce((sum, mark) => sum + mark.count, 0);
    return count ? [count + ' ' + kind + (count === 1 ? '' : 's')] : [];
  }).join(' and ');
}

/** One sentence for each origin. The origin is named only where a picture can hold both. */
function rootSentences(marks: readonly Mark[], kind: RootKind, named: boolean, more = ''): string[] {
  const word = kind === 'pole' ? 'Poles' : 'Zeros';
  const groups = new Map<string, Complex[]>();
  for (const mark of marks) {
    if (mark.kind !== kind) continue;
    const from = !named || !mark.origin ? '' : mark.origin === 'both' ? ' shared by both' : ' from the ' + mark.origin;
    groups.set(from, [...groups.get(from) ?? [], ...Array.from({ length: mark.count }, () => mark.at)]);
  }
  return [...groups].map(([from, roots]) => word + from + ' at ' + (more ? rootsText(roots).replace(' and ', ', ') : rootsText(roots)) + more + '.');
}

/** Says in words what the picture shows. The input and the output leave out where they converge, as their maps do. */
export function planeSummary(view: PlaneView, limit = Infinity, tone?: Tone): string {
  const { roc, dots } = view;
  const named = tone === 'output';
  const marks = marksOf(view, tone);
  const poles = rootSentences(marks, 'pole', named);
  // Two or three of endlessly many are enough to hear the pattern.
  const endless = Number.isFinite(limit) ? endlessZeros(view, limit, tone).sort((a, b) => magnitude(a.at) - magnitude(b.at)).slice(0, 6) : [];
  const zeros = rootSentences([...marks, ...endless], 'zero', named, view.zerosWithin ? ' and further out' : '');
  if (!zeros.length) zeros.push(view.zerosWithin ? 'Zeros further out.' : view.zerosUnlisted ? '' : 'No zeros.');
  const parts = [...(poles.length ? poles : ['No poles.']), ...zeros];
  if (view.zerosUnlisted) parts.push('Some zeros are not shown.');
  if (dots.length) parts.push('Everlasting exponentials at ' + rootsText(dots.slice(0, 12)) + (dots.length > 12 ? ' and more.' : '.'));
  if (roc && tone !== 'input' && tone !== 'output') {
    const { lower, upper } = roc;
    const low = Number.isFinite(lower);
    const high = Number.isFinite(upper);
    parts.push(!low && !high ? 'Converges everywhere.'
      : 'Converges where σ is ' + (low && high ? 'between ' + numberText(lower) + ' and ' + numberText(upper)
        : low ? 'above ' + numberText(lower) : 'below ' + numberText(upper)) + '.');
  }
  return parts.filter(Boolean).join(' ');
}

export const converges = ({ roc }: PlaneView, re: number) => roc !== null && re > roc.lower && re < roc.upper;

// Geometry

export interface Frame {
  width: number;
  height: number;
  limit: number;
  /** Pixels for one unit of s. */
  scale: number;
  /** The origin of the s-plane in pixels. */
  x0: number;
  y0: number;
}

/** Share of the width left of the jω axis. Poles need room on the left. Without them the decay on the right matters more. */
export const axisShare = ({ poles, at }: PlaneView) => at && !poles.length ? 0.4 : 0.62;

/** The same scale on both axes. The jω axis stands off the middle where the box is wide enough. */
export function frameOf(width: number, height: number, limit: number, share = 0.62): Frame {
  const pad = Math.min(14, Math.min(width, height) / 9);
  const reach = Math.max(1, Math.min(width, height) / 2 - pad);
  const room = Math.min(width / 2, reach + pad);
  const x0 = Math.max(room, Math.min(width - room, share * width));
  return { width, height, limit, scale: reach / limit, x0, y0: height / 2 };
}

/** The largest of 1, 2 or 5 times a power of ten that does not pass the value. */
export function niceStep(value: number): number {
  const decade = 10 ** Math.floor(Math.log10(value));
  const lead = value / decade;
  return Number(((lead >= 5 ? 5 : lead >= 2 ? 2 : 1) * decade).toPrecision(3));
}
/** Rounds to a multiple of the step without leaving digits such as 0.30000000000000004. */
export const snapTo = (value: number, step: number) => Number((Math.round(value / step) * step).toPrecision(12)) + 0;

/** A limit that shows every root, or null when there is nothing away from the origin. */
export function fitLimit({ poles, zeros, dots }: PlaneView): number | null {
  const all = [...poles.map(({ at }) => at), ...zeros, ...dots.slice(0, 12)];
  const largest = all.reduce((most, { re, im }) => Math.max(most, Math.abs(re), Math.abs(im)), 0);
  return largest > 0 && Number.isFinite(largest) ? 1.25 * largest : null;
}

export interface Hidden {
  /** Marks outside the picture. */
  far: Mark[];
  arrow: '←' | '→' | '↑' | '↓' | '↕';
  /** Different marks that fall together at the origin. */
  crowd: Mark[];
}

export function hiddenMarks(marks: readonly Mark[], { width, height, scale, x0, y0 }: Frame): Hidden {
  const sides = { left: 0, right: 0, up: 0, down: 0 };
  const far = marks.filter(({ at, count }) => {
    const x = x0 + at.re * scale;
    const y = y0 - at.im * scale;
    if (x < 0) sides.left += count;
    else if (x > width) sides.right += count;
    else if (y < 0) sides.up += count;
    else if (y > height) sides.down += count;
    else return false;
    return true;
  });
  const most = Math.max(sides.left, sides.right, sides.up + sides.down);
  const arrow = most === sides.left ? '←' : most === sides.right ? '→' : sides.up && sides.down ? '↕' : sides.up ? '↑' : '↓';
  const close = marks.filter(({ at }) => magnitude(at) * scale < 7);
  return { far, arrow, crowd: close.length > 1 ? close : [] };
}

// Room for text

export interface Point {
  x: number;
  y: number;
}
export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
export const boxAround = ({ x, y }: Point, halfWidth: number, halfHeight: number): Box =>
  ({ left: x - halfWidth, right: x + halfWidth, top: y - halfHeight, bottom: y + halfHeight });
const meet = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** True when a straight line passes through the box. */
export function crosses({ left, right, top, bottom }: Box, a: Point, b: Point): boolean {
  let [from, to] = [0, 1];
  for (const [start, move, low, high] of [[a.x, b.x - a.x, left, right], [a.y, b.y - a.y, top, bottom]]) {
    if (Math.abs(move) < 1e-9) {
      if (start < low || start > high) return false;
      continue;
    }
    const [p, q] = [(low - start) / move, (high - start) / move];
    from = Math.max(from, Math.min(p, q));
    to = Math.min(to, Math.max(p, q));
  }
  return from <= to;
}

/** Keeps track of what is taken, so that no text lands on a mark, a line or another text. */
export class Room {
  private readonly boxes: Box[] = [];
  private readonly lines: (readonly [Point, Point])[] = [];
  private readonly inside: Box;
  constructor(inside: Box) { this.inside = inside; }

  take(box: Box) { this.boxes.push(box); }
  draw(from: Point, to: Point) { this.lines.push([from, to]); }
  free(box: Box): boolean {
    const { left, right, top, bottom } = this.inside;
    return box.left >= left && box.right <= right && box.top >= top && box.bottom <= bottom
      && !this.boxes.some((other) => meet(box, other)) && !this.lines.some(([a, b]) => crosses(box, a, b));
  }
  /** Takes the first free place, if there is one. */
  claim(boxes: readonly Box[]): Box | null {
    const box = boxes.find((each) => this.free(each));
    if (box) this.take(box);
    return box ?? null;
  }
}

/** Places for a label beside a line, on both sides and at a few points along it. */
export function besideLine(from: Point, to: Point, halfWidth: number, halfHeight: number): Box[] {
  const length = Math.max(1e-9, Math.hypot(to.x - from.x, to.y - from.y));
  const [nx, ny] = [-(to.y - from.y) / length, (to.x - from.x) / length];
  const gap = Math.abs(nx) * halfWidth + Math.abs(ny) * halfHeight + 3;
  return [0.5, 0.4, 0.6, 0.3, 0.7].flatMap((part) => [1, -1].map((side) => boxAround({
    x: from.x + (to.x - from.x) * part + side * nx * gap, y: from.y + (to.y - from.y) * part + side * ny * gap,
  }, halfWidth, halfHeight)));
}
