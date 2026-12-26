/**
 * The equation entry. MathLive draws the formula, moves the caret and handles selection.
 * Every edit happens here, on a small tree of the formula, so that one key always does one predictable thing.
 */
import { MathfieldElement } from 'mathlive';
import 'mathlive/fonts.css';
import { isPrefix } from './parse';
import { spokenText } from './spoken';

export interface FieldOptions {
  label: string;
  value: string;
  /** For a list such as −1, −2 ± 3j. Typing +- gives ±. */
  list?: boolean;
  onChange: (latex: string) => void;
  onFocus?: () => void;
  onEnter?: () => void;
  onEscape?: () => void;
  /** Called when the field has nothing left to undo or redo, so that the page can take over. */
  onUndo?: (direction: 'undo' | 'redo') => void;
}

export interface Field {
  element: HTMLElement;
  get value(): string;
  /** Replaces the entry without calling onChange, and forgets what could be undone in the field. */
  setValue(latex: string): void;
  /** Types plain text key by key, or puts LaTeX at the caret. An empty box in the LaTeX takes the selection or the caret. */
  insert(latex: string): void;
  press(command: 'left' | 'right' | 'backspace' | 'clear'): void;
  focus(): void;
}

// The formula as a tree

type Row = Item[];
type Item =
  | { kind: 'symbol'; latex: string }
  | { kind: 'prefix'; letter: string }
  | { kind: 'function'; name: string; power?: Row }
  | { kind: 'fraction'; top: Row; bottom: Row }
  | { kind: 'scripts'; sub?: Row; sup?: Row }
  | { kind: 'fence'; mark: Mark; open?: boolean; body: Row; paren?: Paren }
  | { kind: 'root'; body: Row; paren?: Paren };
type Mark = '(' | '|';
/** Typing sqrt( or abs( leaves the parenthesis out. Its partner then ends the box. */
type Paren = 'expected' | 'open';
type SlotName = 'top' | 'bottom' | 'sub' | 'sup' | 'body';

interface Slot {
  name: SlotName;
  row: Row;
  /** An empty box is drawn when there is nothing in it. */
  boxed: boolean;
}
interface Place {
  row: Row;
  at: number;
}
/** One level on the way from the whole formula to the caret. The item sits in the row at that index. */
interface Step extends Place {
  item: Item;
  slot: Slot;
}

const symbol = (latex: string): Item => ({ kind: 'symbol', latex });
const symbols = (text: string): Row => Array.from(text, symbol);

/** In the order in which MathLive counts them. */
function slotsOf(item: Item): Slot[] {
  switch (item.kind) {
    case 'function': return item.power ? [{ name: 'sup', row: item.power, boxed: true }] : [];
    case 'fraction': return [{ name: 'top', row: item.top, boxed: true }, { name: 'bottom', row: item.bottom, boxed: true }];
    case 'scripts': return [
      ...item.sub ? [{ name: 'sub' as const, row: item.sub, boxed: true }] : [],
      ...item.sup ? [{ name: 'sup' as const, row: item.sup, boxed: true }] : [],
    ];
    case 'fence': return [{ name: 'body', row: item.body, boxed: item.mark === '|' }];
    case 'root': return [{ name: 'body', row: item.body, boxed: true }];
    default: return [];
  }
}

const operators = new Set(['+', '-', '\\pm', '\\cdot', '\\times', '/', ',', '=']);
const isSymbol = (item: Item | undefined, ...latex: string[]) => item?.kind === 'symbol' && latex.includes(item.latex);
const isOperator = (item: Item | undefined) => item?.kind === 'symbol' && operators.has(item.latex);
const isDigit = (item: Item | undefined) => item?.kind === 'symbol' && /^[\d.]$/.test(item.latex);
/** Letters that can carry a subscript. t, s, e, j, i and u have a fixed meaning. */
const isName = (item: Item | undefined) => item?.kind === 'symbol'
  && (/^[a-zA-Z]$/.test(item.latex) ? !'tsejiu'.includes(item.latex) : /^\\[a-zA-Z]+$/.test(item.latex))
  && !operators.has(item.latex) && !['\\pi', '\\delta', '\\infty'].includes(item.latex);
const carriesScripts = (item: Item | undefined) =>
  item !== undefined && item.kind !== 'function' && item.kind !== 'scripts' && !isOperator(item);
/** True when what stands before this point could end there. */
const isComplete = (row: Row, at: number) => at > 0 && !isOperator(row[at - 1])
  && !(row[at - 1].kind === 'function') && !isSymbol(row[at - 1], 'u', '\\delta');
const isWrapped = (row: Row) => row.length === 1 && row[0].kind === 'fence' && row[0].mark === '(' && !row[0].open && row[0].body.length > 0;
/** Drops parentheses around the whole row. */
const unwrap = (row: Row): Row => isWrapped(row) && row[0].kind === 'fence' ? row[0].body : row;
/** How far fractions, parentheses, roots and exponents stand inside each other. */
const depthOf = (row: Row): number => row.reduce((most, item) => Math.max(most, ...slotsOf(item).map((slot) => 1 + depthOf(slot.row))), 0);
/** Every level doubles the time that typesetting takes. No formula that fits on the page comes near this. */
const deepest = 10;
const mentions = (row: Row, ...latex: string[]): boolean => row.some((item) =>
  isSymbol(item, ...latex) || slotsOf(item).some((slot) => mentions(slot.row, ...latex)));
/** e^(−2s) and e^(−jω) are delays, and a delay usually stands over a whole fraction. */
const isDelay = (row: Row): boolean => mentions(row, 's') || (mentions(row, '\\omega') && mentions(row, 'j'));
/** A sum needs parentheses when its fraction bar goes away. */
const asFactor = (row: Row): Row =>
  row.some((item, i) => i > 0 && isSymbol(item, '+', '-', '\\pm')) ? [{ kind: 'fence', mark: '(', body: row }] : row;

// Words

const drawnByLatex = new Set(['cos', 'sin', 'cosh', 'sinh', 'exp']);
/** The last four are here so that the page can say that it does not know them, instead of showing sliders. */
const functionNames = ['cos', 'sin', 'cosh', 'sinh', 'exp', 'sinc', 'rect', 'tri', 'square', 'saw', 'triangle', 'tan', 'tanh', 'log', 'ln'];
const greekNames = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi',
  'rho', 'sigma', 'tau', 'phi', 'chi', 'psi', 'omega', 'Gamma', 'Delta', 'Theta', 'Lambda', 'Sigma', 'Phi', 'Psi', 'Omega'];
const isGreek = (command: string) => command.startsWith('\\') && [...greekNames, 'varepsilon', 'varphi'].includes(command.slice(1));
/** Other names for the unit step. */
const stepNames = ['step', 'heaviside'];
const words = new Set([...functionNames, ...greekNames, ...stepNames, 'sqrt', 'abs']);
const longestWord = 9;

function wordItem(word: string): Item {
  if (stepNames.includes(word)) return symbol('u');
  if (word === 'Meg') return symbol('M');
  if (word === 'sqrt') return { kind: 'root', body: [], paren: 'expected' };
  if (word === 'abs') return { kind: 'fence', mark: '|', open: true, body: [], paren: 'expected' };
  return functionNames.includes(word) ? { kind: 'function', name: word } : symbol('\\' + word);
}

