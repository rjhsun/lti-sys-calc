/** Colors, canvas and SVG for the map and the surface. */
import type { Mark, RootKind } from './plane-roots';

export type Rgb = readonly [number, number, number];
export interface Paints {
  paper: Rgb;
  tone: Rgb;
  quiet: Rgb;
}

export function readColor(text: string): Rgb {
  const [r = 0, g = 0, b = 0] = (text.match(/[\d.]+(?:e-?\d+)?/g) ?? []).map(Number);
  const size = text.startsWith('color(') ? 255 : 1;
  return [r * size, g * size, b * size];
}
/** The canvas carries its colors in CSS properties, so that they follow the theme. */
export function readPaints(canvas: HTMLCanvasElement): Paints {
  const style = getComputedStyle(canvas);
  return { paper: readColor(style.backgroundColor), tone: readColor(style.color), quiet: readColor(style.outlineColor) };
}
export const mix = (a: Rgb, b: Rgb, amount: number): Rgb =>
  [a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount, a[2] + (b[2] - a[2]) * amount];
export const luminance = ([r, g, b]: Rgb) => 0.3 * r + 0.59 * g + 0.11 * b;
export const css = ([r, g, b]: Rgb, alpha = 1) =>
  'rgb(' + Math.round(r) + ' ' + Math.round(g) + ' ' + Math.round(b) + (alpha < 1 ? ' / ' + alpha : '') + ')';
export const pack = ([r, g, b]: Rgb) => (255 << 24 | Math.round(b) << 16 | Math.round(g) << 8 | Math.round(r)) >>> 0;

export function watchTheme(changed: () => void) {
  new MutationObserver(changed).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', changed);
}

export function fitCanvas(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D {
  const ratio = Math.min(2, devicePixelRatio);
  const [columns, rows] = [Math.round(width * ratio), Math.round(height * ratio)];
  if (canvas.width !== columns || canvas.height !== rows) [canvas.width, canvas.height] = [columns, rows];
  const context = canvas.getContext('2d')!;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  return context;
}

export const px = (value: number) => String(Math.round(value * 10) / 10);
const escapeText = (text: string) => text.replace(/[&<>"]/g, (letter) => '&#' + letter.charCodeAt(0) + ';');
export function textAt(x: number, y: number, text: string, name: string, anchor: 'start' | 'middle' | 'end' = 'middle'): string {
  return '<text class="' + name + '" x="' + px(x) + '" y="' + px(y) + '" text-anchor="' + anchor + '">' + escapeText(text) + '</text>';
}
export const lineAt = (x1: number, y1: number, x2: number, y2: number) => 'M' + px(x1) + ' ' + px(y1) + 'L' + px(x2) + ' ' + px(y2);

/** Slanted lines that fill a strip from top to bottom. They keep their distance on the screen at any zoom. */
export function hatch(from: number, to: number, height: number, gap = 11): string {
  let path = '';
  for (let sum = Math.ceil(from / gap) * gap; sum < to + height; sum += gap) {
    const [left, right] = [Math.max(from, sum - height), Math.min(to, sum)];
    if (right > left) path += lineAt(left, sum - left, right, sum - right);
  }
  return path;
}

/**
 * A cross or a ring around the origin of its own group. Marks of the input are hollow and those of the system are solid,
 * so that the origin does not rest on color alone. Both looks meet where the two share a root.
 */
export function symbolOf(kind: RootKind, origin: Mark['origin'], arm: number): string {
  const [first, second] = origin === 'both' ? ['input', 'system'] : [origin ?? 'unknown', origin ?? 'unknown'];
  const a = px(arm);
  const shapes = kind === 'pole'
    ? ['M-' + a + '-' + a + 'L' + a + ' ' + a, 'M-' + a + ' ' + a + 'L' + a + '-' + a]
    : ['M0-' + a + 'A' + a + ' ' + a + ' 0 0 0 0 ' + a, 'M0-' + a + 'A' + a + ' ' + a + ' 0 0 1 0 ' + a];
  const stroke = (source: string, shape: string) => '<path class="plane-stroke" data-origin="' + source + '" d="' + shape + '"/>';
  const hollow = first !== 'input' ? '' : '<path class="plane-core" d="' + shapes[0] + (second === 'input' ? shapes[1] : '') + '"/>';
  return '<path class="plane-halo" d="' + shapes.join('') + '"/>'
    + (kind === 'zero' ? '<circle class="plane-hole" r="' + a + '"/>' : '')
    + stroke(second, shapes[1]) + stroke(first, shapes[0]) + hollow;
}
