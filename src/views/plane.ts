/** The flat map of poles and zeros. */
import { axisTicks, numberText, rootsText, rootText } from '../entry/format';
import type { Tick } from '../entry/format';
import { magnitude } from '../math/complex';
import type { Complex } from '../math/complex';
import type { PlaneView, Tone } from '../model';
import { css, fitCanvas, hatch, lineAt, px, readPaints, symbolOf, textAt, watchTheme } from './plane-paint';
import type { Paints } from './plane-paint';
import { Relief, traceContours } from './plane-relief';
import {
  axisShare, besideLine, boxAround, conjugate, converges, countText, endlessZeros, fitLimit, frameOf, hiddenMarks, isReal, marksOf, near,
  nearestIndex, niceStep, planeSummary, Room, snapTo,
} from './plane-roots';
import type { Box, Mark, Point, RootKind } from './plane-roots';

export interface PlaneState {
  view: PlaneView;
  /** Largest |ω| in view. */
  limit: number;
  probe: number;
  vectors: boolean;
  editable: boolean;
  adding: RootKind | null;
  /** The next click on a root removes it. */
  removing: boolean;
}

export interface PlaneOptions {
  name: string;
  tone: Tone;
  /** Always a positive frequency. */
  onProbe: (omega: number) => void;
  onLimit: (limit: number) => void;
  /** Runs on a double click. Without it the map asks for a limit that shows its own roots. */
  onFit?: () => void;
  onMove?: (kind: RootKind, index: number, to: Complex, done: boolean) => void;
  /** A move ended where it began, so everything goes back to what it was. */
  onCancel?: () => void;
  onAdd?: (kind: RootKind, at: Complex) => void;
  onRemove?: (kind: RootKind, index: number) => void;
}