/** Characters that a phone, another keyboard layout or a copied text can bring. */
const lookalikes: Record<string, string> = {
  '−': '-', '–': '-', '—': '-', '·': '*', '×': '*', '⋅': '*', '∗': '*', '÷': '/', '∕': '/', '⁄': '/', '±': '\\pm ', '∣': '|', '√': '\\sqrt ',
  '∞': '\\infty ', 'µ': '\\mu ', 'μ': '\\mu ', 'Ω': '\\Omega ', 'ϵ': '\\epsilon ', 'ϕ': '\\phi ',
  'α': '\\alpha ', 'β': '\\beta ', 'γ': '\\gamma ', 'δ': '\\delta ', 'ε': '\\varepsilon ', 'ζ': '\\zeta ', 'η': '\\eta ', 'θ': '\\theta ',
  'κ': '\\kappa ', 'λ': '\\lambda ', 'ν': '\\nu ', 'ξ': '\\xi ', 'π': '\\pi ', 'ρ': '\\rho ', 'σ': '\\sigma ', 'τ': '\\tau ', 'φ': '\\varphi ',
  'χ': '\\chi ', 'ψ': '\\psi ', 'ω': '\\omega ', 'Γ': '\\Gamma ', 'Δ': '\\Delta ', 'Θ': '\\Theta ', 'Λ': '\\Lambda ', 'Σ': '\\Sigma ',
  'Φ': '\\Phi ', 'Ψ': '\\Psi ', '\u2126': '\\Omega ', 'ⅇ': 'e', 'ⅈ': 'i', 'ⅉ': 'j', '°': '^\\circ ', '′': '\'', '’': '\'',
};
/** Small raised and lowered characters, each with the plain one it stands for. */
const [raised, lowered] = [
  ['⁰0', '¹1', '²2', '³3', '⁴4', '⁵5', '⁶6', '⁷7', '⁸8', '⁹9', '⁺+', '⁻-', '⁽(', '⁾)', '·*', '⋅*', 'ᵃa', 'ᵇb', 'ᶜc', 'ᵈd', 'ᵉe', 'ᶠf', 'ᵍg', 'ʰh', 'ⁱi', 'ʲj', 'ᵏk', 'ˡl',
    'ᵐm', 'ⁿn', 'ᵒo', 'ᵖp', 'ʳr', 'ˢs', 'ᵗt', 'ᵘu', 'ᵛv', 'ʷw', 'ˣx', 'ʸy', 'ᶻz'],
  ['₀0', '₁1', '₂2', '₃3', '₄4', '₅5', '₆6', '₇7', '₈8', '₉9', 'ₐa', 'ₑe', 'ₕh', 'ᵢi', 'ⱼj', 'ₖk', 'ₗl', 'ₘm', 'ₙn', 'ₒo', 'ₚp', 'ᵣr', 'ₛs', 'ₜt', 'ᵤu', 'ᵥv', 'ₓx'],
].map((pairs) => new Map(pairs.map((pair) => [pair[0], pair.slice(1)])));
const runOf = (known: ReadonlyMap<string, string>, starts = '') => {
  const all = [...known.keys()].join('');
  // A raised dot looks like any other, so it cannot start an exponent.
  return new RegExp('[' + all.replace(/[·⋅]/g, '') + '][' + all + ']*' + starts, 'g');
};
const [raisedRun, loweredRun] = [runOf(raised, '(?<![·⋅])'), runOf(lowered)];
/** Letters of the mathematical alphabets, which some programs use for italics. */
const styledLetters = /[\u{1D400}-\u{1D7FF}\uFF01-\uFF5E]/gu;
const plain = (text: string) => {
  const spell = (run: string, known: ReadonlyMap<string, string>) => Array.from(run, (letter) => known.get(letter)).join('');
  const group = (run: string) => run.length > 1 ? '{' + run + '}' : run;
  const flat = text.replace(styledLetters, (letter) => letter.normalize('NFKC'))
    .replace(raisedRun, (run) => '^' + group(spell(run, raised))).replace(loweredRun, (run) => '_' + group(spell(run, lowered)));
  return Array.from(flat, (letter) => lookalikes[letter] ?? letter).join('').replace(/ +(?=_)/g, '');
};
/** Marks without a shape and the ones around a quotation. They can go without a word. */
const harmless = /[\u00AD\u200B-\u200F\u2060-\u2064\uFE00-\uFE0F\uFEFF“”„«»]/;
/** Stands in for a character that has no meaning here. Without it, the rest would pass for the whole formula. */
const unreadable = (token: string): Item | null =>
  /^[^\u0000-\u007F]$/u.test(token) && !harmless.test(token) ? { kind: 'function', name: 'unreadable' } : null;

// Writing LaTeX

const boxColor = 'emptybox';
const emptyBox = '\\textcolor{' + boxColor + '}{\\placeholder{}}';

/** The view keeps what only the editor shows, which is unfinished or needless parentheses and empty boxes. */
function write(row: Row, view = false): string {
  return row.map((item) => writeItem(item, view)).reduce((before, next) =>
    before + (/\\[a-zA-Z]+$/.test(before) && /^[a-zA-Z]/.test(next) ? ' ' : '') + next, '');
}
function writeItem(item: Item, view: boolean): string {
  const box = (row: Row) => '{' + (row.length || !view ? write(row, view) : emptyBox) + '}';
  const wholeBox = (row: Row) => {
    const [only] = row;
    return box(!view && row.length === 1 && only.kind === 'fence' && only.mark === '(' && only.body.length ? only.body : row);
  };
  switch (item.kind) {
    case 'symbol': return item.latex;
    case 'prefix': return '\\mathrm{' + (item.letter === 'u' ? '\\mu' : item.letter) + '}';
    case 'function': return (drawnByLatex.has(item.name) ? '\\' + item.name : '\\operatorname{' + item.name + '}')
      + (item.power ? '^' + box(item.power) : '');
    case 'fraction': return '\\frac' + wholeBox(item.top) + wholeBox(item.bottom);
    case 'scripts': return (item.sub ? '_' + box(item.sub) : '') + (item.sup ? '^' + box(item.sup) : '');
    case 'root': return '\\sqrt' + wholeBox(item.body);
    case 'fence': {
      const close = item.open && view ? '?' : item.mark === '(' ? ')' : '|';
      const body = item.body.length || !view || item.mark === '(' ? write(item.body, view) : emptyBox;
      return '\\left' + item.mark + body + '\\right' + close;
    }
  }
}

// Reading

/** Puts an exponent or a subscript on what stands before it, and says whether that worked. */
function attach(row: Row, at: number, name: 'sub' | 'sup', content: Row): boolean {
  const left = row[at - 1];
  if (left?.kind === 'function') {
    if (name === 'sub' || left.power) return false;
    left.power = content;
    return true;
  }
  if (left?.kind === 'scripts') {
    if (left[name]) return false;
    left[name] = content;
    return true;
  }
  if (!carriesScripts(left)) return false;
  row.splice(at, 0, { kind: 'scripts', [name]: content });
  return true;
}

const spacing = /^\\([,!;: ]|quad|qquad|thinspace|displaystyle|textstyle|limits|nolimits|[bB]ig+[lrm]?|middle|enspace|space)$/;
const styled = /^\\(operatorname|mathrm|text|textrm|mathit|mathbf|mathsf|mathop|textit|textbf|rm|bm|boldsymbol)$/;
/** These can carry links, HTML, styles or macros. They go away together with their first argument. */
const unsafe = /^\\(href|url|html\w*|class|cssId|style|unicode|char|color|textcolor|colorbox|fcolorbox|bbox|error|require|input|include\w*|begin|end)$/;
const definition = /^\\([egx]?def|let|global|long|(re|provide)?newcommand|DeclareMathOperator)$/;
const equivalents: Record<string, string> = {
  '\\exponentialE': 'e', '\\imaginaryI': 'i', '\\imaginaryJ': 'j', '\\ast': '*', '\\vert': '|', '\\lvert': '|', '\\rvert': '|', '\\mid': '|',
  '\\lbrack': '[', '\\rbrack': ']', '\\lparen': '(', '\\rparen': ')', '\\{': '(', '\\}': ')', '\\lbrace': '(', '\\rbrace': ')',
  '\\mleft': '\\left', '\\mright': '\\right', '\\dfrac': '\\frac', '\\tfrac': '\\frac', '\\cfrac': '\\frac', '\\le': '<', '\\ge': '>',
};

/** Turns 45° into 45π/180, because angles here are in radians. */
function degrees(row: Row) {
  let from = row.length;
  while (from > 0 && isDigit(row[from - 1])) from -= 1;
  const digits = row.splice(from);
  if (digits.length) row.push({ kind: 'fraction', top: [...digits, symbol('\\pi')], bottom: symbols('180') });
}

/** Reads LaTeX and keeps only what an entry can hold. Nothing else ever reaches MathLive. */
class LatexReader {
  private at = 0;
  private bars = 0;
  private readonly tokens: string[];
  private readonly loose: boolean;
  /** Text from elsewhere can name functions without a backslash. In a formula from here the same letters are sliders. */
  constructor(latex: string, loose = false) {
    this.loose = loose;
    this.tokens = (plain(latex).match(/\\[a-zA-Z]+\*?|\\.|[^\s]/gu) ?? [])
      .map((token) => token.replace(/^(\\[a-zA-Z]+)\*$/, '$1')).filter((token) => !spacing.test(token))
      .map((token) => equivalents[token] ?? token);
  }

