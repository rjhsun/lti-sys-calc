/**
 * Complex spectra in 3D, with Re and Im around the ω axis. The input and the output share one camera and one scale for their curves.
 * The impulses of each plot fill the plot, and a label gives the size of one.
 */
import { axisTicks, numberText } from '../entry/format';
import { magnitude } from '../math/complex';
import type { SpectralLine, SpectrumView, Tone } from '../model';
import { sameOmega } from './frequency';
import { lineAt, px, textAt } from './plane-paint';
import { besideLine, boxAround, Room } from './plane-roots';
import { along, angles, around, between, projector, rough, trace, turned } from './spectrum-trace';
import type { SpectrumAngle, Trace, Turn, Vec3 } from './spectrum-trace';

export interface SpectraState {
  /** One for each host. Null where there is nothing to draw. */
  views: readonly (SpectrumView | null)[];
  /** Largest |ω| in view. */
  limit: number;
  probe: number;
}
export interface SpectraOptions {
  onProbe: (omega: number) => void;
  onLimit: (limit: number) => void;
  onFit: () => void;
  /** Null after the reader turns the spectra by hand. */
  onAngle: (angle: SpectrumAngle | null) => void;
}

export interface SpectrumHost {
  host: HTMLElement;
  name: string;
  tone: Tone;
  /** Space in the lower left corner that the page needs for its buttons. */
  corner: () => { width: number; height: number };
}

/** The largest value and the largest ω, in units of the scene. */
const [tall, wide] = [1.1, 1.78];
/** The length of the largest impulse. */
const longest = 1;

interface Spot {
  x: number;
  y: number;
}
function arrow(from: Spot, to: Spot, size: number): string {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const [dx, dy] = [(to.x - from.x) / length, (to.y - from.y) / length];
  const [x, y] = [to.x - dx * size, to.y - dy * size];
  const half = 0.43 * size;
  return 'M' + px(x - dy * half) + ' ' + px(y + dx * half) + 'L' + px(to.x) + ' ' + px(to.y) + 'L' + px(x + dy * half) + ' ' + px(y - dx * half) + 'Z';
}

