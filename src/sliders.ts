import { convertLatexToMarkup } from 'mathlive';
import { numberText } from './entry/format';
import { parse } from './entry/parse';
import type { Node } from './entry/parse';
import type { Tone } from './model';
import { usable } from './state';

/** Rounds up to 1, 2 or 5 times a power of ten. */
function roundUp(size: number): number {
  const power = 10 ** Math.floor(Math.log10(size));
  return (([1, 2, 5, 10].find((step) => step * power >= size * (1 - 1e-9))) ?? 10) * power;
}

/** Reads a typed value such as 4.7k, −2 or 1/3. */
export function readValue(text: string): number | null {
  const evaluate = (node: Node): number => {
    switch (node.kind) {
      case 'number': return node.value;
      case 'sum': return node.parts.reduce((sum, part) => sum + evaluate(part), 0);
      case 'product': return node.parts.reduce((product, part) => product * evaluate(part), 1);
      case 'quotient': return evaluate(node.top) / evaluate(node.bottom);
      case 'power': return evaluate(node.base) ** evaluate(node.exponent);
      case 'euler': return Math.E;
      default: return NaN;
    }
  };
  try {
    const node = parse(text.replaceAll('−', '-').replaceAll('μ', 'u').replaceAll('π', '\\pi'));
    const value = node ? evaluate(node) : NaN;
    return usable(value) ? value : null;
  } catch {
    return null;
  }
}

interface Row {
  element: HTMLElement;
  range: HTMLInputElement;
  box: HTMLInputElement;
  low: number;
  high: number;
  value: number;
}

const steps = 1000;

/** Each slider stands under the entry that uses its letter. */
type Hosts = Record<Exclude<Tone, 'output'>, HTMLElement>;

export function mountSliders(hosts: Hosts, onChange: (name: string, value: number, done: boolean) => void) {
  const rows = new Map<string, Row>();

  /** Keeps the range unless the value leaves it, so the thumb does not jump. A typed value can also ask for a finer range. */
  function fitRange(row: Row, value: number, typed = false) {
    if (value > row.high || (typed && value !== 0 && Math.abs(value) < (row.high - Math.min(0, row.low)) / 200)) row.high = roundUp(Math.abs(value) * 2);
    if (value < 0 && value < row.low) row.low = -roundUp(-value * 2);
    if (value < 0 && row.high < -row.low) row.high = -row.low;
  }

  function show(name: string, row: Row, value: number) {
    row.range.value = String(Math.round((value - row.low) / (row.high - row.low) * steps));
    row.range.setAttribute('aria-valuetext', numberText(value));
    if (document.activeElement !== row.box) row.box.value = numberText(value, 4).replace(/\s/g, '');
    row.element.dataset.slider = name;
    row.value = value;
  }

  function create(name: string, value: number): Row {
    const element = document.createElement('div');
    element.className = 'slider';
    const spoken = name.replaceAll(/[\\{}]/g, '').replace('_', ' ');
    element.innerHTML = '<span class="slider-name">' + convertLatexToMarkup(name) + '<span> =</span></span>'
      + '<input class="slider-box" type="text" inputmode="text" autocomplete="off" spellcheck="false">'
      + '<input class="slider-range" type="range" min="0" max="' + steps + '" step="1">';
    const [box, range] = element.querySelectorAll('input');
    box.setAttribute('aria-label', 'Value of ' + spoken);
    range.setAttribute('aria-label', spoken);
    const row: Row = { element, range, box, low: 0, high: 10, value };
    fitRange(row, value, true);
    const fromRange = () => {
      const raw = row.low + (row.high - row.low) * Number(range.value) / steps;
      return Number(raw.toPrecision(4)) || 0;
    };
    // A swipe that begins on the slider sets a value before the browser takes it for a scroll. Put the old one back then.
    let before: number | null = null;
    let scrolled = false;
    range.addEventListener('pointerdown', () => {
      before = row.value;
      scrolled = false;
    });
    range.addEventListener('keydown', () => { scrolled = false; });
    range.addEventListener('pointercancel', () => {
      scrolled = true;
      if (before === null) return;
      show(name, row, before);
      onChange(name, before, true);
    });
    range.addEventListener('input', () => {
      if (scrolled) {
        show(name, row, row.value);
        return;
      }
      const next = fromRange();
      box.value = numberText(next, 4).replace(/\s/g, '');
      range.setAttribute('aria-valuetext', numberText(next));
      onChange(name, next, false);
    });
    range.addEventListener('change', () => { if (!scrolled) onChange(name, fromRange(), true); });
    const commit = () => {
      const next = readValue(box.value);
      if (next === null) {
        // Go back to the value in use, since the plots still show it.
        box.value = numberText(row.value, 4).replace(/\s/g, '');
        return;
      }
      fitRange(row, next, true);
      onChange(name, next, true);
    };
    box.addEventListener('change', commit);
    box.addEventListener('input', () => box.toggleAttribute('aria-invalid', readValue(box.value) === null));
    box.addEventListener('blur', () => box.removeAttribute('aria-invalid'));
    box.addEventListener('focus', () => box.select());
    box.addEventListener('keydown', (event) => { if (event.key === 'Enter') box.blur(); });
    return row;
  }

  return {
    update(names: Readonly<Record<keyof Hosts, readonly string[]>>, values: Readonly<Record<string, number>>, refit = false) {
      const all = [...names.input, ...names.system];
      for (const [name, row] of rows) {
        if (all.includes(name)) continue;
        row.element.remove();
        rows.delete(name);
      }
      for (const side of ['input', 'system'] as const) {
        const host = hosts[side];
        names[side].forEach((name, i) => {
          const value = values[name] ?? 1;
          let row = rows.get(name);
          if (!row) {
            row = create(name, value);
            rows.set(name, row);
          }
          fitRange(row, value, refit);
          if (host.children[i] !== row.element) host.insertBefore(row.element, host.children[i] ?? null);
          show(name, row, value);
        });
        host.hidden = names[side].length === 0;
      }
    },
  };
}