  row(ends: readonly string[] = []): Row {
    const row: Row = [];
    while (this.at < this.tokens.length && !ends.includes(this.tokens[this.at])) this.item(row);
    return row;
  }

  private accept(token: string) {
    if (this.tokens[this.at] !== token) return false;
    this.at += 1;
    return true;
  }

  private group(): Row {
    if (this.accept('{')) {
      const bars = this.bars;
      this.bars = 0;
      const row = this.row(['}']);
      this.bars = bars;
      this.accept('}');
      return row;
    }
    const row: Row = [];
    if (this.at < this.tokens.length && !['}', ')', ']', '\\right'].includes(this.tokens[this.at])) this.item(row);
    return row;
  }

  /** The raw text of the next group, for names. */
  private text(): string {
    if (!this.accept('{')) return this.tokens[this.at++] ?? '';
    let text = '';
    for (let depth = 1; this.at < this.tokens.length; this.at += 1) {
      const token = this.tokens[this.at];
      if (token === '{') depth += 1;
      else if (token === '}') depth -= 1;
      else if (!styled.test(token)) text += token;
      if (!depth) break;
    }
    this.at += 1;
    return text;
  }

  private option() {
    if (!this.accept('[')) return;
    while (this.at < this.tokens.length && !this.accept(']')) this.at += 1;
  }

  private name(row: Row, name: string) {
    if (/^[a-zA-Z]$/.test(name) || isGreek(name)) row.push(symbol(name));
    else if (greekNames.includes(name)) row.push(symbol('\\' + name));
    else if (/^[\d.]+$/.test(name)) row.push(...symbols(name));
    else if (stepNames.includes(name) || (name === 'Meg' && isDigit(row.at(-1)))) row.push(wordItem(name));
    else {
      const letters = name.replace(/[^a-zA-Z]/g, '');
      if (letters) row.push({ kind: 'function', name: letters });
    }
  }

  private fence(row: Row, mark: Mark, body: Row, open: boolean) {
    row.push(open ? { kind: 'fence', mark, open, body } : { kind: 'fence', mark, body });
  }

  /** Reads cos, sqrt(2) and the like when they stand there letter by letter. */
  private word(row: Row): boolean {
    let letters = '';
    for (let ahead = 0; ahead < longestWord && /^[a-zA-Z]$/.test(this.tokens[this.at + ahead] ?? ''); ahead += 1) letters += this.tokens[this.at + ahead];
    const name = leadingWord(letters);
    if (!name || name === 'mu' || name === 'nu') return false;
    this.at += name.length;
    const item = wordItem(name);
    if (item.kind !== 'root' && item.kind !== 'fence') row.push(item);
    else row.push({ ...item, body: unwrap(this.group()), ...(item.kind === 'fence' ? { open: false } : {}), paren: undefined } as Item);
    return true;
  }

  private item(row: Row) {
    if (this.loose && this.word(row)) return;
    const token = this.tokens[this.at++];
    if (/^[a-zA-Z\d.+\-,=/]$/.test(token)) row.push(symbol(token));
    else if (token === '*' || token === '\\cdot') row.push(symbol('\\cdot'));
    else if (token === '\\times') row.push(symbol(isDigit(row.at(-1)) && this.tokens.slice(this.at, this.at + 3).join('') === '10^' ? token : '\\cdot'));
    else if (token === '^' || token === '_') {
      const content = this.group();
      if (token === '^' && isSymbol(content[0], '\\circ')) degrees(row);
      else if (!attach(row, row.length, token === '^' ? 'sup' : 'sub', content)) row.push(...content);
    } else if (token === '{') {
      this.at -= 1;
      const content = this.group();
      // Keep the group whole for an exponent on it.
      if (content.length > 1 && this.tokens[this.at] === '^') this.fence(row, '(', content, false);
      else row.push(...content);
    } else if (token === '\\left') {
      const mark = this.tokens[this.at++] === '|' ? '|' : '(';
      const bars = this.bars;
      this.bars = 0;
      const body = this.row(['\\right']);
      this.bars = bars;
      const open = this.accept('\\right') ? this.tokens[this.at++] === '?' : true;
      this.fence(row, mark, body, open);
    } else if (token === '(' || token === '[') {
      const close = token === '(' ? ')' : ']';
      const bars = this.bars;
      this.bars = 0;
      const body = this.row([close, '}', '\\right']);
      this.bars = bars;
      this.accept(close);
      this.fence(row, '(', body, false);
    } else if (token === '|') {
      this.bars += 1;
      const body = this.row(['|', ')', ']', '}', '\\right']);
      this.bars -= 1;
      this.accept('|');
      this.fence(row, '|', body, false);
    } else if (token === '\\frac') {
      const top = this.group();
      row.push({ kind: 'fraction', top, bottom: this.group() });
    } else if (token === '\\sqrt') this.root(row);
    else if (styled.test(token)) this.name(row, this.text());
    else if (token === '\\placeholder' || unsafe.test(token)) {
      this.option();
      if (this.tokens[this.at] === '{') this.text();
    } else if (definition.test(token)) {
      if (this.tokens[this.at]?.startsWith('\\')) this.at += 1;
      else this.text();
      this.option();
      if (this.tokens[this.at] === '{') this.text();
    } else if (/^\\[a-zA-Z]+$/.test(token)) {
      const name = token.slice(1);
      if (token === '\\pm' || token === '\\infty') row.push(symbol(token));
      else if (functionNames.includes(name)) row.push({ kind: 'function', name });
      else if (isGreek(token) || token === '\\circ') row.push(symbol(token));
      // An unknown command stays visible as a word, and the parser then says so.
      else row.push({ kind: 'function', name });
    } else if (token === '<' || token === '>') row.push({ kind: 'function', name: token === '<' ? 'less' : 'greater' });
    // Without a word for it, δ′ would pass for δ.
    else if (token === '\'') row.push({ kind: 'function', name: 'prime' });
    else {
      const stranger = unreadable(token);
      if (stranger) row.push(stranger);
    }
  }

  private root(row: Row) {
    let index: Row | null = null;
    if (this.accept('[')) {
      index = this.row([']']);
      this.accept(']');
    }
    const body = unwrap(this.group());
    if (!index?.length) row.push({ kind: 'root', body });
    else row.push({ kind: 'fence', mark: '(', body }, { kind: 'scripts', sup: [{ kind: 'fraction', top: [symbol('1')], bottom: index }] });
  }
}

/** Reads text such as 1/(s+1) or exp(-2t)*u(t) the way a programming language would. */
class TextReader {
  private at = 0;
  private readonly tokens: string[];
  private readonly list: boolean;
  constructor(text: string, list: boolean) {
    this.tokens = plain(text).replace(/\*\*/g, '^').match(/\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|\\?[a-zA-Z]+|\s+|[^\s]/gu) ?? [];
    this.list = list;
  }

  private peek(ahead = 0) { return this.tokens[this.at + ahead]; }
  private skipSpace() { while (/^\s/.test(this.peek() ?? '')) this.at += 1; }

  row(close?: string): Row {
    const row: Row = [];
    // Where the current product starts, for a fraction bar that follows.
    let start = 0;
    for (this.skipSpace(); this.peek() !== undefined && this.peek() !== close; this.skipSpace()) {
      const token = this.peek();
      if (token === '/') {
        this.at += 1;
        const top = row.splice(start);
        const bottom: Row = [];
        this.skipSpace();
        this.factor(bottom, close);
        row.push({ kind: 'fraction', top: unwrap(top), bottom: unwrap(bottom) });
      } else if (['+', '-', '*', ',', ';', '=', '\\pm'].includes(token)) {
        this.at += 1;
        if (token === '-' && this.list && isSymbol(row.at(-1), '+')) row[row.length - 1] = symbol('\\pm');
        else row.push(symbol(token === '*' ? '\\cdot' : token === ';' ? ',' : token));
        start = row.length;
      } else this.factor(row, close);
    }
    if (close) this.at += 1;
    return row;
  }

