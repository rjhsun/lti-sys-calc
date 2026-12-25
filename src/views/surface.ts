/** |H(s)| in decibels as a landscape above the s-plane, cut open along the jω axis. */
import { axisTicks, numberText } from '../entry/format';
import type { PlaneView, Tone } from '../model';
import { css, fitCanvas, luminance, mix, pack, px, readPaints, symbolOf, textAt, watchTheme } from './plane-paint';
import type { Paints, Rgb } from './plane-paint';
import { heightOf, Relief, steepness } from './plane-relief';
import { boxAround, converges, endlessZeros, marksOf, planeSummary, Room } from './plane-roots';
import type { Mark } from './plane-roots';

export type SurfaceView = 'angle' | 'above' | 'along';

export interface SurfaceState {
  view: PlaneView;
  limit: number;
  probe: number;
  /** Show both sides of the jω axis instead of cutting along it. */
  whole: boolean;
  vectors: boolean;
}

export interface SurfaceOptions {
  /** Always a positive frequency. */
  onProbe: (omega: number) => void;
  /** Null after the reader turns the surface by hand. */
  onView: (view: SurfaceView | null) => void;
}

interface Camera {
  azimuth: number;
  elevation: number;
}
const cameras: Record<SurfaceView, Camera> = {
  angle: { azimuth: 0.52, elevation: 0.5 },
  above: { azimuth: Math.PI / 2, elevation: Math.PI / 2 },
  along: { azimuth: 0, elevation: 0.0001 },
};

/** Height of the tallest peak in units of the limit. */
const relief = 0.95;

export interface Spot {
  x: number;
  y: number;
  /** Larger is closer to the viewer. */
  depth: number;
}
/** Everything here is in units of the limit, except the scale and the middle, which are in pixels. */
export interface Stage {
  /** The floor reaches from −1 to here along σ. */
  right: number;
  /** The surface itself ends here. */
  edge: number;
  scale: number;
  middle: { x: number; y: number };
  sinA: number;
  cosA: number;
  sinE: number;
  cosE: number;
}

/** `far` is how high the surface stands along its far edge, so that a tall edge stays in the picture. */
export function stageOf(width: number, height: number, { azimuth, elevation }: Camera, right: number, edge: number, far = 0.45): Stage {
  const [cosA, sinA, cosE, sinE] = [Math.cos(azimuth), Math.sin(azimuth), Math.cos(elevation), Math.sin(elevation)];
  const half = (1 + right) / 2;
  const spread = Math.abs(cosA) + half * Math.abs(sinA);
  const floor = (half * Math.abs(cosA) + Math.abs(sinA)) * sinE;
  const top = Math.max(floor + Math.max(0.45, far) * relief * cosE, relief * cosE + 0.3 * floor);
  const [padX, padY] = [Math.min(30, width * 0.09), Math.min(20, height * 0.1)];
  const scale = Math.max(1, Math.min((width - 2 * padX) / 2 / spread, (height - 2 * padY) / (top + floor)));
  return { right, edge, scale, middle: { x: width / 2, y: height / 2 + scale * (top - floor) / 2 }, sinA, cosA, sinE, cosE };
}

/** u and v are σ and ω in units of the limit. z is a height from 0 to 1. */
export function project({ right, scale, middle, sinA, cosA, sinE, cosE }: Stage, u: number, v: number, z = 0): Spot {
  const across = u - (right - 1) / 2;
  const toward = across * cosA - v * sinA;
  return {
    x: middle.x + scale * (v * cosA + across * sinA),
    y: middle.y - scale * (z * relief * cosE - toward * sinE),
    depth: toward * cosE + z * relief * sinE,
  };
}

/** The picture of the surface with the depth of every pixel. */
interface Raster {
  columns: number;
  rows: number;
  /** Raster pixels per CSS pixel. */
  detail: number;
  image: ImageData;
  pixels: Uint32Array;
  depth: Float32Array;
}

/** Packed colors, ready to go into the picture. */
interface Shades {
  inside: Uint32Array;
  outside: Uint32Array;
  /** The same colors under a contour line, in nine steps from none to full cover. */
  insideLine: Uint32Array;
  outsideLine: Uint32Array;
  /** 1 where shade is drawn darker than light, on light paper. */
  sign: number;
  /** Dark paper needs more color for the same effect. */
  boost: number;
}

