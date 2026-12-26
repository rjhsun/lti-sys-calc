/** Turns the LaTeX from the equation editor into an expression tree. */

/** rect, tri and sinc are pulses. square, saw and triangle are waves with a period of 2π, like cos. */
export type FunctionName = 'cos' | 'sin' | 'cosh' | 'sinh' | 'exp' | 'sqrt' | 'abs' | 'u' | 'delta' | 'rect' | 'tri' | 'sinc'
  | 'square' | 'saw' | 'triangle';

export type Node =
  | { kind: 'number'; value: number }
  | { kind: 'euler' }
  | { kind: 'imaginary' }
  | { kind: 'name'; name: string }
  | { kind: 'sum'; parts: Node[] }
  | { kind: 'product'; parts: Node[] }
  | { kind: 'quotient'; top: Node; bottom: Node }
  | { kind: 'power'; base: Node; exponent: Node }
  | { kind: 'call'; name: FunctionName; argument: Node }
  | { kind: 'choice'; options: [Node, Node] };

/** A problem with what was typed. The message goes straight to the page. */
export class EntryError extends Error {}

/** Powers of ten. */
const prefixes: Record<string, number> = { f: -15, p: -12, n: -9, u: -6, '\\mu': -6, m: -3, k: 3, M: 6, Meg: 6, G: 9, T: 12 };
export const isPrefix = (letter: string) => Object.hasOwn(prefixes, letter);

const functions: Record<string, FunctionName> = {
  '\\cos': 'cos', '\\sin': 'sin', '\\cosh': 'cosh', '\\sinh': 'sinh', '\\exp': 'exp',
  rect: 'rect', tri: 'tri', sinc: 'sinc', cos: 'cos', sin: 'sin', exp: 'exp',
  square: 'square', saw: 'saw', triangle: 'triangle', step: 'u', heaviside: 'u',
};
const greek = new Set(['alpha', 'beta', 'gamma', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'kappa', 'lambda', 'mu', 'nu', 'xi',
  'rho', 'sigma', 'tau', 'phi', 'varphi', 'chi', 'psi', 'omega', 'Gamma', 'Delta', 'Theta', 'Lambda', 'Sigma', 'Phi', 'Psi', 'Omega']
  .map((name) => '\\' + name));
const ignored = new Set(['\\left', '\\right', '\\,', '\\ ', '\\!', '\\;', '\\:', '\\quad', '\\displaystyle', '\\mleft', '\\mright']);

const upright = /^\\(operatorname|mathrm|text|mathit)$/;

function tokenize(latex: string): string[] {
  const tokens = latex.match(/\\[a-zA-Z]+|\\.|[^\s]/g) ?? [];
  const result: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    // Paired bars say which way they face. Plain ones leave it to the parser.
    if (/^\\m?(left|right)$/.test(token) && tokens[i + 1] === '|') {
      result.push(token.endsWith('left') ? '\\lvert' : '\\rvert');
      i += 1;
      continue;
    }
    if (ignored.has(token)) continue;
    if (upright.test(token)) {
      // Unwrap names such as \operatorname{\mathrm{rect}} into one token.
      let depth = 0;
      let name = '';
      for (i += 1; i < tokens.length; i += 1) {
        if (tokens[i] === '{') depth += 1;
        else if (tokens[i] === '}') depth -= 1;
        else if (!tokens[i].startsWith('\\') || greek.has(tokens[i])) name += tokens[i];
        else if (!ignored.has(tokens[i]) && !upright.test(tokens[i])) throw new EntryError('A name holds only letters.');
        if (depth === 0) break;
      }
      if (name) result.push(name);
      continue;
    }
    result.push(token);
  }
  return result;
}

const number = (value: number): Node => ({ kind: 'number', value });
const negative = (node: Node): Node => ({ kind: 'product', parts: [number(-1), node] });

/** Names of units. A single letter may be a slider, so only F, H, V and W count, and only right after a prefix. */
const unit = /^(Hz|ohm|sec|rad|deg|volt|amp|farad|henry|dB)/;
const scaledUnit = /^(F|H|V|W)$/;

class Parser {
  private at = 0;
  private readonly tokens: string[];
  constructor(latex: string) { this.tokens = tokenize(latex); }

  get done() { return this.at >= this.tokens.length; }
  skip() { this.at += 1; }
  peek(ahead = 0) { return this.tokens[this.at + ahead]; }
  private take() { return this.tokens[this.at++]; }
  private accept(token: string) {
    if (this.peek() !== token) return false;
    this.at += 1;
    return true;
  }