  /** One number, name, call or parenthesis, with its exponent. */
  private factor(row: Row, close?: string) {
    const token = this.peek();
    if (token === undefined || token === close) return;
    this.at += 1;
    if (/^[\d.]/.test(token)) {
      const [digits, exponent] = token.toLowerCase().split('e');
      row.push(...symbols(digits));
      if (exponent) row.push(symbol('\\times'), ...symbols('10'), { kind: 'scripts', sup: symbols(exponent.replace('+', '')) });
    } else if (token === '(' || token === '[' || token === '{') {
      row.push({ kind: 'fence', mark: '(', body: this.row(token === '(' ? ')' : token === '[' ? ']' : '}') });
    } else if (token === '|') row.push({ kind: 'fence', mark: '|', body: this.row('|') });
    else if (/^\\?[a-zA-Z]/.test(token)) this.word(row, token);
    else if (token === '<' || token === '>') row.push({ kind: 'function', name: token === '<' ? 'less' : 'greater' });
    else if (token === '\'') row.push({ kind: 'function', name: 'prime' });
    else {
      const stranger = unreadable(token);
      if (stranger) row.push(stranger);
    }
    this.skipBeforePower();
    if (this.peek() === '^' && this.peek(1) === '\\circ') {
      this.at += 2;
      degrees(row);
    } else if (this.peek() === '^') {
      this.at += 1;
      const content = this.exponent(isSymbol(row.at(-1), 'e'), close);
      if (!attach(row, row.length, 'sup', content)) row.push(...content);
    }
  }

  private skipBeforePower() {
    if (/^\s/.test(this.peek() ?? '') && this.peek(1) === '^') this.at += 1;
  }

  /** Takes one name off the front of a run of letters and leaves the rest for the next turn. */
  private word(row: Row, token: string) {
    if (token.startsWith('\\')) {
      if (token === '\\sqrt') row.push(this.argument('sqrt'));
      else {
        row.push(symbol(token));
        this.subscript(row);
      }
      return;
    }
    const leading = isDigit(row.at(-1)) && token.startsWith('Meg') ? 'Meg' : leadingWord(token);
    // 2mu(t) is 2m times a step.
    const known = isDigit(row.at(-1)) && (leading === 'mu' || leading === 'nu') ? null : leading;
    const name = known ?? token[0];
    if (name.length < token.length) this.tokens[--this.at] = token.slice(name.length);
    const calls = this.peek() === '(';
    if (known === 'sqrt' || known === 'abs') row.push(this.argument(known));
    else if (known) row.push(wordItem(known));
    else row.push(symbol(name === 'w' ? '\\omega' : name === 'd' && calls ? '\\delta' : name));
    this.subscript(row);
  }

  private argument(word: 'sqrt' | 'abs'): Item {
    this.skipSpace();
    const inside: Row = [];
    this.factor(inside);
    return word === 'sqrt' ? { kind: 'root', body: unwrap(inside) } : { kind: 'fence', mark: '|', body: unwrap(inside) };
  }

  private subscript(row: Row) {
    if (!isName(row.at(-1))) return;
    const next = this.peek() ?? '';
    if (next === '_') {
      this.at += 1;
      const braced = this.peek() === '{';
      if (braced) this.at += 1;
      const name = this.peek() ?? '';
      if (!/^[a-zA-Z\d]/.test(name)) return;
      this.at += 1;
      if (braced && this.peek() === '}') this.at += 1;
      attach(row, row.length, 'sub', symbols(name));
    } else if (/^\d+$/.test(next)) {
      this.at += 1;
      attach(row, row.length, 'sub', symbols(next));
    }
  }

  /** After e the exponent runs on through letters and digits, so that e^-3t reads as written. */
  private exponent(euler: boolean, close?: string): Row {
    this.skipSpace();
    const row: Row = [];
    while (this.peek() === '-' || this.peek() === '+') row.push(symbol(this.tokens[this.at++]));
    this.factor(row, close);
    if (row.length === 1) return unwrap(row);
    const starts = () => /^(\\?[a-zA-Z]|\d|\.)/.test(this.peek() ?? '')
      && !(this.peek(1) === '(' && ['u', 'd', 'delta', '\\delta'].includes(this.peek()))
      && ![...functionNames, ...stepNames].includes(leadingWord(this.peek()) ?? '');
    while (euler && !mentionsCall(row) && starts()) this.factor(row, close);
    return row;
  }
}
const mentionsCall = (row: Row) => row.some((item) => item.kind === 'fence');
const leadingWord = (letters: string): string | null => {
  for (let length = Math.min(letters.length, longestWord); length > 1; length -= 1) {
    if (words.has(letters.slice(0, length))) return letters.slice(0, length);
  }
  return null;
};

const readAny = (text: string, list: boolean): Row =>
  /\\[a-zA-Z{}|]|[{}]/.test(text) ? new LatexReader(text, true).row() : new TextReader(text, list).row();

/** More than this does not fit into a link either. */
const longestPaste = 2000;
/** Drops what stands around a copied formula, which is dollar signs, brackets for displayed math and a name such as H(s) =. */
const bare = (text: string) => text.trim()
  .replace(/^(\$\$?|\\\[|\\\()([^]*?)(\$\$?|\\\]|\\\))[.,]?$/, '$2')
  .replace(/^\s*[a-zA-Z]\s*(\\left\s*)?\((\s|j|\\omega|[a-zA-Zω])+(\\right\s*)?\)\s*&?=/, '');
/** A formula that nests too far counts as empty. */
function readLatex(latex: string): Row {
  const row = new LatexReader(latex).row();
  return depthOf(row) > deepest ? [] : row;
}
/** What a field makes of an entry from elsewhere. Only this may reach the calculator, so that the page shows what it solves. */
export function cleanLatex(latex: string): string {
  const line = new Line(false);
  line.load(readLatex(latex));
  return write(line.root);
}

// Offsets. MathLive counts one place before the first item of a row, then the insides of an item before the item itself.

/** The letters inside a name that MathLive draws letter by letter. */
const spelled = (item: Item) => item.kind === 'function' && !drawnByLatex.has(item.name) ? item.name.length + 1 : 0;
const sizeOf = (item: Item): number => slotsOf(item).reduce((sum, slot) => sum + rowSize(slot), spelled(item) + 1);
const rowSize = ({ row, boxed }: { row: Row; boxed: boolean }): number =>
  1 + (row.length ? row.reduce((sum, item) => sum + sizeOf(item), 0) : boxed ? 1 : 0);

function placeAt(row: Row, offset: number): Place {
  let left = offset - 1;
  if (left < 0 || !row.length) return { row, at: 0 };
  for (let i = 0; i < row.length; i += 1) {
    const size = sizeOf(row[i]);
    if (left === size - 1) return { row, at: i + 1 };
    if (left < size - 1) {
      left -= spelled(row[i]);
      if (left < 0) return { row, at: i };
      for (const slot of slotsOf(row[i])) {
        if (left < rowSize(slot)) return placeAt(slot.row, left);
        left -= rowSize(slot);
      }
    }
    left -= size;
  }
  return { row, at: row.length };
}

function offsetOf(place: Place, row: Row, first = 0): number | null {
  let offset = first;
  for (let i = 0; i <= row.length; i += 1) {
    if (row === place.row && i === place.at) return offset;
    if (i === row.length) break;
    let inner = offset + 1 + spelled(row[i]);
    for (const slot of slotsOf(row[i])) {
      const found = offsetOf(place, slot.row, inner);
      if (found !== null) return found;
      inner += rowSize(slot);
    }
    offset += sizeOf(row[i]);
  }
  return null;
}

function trailTo(target: Row, row: Row): Step[] | null {
  if (row === target) return [];
  for (let at = 0; at < row.length; at += 1) {
    for (const slot of slotsOf(row[at])) {
      const rest = trailTo(target, slot.row);
      if (rest) return [{ item: row[at], slot, row, at }, ...rest];
    }
  }
  return null;
}

// Typing

type Key = 'digit' | 'letter' | 'sign' | 'times' | 'slash' | 'open' | 'raise' | 'end';

/** A formula with a caret and at most one selected stretch. Knows nothing about the page. */
class Line {
  root: Row = [];
  row: Row = this.root;
  at = 0;
  /** Where the selection in the row ends. Equal to `at` when nothing is selected. */
  to = 0;
  private readonly list: boolean;
  constructor(list: boolean) { this.list = list; }

  /** Takes over a formula, with the caret at an offset or at the end. */
  load(root: Row, offset = Infinity) {
    this.root = root;
    this.place(placeAt(root, offset));
    this.tidy();
  }
  place({ row, at }: Place) {
    this.row = row;
    this.at = this.to = Math.min(at, row.length);
  }