function shadesFrom({ paper, tone, quiet }: Paints): Shades {
  const gray = mix(quiet, tone, 0.12);
  const ramp = (color: Rgb) => Uint32Array.from({ length: 256 }, (_, i) => pack(mix(paper, color, i / 255)));
  const lined = (color: Rgb, line: Rgb) =>
    Uint32Array.from({ length: 9 * 256 }, (_, i) => pack(mix(mix(paper, color, (i & 255) / 255), line, (i >> 8) / 16)));
  const onLight = luminance(paper) > luminance(tone);
  return {
    inside: ramp(tone), outside: ramp(gray), insideLine: lined(tone, tone), outsideLine: lined(gray, quiet),
    sign: onLight ? 1 : -1, boost: onLight ? 1 : 1.35,
  };
}

const [lightX, lightNear, lightUp] = [-0.52, 0.34, 0.78];

/**
 * Walks each column of pixels from the front of the surface to the back and fills what rises above everything before it.
 * That draws every visible point once, with its own light and contour lines, and needs no mesh.
 */
function paintSurface(raster: Raster, stage: Stage, field: Relief, shades: Shades, roc: { lower: number; upper: number }, cutInside: boolean) {
  const { columns, rows, detail, pixels, depth } = raster;
  const { right, edge, sinA, cosA, sinE, cosE } = stage;
  const scale = stage.scale * detail;
  const [middleX, middleY] = [stage.middle.x * detail, stage.middle.y * detail];
  const shift = (right - 1) / 2;
  const [low, high] = [-1 - shift, edge - shift];
  const least = (0.5 / scale) ** 2;
  const thick = 0.5 + 0.42 * detail;
  // Seen at an angle, the floor is foreshortened and takes fewer steps. So does a rough picture.
  const pace = (0.6 + 0.4 * sinE) * Math.min(1, 0.4 + 0.6 * detail);
  const { sign, boost } = shades;
  pixels.fill(0);
  depth.fill(-Infinity);

  const levels: number[] = [];
  for (let level = Math.ceil((field.reference - 36) / 10) * 10; level < field.reference + 20; level += 10) {
    levels.push(heightOf(level - field.reference, field.soft) * relief * cosE);
  }

  for (let column = 0; column < columns; column += 1) {
    const across = (column + 0.5 - middleX) / scale;
    let [back, front] = [-Infinity, Infinity];
    let cutFace = false;
    if (Math.abs(cosA) > 1e-9) {
      const [a, b] = [(low - across * sinA) / cosA, (high - across * sinA) / cosA];
      [back, front] = [Math.min(a, b), Math.max(a, b)];
      cutFace = cosA > 0;
    } else if (across * sinA < low || across * sinA > high) continue;
    if (Math.abs(sinA) > 1e-9) {
      const [a, b] = [(across * cosA - 1) / sinA, (across * cosA + 1) / sinA];
      back = Math.max(back, Math.min(a, b));
      if (Math.max(a, b) < front) [front, cutFace] = [Math.max(a, b), false];
    } else if (Math.abs(across) > 1) continue;
    if (front <= back) continue;

    const count = Math.max(2, Math.ceil((front - back) * scale * pace));
    let horizon = Math.min(rows, Math.round(middleY + scale * front * sinE));
    // The last point, where tint is negative while it is out of sight
    let lastY = 0;
    let lastDb = 0;
    let lastTint = -1;
    let lastDepth = 0;
    for (let k = 0; k <= count; k += 1) {
      const toward = front - (front - back) * k / count;
      const u = toward * cosA + across * sinA + shift;
      const v = across * cosA - toward * sinA;
      const db = field.at(u, v, least);
      const height = heightOf(db, field.soft);
      const y = middleY - scale * (height * relief * cosE - toward * sinE);
      const here = toward * cosE + height * relief * sinE;
      if (k > 0 && y + 0.5 >= horizon) {
        lastY = y;
        lastDb = db;
        lastTint = -1;
        lastDepth = here;
        continue;
      }
      // Rounding must not decide which side of the boundary the cut is on.
      const inside = k === 0 && cutFace ? cutInside : u > roc.lower && u < roc.upper;
      const strength = (inside ? 1 : 0.7) * boost;
      const steep = relief * steepness(db, field.soft);
      const slopeAcross = field.dx * sinA + field.dy * cosA;
      const slopeToward = field.dx * cosA - field.dy * sinA;
      const tiltAcross = steep * slopeAcross;
      const tiltToward = steep * slopeToward;
      const lit = (lightUp - tiltAcross * lightX - tiltToward * lightNear) / Math.sqrt(1 + tiltAcross * tiltAcross + tiltToward * tiltToward);
      const tint = strength * Math.max(0.05, 0.1 + 0.5 * height + sign * 0.36 * (lightUp - lit));
      const top = Math.max(0, Math.ceil(y - 0.5));

      if (k === 0) {
        const ramp = inside ? shades.inside : shades.outside;
        const wall = ramp[Math.round(255 * strength * (cutFace ? 0.2 : sign > 0 ? 0.36 : 0.11))];
        for (let row = horizon - 1; row >= top; row -= 1) {
          pixels[row * columns + column] = wall;
          // The wall faces the viewer, so its depth falls with the height on the screen.
          depth[row * columns + column] = (toward + (middleY - row - 0.5) / scale * sinE) / cosE;
        }
        if (cutFace) {
          for (const level of levels) {
            const row = Math.round(middleY - scale * (level - toward * sinE));
            if (row > top + 1 && row < horizon - 1) pixels[row * columns + column] = ramp[Math.round(255 * strength * 0.42)];
          }
        }
        if (top < horizon) horizon = top;
      } else {
        const ramp = inside ? shades.inside : shades.outside;
        const line = inside ? shades.insideLine : shades.outsideLine;
        const facing = Math.max(1e-6, sinE - tiltToward * cosE);
        // Decibels per pixel on the screen, which sets how wide a contour line spreads.
        const rate = Math.sqrt(slopeAcross * slopeAcross * sinE * sinE + slopeToward * slopeToward) / facing / scale;
        const fade = Math.max(0, Math.min(1, 2 - rate / 1.6)) * 8;
        const from = lastTint < 0 ? tint : lastTint;
        const span = 1 / Math.max(1e-6, lastY - y);
        for (let row = horizon - 1; row >= top; row -= 1) {
          let part = (lastY - row - 0.5) * span;
          part = part < 0 ? 0 : part > 1 ? 1 : part;
          let shade = 255 * (from + (tint - from) * part);
          shade = shade > 235 ? 235 : shade | 0;
          let color = ramp[shade];
          if (fade > 0) {
            const tens = (lastDb + (db - lastDb) * part + field.reference) * 0.1;
            const away = tens - Math.round(tens);
            const cover = thick - 10 * (away < 0 ? -away : away) / rate;
            if (cover > 0) color = line[Math.round((cover > 1 ? 1 : cover) * fade) << 8 | shade];
          }
          pixels[row * columns + column] = color;
          depth[row * columns + column] = lastDepth + (here - lastDepth) * part;
        }
        horizon = top;
      }
      lastY = y;
      lastDb = db;
      lastTint = tint;
      lastDepth = here;
    }
  }
}

