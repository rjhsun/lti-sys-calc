import type { InputForm } from './model';

/** What the page remembers, what a link carries and what undo restores. */
export interface State {
  /** LaTeX of each entry. */
  input: string;
  /** Follows the letter in the input. Without t, s or ω it says whether the input is x(t) or X(s). */
  form: InputForm;
  system: string;
  poles: string;
  zeros: string;
  gain: string;
  mode: 'formula' | 'roots';
  values: Record<string, number>;
}

export const starting: State = {
  input: 'u\\left(t\\right)',
  form: 'time',
  system: '\\frac{4}{s^2+as+4}',
  poles: '', zeros: '', gain: '1',
  mode: 'formula',
  values: { a: 1 },
};

const longest = 2000;
const deepest = 60;
/** Values beyond this overflow once a system multiplies a few of them. */
export const largest = 1e60;
export const usable = (value: number) => Number.isFinite(value) && Math.abs(value) <= largest && (value === 0 || Math.abs(value) >= 1 / largest);

/** How far braces and parentheses nest. */
function depth(latex: string): number {
  let [now, most] = [0, 0];
  for (const each of latex) {
    if (each === '{' || each === '(') most = Math.max(most, now += 1);
    else if (each === '}' || each === ')') now -= 1;
  }
  return most;
}
/** Commands that could carry a link, markup or a macro. No entry needs them. */
const unsafe = /\\(href|url|html|class|css|style|def|let|newcommand|require|input|include|unicode|csname)/i;

export function toHash(state: State): string {
  const query = new URLSearchParams();
  query.set('x', state.input);
  if (state.form === 'transform') query.set('d', 's');
  if (state.mode === 'roots') {
    query.set('p', state.poles);
    query.set('z', state.zeros);
    query.set('k', state.gain);
  } else query.set('h', state.system);
  for (const [name, value] of Object.entries(state.values)) query.set('v.' + name, String(value));
  return '#' + query.toString();
}

export function fromHash(hash: string): State | null {
  const query = new URLSearchParams(hash.replace(/^#/, ''));
  if (!query.has('x') && !query.has('h') && !query.has('p') && !query.has('z')) return null;
  const read = (name: string, otherwise = '') => {
    const text = (query.get(name) ?? otherwise).slice(0, longest);
    return unsafe.test(text) || depth(text) > deepest ? '' : text;
  };
  const values: Record<string, number> = {};
  for (const [key, text] of query) {
    const value = Number(text);
    if (key.startsWith('v.') && key.length < 40 && text.trim() && usable(value)) values[key.slice(2)] = value;
  }
  const roots = query.has('p') || query.has('z');
  return { input: read('x'), form: query.get('d') === 's' ? 'transform' : 'time', system: read('h'), poles: read('p'), zeros: read('z'), gain: read('k', '1'), mode: roots ? 'roots' : 'formula', values };
}

const same = (a: State, b: State) => JSON.stringify(a) === JSON.stringify(b);
const copy = (state: State): State => structuredClone(state);

/** Undo for the page as a whole. Typing inside a field has its own undo. */
export class History {
  private past: State[] = [];
  private future: State[] = [];
  private current: State;
  constructor(first: State) { this.current = copy(first); }

  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  record(state: State) {
    if (same(state, this.current)) return;
    this.past.push(this.current);
    if (this.past.length > 100) this.past.shift();
    this.current = copy(state);
    this.future = [];
  }
  undo(): State | null {
    const previous = this.past.pop();
    if (!previous) return null;
    this.future.push(this.current);
    this.current = previous;
    return copy(previous);
  }
  redo(): State | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push(this.current);
    this.current = next;
    return copy(next);
  }
}

export interface Example {
  name: string;
  state: Partial<State>;
}

/** Signals and systems only. Nothing here stands for a circuit. */
export const examples: readonly Example[] = [
  { name: 'Step into a ringing system', state: starting },
  { name: 'Everlasting cosine', state: { input: '\\cos\\left(5t\\right)', system: '\\frac{10}{s+10}' } },
  { name: 'Cosine switched on', state: { input: '\\cos\\left(5t\\right)u\\left(t\\right)', system: '\\frac{1}{s+1}' } },
  { name: 'Resonance', state: { input: '\\sin\\left(3t\\right)u\\left(t\\right)', system: '\\frac{9}{s^2+9}' } },
  { name: 'Pulse and moving average', state: { input: '\\operatorname{rect}\\left(t-1\\right)', system: '\\frac{1-e^{-as}}{as}', values: { a: 1 } } },
  { name: 'Notch', state: { input: '\\left(\\sin\\left(10t\\right)+\\sin\\left(at\\right)\\right)u\\left(t\\right)', system: '\\frac{s^2+100}{s^2+10s+100}', values: { a: 1 } } },
  { name: 'Square wave through a low-pass', state: { input: '\\operatorname{square}\\left(at\\right)', system: '\\frac{5}{s+5}', values: { a: 2 } } },
  { name: 'Gaussian pulse', state: { input: 'e^{-t^2}', system: '\\frac{1}{s+1}' } },
  { name: 'Ideal low-pass', state: { input: 'u\\left(t\\right)', system: '\\operatorname{rect}\\left(\\frac{\\omega}{20}\\right)' } },
  { name: 'Unstable system', state: { input: 'u\\left(t\\right)', system: '\\frac{1}{s^2-0.4s+4}' } },
  { name: 'Hidden unstable pole', state: { input: 'u\\left(t\\right)', system: '\\frac{s-1}{\\left(s-1\\right)\\left(s+2\\right)}' } },
  { name: 'No output', state: { input: '\\cos\\left(2t\\right)', system: '\\frac{1}{s^2+4}' } },
];