  get selected() { return this.to > this.at; }
  private get left(): Item | undefined { return this.row[this.at - 1]; }
  private get trail(): Step[] { return trailTo(this.row, this.root) ?? []; }

  get offset() { return offsetOf(this, this.root) ?? 0; }
  /** Takes the caret and selection from MathLive. */
  select(from: number, to: number) {
    const start = placeAt(this.root, from);
    if (from === to) {
      this.place(start);
      return;
    }
    const end = placeAt(this.root, to);
    const above = [...trailTo(start.row, this.root) ?? []];
    const below = [...trailTo(end.row, this.root) ?? []];
    // Climb to the row that holds both ends, and take whole items there.
    let depth = 0;
    while (above[depth] && below[depth] && above[depth].slot.row === below[depth].slot.row) depth += 1;
    this.row = depth ? above[depth - 1].slot.row : this.root;
    this.at = above[depth] ? above[depth].at : start.at;
    this.to = below[depth] ? below[depth].at + 1 : end.at;
  }

  private add(...items: Item[]) {
    this.row.splice(this.at, 0, ...items);
    this.place({ row: this.row, at: this.at + items.length });
  }
  private leave(step: Step) { this.place({ row: step.row, at: step.at + 1 }); }
  /** Takes out the selection. */
  private take(): Row {
    const items = this.row.splice(this.at, this.to - this.at);
    this.to = this.at;
    return items;
  }

  /** The outermost box that the caret can leave because everything up to it is finished. Parentheses keep their content. */
  private exit(wanted: (step: Step) => boolean): Step | null {
    let found: Step | null = null;
    let { row, at }: Place = this;
    for (const step of this.trail.reverse()) {
      if (step.slot.name === 'body' || at < row.length || !isComplete(row, at)) break;
      if (wanted(step)) found = step;
      ({ row } = step);
      at = step.at + 1;
    }
    return found;
  }
  private readonly inEuler = (step: Step) => step.slot.name === 'sup' && isSymbol(step.row[step.at - 1], 'e');

  /** Decides whether a key belongs in the exponent, subscript or denominator that holds the caret. */
  private stays(step: Step, key: Key): boolean {
    const { row } = this;
    if (this.at < row.length) return true;
    switch (step.slot.name) {
      case 'sup':
        if (!row.length || (row.length === 1 && isSymbol(row[0], '-', '+'))) return key !== 'end';
        if (this.inEuler(step)) return key !== 'end';
        return key === 'digit' && row.every((item) => isDigit(item) || isSymbol(item, '-', '+'));
      case 'sub': return !row.length || key === 'digit' || (key === 'letter' && !isDigit(row[0]));
      // 1/(s+1)+2 reads as written.
      case 'bottom': return !(isWrapped(row) && ['sign', 'times', 'slash'].includes(key));
      default: return true;
    }
  }
  private settle(key: Key) {
    if (key === 'sign' || key === 'times' || key === 'open') {
      const step = this.exit(this.inEuler);
      if (step && (key === 'sign' || mentions(step.slot.row, 't', 's', '\\omega'))) this.leave(step);
    } else if (key === 'slash') {
      // e^-t/2 keeps the 2 in the exponent.
      const step = this.exit(this.inEuler);
      if (step && isDelay(step.slot.row) && !mentions(step.slot.row, 't')) this.leave(step);
    }
    for (;;) {
      const step = this.trail.at(-1);
      if (!step || this.stays(step, key)) return;
      this.leave(step);
    }
  }

  /** Types one key. Returns false when the key has no meaning here. */
  type(key: string): boolean {
    if (this.selected && !'(|/^)'.includes(key)) this.take();
    if (/^[\d.]$/.test(key)) this.digit(key);
    else if (/^[a-zA-Z]$/.test(key)) this.letter(key);
    else if (key === '+' || key === '-') this.sign(key);
    else if (key === '*') this.times();
    else if (key === '/') this.fraction();
    else if (key === '^') this.raise();
    else if (key === '_') this.lower();
    else if (key === '(' || key === '[' || key === '{') this.open('(');
    else if (key === ')' || key === ']' || key === '}') this.close('(');
    else if (key === '|') this.bar();
    else if (key === ' ') this.space();
    else if (key === ',' || key === '=' || (key === ';' && this.list)) this.separate(key === '=' ? key : ',');
    else return false;
    this.tidy();
    return true;
  }

  private digit(key: string) {
    this.settle('digit');
    if (key !== '.') {
      if (this.scientific(key)) return;
      // 2k1 can only mean a slider k with a subscript.
      if (this.left?.kind === 'prefix' && this.left.letter !== 'u') this.row[this.at - 1] = symbol(this.left.letter);
      if (isName(this.left)) {
        const sub = symbols(key);
        this.row.splice(this.at, 0, { kind: 'scripts', sub });
        this.place({ row: sub, at: 1 });
        return;
      }
    }
    this.add(symbol(key));
  }

  /** Turns 3e-3 into 3 × 10⁻³, so that it cannot be mistaken for 3·e − 3. */
  private scientific(key: string): boolean {
    const signed = isSymbol(this.left, '-', '+');
    const e = this.at - (signed ? 2 : 1);
    if (!isSymbol(this.row[e], 'e') || !isDigit(this.row[e - 1])) return false;
    const sup = symbols((isSymbol(this.left, '-') ? '-' : '') + key);
    this.row.splice(e, this.at - e, symbol('\\times'), ...symbols('10'), { kind: 'scripts', sup });
    this.place({ row: sup, at: sup.length });
    return true;
  }

  private letter(key: string) {
    this.settle('letter');
    this.add(symbol(key));
    const found = this.wordBefore();
    if (found) {
      this.row.splice(found.from, this.at - found.from);
      this.place({ row: this.row, at: found.from });
      this.word(found.word);
    } else if (key === 'w') this.row[this.at - 1] = symbol('\\omega');
  }

  private wordBefore(): { word: string; from: number } | null {
    let text = '';
    let found: { word: string; from: number } | null = null;
    for (let i = this.at - 1; i >= 0 && text.length < longestWord; i -= 1) {
      const item = this.row[i];
      // sin becomes sinc, tri becomes triangle and ψ can turn out to be the middle of epsilon.
      const part = item.kind === 'prefix' ? item.letter
        : item.kind === 'function' && !item.power ? item.name
        : item.kind === 'symbol' ? /^\\?([a-zA-Z]+)$/.exec(item.latex)?.[1] : undefined;
      if (!part) break;
      text = part + text;
      // 2mu(t) is 2m times a step.
      if (words.has(text) && !(item.kind === 'prefix' && (text === 'mu' || text === 'nu'))) found = { word: text, from: i };
      else if (text === 'Meg' && item.kind === 'prefix') found = { word: text, from: i };
    }
    return found;
  }

  private word(word: string) {
    const item = wordItem(word);
    if (item.kind !== 'symbol') {
      const step = this.exit(this.inEuler);
      if (step) this.leave(step);
    }
    this.add(item);
    if (item.kind === 'root' || item.kind === 'fence') this.place({ row: item.body, at: 0 });
  }

  private sign(key: '+' | '-') {
    if (key === '-' && this.list && isSymbol(this.left, '+')) {
      this.row[this.at - 1] = symbol('\\pm');
      return;
    }
    this.settle('sign');
    this.add(symbol(key));
  }

  private times() {
    if (isSymbol(this.left, '\\cdot')) {
      // ** is a power in some languages.
      this.row.splice(this.at - 1, 1);
      this.place({ row: this.row, at: this.at - 1 });
      this.raise();
      return;
    }
    this.settle('times');
    if (isComplete(this.row, this.at)) this.add(symbol('\\cdot'));
  }

  private separate(key: ',' | '=') {
    for (let step = this.trail.at(-1); step && step.slot.name !== 'body'; step = this.trail.at(-1)) this.leave(step);
    this.add(symbol(key));
  }

  private fraction() {
    let top: Row;
    if (this.selected) top = this.take();
    else {
      this.settle('slash');
      const step = this.trail.at(-1);
      if (step?.slot.name === 'bottom' && !this.row.length) return;
      let from = this.at;
      while (from > 0 && (!isOperator(this.row[from - 1]) || isSymbol(this.row[from - 1], '\\times'))) from -= 1;
      top = this.row.splice(from, this.at - from);
      this.place({ row: this.row, at: from });
    }
    const item: Item = { kind: 'fraction', top: unwrap(top), bottom: [] };
    this.add(item);
    this.place({ row: item.top.length ? item.bottom : item.top, at: 0 });
  }