export function mountSurface(host: HTMLElement, options: SurfaceOptions): { update(state: SurfaceState): void; setView(view: SurfaceView): void } {
  const box = document.createElement('div');
  box.className = 'plane-view surface-view';
  box.innerHTML = '<canvas aria-hidden="true"></canvas><svg class="plane-marks" tabindex="0" role="img" data-cursor="turn"></svg>';
  host.append(box);
  const canvas = box.querySelector('canvas')!;
  const svg = box.querySelector('svg')!;
  svg.setAttribute('aria-description', 'Arrows turn the surface. Home sets it back.');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const scratch = document.createElement('canvas');

  let state: SurfaceState | null = null;
  let marks: Mark[] = [];
  let camera = cameras.angle;
  let turning: { from: Camera; to: Camera; start: number } | null = null;
  let size = { width: 0, height: 0 };
  let paints: Paints | null = null;
  let shades: Shades | null = null;
  let raster: Raster | null = null;
  let field: { relief: Relief; key: readonly unknown[] } | null = null;
  let curve: { v: number; x: number; y: number }[] = [];
  let queued = false;
  let pending = 0;
  let refine = 0;
  /** Milliseconds for one point, measured while drawing. */
  let cost = 4e-5;
  let lastDraw = -Infinity;

  const tone = () => host.closest<HTMLElement>('[data-tone]')?.dataset.tone as Tone | undefined;
  function redraw() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; draw(false); });
  }
  function nextFrame() {
    if (!pending) pending = requestAnimationFrame(() => { pending = 0; draw(false); });
  }

  function turn() {
    if (!turning) return;
    const part = Math.min(1, (performance.now() - turning.start) / 340);
    const ease = part * part * (3 - 2 * part);
    const { from, to } = turning;
    camera = {
      azimuth: from.azimuth + (to.azimuth - from.azimuth) * ease,
      elevation: from.elevation + (to.elevation - from.elevation) * ease,
    };
    if (part === 1) turning = null;
    else nextFrame();
  }

  /** The surface ends at the jω axis, or behind the rightmost pole so that no pole stands in empty air. */
  function edgeRight({ limit, whole }: SurfaceState): number {
    if (whole) return 1;
    const farthest = marks.reduce((most, { kind, at }) =>
      kind === 'pole' && at.re <= limit && Math.abs(at.im) <= limit ? Math.max(most, at.re / limit) : most, 0);
    return farthest > 1e-9 ? Math.min(1, farthest + 0.22) : 0;
  }
  /** Leave room in front of the surface, and more when a zero lies there. */
  function floorRight({ limit }: SurfaceState, end: number): number {
    if (end >= 1) return 1;
    return marks.reduce((most, { at }) => at.re <= limit && Math.abs(at.im) <= limit ? Math.max(most, 1.16 * at.re / limit) : most, Math.max(0.3, end + 0.12));
  }

  function fieldFor({ view, limit }: SurfaceState, fine: boolean): Relief {
    const key = [view, limit];
    // Keep a fine table until the picture changes.
    if (!field || key.some((value, i) => value !== field!.key[i]) || (fine && !field.key[2])) {
      field = { relief: new Relief(view, limit, { left: 1, right: 1, up: 1 }, fine ? 40000 : 6000), key: [...key, fine] };
    }
    return field.relief;
  }

  function rasterFor(stage: Stage, budget: number): Raster {
    const area = 2 * (1 + stage.edge) * stage.scale ** 2;
    const detail = Math.max(0.35, Math.min(2, Math.sqrt(budget / cost / area)));
    // Small changes of detail are not worth a new buffer.
    const steady = raster && Math.abs(raster.detail / detail - 1) < 0.12 && raster.detail <= 2 ? raster.detail : detail;
    const [columns, rows] = [Math.ceil(size.width * steady), Math.ceil(size.height * steady)];
    if (raster && raster.columns === columns && raster.rows === rows) return raster;
    const image = new ImageData(columns, rows);
    raster = { columns, rows, detail: steady, image, pixels: new Uint32Array(image.data.buffer), depth: new Float32Array(columns * rows) };
    [scratch.width, scratch.height] = [columns, rows];
    return raster;
  }

  function draw(fine: boolean) {
    if (!state || !(state.limit > 0) || !Number.isFinite(state.limit) || size.width < 40 || size.height < 40) return;
    const began = performance.now();
    turn();
    clearTimeout(refine);
    // Draw with less detail while something moves, then once more when it rests.
    const moving = !fine && (turning !== null || drag?.mode === 'turn' || began - lastDraw < 140);
    lastDraw = began;
    const { view } = state;
    const end = edgeRight(state);
    paints ??= readPaints(canvas);
    shades ??= shadesFrom(paints);
    const shown = view.at ? fieldFor(state, !moving) : null;
    const far = shown ? Math.max(...[-1, 0, 1].map((v) => heightOf(shown.level(-1, v), shown.soft))) : 0;
    const stage = stageOf(size.width, size.height, camera, floorRight(state, end), end, far);
    const context = fitCanvas(canvas, size.width, size.height);
    context.lineJoin = 'round';
    drawFloor(context, stage, paints);
    if (shown) {
      const target = rasterFor(stage, moving ? 8 : 40);
      const before = performance.now();
      paintSurface(target, stage, shown, shades,
        { lower: (view.roc?.lower ?? Infinity) / state.limit, upper: (view.roc?.upper ?? Infinity) / state.limit }, converges(view, end * state.limit));
      const points = 2 * (1 + stage.edge) * (stage.scale * target.detail) ** 2;
      if (points > 5000) cost += (Math.max(1e-6, Math.min(1e-3, (performance.now() - before) / points)) - cost) * 0.3;
      scratch.getContext('2d')!.putImageData(target.image, 0, 0);
      context.imageSmoothingQuality = 'high';
      context.drawImage(scratch, 0, 0, target.columns / target.detail, target.rows / target.detail);
    } else raster = null;
    drawMarks(state, stage, shown);
    if (moving && shown) refine = window.setTimeout(() => draw(true), 170);
  }

  function drawFloor(context: CanvasRenderingContext2D, stage: Stage, { paper, quiet }: Paints) {
    const path = (points: readonly (readonly [number, number])[]) => {
      context.beginPath();
      points.forEach(([u, v], i) => {
        const { x, y } = project(stage, u, v);
        if (i) context.lineTo(x, y);
        else context.moveTo(x, y);
      });
    };
    const { right } = stage;
    path([[-1, -1], [-1, 1], [right, 1], [right, -1]]);
    context.closePath();
    context.fillStyle = css(mix(paper, quiet, 0.06));
    context.fill();
    context.strokeStyle = css(mix(paper, quiet, 0.45));
    context.lineWidth = 1;
    context.stroke();
    context.strokeStyle = css(mix(paper, quiet, 0.9));
    context.lineWidth = 1.2;
    for (const axis of [[[0, -1], [0, 1]], [[-1, 0], [right, 0]]] as const) {
      path(axis);
      context.stroke();
    }
  }

  const hiddenAt = ({ x, y, depth }: Spot) => {
    if (!raster) return false;
    const [column, row] = [Math.floor(x * raster.detail), Math.floor(y * raster.detail)];
    if (column < 0 || row < 0 || column >= raster.columns || row >= raster.rows) return false;
    return raster.depth[row * raster.columns + column] > depth + 0.03;
  };

  /** Splits a path where the surface covers it. The covered part stays visible, but faint. */
  function threaded(points: readonly Spot[], attributes: string): string {
    const paths = { clear: '', behind: '' };
    let before: boolean | null = null;
    points.forEach((spot, i) => {
      const behind = hiddenAt(spot);
      const step = px(spot.x) + ' ' + px(spot.y);
      if (behind !== before && i) paths[behind ? 'behind' : 'clear'] += 'M' + px(points[i - 1].x) + ' ' + px(points[i - 1].y) + 'L' + step;
      else paths[behind ? 'behind' : 'clear'] += (i ? 'L' : 'M') + step;
      before = behind;
    });
    return (paths.behind && '<g class="surface-behind"><path ' + attributes + ' d="' + paths.behind + '"/></g>')
      + (paths.clear && '<path ' + attributes + ' d="' + paths.clear + '"/>');
  }
  const between = (stage: Stage, from: readonly [number, number, number], to: readonly [number, number, number], count: number) =>
    Array.from({ length: count + 1 }, (_, i) => {
      const at = (axis: 0 | 1 | 2) => from[axis] + (to[axis] - from[axis]) * i / count;
      return project(stage, at(0), at(1), at(2));
    });

  /** Just above the place where a line up from the bottom of a pit comes into sight. */
  function clearHeight(stage: Stage, u: number, v: number): number {
    for (let z = 0.04; z < 1; z += 0.04) if (!hiddenAt(project(stage, u, v, z))) return Math.min(1, z + 0.1);
    return 1;
  }

  /** The curve along the jω axis, with points closer together where it turns. */
  let edge: { from: Relief; points: { v: number; height: number }[] } | null = null;
  function edgeOf(shown: Relief, limit: number) {
    if (edge?.from === shown) return edge.points;
    const places = Array.from({ length: 201 }, (_, i) => i / 100 - 1);
    for (const { at } of marks) {
      const v = at.im / limit;
      if (Math.abs(v) > 1) continue;
      const wide = Math.max(1e-4, Math.abs(at.re / limit));
      for (const step of [0, 0.25, 0.5, 0.8, 1.2, 1.8, 2.8, 4.5]) places.push(v - step * wide, v + step * wide);
    }
    const pointAt = (v: number) => ({ v, height: heightOf(shown.axis(v), shown.soft) });
    const points = places.filter((v) => Math.abs(v) <= 1).sort((a, b) => a - b).map(pointAt);
    // Look closer at each peak and each null, since not every transform lists its roots.
    const closer = points.slice(1, -1).flatMap(({ v, height }, i) => {
      const [before, after] = [points[i], points[i + 2]];
      if ((height - before.height) * (after.height - height) >= 0) return [];
      return [0.2, 0.4, 0.6, 0.8].flatMap((part) => [pointAt(before.v + (v - before.v) * part), pointAt(v + (after.v - v) * part)]);
    });
    edge = { from: shown, points: [...points, ...closer].sort((a, b) => a.v - b.v) };
    return edge.points;
  }

  let endless: { view: PlaneView; limit: number; marks: Mark[] } | null = null;
  function endlessFor(view: PlaneView, limit: number): Mark[] {
    if (endless?.view !== view || endless.limit !== limit) endless = { view, limit, marks: endlessZeros(view, Math.SQRT2 * limit, tone()) };
    return endless.marks;
  }

  function drawMarks({ view, limit, probe, vectors }: SurfaceState, stage: Stage, shown: Relief | null) {
    const { scale } = stage;
    const steepView = stage.sinE > 0.98;
    // From the side the floor is a line, where marks and vectors would pile up.
    const sideView = shown !== null && stage.sinE < 0.1;
    const arm = Math.max(3.8, Math.min(7.5, scale / 26));
    let html = '';
    const inFloor = (u: number, v: number) => u >= -1 && u <= stage.right && Math.abs(v) <= 1;
    const shownMarks = [...marks, ...endlessFor(view, limit)].map((mark) => ({ mark, u: mark.at.re / limit, v: mark.at.im / limit })).filter(({ u, v }) => inFloor(u, v));
    const tip = probe / limit;
    if (vectors && !sideView && Math.abs(tip) <= 1) {
      for (const { mark, u, v } of shownMarks) {
        if (mark.index < 0) continue;
        html += threaded(between(stage, [u, v, 0], [0, tip, 0], 40),
          'class="plane-vector" data-kind="' + mark.kind + '" data-origin="' + (mark.origin ?? 'unknown') + '"');
      }
    }
    const place = (mark: Mark, spot: Spot, count: boolean) => '<g ' + (hiddenAt(spot) ? 'class="surface-behind" ' : '')
      + 'transform="translate(' + px(spot.x) + ' ' + px(spot.y) + ')">' + symbolOf(mark.kind, mark.origin, arm)
      + (count && mark.count > 1 ? textAt(arm + 3, -arm, '×' + mark.count, 'plane-count', 'start') : '') + '</g>';
    for (const { mark, u, v } of shownMarks) {
      const floor = project(stage, u, v, 0);
      const stem = (height: number) => threaded(between(stage, [u, v, 0], [u, v, height], 30), 'class="surface-stem" data-origin="' + (mark.origin ?? 'unknown') + '"');
      if (!shown) html += place(mark, floor, true);
      else if (mark.kind === 'zero') html += (hiddenAt(floor) ? stem(clearHeight(stage, u, v)) : '') + place(mark, floor, true);
      else if (steepView) html += place(mark, project(stage, u, v, 1), true);
      else html += (sideView ? '' : place(mark, floor, false)) + stem(1) + place(mark, project(stage, u, v, 1), true);
    }
    for (const at of view.dots) {
      const [u, v] = [at.re / limit, at.im / limit];
      if (!inFloor(u, v)) continue;
      const { x, y } = project(stage, u, v, 0);
      html += '<path class="plane-dot" d="M' + px(x) + ' ' + px(y - 4.6) + 'l4.6 4.6l-4.6 4.6l-4.6-4.6z"/>';
    }
    curve = [];
    if (shown) {
      const spots = edgeOf(shown, limit).map(({ v, height }) => ({ v, ...project(stage, 0, v, height) }));
      curve = spots;
      if (stage.edge > 0) html += threaded(spots, 'class="surface-curve-halo"');
      html += threaded(spots, 'class="surface-curve" data-inside="' + converges(view, 0) + '"');
    }
    if (Math.abs(tip) <= 1) {
      const db = shown ? shown.axis(tip) : 0;
      const top = shown ? project(stage, 0, tip, heightOf(db, shown?.soft)) : project(stage, 0, tip, 0);
      if (shown && !steepView) html += threaded(between(stage, [0, tip, 0], [0, tip, heightOf(db, shown?.soft)], 24), 'class="surface-drop"');
      const covers = shownMarks.some(({ u, v }) => u === 0 && Math.abs(v - tip) * scale < 6);
      html += '<circle class="' + (covers ? 'surface-point-ring' : 'surface-point') + '" cx="' + px(top.x) + '" cy="' + px(top.y) + '" r="' + (covers ? 8.5 : 4.6) + '"/>';
    }
    svg.innerHTML = html + axisText(limit, stage, shown, shownMarks.map(({ u, v }) => project(stage, u, v)));
    label(shown, probe, limit);
  }

  function axisText(limit: number, stage: Stage, shown: Relief | null, feet: readonly Spot[]): string {
    const { width, height } = size;
    const inBox = ({ x, y }: { x: number; y: number }) => ({ x: Math.min(width - 13, Math.max(13, x)), y: Math.min(height - 6, Math.max(12, y)) });
    // Name the axis at the end of the curve when the surface hides the floor.
    const covered = stage.edge > 0 && shown !== null;
    const end = covered && stage.sinE < 0.98 ? heightOf(shown.axis(1), shown.soft) : 0;
    const names = [{ text: 'jω', ...project(stage, 0, 1.08, end) }];
    if (stage.sinE > 0.1) names.push({ text: 'σ', ...project(stage, stage.right + 0.1, 0) });
    const room = new Room({ left: 1, right: width - 1, top: 1, bottom: height - 1 });
    let html = '';
    for (const { text, x, y } of names) {
      const at = inBox({ x, y: y + 4 });
      room.take(boxAround({ x: at.x, y: at.y - 4 }, 9, 6));
      html += textAt(at.x, at.y, text, 'plane-name');
    }
    if (stage.scale < 45) return html;
    for (const { x, y } of feet) room.take(boxAround({ x, y }, 9, 8));
    // With the jω axis under the surface, the numbers go along the edge that faces the reader.
    const beside = !covered ? 0.15 : stage.cosA >= 0 ? stage.right + 0.13 : -1.13;
    for (const { value, label } of axisTicks(-0.85 * limit, 0.85 * limit, 3)) {
      if (!value) continue;
      const spot = project(stage, beside, value / limit);
      // Seen from the side, the floor is a line and the numbers go under it.
      const y = spot.y + (stage.sinE < 0.25 ? 18 : 5);
      if (hiddenAt(spot) || !room.claim([boxAround({ x: spot.x, y: y - 4 }, label.length * 3.2 + 2, 6)])) continue;
      html += textAt(spot.x, y, label, 'plane-text');
    }
    return html;
  }

  let spoken: readonly unknown[] = [];
  function label(shown: Relief | null, probe: number, limit: number) {
    const key = [state!.view, probe, limit];
    if (key.every((value, i) => value === spoken[i])) return;
    spoken = key;
    const db = shown ? shown.axis(probe / limit) + shown.reference : null;
    svg.setAttribute('aria-label', 'Magnitude above the s-plane. ' + planeSummary(state!.view, limit, tone())
      + (db === null ? '' : ' ' + numberText(db) + ' decibels at ω = ' + numberText(probe) + '.'));
  }

  // Camera

  function setView(name: SurfaceView) {
    const target = cameras[name];
    // Take the short way around.
    const whole = 2 * Math.PI;
    const azimuth = camera.azimuth - whole * Math.round((camera.azimuth - target.azimuth) / whole);
    camera = { ...camera, azimuth };
    if (calm.matches) camera = target;
    else turning = { from: camera, to: target, start: performance.now() };
    options.onView(name);
    redraw();
  }
  function turnBy(x: number, y: number) {
    turning = null;
    camera = { azimuth: camera.azimuth + x, elevation: Math.min(Math.PI / 2, Math.max(0.0001, camera.elevation + y)) };
    options.onView(null);
    redraw();
  }

  // Pointer and keyboard

  function nearestOnCurve(event: PointerEvent, reach: number): number | null {
    const { left, top } = svg.getBoundingClientRect();
    let nearest: number | null = null;
    let least = reach;
    const [atX, atY] = [event.clientX - left, event.clientY - top];
    for (let i = 1; i < curve.length; i += 1) {
      const [a, b] = [curve[i - 1], curve[i]];
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const part = Math.max(0, Math.min(1, ((atX - a.x) * dx + (atY - a.y) * dy) / Math.max(1e-9, dx * dx + dy * dy)));
      const away = Math.hypot(a.x + dx * part - atX, a.y + dy * part - atY);
      if (away < least) [nearest, least] = [a.v + (b.v - a.v) * part, away];
    }
    return nearest;
  }
  function pick(event: PointerEvent, reach: number) {
    const v = nearestOnCurve(event, reach);
    if (v !== null && state) options.onProbe(Math.max(0.002, Math.abs(v)) * state.limit);
  }
  let drag: { id: number; x: number; y: number; mode: 'turn' | 'probe' | null; onCurve: boolean } | null = null;
  svg.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const reach = event.pointerType === 'mouse' ? 13 : 20;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, mode: null, onCurve: nearestOnCurve(event, reach) !== null };
  });
  svg.addEventListener('pointermove', (event) => {
    if (!drag) {
      svg.dataset.cursor = nearestOnCurve(event, 13) === null ? 'turn' : 'probe';
      return;
    }
    if (drag.id !== event.pointerId) return;
    const [x, y] = [event.clientX - drag.x, event.clientY - drag.y];
    if (!drag.mode) {
      if (Math.hypot(x, y) < 5) return;
      // Leave page scrolling available on touch.
      if (event.pointerType === 'touch' && Math.abs(y) > 1.4 * Math.abs(x)) {
        drag = null;
        return;
      }
      drag.mode = drag.onCurve ? 'probe' : 'turn';
      svg.setPointerCapture(event.pointerId);
    }
    if (drag.mode === 'probe') {
      pick(event, Infinity);
      return;
    }
    [drag.x, drag.y] = [event.clientX, event.clientY];
    svg.dataset.cursor = 'drag';
    // The side that faces the reader follows the pointer.
    turnBy(x * 0.009, y * 0.009);
  });
  svg.addEventListener('pointerup', (event) => {
    if (drag && !drag.mode) pick(event, 24);
    drag = null;
    svg.dataset.cursor = 'turn';
  });
  svg.addEventListener('pointercancel', () => { drag = null; });
  svg.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = event.shiftKey ? 0.35 : 0.12;
    const turns: Record<string, readonly [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    if (event.key === 'Home') setView('angle');
    else if (Object.hasOwn(turns, event.key)) turnBy(...turns[event.key]);
    else return;
    event.preventDefault();
  });

  new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    size = { width, height };
    svg.setAttribute('viewBox', '0 0 ' + Math.max(1, width) + ' ' + Math.max(1, height));
    box.toggleAttribute('data-large', Math.min(width, height) >= 380);
    redraw();
  }).observe(box);
  watchTheme(() => {
    paints = shades = null;
    nextFrame();
  });
  options.onView('angle');

  return {
    update(next) {
      if (state && (Object.keys(next) as (keyof SurfaceState)[]).every((key) => next[key] === state![key])) return;
      if (next.view !== state?.view) marks = marksOf(next.view, tone());
      state = next;
      redraw();
    },
    setView,
  };
}