  sum(): Node {
    let left: Node;
    if (this.accept('-')) left = negative(this.product());
    else if (this.accept('\\pm')) {
      const value = this.product();
      left = { kind: 'choice', options: [value, negative(value)] };
    } else {
      this.accept('+');
      left = this.product();
    }
    for (;;) {
      if (this.accept('+')) left = { kind: 'sum', parts: [left, this.signed()] };
      else if (this.accept('-')) left = { kind: 'sum', parts: [left, negative(this.signed())] };
      else if (this.accept('\\pm')) {
        const right = this.product();
        left = { kind: 'choice', options: [{ kind: 'sum', parts: [left, right] }, { kind: 'sum', parts: [left, negative(right)] }] };
      } else return left;
    }
  }

  /** Allows 1+-2. */
  private signed(): Node {
    return this.accept('-') ? negative(this.product()) : this.product();
  }

  private startsFactor() {
    const token = this.peek();
    return token !== undefined && !['+', '-', '\\pm', ')', '}', ']', ',', '^', '_', '\\cdot', '\\times', '*', '/', '\\rbrack', '\\rvert'].includes(token)
      && !(token === '|' && this.bars > 0);
  }

  private product(): Node {
    if (!this.startsFactor()) throw new EntryError(this.missing());
    const parts = [this.factor()];
    for (;;) {
      if (this.accept('\\cdot') || this.accept('\\times') || this.accept('*')) {
        if (this.accept('-')) parts.push(number(-1));
        if (!this.startsFactor()) throw new EntryError('Something is missing after the ·.');
        parts.push(this.factor());
      } else if (this.accept('/')) {
        if (!this.startsFactor()) throw new EntryError('The denominator is empty.');
        const top = parts.pop()!;
        parts.push({ kind: 'quotient', top, bottom: this.factor() });
      } else if (this.startsFactor()) parts.push(this.factor());
      else break;
    }
    return parts.length === 1 ? parts[0] : { kind: 'product', parts };
  }

  private missing() {
    const comma = this.strayComma();
    if (comma) return comma;
    const before = this.tokens[this.at - 1];
    if (before === '+' || before === '-') return 'Something is missing after the ' + (before === '-' ? '−' : '+') + '.';
    if (before === '(' || before === '[') return 'The parentheses are empty.';
    return 'Something is missing here.';
  }

  private factor(): Node {
    let base = this.primary();
    while (this.accept('^')) base = { kind: 'power', base, exponent: this.argument('The exponent is empty.') };
    return base;
  }

  /** Reads one braced group, or the single token that LaTeX allows in its place. */
  private argument(whenEmpty: string): Node {
    if (this.accept('{')) {
      if (this.accept('}')) throw new EntryError(whenEmpty);
      const inside = this.enclosed();
      if (!this.accept('}')) throw new EntryError(this.strayComma() ?? 'This part is not finished.');
      return inside;
    }
    const token = this.peek();
    if (token === undefined) throw new EntryError(whenEmpty);
    if (/^\d$/.test(token)) {
      this.at += 1;
      return number(Number(token));
    }
    return this.primary();
  }

  /** Some languages write 0,5. */
  strayComma() {
    if (this.peek() !== ',') return null;
    return [this.peek(-1), this.peek(1)].every((token) => /^\d$/.test(token ?? '')) ? 'Use a point for decimals.' : 'Take out the comma.';
  }

  /** How many plain bars wait for their partner. */
  private bars = 0;

  /** Reads what stands inside a pair that has its own closing mark. */
  private enclosed(): Node {
    const { bars } = this;
    this.bars = 0;
    const inside = this.sum();
    this.bars = bars;
    return inside;
  }

  private parenthesized(): Node {
    const close = this.peek() === '[' ? ']' : ')';
    this.at += 1;
    if (this.peek() === close) throw new EntryError('The parentheses are empty.');
    const inside = this.enclosed();
    // The editor shows an open parenthesis as closed while typing.
    if (!this.accept(close) && !this.accept('.') && !this.done) throw new EntryError(this.strayComma() ?? 'A parenthesis is not closed.');
    return inside;
  }