  private raise() {
    if (this.selected) {
      const items = this.take();
      this.add(...items.length === 1 && carriesScripts(items[0]) ? items : [{ kind: 'fence', mark: '(', body: items } as const]);
    } else this.settle('raise');
    this.wrapFraction();
    const sup: Row = [];
    if (attach(this.row, this.at, 'sup', sup)) this.place({ row: sup, at: 0 });
    else {
      const { left } = this;
      const present = left?.kind === 'scripts' ? left.sup : left?.kind === 'function' ? left.power : undefined;
      if (present) this.place({ row: present, at: present.length });
    }
  }

  /** An exponent beside a bare fraction would look as if it belonged to a part of it. */
  private wrapFraction() {
    const { left } = this;
    if (left?.kind === 'fraction') this.row[this.at - 1] = { kind: 'fence', mark: '(', body: [left] };
  }

  private lower() {
    this.settle('raise');
    if (this.left?.kind === 'prefix') this.row[this.at - 1] = symbol(this.left.letter === 'u' ? '\\mu' : this.left.letter);
    const base = this.left?.kind === 'scripts' ? this.row[this.at - 2] : this.left;
    const sub: Row = [];
    if (isName(base) && attach(this.row, this.at, 'sub', sub)) this.place({ row: sub, at: 0 });
  }

  private open(mark: Mark) {
    if (this.selected) {
      this.add({ kind: 'fence', mark, body: this.take() });
      return;
    }
    if (mark === '(') {
      const holder = this.trail.at(-1)?.item;
      if (holder && 'paren' in holder && holder.paren === 'expected' && !this.row.length) {
        holder.paren = 'open';
        return;
      }
    }
    if (!(mark === '(' && this.call()) && this.left?.kind !== 'function') this.settle('open');
    // Everything up to the end or the next comma moves inside until the other parenthesis is typed.
    const comma = this.row.findIndex((item, i) => i >= this.at && isSymbol(item, ','));
    const body = this.row.splice(this.at, (comma < 0 ? this.row.length : comma) - this.at);
    this.add({ kind: 'fence', mark, open: true, body });
    this.place({ row: body, at: 0 });
  }

  /** Recognizes u( and d(. A step or an impulse never belongs in an exponent or a denominator. */
  private call(): boolean {
    const { left } = this;
    const isStep = isSymbol(left, 'u') || (left?.kind === 'prefix' && left.letter === 'u');
    if (!isStep && !isSymbol(left, 'd', '\\delta')) return false;
    this.row.splice(this.at - 1, 1);
    this.place({ row: this.row, at: this.at - 1 });
    const step = this.exit((candidate) => candidate.slot.name === 'bottom' || this.inEuler(candidate));
    if (step) this.leave(step);
    this.add(symbol(isStep ? 'u' : '\\delta'));
    return true;
  }

  private close(mark: Mark) {
    const { trail } = this;
    if (this.selected) this.place({ row: this.row, at: this.to });
    for (let i = trail.length - 1; i >= 0; i -= 1) {
      const step = trail[i];
      const { item } = step;
      if (item.kind !== 'fence' && item.kind !== 'root') continue;
      if ((item.kind === 'fence' && item.mark === mark) || (mark === '(' && item.paren === 'open')) {
        const rest = item.body.splice(i === trail.length - 1 ? this.at : trail[i + 1].at + 1);
        if (item.kind === 'fence') delete item.open;
        delete item.paren;
        step.row.splice(step.at + 1, 0, ...rest);
        this.leave(step);
        this.leaveWrappedExponent(trail[i - 1]);
        return;
      }
      if (item.kind === 'fence') return;
    }
    if (mark === '|') return;
    // Without a partner the parenthesis takes everything before it.
    this.settle('end');
    let from = this.at;
    while (from > 0 && !isSymbol(this.row[from - 1], ',')) from -= 1;
    if (!isComplete(this.row, this.at)) return;
    const body = this.row.splice(from, this.at - from);
    this.place({ row: this.row, at: from });
    this.add({ kind: 'fence', mark, body });
  }

  /** e^(-3t) needs no parentheses once it is typed. */
  private leaveWrappedExponent(step: Step | undefined) {
    if (step?.slot.name !== 'sup' || !isWrapped(this.row)) return;
    const [fence] = this.row;
    if (fence.kind === 'fence') this.row.splice(0, 1, ...fence.body);
    this.leave(step);
  }

  private bar() {
    if (this.selected) {
      this.open('|');
      return;
    }
    const holder = this.trail.reverse().find(({ item }) => item.kind === 'fence')?.item;
    if (holder?.kind !== 'fence' || holder.mark !== '|') this.open('|');
    else if (isComplete(this.row, this.at)) this.close('|');
    else if (holder.body.length) this.open('|');
  }

  /** Leaves an exponent, a subscript or a root. A denominator goes on, so that spaces between its terms do no harm. */
  private space() {
    if (this.at < this.row.length) return;
    for (const step of this.trail.reverse()) {
      if (step.item.kind === 'fence' || !isComplete(this.row, this.at)) return;
      if (step.item.kind !== 'fraction') {
        this.leave(step);
        return;
      }
      // A fraction inside an exponent ends together with it.
      if (!this.exit(({ slot }) => slot.name === 'sup')) return;
    }
  }
  /** Puts finished items at the caret. An empty box in them takes the selection or the caret. */
  insert(items: Row) {
    if (!items.length) return;
    const chosen = this.selected ? this.take() : [];
    if (items[0].kind === 'scripts') {
      this.add(...chosen.length > 1 ? [{ kind: 'fence', mark: '(', body: chosen } as const] : chosen);
      this.settle('raise');
      if (items[0].sup) this.wrapFraction();
      const { sub, sup } = items[0];
      const present = sup ?? sub;
      if (present && attach(this.row, this.at, sup ? 'sup' : 'sub', present)) {
        if (!present.length) this.place({ row: present, at: 0 });
        else if (this.row[this.at]?.kind === 'scripts') this.place({ row: this.row, at: this.at + 1 });
      }
      this.tidy();
      return;
    }
    this.settle('letter');
    this.add(...items);
    const box = items.flatMap(emptySlots)[0];
    if (box && chosen.length) box.push(...unwrap(chosen));
    else if (box) this.place({ row: box, at: 0 });
    this.tidy();
  }

  backspace() {
    if (this.selected) this.take();
    else this.eraseOne();
    this.tidy();
  }
  private eraseOne() {
    const { left } = this;
    if (!left) {
      this.dissolve();
      return;
    }
    if (left.kind === 'fraction') this.place({ row: left.bottom, at: left.bottom.length });
    else if (left.kind === 'root') this.place({ row: left.body, at: left.body.length });
    else if (left.kind === 'fence') {
      left.open = true;
      this.place({ row: left.body, at: left.body.length });
    } else if (left.kind === 'scripts' || (left.kind === 'function' && left.power)) {
      const slot = slotsOf(left).at(-1)!;
      this.place({ row: slot.row, at: slot.row.length });
      if (slot.row.length) this.eraseOne();
      if (!slot.row.length) this.dissolve();
    } else {
      this.row.splice(this.at - 1, 1);
      this.place({ row: this.row, at: this.at - 1 });
    }
  }

  /** Backspace at the start of a box takes the box away and keeps what is worth keeping. */
  private dissolve() {
    const step = this.trail.at(-1);
    if (!step) return;
    const { item, row, at, slot } = step;
    if (item.kind === 'scripts' || item.kind === 'function') {
      if (slot.row.length) {
        this.place({ row, at: item.kind === 'function' ? at + 1 : at });
        return;
      }
      if (item.kind === 'function') delete item.power;
      else delete item[slot.name as 'sub' | 'sup'];
      if (item.kind === 'scripts' && !item.sub && !item.sup) row.splice(at, 1);
      this.place({ row, at: row[at] === item ? at + 1 : at });
      return;
    }
    if (item.kind === 'fraction') {
      const inTop = slot.name === 'top';
      if (inTop && item.top.length) {
        this.place({ row, at });
        return;
      }
      const top = asFactor(item.top);
      row.splice(at, 1, ...top, ...item.bottom.length && item.top.length ? asFactor(item.bottom) : item.bottom);
      this.place({ row, at: at + (inTop ? 0 : top.length) });
      return;
    }
    if (item.kind !== 'fence' && item.kind !== 'root') return;
    row.splice(at, 1, ...item.body);
    this.place({ row, at });
  }