export function mountSpectra(hosts: readonly SpectrumHost[], options: SpectraOptions):
  { update(state: SpectraState): void; setAngle(angle: SpectrumAngle): void } {
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let state: SpectraState | null = null;
  let camera = angles.angle;
  let turning: { from: Turn; to: Turn; start: number } | null = null;
  let traces: (Trace | null)[] = [];
  /** The value at the end of the scale for curves. */
  let most = 1;
  /** The largest impulse of each plot. */
  let impulses: number[] = [];
  let queued = false;
  let pending = 0;

  function redraw() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; draw(); });
  }
  function draw() {
    if (turning) {
      const part = Math.min(1, (performance.now() - turning.start) / 300);
      camera = between(turning.from, turning.to, part * part * (3 - 2 * part));
      if (part === 1) turning = null;
      else if (!pending) pending = requestAnimationFrame(() => { pending = 0; draw(); });
    }
    for (const each of plots) each.draw();
  }
  function setAngle(angle: SpectrumAngle) {
    if (calm.matches) [camera, turning] = [angles[angle], null];
    else turning = { from: camera, to: angles[angle], start: performance.now() };
    options.onAngle(angle);
    redraw();
  }
  function turnBy(x: number, y: number) {
    turning = null;
    camera = turned(camera, x, y);
    options.onAngle(null);
    redraw();
  }

  function mountOne({ host, name, tone, corner }: SpectrumHost, index: number) {
    const box = document.createElement('div');
    box.className = 'plane-view';
    box.dataset.tone = tone;
    box.innerHTML = '<svg class="plane-marks" tabindex="0" role="img" data-cursor="turn" aria-description="'
      + 'Arrows turn both spectra. Home sets them back. Page Up and Page Down move the frequency. Plus and minus zoom. 0 fits."><g></g></svg>';
    host.append(box);
    const svg = box.querySelector('svg')!;
    const scene = svg.querySelector('g')!;
    let size = { width: 0, height: 0 };
    let taken = { width: 0, height: 0 };
    /** Places on the screen that stand for a frequency. */
    let targets: (Spot & { omega: number })[] = [];

    function drawOne() {
      const shown = traces[index];
      const view = state?.views[index];
      if (!state || !shown || !view || size.width < 40 || size.height < 40) return;
      const { limit, probe } = state;
      const { width, height } = size;
      const project = projector(camera, width, height);
      const at = (omega: number, re = 0, im = 0): Vec3 => [omega / limit * wide, re / most * tall, im / most * tall];
      const { pieces, lines } = shown;
      const unit = longest / impulses[index];
      targets = [];

      const room = new Room({ left: 1, right: width - 1, top: 1, bottom: height - 1 });
      // The page puts the name and a button into the upper corners.
      room.take({ left: 0, right: 62, top: 0, bottom: 27 });
      room.take({ left: width - 35, right: width, top: 0, bottom: 33 });
      if (taken.width) room.take({ left: 0, right: taken.width, top: height - taken.height, bottom: height });
      let labels = '';
      let html = '';
      const ends: readonly { text: string; end: Vec3 }[] = [
        { text: 'Re', end: [0, around, 0] }, { text: 'Im', end: [0, 0, around] }, { text: 'ω', end: [along, 0, 0] },
      ];
      for (const { text, end } of ends) {
        const [from, to] = [project([-end[0], -end[1], -end[2]]), project(end)];
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        if (length < 19) continue;
        html += '<path class="spectrum-axis" data-main="' + (text === 'ω') + '" d="' + lineAt(from.x, from.y, to.x, to.y) + '"/>'
          + '<path class="spectrum-axis-head" d="' + arrow(from, to, 6) + '"/>';
        const x = Math.min(width - 11, Math.max(11, to.x + 12 * (to.x - from.x) / length));
        const y = Math.min(height - 5, Math.max(12, to.y + 12 * (to.y - from.y) / length + 4));
        room.take(boxAround({ x, y: y - 4 }, 9, 6));
        labels += textAt(x, y, text, 'plane-name');
      }

      let [curve, fill] = ['', ''];
      for (const piece of pieces) {
        const tips = piece.map(({ omega, value }) => {
          const spot = project(at(omega, value.re, value.im));
          targets.push({ x: spot.x, y: spot.y, omega });
          return px(spot.x) + ' ' + px(spot.y);
        });
        const [first, last] = [piece[0], piece[piece.length - 1]].map(({ omega }) => project(at(omega)));
        curve += 'M' + tips.join('L');
        fill += 'M' + px(first.x) + ' ' + px(first.y) + 'L' + tips.join('L') + 'L' + px(last.x) + ' ' + px(last.y) + 'Z';
      }
      html += '<path class="spectrum-fill" d="' + fill + '"/><path class="spectrum-curve" d="' + curve + '"/>';

      const axisEnds = [project(at(-limit)), project(at(limit))];
      const span = Math.hypot(axisEnds[1].x - axisEnds[0].x, axisEnds[1].y - axisEnds[0].y);
      const isProbe = ({ omega }: SpectralLine) => sameOmega(omega, probe);
      const stems = lines.map((line) => {
        const { omega, weight } = line;
        return { line, foot: project(at(omega)), tip: project([omega / limit * wide, weight.re * unit, weight.im * unit]), long: magnitude(weight) * unit > 0.01 };
      }).sort((a, b) => Number(isProbe(a.line)) - Number(isProbe(b.line)) || a.foot.depth + a.tip.depth - b.foot.depth - b.tip.depth);
      for (const { line, foot, tip, long } of stems) {
        const length = Math.hypot(tip.x - foot.x, tip.y - foot.y);
        const chosen = '" data-chosen="' + isProbe(line);
        // An arrow that points at the reader is a ring with a dot. One that is too small to see is only a dot.
        if (length >= 6) {
          const head = Math.min(9, 0.5 * length);
          // The line ends inside the head, so that the point stays sharp.
          const part = 1 - 0.7 * head / length;
          html += '<path class="spectrum-stem' + chosen + '" d="' + lineAt(foot.x, foot.y, foot.x + (tip.x - foot.x) * part, foot.y + (tip.y - foot.y) * part) + '"/>'
            + '<path class="spectrum-head" d="' + arrow(foot, tip, head) + '"/>';
        } else {
          if (long) html += '<circle class="spectrum-ring' + chosen + '" cx="' + px(foot.x) + '" cy="' + px(foot.y) + '" r="4.3"/>';
          html += '<circle class="spectrum-head" cx="' + px(foot.x) + '" cy="' + px(foot.y) + '" r="1.8"/>';
        }
        for (const part of [0, 0.5, 1]) targets.push({ x: foot.x + (tip.x - foot.x) * part, y: foot.y + (tip.y - foot.y) * part, omega: line.omega });
      }

      if (Math.abs(probe) <= limit) {
        const foot = project(at(probe));
        const value = lines.some(isProbe) ? null : view.at?.(probe);
        if (value && magnitude(value) <= 1.12 * most) {
          const tip = project(at(probe, value.re, value.im));
          html += '<path class="surface-drop" d="' + lineAt(foot.x, foot.y, tip.x, tip.y) + '"/>'
            + '<circle class="surface-point" cx="' + px(tip.x) + '" cy="' + px(tip.y) + '" r="4.6"/>';
        } else if (!lines.some(isProbe)) html += '<circle class="plane-probe" cx="' + px(foot.x) + '" cy="' + px(foot.y) + '" r="3.6"/>';
      }

      // Numbers go beside the ω axis, on the side that the arrows and the curve leave free.
      if (span > 90) {
        const few = !view.at && lines.length <= 8;
        const ticks = few ? lines.map(({ omega }) => ({ value: omega, label: numberText(omega) })) : axisTicks(-0.9 * limit, 0.9 * limit, 3);
        let [nx, ny] = [(axisEnds[0].y - axisEnds[1].y) / span, (axisEnds[1].x - axisEnds[0].x) / span];
        if (ny < 0) [nx, ny] = [-nx, -ny];
        for (const { value, label } of ticks) {
          if (!value && !few) continue;
          const foot = project(at(value));
          const stem = stems.find(({ line }) => line.omega === value);
          const near = stem ? stem.tip : (() => {
            const there = view.at?.(value);
            return there && magnitude(there) <= 1.12 * most ? project(at(value, there.re, there.im)) : foot;
          })();
          const below = (near.x - foot.x) * nx + (near.y - foot.y) * ny > 5 ? -1 : 1;
          const half = 3.3 * label.length;
          const gap = 11 + Math.abs(nx) * (half - 3);
          const spots = [below, -below].map((side) => boxAround({ x: foot.x + side * gap * nx, y: foot.y + side * gap * ny }, half, 5.5));
          const spot = room.claim(spots);
          if (!spot) continue;
          if (!few) html += '<path class="spectrum-tick" d="' + lineAt(foot.x - 3 * nx, foot.y - 3 * ny, foot.x + 3 * nx, foot.y + 3 * ny) + '"/>';
          labels += textAt((spot.left + spot.right) / 2, (spot.top + spot.bottom) / 2 + 4, label, 'plane-text');
        }
      }
      // The marked impulse names its size, or else the largest one.
      const named = stems.find(({ line }) => isProbe(line)) ?? stems.reduce<typeof stems[number] | undefined>((best, stem) => {
        const more = best ? magnitude(stem.line.weight) - magnitude(best.line.weight) : 1;
        return more > 1e-9 * impulses[index] || (more > -1e-9 * impulses[index] && stem.line.omega > best!.line.omega) ? stem : best;
      }, undefined);
      if (named) {
        const { line, foot, tip } = named;
        const text = numberText(magnitude(line.weight)) + ' · 2πδ';
        const [half, high] = [3 * text.length, 6];
        const length = Math.hypot(tip.x - foot.x, tip.y - foot.y);
        // Past the tip if there is room, or else beside the tip or the line. Never on an arrow.
        for (const stem of stems) room.draw(stem.foot, stem.tip);
        const away = length < 6 ? { x: 0, y: -1 } : { x: (tip.x - foot.x) / length, y: (tip.y - foot.y) / length };
        const places = [away, { x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: -1 }, { x: 0, y: 1 }];
        const spots = places.map(({ x, y }) => boxAround({ x: tip.x + x * (half + 7), y: tip.y + y * (high + 7) }, half, high));
        const spot = room.claim([...spots, ...(length < 6 ? [] : besideLine(foot, tip, half, high))]);
        // Without a free place it stays above the tip, inside the plot.
        const x = spot ? (spot.left + spot.right) / 2 : Math.min(width - half, Math.max(half, tip.x));
        const y = spot ? (spot.top + spot.bottom) / 2 : Math.max(high + 1, tip.y - high - 7);
        labels += textAt(x, y + 4, text, 'plane-text spectrum-size');
      }
      if (!curve && !lines.length) labels += textAt(width / 2, height - taken.height - 10, view.at ? 'Zero at every ω' : 'No lines in view', 'plane-text');
      scene.innerHTML = html + labels;
      describe(view, lines);
    }

    let spoken = '';
    function describe(view: SpectrumView, lines: readonly SpectralLine[]) {
      const { probe } = state!;
      const line = lines.find(({ omega }) => sameOmega(omega, probe));
      const value = line ? line.weight : view.at?.(probe) ?? { re: 0, im: 0 };
      const text = name + ' in 3D. ' + (Number.isFinite(magnitude(value))
        ? (line ? 'Impulse ' : 'Real ') + (line ? 'of 2π times real ' : '') + numberText(value.re) + ' and imaginary ' + numberText(value.im) : 'Infinite')
        + ' at ω = ' + numberText(probe) + '.';
      if (text === spoken) return;
      spoken = text;
      svg.setAttribute('aria-label', text);
    }

    let drag: { id: number; x: number; y: number; turns: boolean } | null = null;
    svg.addEventListener('pointerdown', (event) => {
      if (event.isPrimary && event.button === 0) drag = { id: event.pointerId, x: event.clientX, y: event.clientY, turns: false };
    });
    svg.addEventListener('pointermove', (event) => {
      if (drag?.id !== event.pointerId) return;
      const [x, y] = [event.clientX - drag.x, event.clientY - drag.y];
      if (!drag.turns) {
        if (Math.hypot(x, y) < 5) return;
        // Leave page scrolling available on touch.
        if (event.pointerType === 'touch' && Math.abs(y) > 1.4 * Math.abs(x)) {
          drag = null;
          return;
        }
        drag.turns = true;
        svg.setPointerCapture(event.pointerId);
        svg.dataset.cursor = 'drag';
      }
      [drag.x, drag.y] = [event.clientX, event.clientY];
      turnBy(-x * 0.011, -y * 0.011);
    });
    svg.addEventListener('pointerup', (event) => {
      if (drag && !drag.turns) pick(event);
      drag = null;
      svg.dataset.cursor = 'turn';
    });
    svg.addEventListener('pointercancel', () => {
      drag = null;
      svg.dataset.cursor = 'turn';
    });
    function pick(event: PointerEvent) {
      const { left, top } = svg.getBoundingClientRect();
      const [x, y] = [event.clientX - left, event.clientY - top];
      let least = event.pointerType === 'mouse' ? 19 : 26;
      let found: number | null = null;
      for (const target of targets) {
        const away = Math.hypot(target.x - x, target.y - y);
        if (away < least) [found, least] = [target.omega, away];
      }
      if (found !== null) options.onProbe(found);
    }

    svg.addEventListener('wheel', (event) => {
      if (!state || !event.cancelable || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      zoomBy(2 ** Math.max(-0.4, Math.min(0.4, event.deltaY * (event.deltaMode ? 0.075 : 0.01))));
    }, { passive: false });
    function zoomBy(factor: number) {
      const limit = state!.limit * factor;
      if (limit > 1e-12 && limit < 1e18) options.onLimit(limit);
    }
    svg.addEventListener('keydown', (event) => {
      if (!state || event.altKey || event.ctrlKey || event.metaKey) return;
      const step = event.shiftKey ? 0.35 : 0.13;
      const turns: Record<string, readonly [number, number]> = {
        ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step],
      };
      if (Object.hasOwn(turns, event.key)) turnBy(...turns[event.key]);
      else if (event.key === 'Home') setAngle('angle');
      else if (event.key === 'PageUp') stepProbe(1);
      else if (event.key === 'PageDown') stepProbe(-1);
      else if (event.key === '+' || event.key === '=') zoomBy(0.8);
      else if (event.key === '-' || event.key === '_') zoomBy(1.25);
      else if (event.key === '0') options.onFit();
      else return;
      event.preventDefault();
    });
    function stepProbe(direction: 1 | -1) {
      const { limit, probe, views } = state!;
      if (!views[index]?.at) {
        // Between lines there is nothing to see.
        const ahead = (traces[index]?.lines ?? []).map(({ omega }) => omega).filter((omega) => direction * (omega - probe) > 1e-9 * limit);
        if (ahead.length) options.onProbe(direction > 0 ? Math.min(...ahead) : Math.max(...ahead));
        return;
      }
      // Whole steps, so that the way back meets ω = 0 again.
      const next = Math.round(probe / limit * 50 + direction) / 50 * limit;
      options.onProbe(Math.max(-limit, Math.min(limit, next)));
    }

    new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      size = { width, height };
      taken = corner();
      svg.setAttribute('viewBox', '0 0 ' + Math.max(1, width) + ' ' + Math.max(1, height));
      box.toggleAttribute('data-large', Math.min(width, height) >= 380);
      redraw();
    }).observe(box);
    return { draw: drawOne };
  }
  const plots = hosts.map(mountOne);

  return {
    update(next) {
      const before = state;
      state = next;
      if (!before || before.limit !== next.limit || next.views.some((view, i) => view !== before.views[i])) {
        const drafts = next.views.map((view) => view && rough(view, next.limit));
        most = Math.max(...drafts.map((draft) => draft?.size ?? 0)) || 1;
        // Next to the impulses of the other plot, rounding noise must stay small.
        const floor = 1e-9 * Math.max(...drafts.map((draft) => draft?.impulse ?? 0)) || 1;
        impulses = drafts.map((draft) => Math.max(draft?.impulse ?? 0, floor));
        // Let the curve run a little past the scale, up to the end of the axes.
        traces = drafts.map((draft) => draft && trace(draft, 1.12 * most));
      } else if (before.probe === next.probe) return;
      redraw();
    },
    setAngle,
  };
}
