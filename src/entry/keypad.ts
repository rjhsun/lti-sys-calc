/** Calculator keys for the entry fields. A key does what the same characters do when they are typed. */
import { convertLatexToMarkup } from 'mathlive';
import 'mathlive/static.css';
import type { Field } from './field';

type Command = 'left' | 'right' | 'backspace' | 'clear';
interface Key {
  /** LaTeX for the face. Keys that move or erase have an icon. */
  face: string;
  name: string;
  /** What to type. Keys with a command have none. */
  text: string;
  command?: Command;
  /** Power of ten shown beside a prefix. */
  power?: string;
}

const typed = (face: string, name: string, text: string): Key => ({ face, name, text });
const call = (word: string, name: string): Key => typed('\\mathrm{' + word + '}', name, word + '(');
const prefix = (letter: string, name: string, power: string): Key =>
  ({ face: '\\mathrm{' + (letter === 'u' ? '\\mu' : letter) + '}', name, text: letter, power });
const action = (command: Command, name: string): Key => ({ face: '', name, text: '', command });

const icons: Record<Command, string> = {
  left: 'M19 12H5m6-6-6 6 6 6',
  right: 'M5 12h14m-6-6 6 6-6 6',
  backspace: 'M9 5h11v14H9l-6-7zm3 4 5 6m0-6-5 6',
  clear: 'M5 7h14M10 7V4.500h4V7m-7 0 .8 12.500h8.400L17 7m-7 4v5m4-5v5',
};

/** Each group fills two rows, one after the other. */
const groups: { name: string; keys: Key[] }[] = [
  {
    name: 'Structure',
    keys: [
      typed('\\frac{a}{b}', 'Fraction', '/'),
      typed('x^2', 'Squared', '^{2}'),
      typed('x^n', 'Exponent', '^'),
      typed('\\sqrt{x}', 'Square root', '\\sqrt{}'),
      typed('e^x', 'Power of e', 'e^'),

      typed('(', 'Open parenthesis', '('),
      typed(')', 'Close parenthesis', ')'),
      typed('|x|', 'Absolute value', '|'),
      typed('\\cdot', 'Times', '*'),
      typed('\\pm', 'Plus or minus, for a list of poles or zeros', '\\pm'),
    ],
  },
  {
    name: 'Variables and constants',
    keys: [
      typed('t', 't, time', 't'),
      typed('s', 's, Laplace variable', 's'),
      typed('\\omega', 'ω, frequency', '\\omega'),

      typed('j', 'j, imaginary unit', 'j'),
      typed('\\pi', 'π', '\\pi'),
      typed('e', 'e', 'e'),
    ],
  },
  {
    name: 'Signals',
    keys: [
      typed('u(t)', 'Unit step', 'u(t)'),
      call('rect', 'Rectangular pulse with a width of 1'),
      call('cos', 'Cosine'),
      call('square', 'Square wave with a period of 2π'),
      call('triangle', 'Triangle wave with a period of 2π'),

      typed('\\delta(t)', 'Impulse', 'd(t)'),
      call('tri', 'Triangular pulse with a half width of 1'),
      call('sin', 'Sine'),
      call('sinc', 'sin(t)/t'),
      call('saw', 'Sawtooth wave with a period of 2π'),
    ],
  },
  {
    name: 'SI prefixes',
    keys: [
      prefix('p', 'pico', '−12'), prefix('n', 'nano', '−9'), prefix('u', 'micro', '−6'), prefix('m', 'milli', '−3'),
      prefix('k', 'kilo', '3'), prefix('M', 'mega', '6'), prefix('G', 'giga', '9'), prefix('T', 'tera', '12'),
    ],
  },
  {
    name: 'Move and erase',
    keys: [action('left', 'Move left'), action('right', 'Move right'), action('backspace', 'Backspace'), action('clear', 'Clear')],
  },
];

function face({ command, face: latex, power }: Key): string {
  if (command) return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + icons[command] + '"/></svg>';
  return '<span aria-hidden="true">' + convertLatexToMarkup(latex) + (power ? '<small>10<sup>' + power + '</sup></small>' : '') + '</span>';
}