  deleteForward() {
    if (this.selected) this.take();
    else {
      const right = this.row[this.at];
      const slot = right && slotsOf(right)[0];
      if (slot?.row.length) this.place({ row: slot.row, at: 0 });
      else if (right) this.row.splice(this.at, 1);
      else {
        const step = this.trail.at(-1);
        if (step) this.leave(step);
      }
    }
    this.tidy();
  }

  /** Removes back to the last operator, or that operator. */
  deleteWord() {
    if (this.selected || !this.at) {
      this.backspace();
      return;
    }
    let from = this.at - 1;
    while (from > 0 && !isOperator(this.row[from - 1]) && !isOperator(this.row[from])) from -= 1;
    this.at = from;
    this.backspace();
  }

  /**
   * Closes and drops parentheses that the caret has left, and removes an exponent that lost its base.
   * Sets a letter upright exactly when the parser reads it as a prefix. Says whether anything changed.
   */
  tidy(row: Row = this.root, holding = new Set(this.trail.map(({ item }) => item))): boolean {
    let changed = false;
    for (let i = 0; i < row.length; i += 1) {
      const scale = asScale(row, i);
      if (scale) {
        row[i] = scale;
        changed = true;
      }
      const item = row[i];
      for (const slot of slotsOf(item)) {
        if (slot.name !== 'sub') changed = this.tidy(slot.row, holding) || changed;
      }
      if (item.kind === 'scripts' && !carriesScripts(row[i - 1])) {
        row.splice(i, 1);
        if (holding.has(item) || (this.row === row && this.at > i)) this.place({ row, at: holding.has(item) ? i : this.at - 1 });
        i -= 1;
        changed = true;
      }
      if ('paren' in item && item.paren === 'expected' && item.body.length) delete item.paren;
      if (holding.has(item)) continue;
      if (item.kind === 'fence' && item.open) {
        delete item.open;
        changed = true;
      }
      if (item.kind === 'fraction' && (isWrapped(item.top) || isWrapped(item.bottom))) {
        item.top = this.unwrapped(item.top);
        item.bottom = this.unwrapped(item.bottom);
        changed = true;
      }
      if (item.kind === 'root' && isWrapped(item.body)) {
        item.body = this.unwrapped(item.body);
        changed = true;
      }
    }
    return changed;
  }
  private unwrapped(row: Row): Row {
    const inside = unwrap(row);
    if (this.row === row) this.place({ row: inside, at: this.at ? inside.length : 0 });
    return inside;
  }
}

/** The item that should stand here instead, because a digit came or went before it. */
function asScale(row: Row, at: number): Item | null {
  const item = row[at];
  const next = row[at + 1];
  const letter = item.kind === 'prefix' ? item.letter : item.kind !== 'symbol' ? '' : item.latex === '\\mu' ? 'u' : item.latex;
  const isScale = isPrefix(letter) && isDigit(row[at - 1]) && !(next?.kind === 'scripts' && next.sub)
    && !(isSymbol(item, 'u') && next?.kind === 'fence' && next.mark === '(');
  if (isScale === (item.kind === 'prefix')) return null;
  return isScale ? { kind: 'prefix', letter } : symbol(letter === 'u' ? '\\mu' : letter);
}

const emptySlots = (item: Item): Row[] => slotsOf(item).flatMap(({ row }) => row.length ? row.flatMap(emptySlots) : [row]);

// The field on the page

interface Moment {
  latex: string;
  offset: number;
}

const navigation = /^(move(To(Previous|Next)(Char|Word)|To(Mathfield|Group)(Start|End)|Up|Down)|extend\w+|selectAll)$/;
/** Letters and digits typed within this time undo together. */
const typingPause = 500;

let prepared = false;
function prepareMathLive() {
  if (prepared) return;
  prepared = true;
  // The style sheet brings the fonts.
  MathfieldElement.fontsDirectory = null;
  MathfieldElement.soundsDirectory = null;
  // It would still open an audio device to play nothing.
  MathfieldElement.playSound = async () => {};
}