  private primary(): Node {
    const token = this.peek();
    if (token === undefined) throw new EntryError(this.missing());
    if (/^[\d.]$/.test(token)) return this.numeral();
    if (token === '(' || token === '[') return this.parenthesized();
    if (token === '{') return this.argument('Something is missing here.');
    this.at += 1;
    if (token === '\\placeholder') throw new EntryError('Fill in the empty box.');
    if (token === '\\lvert') {
      const inside = this.enclosed();
      if (!this.accept('\\rvert') && !this.done) throw new EntryError('An absolute value bar is not closed.');
      return { kind: 'call', name: 'abs', argument: inside };
    }
    if (token === '|' || token === '\\vert') {
      this.bars += 1;
      const inside = this.sum();
      this.bars -= 1;
      if (!this.accept('|') && !this.accept('\\vert')) throw new EntryError('An absolute value bar is not closed.');
      return { kind: 'call', name: 'abs', argument: inside };
    }
    if (token === '\\frac' || token === '\\dfrac' || token === '\\tfrac') {
      const top = this.argument('The numerator is empty.');
      return { kind: 'quotient', top, bottom: this.argument('The denominator is empty.') };
    }
    if (token === '\\sqrt') {
      if (this.peek() === '[') throw new EntryError('Only square roots work here. Use a power for other roots.');
      return { kind: 'call', name: 'sqrt', argument: this.argument('The square root is empty.') };
    }
    if (Object.hasOwn(functions, token)) return this.call(functions[token]);
    if (token === 'u' || token === '\\delta') {
      const symbol = token === 'u' ? 'u' : 'δ';
      if (this.peek() !== '(') throw new EntryError('Write ' + symbol + '(t) with its time in parentheses.');
      return { kind: 'call', name: token === 'u' ? 'u' : 'delta', argument: this.parenthesized() };
    }
    // Many books write the step as U(t) or H(t).
    if ((token === 'U' || token === 'H') && this.peek() === '(' && this.tokens.slice(this.at, this.tokens.indexOf(')', this.at)).includes('t')) {
      return { kind: 'call', name: 'u', argument: this.parenthesized() };
    }
    if (token === '\\pi') return number(Math.PI);
    if (token === 'e' || token === '\\exponentialE') return { kind: 'euler' };
    if (token === 'j' || token === 'i' || token === '\\imaginaryI' || token === '\\imaginaryJ') return { kind: 'imaginary' };
    if (/^[a-zA-Z]$/.test(token) || greek.has(token)) return { kind: 'name', name: token + this.subscript() };
    if (token === '=') throw new EntryError('Leave out the equals sign. The name on the left covers it.');
    if (token === '\\infty') throw new EntryError('Infinity is not a value to calculate with.');
    if (token === 'unreadable') throw new EntryError('A character here has no meaning. Replace “unreadable”.');
    if (/^[a-zA-Z]{2,}$/.test(token)) throw new EntryError('“' + token + '” is not a known function.');
    throw new EntryError('“' + token.replace('\\', '') + '” does not work here.');
  }

  private subscript(): string {
    if (!this.accept('_')) return '';
    let name = '';
    if (this.accept('{')) {
      while (!this.done && this.peek() !== '}') name += this.namePart();
      this.accept('}');
    } else if (!this.done) name = this.namePart();
    if (!name) throw new EntryError('The subscript is empty.');
    return '_{' + name + '}';
  }

  /** Names reach the page as they are, also from a shared link. Nothing but letters and digits may pass. */
  private namePart(): string {
    const part = this.take()!;
    if (!/^[a-zA-Z\d]+$/.test(part) && !greek.has(part)) throw new EntryError('A subscript holds only letters and digits.');
    return part;
  }

  private numeral(): Node {
    const value = this.scaled();
    if (this.degrees()) return { kind: 'quotient', top: { kind: 'product', parts: [value, number(Math.PI)] }, bottom: number(180) };
    this.refuseUnits();
    return value;
  }

  private letters(): string {
    let letters = '';
    for (let ahead = 0; /^[a-zA-Z]+$/.test(this.peek(ahead) ?? ''); ahead += 1) letters += this.peek(ahead);
    return letters;
  }
  /** Reads 30deg as an angle. All others are in radians. */
  private degrees(): boolean {
    const letters = this.letters();
    if (!/^deg(rees?)?$/.test(letters)) return false;
    for (let left = letters.length; left > 0; left -= this.take()!.length);
    return true;
  }

  private refuseUnits(afterPrefix = false) {
    const letters = this.letters();
    if (unit.test(letters) || (afterPrefix && scaledUnit.test(letters))) throw new EntryError('Leave out units.');
  }