const placingHelp = 'Arrows move. Enter places. Escape cancels.';
const powers = ['', '', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'];

/** While a root is held on one map, every map keeps its scale. They would no longer line up otherwise. */
const steady = { holds: 0, maps: new Set<() => void>() };

/** The last wheel event anywhere, and the map that used it. */
const lastWheel = { watched: false, time: -Infinity, used: null as Element | null };
function watchWheel() {
  if (lastWheel.watched) return;
  lastWheel.watched = true;
  window.addEventListener('wheel', (event) => {
    lastWheel.time = event.timeStamp;
    lastWheel.used = event.defaultPrevented ? (event.target as Element).closest('.plane-marks') : null;
  }, { passive: true });
}

interface Hold {
  kind: RootKind;
  at: Complex;
  start: Complex;
  real: boolean;
  by: 'pointer' | 'key';
  /** A move has gone out. From then on the page knows which root it is, even while that root is cancelled. */
  sent: boolean;
}
interface Press {
  id: number;
  touch: boolean;
  start: Point;
  /** From the pointer to the middle of the mark. */
  offset: Point;
  on: { kind: 'root'; mark: Mark } | { kind: 'probe' } | { kind: 'empty' };
  moved: boolean;
  timer: number;
}
export function mountPlane(host: HTMLElement, options: PlaneOptions): {
  update(state: PlaneState): void;
  release(): void;
  shows(view: PlaneView, limit: number): boolean;
} {
  const box = document.createElement('div');
  box.className = 'plane-view';
  box.dataset.tone = options.tone;
  box.innerHTML = '<canvas class="plane-field" aria-hidden="true"></canvas>'
    + '<svg class="plane-marks" tabindex="0" role="group"><g aria-hidden="true"></g><g></g><g aria-hidden="true"></g></svg>'
    + '<div class="plane-notes"></div><div class="plane-menu" role="menu" hidden></div><span class="screen-reader" aria-live="polite"></span>';
  host.append(box);
  const canvas = box.querySelector('canvas')!;
  const svg = box.querySelector('svg')!;
  const [back, rootLayer, front] = svg.querySelectorAll('g');
  const notes = box.querySelector<HTMLElement>('.plane-notes')!;
  const menu = box.querySelector<HTMLElement>('.plane-menu')!;
  const spoken = box.querySelector<HTMLElement>('.screen-reader')!;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  let state: PlaneState | null = null;
  let marks: Mark[] = [];
  /** Zeros of a transform that has endlessly many, as far as the picture reaches. They only stand there. */
  let endless: Mark[] = [];
  let endlessKey: readonly unknown[] = [];
  let size = { width: 0, height: 0 };
  let frame = frameOf(1, 1, 1);
  let shownLimit = 0;
  let ease: { from: number; to: number; start: number } | null = null;
  let queued = false;
  let pending = 0;
  let hold: Hold | null = null;
  let press: Press | null = null;
  let hover: Mark | null = null;
  let overProbe = false;
  let movingProbe = false;
  let ghost: Complex | null = null;
  let paints: Paints | null = null;
  let fieldKey: readonly unknown[] = [];
  let lastField = -Infinity;
  let refine = 0;
  const touches = new Map<number, Point>();
  let pinch: { distance: number; limit: number } | null = null;
  let lastTap = { time: 0, x: 0, y: 0 };
  let removedAt = -Infinity;

  // Drawing

  /** Draws before this frame is painted, and only once however many changes arrive together. */
  function redraw() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; draw(); });
  }
  function nextFrame() {
    if (!pending) pending = requestAnimationFrame(() => { pending = 0; draw(); });
  }

  function limitNow(target: number): number {
    if (!shownLimit) return target;
    if (steady.holds) return shownLimit;
    const ratio = Math.max(target / shownLimit, shownLimit / target);
    // Glide only over a jump. Small steps come from a slider or a pinch, which already move by themselves.
    if (ease?.to !== target) ease = ratio > 1.45 && !calm.matches ? { from: shownLimit, to: target, start: performance.now() } : null;
    if (!ease) return target;
    const part = Math.min(1, (performance.now() - ease.start) / 260);
    if (part === 1) {
      ease = null;
      return target;
    }
    nextFrame();
    return ease.from * (ease.to / ease.from) ** (part * part * (3 - 2 * part));
  }

  function draw() {
    if (!state || !(state.limit > 0) || !Number.isFinite(state.limit) || size.width < 40 || size.height < 40) return;
    shownLimit = limitNow(state.limit);
    frame = frameOf(size.width, size.height, shownLimit, axisShare(state.view));
    findEndless(state.view);
    describe(state);
    drawField(state.view);
    drawBack(state);
    drawRoots(state);
    drawFront(state);
    drawNotes();
  }

  function findEndless(view: PlaneView) {
    const { width, scale, x0, y0 } = frame;
    const radius = Math.hypot(Math.max(x0, width - x0), y0) / scale;
    if (endlessKey[0] === view && endlessKey[1] === radius) return;
    endlessKey = [view, radius];
    endless = endlessZeros(view, radius, options.tone);
  }
  const everyMark = () => endless.length ? [...marks, ...endless] : marks;

  let described: readonly unknown[] = [];
  function describe({ view, limit, adding, removing, editable }: PlaneState) {
    const key = [view, limit, adding, removing, editable];
    if (key.every((value, i) => value === described[i])) return;
    described = key;
    svg.setAttribute('aria-label', options.name + '. ' + planeSummary(view, limit, options.tone));
    svg.setAttribute('aria-description', adding ? placingHelp : removing ? 'Tab reaches each root. Enter removes it. Escape cancels.'
      : 'Up and down arrows move the frequency. Plus and minus zoom. 0 fits.' + (editable ? ' Tab reaches each root.' : ''));
  }

  const xOf = (re: number) => frame.x0 + re * frame.scale;
  const yOf = (im: number) => frame.y0 - im * frame.scale;
  const placeOf = ({ re, im }: Complex): Point => ({ x: xOf(re), y: yOf(im) });
  const inView = ({ x, y }: Point) => x >= 0 && x <= frame.width && y >= 0 && y <= frame.height;
  const large = () => Math.min(frame.width, frame.height) >= 380;
  const arm = () => Math.max(4.5, Math.min(7.5, Math.min(frame.width, frame.height) / 46));

  /** |H(s)| as a line for each 10 dB, only for the system. */
  function drawField(view: PlaneView, fine = false) {
    const shown = options.tone === 'system' && view.at !== null;
    canvas.hidden = !shown;
    if (!shown) return;
    paints ??= readPaints(canvas);
    const { width, height, limit, scale, x0, y0 } = frame;
    const began = performance.now();
    const moving = !fine && began - lastField < 140;
    const key = [view, width, height, limit, paints];
    if (!fine && key.every((value, i) => value === fieldKey[i])) return;
    fieldKey = key;
    lastField = began;
    clearTimeout(refine);
    // Draw with less detail while something moves, then once more when it rests.
    if (moving) refine = window.setTimeout(() => drawField(view, true), 170);
    const reach = scale * limit;
    const relief = new Relief(view, limit, { left: x0 / reach, right: (width - x0) / reach, up: y0 / reach }, moving ? 5000 : 14000);
    const step = Math.max(2, Math.sqrt(width * height / (moving ? 18000 : 60000)));
    const columns = Math.ceil(width / step) + 1;
    const rows = Math.ceil(height / step) + 1;
    const values = new Float32Array(columns * rows);
    for (let j = 0; j < rows; j += 1) {
      const v = (y0 - j * step) / reach;
      for (let i = 0; i < columns; i += 1) {
        values[j * columns + i] = relief.level((i * step - x0) / reach, v, 1e-6);
      }
    }
    const lines = new Path2D();
    traceContours(values, columns, rows, relief.reference, (x1, y1, x2, y2) => {
      lines.moveTo(x1 * step, y1 * step);
      lines.lineTo(x2 * step, y2 * step);
    });
    const context = fitCanvas(canvas, width, height);
    context.lineWidth = 1;
    // The lines lose their color where the transform does not converge.
    const [from, to] = rocSpan(view);
    for (const [left, right, color] of [[0, from, paints.quiet], [from, to, paints.tone], [to, width, paints.quiet]] as const) {
      if (right <= left) continue;
      context.save();
      context.beginPath();
      context.rect(left, 0, right - left, height);
      context.clip();
      context.strokeStyle = css(color, 0.5);
      context.stroke(lines);
      context.restore();
    }
  }

  /** The region of convergence in pixels, cut to the picture. */
  function rocSpan({ roc }: PlaneView): [number, number] {
    if (!roc) return [frame.width, frame.width];
    const clip = (x: number) => Math.max(0, Math.min(frame.width, x));
    return [clip(xOf(roc.lower)), clip(xOf(roc.upper))];
  }

  function drawBack({ view, probe, vectors }: PlaneState) {
    const { width, height, limit, scale, x0, y0 } = frame;
    // Only the system shows where its transform converges, since that tells whether it is stable.
    const region = options.tone === 'system';
    const [from, to] = rocSpan(view);
    let html = '';
    if (region && to > from) html += '<path class="plane-roc" d="' + hatch(from, to, height) + '"/>';
    const sigmas = axisTicks((16 - x0) / scale, (width - 26 - x0) / scale, width < 240 ? 3 : 5).filter(({ value }) => value);
    const omegas = axisTicks((22 - y0) / scale, (y0 - 22) / scale, height < 180 ? 3 : 5).filter(({ value }) => value);
    html += '<path class="plane-grid" d="' + gridLines(sigmas, omegas) + '"/>';
    if (region && view.roc) {
      const edges = [view.roc.lower, view.roc.upper].map(xOf).filter((x) => x > 0 && x < width && Math.abs(x - x0) > 1);
      html += '<path class="plane-edge" d="' + edges.map((x) => lineAt(x, 0, x, height)).join('') + '"/>';
    }
    html += '<path class="plane-axis" d="' + lineAt(0, y0, width, y0) + '"/>'
      + '<path class="plane-axis plane-omega" data-inside="' + (!region || (view.roc ? converges(view, 0) : '')) + '" d="' + lineAt(x0, 0, x0, height) + '"/>';
    const big = large();
    const text = (words: string, x: number, y: number): Box => boxAround({ x, y: y - 4 }, words.length * (big ? 3.7 : 3.1), big ? 6 : 5);
    html += textAt(x0 + 9, big ? 16 : 12, 'jω', 'plane-name', 'start') + textAt(width - 6, y0 - 6, 'σ', 'plane-name', 'end');

    // A number right beside a cross reads as a count, so numbers keep a distance from marks and lengths only avoid them.
    const inside = { left: 1, right: width - 1, top: 1, bottom: height - 1 };
    const [numbers, lengths] = [new Room(inside), new Room(inside)];
    const both = [numbers, lengths];
    // The page puts the name and a button into the upper corners.
    const fixed = [{ left: 0, right: 62, top: 0, bottom: 27 }, { left: width - 35, right: width, top: 0, bottom: 33 }, text('jω', x0 + 16, 13), text('σ', width - 9, y0 - 6)];
    if (beyond(probe)) fixed.push(beyondBox(probe));
    for (const mark of everyMark()) {
      const place = placeOf(mark.at);
      if (!inView(place)) continue;
      numbers.take(boxAround(place, 13, 9));
      lengths.take(boxAround(place, arm() + 2, arm() + 2));
      if (mark.count > 1) fixed.push(boxAround({ x: place.x + (countOnLeft(place) ? -1 : 1) * (arm() + 12), y: place.y - arm() - 4 }, 9, 5));
    }
    for (const taken of fixed) for (const each of both) each.take(taken);
    for (const { value, label } of omegas) {
      const y = yOf(value) + 4;
      const half = label.length * (big ? 3.7 : 3.1);
      const spots = [x0 + 9 + half, x0 - 9 - half, x0 + 20 + half].map((x) => text(label, x, y));
      const spot = numbers.claim(spots);
      if (!spot) continue;
      lengths.take(spot);
      html += textAt((spot.left + spot.right) / 2, y, label, 'plane-text');
    }
    for (const { value, label } of sigmas) {
      const [x, y] = [xOf(value), y0 + (big ? 18 : 15.5)];
      if (!lengths.claim([text(label, x, y)])) continue;
      html += textAt(x, y, label, 'plane-text');
    }
    if (vectors) {
      lengths.draw({ x: x0, y: 0 }, { x: x0, y: height });
      lengths.draw({ x: 0, y: y0 }, { x: width, y: y0 });
      html += vectorsTo({ x: x0, y: yOf(probe) }, probe, lengths);
    }
    back.innerHTML = html;
  }

  /** Squares where the two axes allow it, so that the equal scale shows. */
  function gridLines(sigmas: readonly Tick[], omegas: readonly Tick[]): string {
    const { width, height } = frame;
    const spacing = (ticks: readonly Tick[]) => ticks.length > 1 ? Math.min(...ticks.slice(1).map(({ value }, i) => value - ticks[i].value)) : 0;
    const smallest = Math.min(...omegas.map(({ value }) => Math.abs(value)));
    const every = spacing(sigmas) / smallest;
    const lines = omegas.map(({ value }) => lineAt(0, yOf(value), width, yOf(value)));
    if (every < 100 && Math.abs(every - Math.round(every)) < 1e-6) {
      const first = Math.ceil((0 - frame.x0) / frame.scale / smallest);
      const last = Math.floor((width - frame.x0) / frame.scale / smallest);
      for (let i = first; i <= last; i += 1) if (i) lines.push(lineAt(xOf(i * smallest), 0, xOf(i * smallest), height));
    } else lines.push(...sigmas.map(({ value }) => lineAt(xOf(value), 0, xOf(value), height)));
    return lines.join('');
  }

  function vectorsTo(tip: Point, probe: number, room: Room): string {
    let html = '';
    const roomy = marks.length <= 4 && frame.width >= 220;
    const angles = marks.length <= 4 && Math.min(frame.width, frame.height) >= 210;
    for (const { at } of marks) room.draw(placeOf(at), tip);
    room.take(boxAround(tip, 7, 7));
    for (const { kind, at, count, origin } of marks) {
      const from = placeOf(at);
      const reach = Math.hypot(tip.x - from.x, tip.y - from.y);
      html += '<path class="plane-vector" data-kind="' + kind + '" data-origin="' + (origin ?? 'unknown') + '" d="' + lineAt(from.x, from.y, tip.x, tip.y) + '"/>';
      if (angles && reach > 60 && inView(from)) html += angleArc(from, tip, origin, room);
      if (!roomy || reach < 34 || !inView(tip)) continue;
      const length = numberText(Math.hypot(at.re, probe - at.im));
      const text = count > 1 ? '(' + length + ')' + (powers[count] ?? '') : length;
      const size = large() ? [3.9, 6] : [3.3, 5];
      const spot = room.claim(besideLine(from, tip, text.length * size[0], size[1]));
      if (spot) html += textAt((spot.left + spot.right) / 2, (spot.top + spot.bottom) / 2 + 4, text, 'plane-length');
    }
    return html;
  }

  /** The angle of a vector from the direction of +σ. */
  function angleArc(from: Point, tip: Point, origin: Mark['origin'], room: Room): string {
    const radius = large() ? 24 : 17;
    const angle = Math.atan2(from.y - tip.y, tip.x - from.x);
    if (Math.abs(angle) < 0.1) return '';
    const end = { x: from.x + radius * Math.cos(angle), y: from.y - radius * Math.sin(angle) };
    const half = angle / 2;
    const words = numberText(angle * 180 / Math.PI) + '°';
    const middle = { x: from.x + (radius + 9) * Math.cos(half) + words.length * 3.7, y: from.y - (radius + 9) * Math.sin(half) };
    const degrees = large() && room.claim([boxAround(middle, words.length * 3.7, 6)]) ? textAt(middle.x, middle.y + 4, words, 'plane-text') : '';
    return degrees + '<path class="plane-angle" data-origin="' + (origin ?? 'unknown') + '" d="M' + px(from.x) + ' ' + px(from.y) + 'h' + (radius + 5)
      + 'M' + px(from.x + radius) + ' ' + px(from.y) + 'A' + radius + ' ' + radius + ' 0 0 ' + (angle > 0 ? 0 : 1) + ' ' + px(end.x) + ' ' + px(end.y) + '"/>';
  }

  interface Node {
    element: SVGGElement;
    look: string;
    mark: Mark;
  }
  const nodes: Node[] = [];

  function drawRoots({ editable, adding, removing }: PlaneState) {
    const visible = everyMark().filter(({ at }) => inView(placeOf(at)));
    const focused = nodes.findIndex(({ element }) => element === document.activeElement);
    if (focused >= 0) {
      // Keep the focused element on its own root when the order changes.
      const target = hold ?? { kind: nodes[focused].mark.kind, at: nodes[focused].mark.at };
      const same = visible.filter(({ kind }) => kind === target.kind);
      const nearest = same[nearestIndex(same.map(({ at }) => at), target.at)];
      const wanted = nearest ? visible.indexOf(stopOf(nearest)) : -1;
      if (wanted >= 0 && wanted !== focused) {
        while (nodes.length <= wanted) nodes.push(newNode(visible[wanted]));
        [nodes[focused], nodes[wanted]] = [nodes[wanted], nodes[focused]];
      }
    }
    while (nodes.length < visible.length) nodes.push(newNode(visible[nodes.length]));
    for (const { element } of nodes.splice(visible.length)) {
      const lost = element === document.activeElement;
      element.remove();
      if (lost) svg.focus({ preventScroll: true });
    }
    const reach = arm();
    visible.forEach((mark, i) => {
      const node = nodes[i];
      node.mark = mark;
      const { kind, origin, count, at } = mark;
      const { x, y } = placeOf(at);
      const toLeft = countOnLeft({ x, y });
      const look = [kind, origin, count, px(reach), toLeft].join();
      if (look !== node.look) {
        node.look = look;
        node.element.innerHTML = '<circle class="plane-ring" r="11"/>' + symbolOf(kind, origin, reach)
          + (count > 1 ? textAt(toLeft ? -reach - 3 : reach + 3, -reach, '×' + count, 'plane-count', toLeft ? 'end' : 'start') : '');
      }
      const { element } = node;
      element.setAttribute('transform', 'translate(' + px(x) + ' ' + px(y) + ')');
      // A pair goes away together.
      const active = hold ? hold.kind === kind && near(hold.at, at, 1e-3) : hover === mark || (removing && hover !== null && mateOf(hover) === mark);
      element.toggleAttribute('data-active', active && editable && !adding);
      element.toggleAttribute('data-removing', active && removing);
      if (editable && mark.index >= 0 && stopOf(mark) === mark) {
        element.setAttribute('tabindex', '0');
        element.setAttribute('role', 'button');
        element.setAttribute('aria-description', removing ? 'Enter removes.' : 'Arrows move. Delete removes.');
        if (options.onRemove && !removing) element.setAttribute('aria-haspopup', 'menu');
        else element.removeAttribute('aria-haspopup');
        element.setAttribute('aria-label', (kind === 'pole' ? 'Pole' : 'Zero') + (count > 1 ? ' of order ' + count : '') + ' at '
          + readout(at));
      } else for (const name of ['tabindex', 'role', 'aria-haspopup', 'aria-label', 'aria-description']) element.removeAttribute(name);
    });
  }
  /** The right side of the jω axis belongs to its numbers. */
  const countOnLeft = ({ x, y }: Point) => (x > frame.x0 - 34 && x < frame.x0 - 4) || (Math.abs(x - frame.x0) <= 4 && Math.abs(y - frame.y0) > 9)
    || everyMark().map(({ at }) => placeOf(at)).some((other) => other.x - x > 3 && other.x - x < 30 && Math.abs(other.y - y) < 18);
  function newNode(mark: Mark): Node {
    const element = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    element.setAttribute('class', 'plane-root');
    rootLayer.append(element);
    return { element, look: '', mark };
  }
  const mateOf = ({ kind, at }: Mark) => isReal(at) ? undefined
    : everyMark().find((other) => other.kind === kind && near(other.at, conjugate(at)));
  /** The two of a pair move together, so the upper one takes the focus for both. */
  const stopOf = (mark: Mark) => mark.at.im < 0 ? mateOf(mark) ?? mark : mark;

  function drawFront({ view, probe, adding, removing }: PlaneState) {
    let html = '';
    for (const at of view.dots) {
      const { x, y } = placeOf(at);
      if (inView({ x, y })) html += '<path class="plane-dot" d="M' + px(x) + ' ' + px(y - 4.6) + 'l4.6 4.6l-4.6 4.6l-4.6-4.6z"/>';
    }
    const tip = { x: frame.x0, y: yOf(probe) };
    if (inView(tip)) {
      // A ring leaves a root on the axis in sight.
      const covers = [...everyMark().map(({ at }) => at), ...view.dots].some((at) => apart(placeOf(at), tip) < 3);
      html += '<circle class="' + (covers ? 'plane-probe-ring' : 'plane-probe') + '" data-active="' + (movingProbe || overProbe)
        + '" cx="' + px(tip.x) + '" cy="' + px(tip.y) + '" r="' + (covers ? 8.5 : 4.4) + '"/>';
      if (movingProbe) html += bubble(tip, 'ω = ' + numberText(probe));
    } else html += beyondArrow(probe);
    for (const mark of hiddenMarks(marks, frame).far) html += chevron(mark);
    if (adding && ghost) {
      const places = ghost.im ? [ghost, conjugate(ghost)] : [ghost];
      html += places.map((at) => {
        const { x, y } = placeOf(at);
        return '<g class="plane-ghost" transform="translate(' + px(x) + ' ' + px(y) + ')">' + symbolOf(adding, options.tone === 'input' ? 'input' : 'system', arm()) + '</g>';
      }).join('') + bubble(placeOf(ghost), rootsText(places));
    }
    const read = hold ? hold.at : hover && !press ? hover.at : focusedMark()?.at;
    // Step past the count of a repeated root.
    const gap = read && marks.some(({ at, count }) => count > 1 && near(at, read, 1e-3)) ? 30 : 12;
    if (read && !movingProbe && !adding) html += bubble(placeOf(read), hold ? rootText(read) : removing && hover ? removal(hover) : readout(read), gap);
    front.innerHTML = html;
    svg.dataset.cursor = adding ? 'add' : removing ? hover ? 'remove' : '' : hold ? 'drag' : movingProbe || overProbe ? 'probe' : hover && canMove(hover) ? 'grab' : '';
  }
  const focusedMark = () => nodes.find(({ element }) => element === document.activeElement && element.matches(':focus-visible'))?.mark;
  function readout(at: Complex): string {
    const mate = conjugate(at);
    return rootsText(!isReal(at) && everyMark().some((mark) => near(mark.at, mate)) ? [at, mate] : [at]);
  }

  /** True when the probe has left the picture at one end of the jω axis. */
  const beyond = (probe: number) => !inView({ x: frame.x0, y: yOf(probe) });
  const beyondText = (probe: number) => 'ω = ' + numberText(probe);
  const beyondBox = (probe: number): Box => {
    const width = beyondText(probe).length * (large() ? 7.4 : 6.2);
    return boxAround({ x: frame.x0 - 11 - width / 2, y: probe > 0 ? 9 : frame.height - 9 }, width / 2, 6);
  };
  function beyondArrow(probe: number): string {
    const { bottom, right } = beyondBox(probe);
    return '<path class="plane-chevron plane-chevron-probe" transform="translate(' + px(frame.x0) + ' ' + px(probe > 0 ? 5 : frame.height - 5)
      + ') rotate(' + (probe > 0 ? -90 : 90) + ')" d="M-6-5L1 0L-6 5"/>' + textAt(right, bottom - 2, beyondText(probe), 'plane-length', 'end');
  }

  /** A short text beside a mark, kept inside the picture and away from the finger. */
  function bubble({ x, y }: Point, text: string, gap = 12): string {
    const room = 7 * text.length + 14;
    const right = x + gap + room < frame.width;
    const high = Math.min(frame.height - 6, Math.max(14, y - 9));
    return textAt(right ? x + gap : Math.max(room, x - gap), high, text, 'plane-bubble', right ? 'start' : 'end');
  }

  /** A small arrowhead at the edge, where the line from the origin to a far root leaves the picture. */
  function chevron({ at, origin }: Mark): string {
    const { width, height, x0, y0 } = frame;
    const size = magnitude(at);
    const [dx, dy] = [at.re / size, -at.im / size];
    const edge = 5;
    const reach = Math.min(dx > 0 ? (width - edge - x0) / dx : dx < 0 ? (edge - x0) / dx : Infinity,
      dy > 0 ? (height - edge - y0) / dy : dy < 0 ? (edge - y0) / dy : Infinity);
    const angle = Math.atan2(dy, dx) * 180 / Math.PI;
    return '<path class="plane-chevron" data-origin="' + (origin ?? 'unknown') + '" transform="translate(' + px(x0 + dx * reach) + ' ' + px(y0 + dy * reach)
      + ') rotate(' + px(angle) + ')" d="M-5-4.500L1 0L-5 4.500"/>';
  }

  let notesKey = '';
  function drawNotes() {
    const { far, arrow, crowd } = hiddenMarks(marks, frame);
    const shownDots = state!.view.dots.some((at) => inView(placeOf(at)));
    const lost = state!.view.dots.length && !shownDots ? state!.view.dots.length : 0;
    const farText = far.length ? countText(far) + ' beyond the view' : lost ? 'Frequencies beyond the view' : '';
    const crowdText = crowd.length ? countText(crowd) + ' crowd the origin' : '';
    const side = far.length ? arrow : '↕';
    const key = [farText, side, crowdText].join('|');
    if (key === notesKey) return;
    notesKey = key;
    notes.replaceChildren();
    if (farText) {
      const label = side === '→' ? farText + ' →' : side + ' ' + farText;
      note(label, 'Zoom out to show them', side === '→', () => {
        const wanted = fitLimit(state!.view);
        if (wanted) options.onLimit(wanted);
      });
    }
    if (crowdText) {
      note(crowdText, 'Zoom in to separate them', false, () => {
        const largest = Math.max(...hiddenMarks(marks, frame).crowd.map(({ at }) => magnitude(at)));
        if (largest > 0) options.onLimit(2 * largest);
      });
    }
  }
  function note(text: string, title: string, atEnd: boolean, act: () => void) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.title = title;
    if (atEnd) button.className = 'plane-note-end';
    button.addEventListener('click', act);
    notes.append(button);
  }

  // Moving a root

  function rootsOf(kind: RootKind): Complex[] {
    if (!state) return [];
    return kind === 'pole' ? state.view.poles.map(({ at }) => at) : [...state.view.zeros];
  }
  function take(mark: Mark, by: Hold['by']) {
    hold = { kind: mark.kind, at: mark.at, start: mark.at, real: isReal(mark.at) && mark.count < 2, by, sent: false };
    steady.holds += 1;
  }
  function send(to: Complex, done: boolean) {
    if (!hold) return;
    // The order can change after each update, so look for the root where it was last.
    const index = nearestIndex(rootsOf(hold.kind), hold.at);
    const same = to.re === hold.at.re && to.im === hold.at.im;
    hold.at = to;
    if ((index >= 0 || hold.sent) && (done || !same)) {
      hold.sent = true;
      options.onMove?.(hold.kind, index, to, done);
    }
    redraw();
  }
  function letGo(to?: Complex) {
    if (!hold) return;
    const at = to ?? hold.at;
    if (options.onCancel && at.re === hold.start.re && at.im === hold.start.im) options.onCancel();
    else send(at, true);
    drop();
  }
  /** Ends a hold without a word to the page. */
  function drop() {
    if (!hold) return;
    hold = null;
    steady.holds -= 1;
    // Every map may now take up the scale that waited.
    for (const wake of steady.maps) wake();
  }

  /** The value under a point, in round numbers that are about one pixel apart. */
  function valueAt({ x, y }: Point, real: boolean): Complex {
    const step = niceStep(1.2 / frame.scale);
    const clip = (value: number, high: number) => Math.max(3, Math.min(high - 3, value));
    const [dx, dy] = [clip(x, frame.width) - frame.x0, frame.y0 - clip(y, frame.height)];
    return {
      re: Math.abs(dx) < 2.5 ? 0 : snapTo(dx / frame.scale, step),
      // The two of a pair meet on the real axis.
      im: real || Math.abs(dy) < 4 ? 0 : snapTo(dy / frame.scale, step),
    };
  }
  function ghostAt(at: Point, kind: RootKind): Complex {
    const twin = marks.find((mark) => mark.kind === kind && apart(placeOf(mark.at), at) < 6);
    return twin ? twin.at : valueAt(at, false);
  }

  const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  function pointOf(event: { clientX: number; clientY: number }): Point {
    const { left, top } = svg.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  }
  function markAt(point: Point, reach: number, among = marks): Mark | null {
    let best: Mark | null = null;
    let least = reach;
    for (const mark of among) {
      const away = apart(placeOf(mark.at), point);
      if (away < least) [best, least] = [mark, away];
    }
    return best;
  }
  function onProbeDot(point: Point, reach: number): boolean {
    return state !== null && apart({ x: frame.x0, y: yOf(state.probe) }, point) < reach;
  }
  function grabbed(point: Point, touch: boolean): Press['on'] {
    const reach = touch ? 24 : 11;
    const mark = state?.editable ? markAt(point, reach) : null;
    if (state?.removing) return mark && canMove(mark) ? { kind: 'root', mark } : { kind: 'empty' };
    if (mark) {
      // Where both are in reach, the closer one wins.
      const toProbe = apart({ x: frame.x0, y: yOf(state!.probe) }, point);
      if (toProbe >= reach || apart(placeOf(mark.at), point) <= toProbe + 2) return { kind: 'root', mark };
    }
    // A finger along the axis scrolls the page, so on touch only the dot itself can be dragged.
    if (onProbeDot(point, touch ? 26 : 13) || (!touch && Math.abs(point.x - frame.x0) < 6)) return { kind: 'probe' };
    return { kind: 'empty' };
  }
  function sendProbe({ y }: Point, mirror: boolean) {
    const omega = (frame.y0 - Math.max(2, Math.min(frame.height - 2, y))) / frame.scale;
    const least = 0.5 / frame.scale;
    options.onProbe(Math.max(least, mirror ? Math.abs(omega) : omega));
  }
  function focusMark(mark: Mark) {
    const node = nodes.find((each) => each.mark === stopOf(mark));
    (node?.element ?? svg).focus({ preventScroll: true });
  }

  // Focus is set by hand, because the marks are found by distance and not by their own shapes.
  svg.addEventListener('mousedown', (event) => event.preventDefault());
  /** Close enough to a root to mean it. Farther out a finger can also be scrolling past. */
  const squarely = 14;
  const lands = (on: Press['on'], point: Point) => on.kind === 'probe' || (on.kind === 'root' && apart(placeOf(on.mark.at), point) <= squarely);
  svg.addEventListener('touchstart', (event) => {
    const point = pointOf(event.touches[0]);
    // Let the page scroll unless the finger lands on something that moves.
    if (event.touches.length > 1 || state?.adding || lands(grabbed(point, true), point)) event.preventDefault();
  }, { passive: false });

  svg.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !state) return;
    closeMenu();
    const point = pointOf(event);
    const touch = event.pointerType !== 'mouse';
    if (event.pointerType === 'touch') touches.set(event.pointerId, point);
    if (touches.size === 2) {
      startPinch();
      return;
    }
    if (press || touches.size > 2) return;
    const on: Press['on'] = state.adding ? { kind: 'empty' } : grabbed(point, touch);
    const middle = on.kind === 'root' ? placeOf(on.mark.at) : on.kind === 'probe' && onProbeDot(point, 26) ? { x: frame.x0, y: yOf(state.probe) } : point;
    press = { id: event.pointerId, touch, start: point, offset: { x: middle.x - point.x, y: middle.y - point.y }, on, moved: false, timer: 0 };
    if (on.kind === 'root') focusMark(on.mark);
    else svg.focus({ preventScroll: true });
    if (on.kind !== 'empty' || state.adding) svg.setPointerCapture(event.pointerId);
    if (state.adding) ghost = ghostAt(point, state.adding);
    if (on.kind === 'root' && touch && options.onRemove && !state.removing) {
      const { mark } = on;
      press.timer = window.setTimeout(() => {
        press = null;
        letGo();
        openMenu(mark);
      }, 550);
    }
    if (on.kind === 'probe') {
      movingProbe = true;
      if (!onProbeDot(point, 26)) sendProbe(point, true);
    }
    hover = null;
    redraw();
  });

  svg.addEventListener('pointermove', (event) => {
    if (!state) return;
    const point = pointOf(event);
    if (touches.has(event.pointerId)) touches.set(event.pointerId, point);
    if (pinch) {
      movePinch();
      return;
    }
    if (!press || press.id !== event.pointerId) {
      if (!press && event.pointerType !== 'touch') hoverAt(point);
      return;
    }
    if (state.adding) {
      ghost = ghostAt(point, state.adding);
      redraw();
    }
    if (!press.moved) {
      if (apart(point, press.start) < (press.touch ? 6 : 3)) return;
      press.moved = true;
      clearTimeout(press.timer);
      const [across, along] = [Math.abs(point.x - press.start.x), Math.abs(point.y - press.start.y)];
      if (event.pointerType === 'touch' && along > across && !state.adding && !lands(press.on, press.start)) press.on = { kind: 'empty' };
      if (press.on.kind === 'root' && !state.removing) take(press.on.mark, 'pointer');
    }
    const target = { x: point.x + press.offset.x, y: point.y + press.offset.y };
    if (hold) send(apart(target, placeOf(hold.start)) < 1.5 ? hold.start : valueAt(target, hold.real), false);
    else if (press.on.kind === 'probe') sendProbe(target, false);
  });

  const canMove = (mark: Mark) => state!.editable && mark.index >= 0;
  function hoverAt(point: Point) {
    const adding = state!.adding;
    ghost = adding ? ghostAt(point, adding) : null;
    const on = grabbed(point, false);
    const next = adding ? null : state!.removing ? on.kind === 'root' ? on.mark : null : markAt(point, 11, everyMark());
    const probe = !adding && !(next && canMove(next)) && on.kind === 'probe';
    if (next === hover && probe === overProbe && !adding) return;
    hover = next;
    overProbe = probe;
    redraw();
  }
  svg.addEventListener('pointerleave', () => {
    if (press) return;
    hover = ghost = null;
    overProbe = false;
    redraw();
  });

  svg.addEventListener('pointerup', (event) => {
    touches.delete(event.pointerId);
    if (touches.size < 2) pinch = null;
    if (!press || press.id !== event.pointerId) return;
    const { touch, moved, on } = press;
    const point = pointOf(event);
    endPress();
    if (state?.adding && ghost) {
      const at = ghost;
      ghost = null;
      options.onAdd?.(state.adding, at);
    } else if (on.kind === 'root' && !moved) {
      if (state?.removing) removeMark(on.mark);
      else openMenu(on.mark);
    }
    else if (touch && !moved && on.kind === 'empty') {
      if (Math.abs(point.x - frame.x0) < 12) sendProbe(point, true);
      const now = performance.now();
      if (now - lastTap.time < 320 && apart(lastTap, point) < 24) fit();
      lastTap = { time: now, ...point };
    }
    redraw();
  });
  svg.addEventListener('pointercancel', (event) => {
    touches.delete(event.pointerId);
    pinch = null;
    ghost = null;
    // The browser took the finger for a scroll, so nothing was meant to move.
    if (press?.id === event.pointerId) {
      letGo(hold?.start);
      endPress();
    }
    redraw();
  });
  // The browser can take the pointer away, for instance when the map is hidden.
  svg.addEventListener('lostpointercapture', (event) => {
    if (press?.id !== event.pointerId) return;
    endPress();
    redraw();
  });
  function endPress() {
    clearTimeout(press?.timer);
    press = null;
    movingProbe = false;
    letGo();
  }

  // Zoom

  const mayZoom = () => steady.holds === 0 && state !== null;
  const zoomTo = (limit: number) => { if (Number.isFinite(limit) && limit > 1e-12 && limit < 1e18) options.onLimit(limit); };
  function fit() {
    if (options.onFit) options.onFit();
    else {
      const wanted = state && fitLimit(state.view);
      if (wanted) zoomTo(wanted);
    }
  }
  watchWheel();
  svg.addEventListener('wheel', (event) => {
    // A scroll that began elsewhere goes on past the map.
    const passing = event.timeStamp - lastWheel.time < 300 && lastWheel.used !== svg;
    // A plain wheel scrolls the page until the map has focus.
    if (!event.cancelable || !(event.ctrlKey || event.metaKey || (!passing && box.contains(document.activeElement)))) return;
    event.preventDefault();
    if (!mayZoom()) return;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 30 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 300 : 1;
    // Trackpads report a pinch as Ctrl with small steps.
    const exponent = event.deltaY * unit * (event.ctrlKey ? 0.01 : 0.0025);
    zoomTo(state!.limit * 2 ** Math.max(-0.4, Math.min(0.4, exponent)));
  }, { passive: false });
  svg.addEventListener('dblclick', (event) => {
    // The second click of a pair can fall where a root was a moment ago.
    if (performance.now() - removedAt < 600) return;
    if (!state?.adding && grabbed(pointOf(event), false).kind !== 'root') fit();
  });
  const spread = () => {
    const [a, b] = [...touches.values()];
    return Math.max(10, apart(a, b));
  };
  function startPinch() {
    endPress();
    ghost = null;
    pinch = { distance: spread(), limit: state!.limit };
  }
  function movePinch() {
    if (pinch && touches.size === 2 && mayZoom()) zoomTo(pinch.limit * pinch.distance / spread());
  }

  // Keyboard

  const directions: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
  svg.addEventListener('keydown', (event) => {
    if (!state || event.altKey || event.metaKey) return;
    const node = nodes.find(({ element }) => element === event.target);
    const direction = Object.hasOwn(directions, event.key) ? directions[event.key] : null;
    if (event.key === 'Escape' && hold) {
      letGo(hold.start);
      endPress();
      event.stopPropagation();
    } else if (event.ctrlKey) return;
    else if (state.adding && (direction || event.key === 'Enter')) steerGhost(state.adding, direction, event.shiftKey);
    else if (node && direction) steerRoot(node.mark, direction, event.shiftKey);
    else if (node && (event.key === 'Delete' || event.key === 'Backspace')) removeMark(node.mark);
    else if (node && state.removing && (event.key === 'Enter' || event.key === ' ')) removeMark(node.mark);
    else if (node && (event.key === 'Enter' || event.key === ' ' || event.key === 'ContextMenu')) openMenu(node.mark);
    else if (direction && direction[1]) {
      const omega = Math.max(0.5 / frame.scale, state.probe + direction[1] * keyStep() * (event.shiftKey ? 5 : 1));
      options.onProbe(omega);
      spoken.textContent = 'ω = ' + numberText(omega);
    }
    else if (event.key === '+' || event.key === '=') zoomTo(state.limit / 1.25);
    else if (event.key === '-' || event.key === '_') zoomTo(state.limit * 1.25);
    else if (event.key === '0' || event.key === 'Home') fit();
    else return;
    event.preventDefault();
  });
  const keyStep = () => niceStep(shownLimit / 50);
  function steerRoot(mark: Mark, [dx, dy]: readonly [number, number], fast: boolean) {
    if (!options.onMove) return;
    if (!hold) take(mark, 'key');
    const { at, real } = hold!;
    const step = keyStep();
    const by = step * (fast ? 10 : 1);
    const to = { re: dx ? snapTo(at.re + dx * by, step) : at.re, im: dy && !real ? snapTo(at.im + dy * by, step) : at.im };
    send(to, false);
    spoken.textContent = readout(to);
  }
  /** Starts a new root for the keyboard and says how to place it. */
  let welcomed = false;
  function welcome() {
    if (welcomed || !state?.adding || document.activeElement !== svg) return;
    welcomed = true;
    ghost ??= startingGhost();
    spoken.textContent = placingHelp + ' ' + rootText(ghost);
    redraw();
  }
  const startingGhost = (): Complex => ({ re: snapTo(-shownLimit / 2, keyStep()), im: 0 });
  function steerGhost(kind: RootKind, direction: readonly [number, number] | null, fast: boolean) {
    const step = keyStep();
    const at = ghost ?? startingGhost();
    if (!direction) {
      ghost = null;
      options.onAdd?.(kind, at);
      return;
    }
    const by = step * (fast ? 10 : 1);
    ghost = ghost ? { re: snapTo(at.re + direction[0] * by, step), im: snapTo(at.im + direction[1] * by, step) } : at;
    spoken.textContent = rootText(ghost);
    redraw();
  }
  svg.addEventListener('keyup', () => { if (hold?.by === 'key') letGo(); });
  svg.addEventListener('focusout', () => {
    if (hold?.by === 'key') letGo();
    redraw();
  });
  svg.addEventListener('focusin', () => {
    welcome();
    redraw();
  });

  // Removal

  function removeMark({ kind, at }: Mark) {
    closeMenu();
    const index = nearestIndex(rootsOf(kind), at);
    if (index < 0 || !options.onRemove) return;
    removedAt = performance.now();
    hover = null;
    options.onRemove(kind, index);
    spoken.textContent = (kind === 'pole' ? 'Pole' : 'Zero') + ' removed';
  }
  const removal = (mark: Mark) => 'Remove ' + mark.kind + (mateOf(mark) ? ' pair' : '');
  let menuMark: Mark | null = null;
  function openMenu(mark: Mark) {
    if (!options.onRemove || !state?.editable) return;
    menuMark = mark;
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.textContent = removal(mark);
    button.addEventListener('click', () => {
      removeMark(mark);
      svg.focus({ preventScroll: true });
    });
    menu.replaceChildren(button);
    menu.hidden = false;
    const { x, y } = placeOf(mark.at);
    menu.style.left = Math.max(4, Math.min(frame.width - menu.offsetWidth - 4, x + 12)) + 'px';
    menu.style.top = Math.max(4, Math.min(frame.height - menu.offsetHeight - 4, y - menu.offsetHeight / 2)) + 'px';
    button.focus({ preventScroll: true });
  }
  function closeMenu() {
    menu.hidden = true;
  }
  menu.addEventListener('keydown', (event) => {
    const remove = event.key === 'Delete' || event.key === 'Backspace';
    if (event.key !== 'Escape' && event.key !== 'Tab' && !remove) return;
    closeMenu();
    if (remove && menuMark) removeMark(menuMark);
    // Go back to the root, so that its keys work next.
    const root = remove || !menuMark ? undefined : nodes.find(({ mark }) => mark === stopOf(menuMark!))?.element;
    (root ?? svg).focus({ preventScroll: true });
    event.stopPropagation();
    event.preventDefault();
  });
  menu.addEventListener('focusout', (event) => { if (!menu.contains(event.relatedTarget as Element | null)) closeMenu(); });
  svg.addEventListener('contextmenu', (event) => {
    if (!state?.editable || !options.onRemove) return;
    // A long press on touch also lands here on some browsers.
    const mark = markAt(pointOf(event), 24);
    if (!mark) return;
    event.preventDefault();
    if (press) endPress();
    openMenu(mark);
  });

  new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    size = { width, height };
    svg.setAttribute('viewBox', '0 0 ' + Math.max(1, width) + ' ' + Math.max(1, height));
    box.toggleAttribute('data-large', Math.min(width, height) >= 380);
    closeMenu();
    redraw();
  }).observe(box);
  watchTheme(() => {
    paints = null;
    nextFrame();
  });
  steady.maps.add(redraw);

  return {
    /** Lets go of a root when the entries change under it. */
    release() {
      if (!hold) return;
      drop();
      endPress();
    },
    /** Whether every root would be on a map of this scale. */
    shows(view, limit) {
      if (size.width < 40 || size.height < 40) return true;
      const { x0, y0, scale } = frameOf(size.width, size.height, limit, axisShare(view));
      const margin = 8;
      return [...view.poles.map(({ at }) => at), ...view.zeros].every(({ re, im }) => {
        const [x, y] = [x0 + re * scale, y0 - im * scale];
        return x >= margin && x <= size.width - margin && y >= margin && y <= size.height - margin;
      });
    },
    update(next) {
      if (state && (Object.keys(next) as (keyof PlaneState)[]).every((key) => next[key] === state![key])) return;
      if (next.view !== state?.view) {
        marks = marksOf(next.view, options.tone);
        hover = hover && !press ? marks.find(({ kind, at }) => kind === hover!.kind && near(at, hover!.at)) ?? null : null;
      }
      if (!next.adding) {
        ghost = null;
        welcomed = false;
      }
      if (!next.editable) closeMenu();
      state = next;
      welcome();
      redraw();
    },
  };
}