function makeButton(key: Key): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.tabIndex = -1;
  button.setAttribute('aria-label', key.name);
  button.title = key.name;
  button.innerHTML = face(key);
  return button;
}

export function mountKeypad(host: HTMLElement, target: () => Field): void {
  host.classList.add('entry-keypad');
  host.setAttribute('role', 'toolbar');
  host.setAttribute('aria-label', 'Math keys');
  const strip = document.createElement('div');
  strip.className = 'entry-strip';
  host.append(strip);
  const buttons: HTMLButtonElement[] = [];

  for (const { name, keys } of groups) {
    const group = document.createElement('div');
    group.className = 'entry-keys';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', name);
    group.style.setProperty('--columns', String(Math.ceil(keys.length / 2)));
    for (const key of keys) {
      const button = makeButton(key);
      const run = () => key.command ? target().press(key.command) : target().insert(key.text);
      button.addEventListener('click', (event) => {
        run();
        // A key pressed from the keyboard keeps the focus, so that the next one is near.
        if (!event.detail) button.focus();
      });
      if (key.command && key.command !== 'clear') repeatWhileHeld(button, run);
      buttons.push(button);
      group.append(button);
    }
    strip.append(group);
  }
  buttons[0].tabIndex = 0;
  fadeEdges(strip);

  // The field keeps the focus while a pointer presses a key.
  host.addEventListener('mousedown', (event) => event.preventDefault());

  host.addEventListener('focusin', ({ target: current }) => {
    if (!(current instanceof HTMLButtonElement)) return;
    for (const button of buttons) button.tabIndex = button === current ? 0 : -1;
  });
  host.addEventListener('keydown', (event) => {
    const from = buttons.findIndex((button) => button === document.activeElement);
    if (from < 0 || event.ctrlKey || event.metaKey || event.altKey) return;
    const next = neighbor(buttons, from, event.key);
    if (!next) return;
    event.preventDefault();
    next.focus();
  });
}

/** The first press is an ordinary click. Holding on repeats it. */
function repeatWhileHeld(button: HTMLButtonElement, run: () => void): void {
  let timer = 0;
  const repeat = () => {
    run();
    timer = window.setTimeout(repeat, 70);
  };
  button.addEventListener('pointerdown', ({ button: which }) => {
    clearTimeout(timer);
    if (!which) timer = window.setTimeout(repeat, 450);
  });
  for (const end of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(end, () => clearTimeout(timer));
  button.addEventListener('contextmenu', (event) => event.preventDefault());
}

/** Shows on which side of a scrolling strip more waits. Call the result after the content changes. */
export function fadeEdges(strip: HTMLElement): () => void {
  strip.classList.add('fade-edges');
  const update = () => {
    strip.toggleAttribute('data-more-before', strip.scrollLeft > 2);
    strip.toggleAttribute('data-more-after', strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 2);
  };
  strip.addEventListener('scroll', update, { passive: true });
  new ResizeObserver(update).observe(strip);
  return update;
}

/** Follows what the eye sees, because the keys stand in two rows. */
function neighbor(buttons: HTMLButtonElement[], from: number, key: string): HTMLButtonElement | undefined {
  if (key === 'Home') return buttons[0];
  if (key === 'End') return buttons.at(-1);
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return undefined;
  const boxes = buttons.map((button) => button.getBoundingClientRect());
  const here = boxes[from];
  const sideways = key === 'ArrowLeft' || key === 'ArrowRight';
  const sign = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
  let best: HTMLButtonElement | undefined;
  let bestCost = Infinity;
  boxes.forEach((box, i) => {
    const x = box.left + box.width / 2 - here.left - here.width / 2;
    const y = box.top + box.height / 2 - here.top - here.height / 2;
    const along = sign * (sideways ? x : y);
    const across = Math.abs(sideways ? y : x);
    if (along < 4 || (sideways && across > here.height / 2)) return;
    const cost = sideways ? along : along * 20 + across;
    if (cost < bestCost) [best, bestCost] = [buttons[i], cost];
  });
  return best;
}