export function mountField(host: HTMLElement, options: FieldOptions): Field {
  prepareMathLive();
  const line = new Line(options.list ?? false);
  const mf = new MathfieldElement();
  mf.setAttribute('aria-label', options.label);
  const frame = document.createElement('div');
  frame.className = 'entry-math';

  // Drawing

  let showing = false;
  function show() {
    showing = true;
    mf.setValue(write(line.root, true), { silenceNotifications: true, selectionMode: 'after', format: 'latex', mode: 'math' });
    // A count that differs would mean that MathLive reads the formula in another way. The end is then the safe place.
    const agrees = mf.lastOffset === rowSize({ row: line.root, boxed: false }) - 1;
    mf.position = agrees ? line.offset : mf.lastOffset;
    showing = false;
    if (mf.hasFocus()) mf.executeCommand('scrollIntoView');
    clearTimeout(describeLater);
    describeLater = window.setTimeout(describe, 200);
  }
  let describeLater = 0;
  /** A screen reader finds no text in the box where MathLive listens for keys. */
  function describe() {
    sink()?.setAttribute('aria-description', spokenText(write(line.root)) || 'Empty');
  }
  function readCaret() {
    const [from, to] = mf.selection.ranges[0];
    line.select(Math.min(from, to), Math.max(from, to));
  }

  // Changes and undo

  let past: Moment[] = [];
  let future: Moment[] = [];
  let lastKind = '';
  let lastTime = 0;
  let sent = '';
  const now = (): Moment => ({ latex: write(line.root, true), offset: line.offset });

  function tell() {
    const latex = write(line.root);
    if (latex === sent) return;
    sent = latex;
    options.onChange(latex);
  }
  /** Runs one edit as one step of undo. Edits of the same kind in quick succession share a step. */
  function edit(change: () => void, kind = '') {
    readCaret();
    const before = now();
    change();
    if (depthOf(line.root) > deepest) line.load(new LatexReader(before.latex).row(), before.offset);
    if (write(line.root, true) !== before.latex) {
      const time = performance.now();
      if (!kind || kind !== lastKind || time - lastTime > typingPause) {
        past.push(before);
        if (past.length > 200) past.shift();
      }
      lastKind = kind;
      lastTime = time;
      future = [];
    }
    show();
    tell();
  }
  function travel(from: Moment[], to: Moment[]) {
    const target = from.pop();
    if (!target) {
      options.onUndo?.(from === past ? 'undo' : 'redo');
      return;
    }
    readCaret();
    to.push(now());
    line.load(new LatexReader(target.latex).row(), target.offset);
    lastKind = '';
    show();
    tell();
  }
  /** Tidies up after the caret has moved. When the field loses the focus, every part counts as finished. */
  function settle(leaving = false) {
    if (showing) return;
    readCaret();
    if ((line.selected && !leaving) || !(leaving ? line.tidy(line.root, new Set()) : line.tidy())) return;
    show();
    tell();
  }

  function typeText(text: string) {
    // The parser reads 30deg as an angle.
    if (text === '°') text = 'deg';
    for (const key of plain(text).match(/\\[a-zA-Z]+ ?|[^]/g) ?? []) {
      if (key.startsWith('\\') && key.length > 1) {
        // μ after a digit is the prefix, as if typed with u.
        if (key.trim() === '\\mu' && line.row[line.at - 1]?.kind === 'symbol' && /\d/.test(write(line.row.slice(line.at - 1, line.at)))) line.type('u');
        else line.insert(new LatexReader(key + (key.startsWith('\\sqrt') ? '{}' : '')).row());
      } else line.type(key);
    }
  }
  const typeKeys = (text: string) => edit(() => typeText(text), /^[a-zA-Z\d.]$/.test(text) ? 'text' : '');

  const commands = {
    backspace: () => edit(() => line.backspace(), 'erase'),
    delete: () => edit(() => line.deleteForward(), 'erase'),
    word: () => edit(() => line.deleteWord()),
    clear: () => edit(() => line.load([])),
    undo: () => travel(past, future),
    redo: () => travel(future, past),
    enter: () => { settle(true); options.onEnter?.(); },
  };

  // Keyboard

  function handle(event: Event, run?: () => void) {
    event.preventDefault();
    event.stopImmediatePropagation();
    run?.();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.isComposing || event.key === 'Process' || event.key === 'Unidentified' || event.key === 'Dead') return;
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (event.key === 'Backspace' || event.key === 'Delete') {
      if (command || event.altKey) handle(event, event.key === 'Delete' ? commands.delete : commands.word);
      else handle(event, event.key === 'Delete' || event.shiftKey ? commands.delete : commands.backspace);
    } else if (command && !event.altKey && (key === 'z' || key === 'y')) {
      handle(event, key === 'y' || event.shiftKey ? commands.redo : commands.undo);
    } else if (event.key === 'Enter') handle(event, commands.enter);
    else if (event.key === 'Escape') options.onEscape?.();
    else if (event.key.length === 1) {
      // AltGr arrives as Ctrl with Alt. Option on a Mac gives letters such as π.
      const typed = event.getModifierState('AltGraph') || (command ? false : !event.altKey || event.key.charCodeAt(0) > 126);
      if (typed) handle(event, () => typeKeys(event.key));
      else if (!command) handle(event);
    }
  }

  /** What the phone keyboard has composed so far. Its text is compared with this, because it rewrites whole words. */
  let composed = '';
  function compose(text: string) {
    const next = text.normalize('NFD').replace(/(.)\u0302/g, '^$1').normalize('NFC');
    let same = 0;
    while (same < composed.length && composed[same] === next[same]) same += 1;
    const erase = composed.length - same;
    composed = next;
    if (!erase && same === next.length) return;
    edit(() => {
      for (let i = 0; i < erase; i += 1) line.backspace();
      typeText(next.slice(same));
    }, 'text');
  }

  function onBeforeInput(event: InputEvent) {
    // MathLive sends events of the same name about its own changes.
    if (!event.isTrusted) return;
    if (event.inputType === 'insertCompositionText' || event.isComposing) {
      event.stopImmediatePropagation();
      return;
    }
    const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? '';
    handle(event, () => {
      if (event.inputType === 'insertText') {
        if (text) typeKeys(text);
      } else if (event.inputType === 'insertReplacementText') paste(text);
      else if (event.inputType === 'insertLineBreak' || event.inputType === 'insertParagraph') commands.enter();
      else if (event.inputType === 'historyUndo') commands.undo();
      else if (event.inputType === 'historyRedo') commands.redo();
      else if (event.inputType === 'deleteWordBackward' || event.inputType === 'deleteSoftLineBackward') commands.word();
      else if (event.inputType === 'deleteContentForward') commands.delete();
      else if (event.inputType.startsWith('delete')) commands.backspace();
    });
  }

  // Clipboard

  function paste(text: string) {
    const items = text.length > longestPaste ? [] : readAny(bare(text), options.list ?? false);
    if (items.length) edit(() => line.insert(items));
  }
  function onCopy(event: ClipboardEvent) {
    readCaret();
    if (line.selected) event.clipboardData?.setData('text/plain', write(line.row.slice(line.at, line.to)));
    handle(event, line.selected && event.type === 'cut' ? commands.backspace : undefined);
  }

  // Pointer and focus

  const sink = () => mf.shadowRoot?.querySelector<HTMLElement>('[part=keyboard-sink]') ?? null;
  const focusNow = () => (sink() ?? mf).focus({ preventScroll: true });
  let pressed = false;
  let firstTouch = false;

  function onPointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    if (event.pointerType === 'touch') {
      // The first touch may be the start of a scroll. A tap ends in a click.
      firstTouch = !mf.hasFocus();
      if (firstTouch) event.stopImmediatePropagation();
      return;
    }
    pressed = true;
    // MathLive waits before it takes the focus, and a key typed at once would be lost.
    focusNow();
  }
  function onClick(event: MouseEvent) {
    // Safari shows the keyboard only for a focus inside the tap itself.
    focusNow();
    if (!firstTouch) return;
    firstTouch = false;
    const offset = mf.getOffsetFromPoint(event.clientX, event.clientY);
    if (offset >= 0) mf.position = offset;
  }

  /** MathLive builds its inside anew each time it joins the page. */
  let known: HTMLElement | null = null;
  function connect() {
    const input = sink();
    if (!input || input === known) return;
    known = input;
    input.setAttribute('inputmode', 'text');
    input.setAttribute('enterkeyhint', 'done');
    input.addEventListener('focus', () => {
      describe();
      options.onFocus?.();
    });
    mf.menuItems = [];
    mf.mathVirtualKeyboardPolicy = 'manual';
    mf.popoverPolicy = 'off';
    mf.environmentPopoverPolicy = 'off';
    mf.smartMode = false;
    mf.smartSuperscript = false;
    mf.inlineShortcuts = {};
    mf.onInsertStyle = () => ({});
    mf.minFontScale = 0.6;
    mf.colorMap = (name) => name === boxColor ? 'var(--axis)' : undefined;
    // Less room between a name and its parenthesis, as in u(t).
    if (!options.list) mf.registers = { ...mf.registers, thinmuskip: { dimension: 1, unit: 'mu' } };
    mf.keybindings = mf.keybindings.filter(({ command }) => typeof command === 'string' && navigation.test(command));
    show();
  }

  const early = { capture: true };
  mf.addEventListener('keydown', onKeyDown, early);
  mf.addEventListener('beforeinput', onBeforeInput, early);
  mf.addEventListener('compositionstart', (event) => { composed = ''; event.stopImmediatePropagation(); }, early);
  mf.addEventListener('compositionupdate', (event) => { event.stopImmediatePropagation(); compose(event.data); }, early);
  mf.addEventListener('compositionend', (event) => {
    event.stopImmediatePropagation();
    compose(event.data);
    composed = '';
    setTimeout(() => { if (known && !composed) known.textContent = ''; });
  }, early);
  mf.addEventListener('input', (event) => {
    if (event.isTrusted) event.stopImmediatePropagation();
    else if (!showing) {
      // MathLive changed the formula by itself. Take over what it has.
      line.load(new LatexReader(mf.getValue('latex')).row());
      show();
      tell();
    }
  }, early);
  mf.addEventListener('paste', (event) => handle(event, () => paste(event.clipboardData?.getData('text/plain') ?? '')), early);
  mf.addEventListener('copy', onCopy, early);
  mf.addEventListener('cut', onCopy, early);
  // The menu of the browser is more useful here than an empty one.
  mf.addEventListener('contextmenu', (event) => event.stopImmediatePropagation(), early);
  mf.addEventListener('pointerdown', onPointerDown, early);
  mf.addEventListener('click', onClick, early);
  window.addEventListener('pointerup', () => {
    if (!pressed) return;
    pressed = false;
    settle();
  });
  mf.addEventListener('keyup', (event) => { if (/^(Arrow|Home|End|Page)/.test(event.key)) settle(); });
  mf.addEventListener('focusout', () => { lastKind = ''; settle(true); });
  mf.addEventListener('mount', connect);

  host.addEventListener('click', (event) => {
    if (event.target !== host && event.target !== frame) return;
    focusNow();
    mf.position = mf.lastOffset;
  });

  line.load(readLatex(options.value));
  sent = write(line.root);
  frame.append(mf);
  host.append(frame);
  connect();
  growSmoothly(frame, mf);

  return {
    element: mf,
    get value() { return write(line.root); },
    setValue(latex) {
      past = [];
      future = [];
      lastKind = '';
      const next = new Line(options.list ?? false);
      next.load(readLatex(latex));
      if (write(next.root) === write(line.root)) return;
      line.load(next.root);
      sent = write(line.root);
      show();
    },
    insert(latex) {
      focusNow();
      edit(() => {
        if (!/[\\{}]/.test(latex)) typeText(latex);
        else if (latex.startsWith('^')) line.insert([{ kind: 'scripts', sup: new LatexReader(latex.slice(1)).row() }]);
        else line.insert(new LatexReader(latex).row());
      });
    },
    press(command) {
      focusNow();
      if (command === 'backspace' || command === 'clear') commands[command]();
      else {
        mf.executeCommand(command === 'left' ? 'moveToPreviousChar' : 'moveToNextChar');
        settle();
      }
    },
    focus: focusNow,
  };
}

/** Lets the row around the field follow its height in a short glide. */
function growSmoothly(frame: HTMLElement, content: HTMLElement) {
  new ResizeObserver(() => {
    const height = content.offsetHeight;
    if (height) frame.style.height = height + 'px';
  }).observe(content);
}