  private scaled(): Node {
    let digits = '';
    while (/^[\d.]$/.test(this.peek() ?? '')) digits += this.take();
    if (!/^(\d+\.?\d*|\.\d+)$/.test(digits)) throw new EntryError('“' + digits + '” is not a number.');
    // Read 3e-3 as scientific notation.
    if (this.peek() === 'e') {
      const sign = this.peek(1) === '-' || this.peek(1) === '+' ? this.peek(1)! : '';
      let ahead = 1 + sign.length;
      let exponent = '';
      while (/^\d$/.test(this.peek(ahead) ?? '')) exponent += this.peek(ahead++);
      if (exponent) {
        this.at += ahead;
        return number(Number(digits + 'e' + sign + exponent));
      }
    }
    const power = this.powerOfTen();
    if (power) return number(Number(digits + 'e' + power));
    if (/^deg/.test(this.letters())) return number(Number(digits));
    this.refuseUnits();
    const next = this.peek();
    // 2u(t) is a step and 2k_1 is a slider, so neither letter is a prefix.
    if (next !== undefined && isPrefix(next) && !(next === 'u' && this.peek(1) === '(') && this.peek(1) !== '_') {
      this.at += 1;
      this.refuseUnits(true);
      return number(Number(digits + 'e' + prefixes[next]));
    }
    return number(Number(digits));
  }

  /** Reads the rest of 3 × 10⁻³, which is how the editor writes 3e-3, as part of one number. */
  private powerOfTen(): string {
    const found = /^\\times10\^(\{-?\d+\}|\d)/.exec(this.tokens.slice(this.at, this.at + 12).join(''));
    if (!found) return '';
    const exponent = found[1].replace(/[{}]/g, '');
    this.at += 4 + found[1].length;
    return exponent;
  }

  private call(name: FunctionName): Node {
    const power = this.accept('^') ? this.argument('The exponent is empty.') : null;
    let argument: Node;
    if (this.peek() === '(' || this.peek() === '[') argument = this.parenthesized();
    else {
      // Read cos5t as cos(5t).
      const parts: Node[] = [];
      while (this.startsFactor() && !Object.hasOwn(functions, this.peek()!) && this.peek() !== '(' && this.peek() !== 'u' && this.peek() !== '\\delta') {
        parts.push(this.factor());
      }
      if (!parts.length) throw new EntryError('Write what ' + name + ' applies to in parentheses.');
      argument = parts.length === 1 ? parts[0] : { kind: 'product', parts };
    }
    const value: Node = { kind: 'call', name, argument };
    return power ? { kind: 'power', base: value, exponent: power } : value;
  }
}

function hasChoice(node: Node): boolean {
  switch (node.kind) {
    case 'choice': return true;
    case 'sum': case 'product': return node.parts.some(hasChoice);
    case 'quotient': return hasChoice(node.top) || hasChoice(node.bottom);
    case 'power': return hasChoice(node.base) || hasChoice(node.exponent);
    case 'call': return hasChoice(node.argument);
    default: return false;
  }
}

/** Returns null for an empty entry. */
export function parse(latex: string): Node | null {
  const parser = new Parser(latex);
  if (parser.done) return null;
  const node = parser.sum();
  if (!parser.done) {
    throw new EntryError(parser.strayComma() ?? (parser.peek() === ')' ? 'There is an extra closing parenthesis.' : 'Something here cannot be read.'));
  }
  if (hasChoice(node)) throw new EntryError('± works only in a list of poles or zeros.');
  return node;
}

/** Reads a list such as −1, −2 ± 3j. */
export function parseList(latex: string): Node[] {
  const parser = new Parser(latex);
  const found: Node[] = [];
  while (!parser.done) {
    const node = parser.sum();
    if (node.kind === 'choice') {
      if (node.options.some(hasChoice)) throw new EntryError('Use ± once in each entry.');
      found.push(...node.options);
    } else {
      if (hasChoice(node)) throw new EntryError('Put ± between the real and imaginary parts.');
      found.push(node);
    }
    if (parser.done) break;
    if (parser.peek() !== ',') throw new EntryError('Separate the entries with commas.');
    parser.skip();
    if (parser.done) break;
  }
  return found;
}

/** Every variable in the expression, in reading order. */
export function namesIn(node: Node, found = new Set<string>()): Set<string> {
  switch (node.kind) {
    case 'name': found.add(node.name); break;
    case 'sum': case 'product': node.parts.forEach((part) => namesIn(part, found)); break;
    case 'quotient': namesIn(node.top, found); namesIn(node.bottom, found); break;
    case 'power': namesIn(node.base, found); namesIn(node.exponent, found); break;
    case 'call': namesIn(node.argument, found); break;
    case 'choice': node.options.forEach((option) => namesIn(option, found)); break;
  }
  return found;
}
