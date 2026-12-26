import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { EntryError, parse, parseList } from '../../src/entry/parse';
import type { Node } from '../../src/entry/parse';

const home = '/lti-sys-calc/';

async function open(page: Page) {
  await page.goto(home);
  await page.locator('body.ready').waitFor();
}
const field = (page: Page, label: string) => page.locator('math-field[aria-label="' + label + '"]');
const latexOf = (page: Page, label: string) => field(page, label).evaluate((element) => (element as HTMLElement & { value: string }).value);

async function empty(page: Page, label: string) {
  await field(page, label).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
}
/** With a mouse the keypad opens from its button. A phone brings it up with the field. */
async function openKeypad(page: Page, isMobile: boolean) {
  if (!isMobile) await page.locator('#keypad-toggle').click();
}
/** Types without a pause between the keys. Enter finishes the entry, so that no parenthesis stays half open. */
async function enter(page: Page, label: string, keys: string) {
  await empty(page, label);
  await page.keyboard.type(keys);
  await page.keyboard.press('Enter');
  return latexOf(page, label);
}
/** Pastes without the clipboard of the computer. */
async function paste(page: Page, label: string, text: string) {
  await empty(page, label);
  await field(page, label).evaluate((element, plain) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', plain);
    element.shadowRoot!.querySelector('[part=keyboard-sink]')!
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, composed: true, cancelable: true }));
  }, text);
  return latexOf(page, label);
}

/** A short way to write down an expression tree. */
function outline(node: Node | null): string {
  if (!node) return '';
  switch (node.kind) {
    case 'number': return String(Number(node.value.toPrecision(6)));
    case 'euler': return 'e';
    case 'imaginary': return 'j';
    case 'name': return node.name;
    case 'sum': return '(' + node.parts.map(outline).join(' + ') + ')';
    case 'product': return '[' + node.parts.map(outline).join(' ') + ']';
    case 'quotient': return '{' + outline(node.top) + ' / ' + outline(node.bottom) + '}';
    case 'power': return outline(node.base) + '^' + outline(node.exponent);
    case 'call': return node.name + '<' + outline(node.argument) + '>';
    case 'choice': return node.options.map(outline).join(' or ');
  }
}

/** Keys, the LaTeX they give and what the parser makes of it. */
const typed: [string, string, string][] = [
  ['1/1+(1k)(1u)s', '\\frac{1}{1+\\left(1\\mathrm{k}\\right)\\left(1\\mathrm{\\mu}\\right)s}', '{1 / (1 + [1000 0.000001 s])}'],
  ['1/(1+(1k)(1u)s)', '\\frac{1}{1+\\left(1\\mathrm{k}\\right)\\left(1\\mathrm{\\mu}\\right)s}', '{1 / (1 + [1000 0.000001 s])}'],
  ['1/(s+1)', '\\frac{1}{s+1}', '{1 / (s + 1)}'],
  ['1/(s+1)+2', '\\frac{1}{s+1}+2', '({1 / (s + 1)} + 2)'],
  ['1/(s+1)(s+2)', '\\frac{1}{\\left(s+1\\right)\\left(s+2\\right)}', '{1 / [(s + 1) (s + 2)]}'],
  ['1 / 1 + (1k)(1u)s', '\\frac{1}{1+\\left(1\\mathrm{k}\\right)\\left(1\\mathrm{\\mu}\\right)s}', '{1 / (1 + [1000 0.000001 s])}'],
  ['1/1+tau s', '\\frac{1}{1+\\tau s}', '{1 / (1 + [\\tau s])}'],
  ['1 / tau s + 1', '\\frac{1}{\\tau s+1}', '{1 / ([\\tau s] + 1)}'],
  ['1 / s^2 + 1', '\\frac{1}{s^{2}+1}', '{1 / (s^2 + 1)}'],
  ['s^2 + 2 zeta s + 1', 's^{2}+2\\zeta s+1', '((s^2 + [2 \\zeta s]) + 1)'],
  ['e^-2t cos(5t) u(t)', 'e^{-2t}\\cos\\left(5t\\right)u\\left(t\\right)', '[e^[-1 [2 t]] cos<[5 t]> u<t>]'],
  ['e^-2s/(s+1)', '\\frac{e^{-2s}}{s+1}', '{e^[-1 [2 s]] / (s + 1)}'],
  ['e^-2s/s+1', '\\frac{e^{-2s}}{s+1}', '{e^[-1 [2 s]] / (s + 1)}'],
  ['e^-jw/(1+jw)', '\\frac{e^{-j\\omega}}{1+j\\omega}', '{e^[-1 [j \\omega]] / (1 + [j \\omega])}'],
  ['e^-t/2', 'e^{-\\frac{t}{2}}', 'e^[-1 {t / 2}]'],
  ['2step(t)+heaviside(t-1)', '2u\\left(t\\right)+u\\left(t-1\\right)', '([2 u<t>] + u<(t + [-1 1])>)'],
  ['1Megs', '1\\mathrm{M}s', '[1000000 s]'],
  ['(s+1)/(s^2+2s+5)', '\\frac{s+1}{s^{2}+2s+5}', '{(s + 1) / ((s^2 + [2 s]) + 5)}'],
  ['1 / 2', '\\frac{1}{2}', '{1 / 2}'],
  ['s^10', 's^{10}', 's^10'],
  ['s^2+1', 's^{2}+1', '(s^2 + 1)'],
  ['s^-1', 's^{-1}', 's^[-1 1]'],
  ['t^2u(t)', 't^{2}u\\left(t\\right)', '[t^2 u<t>]'],
  ['s^2/(s+1)', '\\frac{s^{2}}{s+1}', '{s^2 / (s + 1)}'],
  ['e^2t', 'e^{2t}', 'e^[2 t]'],
  ['e^-3tu(t)', 'e^{-3t}u\\left(t\\right)', '[e^[-1 [3 t]] u<t>]'],
  ['e^-3tcos(5t)', 'e^{-3t}\\cos\\left(5t\\right)', '[e^[-1 [3 t]] cos<[5 t]>]'],
  ['e^-tsin(5t)u(t)', 'e^{-t}\\sin\\left(5t\\right)u\\left(t\\right)', '[e^[-1 t] sin<[5 t]> u<t>]'],
  ['e^-t+1', 'e^{-t}+1', '(e^[-1 t] + 1)'],
  ['e^-t/2u(t)', 'e^{-\\frac{t}{2}}u\\left(t\\right)', '[e^[-1 {t / 2}] u<t>]'],
  ['e^(-3t)u(t)', 'e^{-3t}u\\left(t\\right)', '[e^[-1 [3 t]] u<t>]'],
  ['e^-t^2', 'e^{-t^{2}}', 'e^[-1 t^2]'],
  ['e^-tdelta(t-1)', 'e^{-t}\\delta\\left(t-1\\right)', '[e^[-1 t] delta<(t + [-1 1])>]'],
  ['e^-trect(t)', 'e^{-t}\\operatorname{rect}\\left(t\\right)', '[e^[-1 t] rect<t>]'],
  ['|t-1|u(t)', '\\left|t-1\\right|u\\left(t\\right)', '[abs<(t + [-1 1])> u<t>]'],
  ['2|t|+|s+|t||', '2\\left|t\\right|+\\left|s+\\left|t\\right|\\right|', '([2 abs<t>] + abs<(s + abs<t>)>)'],
  ['abs(t)+1', '\\left|t\\right|+1', '(abs<t> + 1)'],
  ['4.7k', '4.7\\mathrm{k}', '4700'],
  ['2kt', '2\\mathrm{k}t', '[2000 t]'],
  ['2k_1', '2k_{1}', '[2 k_{1}]'],
  ['2u(t)', '2u\\left(t\\right)', '[2 u<t>]'],
  ['2mu(t)', '2\\mathrm{m}u\\left(t\\right)', '[0.002 u<t>]'],
  ['2pit', '2\\pi t', '[2 3.14159 t]'],
  ['3e-3', '3\\times10^{-3}', '0.003'],
  ['1.5e3s', '1.5\\times10^{3}s', '[1500 s]'],
  ['sin(wt)', '\\sin\\left(\\omega t\\right)', 'sin<[\\omega t]>'],
  ['w0^2/(s^2+2zeta w0s+w0^2)', '\\frac{\\omega_{0}^{2}}{s^{2}+2\\zeta\\omega_{0}s+\\omega_{0}^{2}}', '{\\omega_{0}^2 / ((s^2 + [2 \\zeta \\omega_{0} s]) + \\omega_{0}^2)}'],
  ['alpha+sigma+zeta+tau', '\\alpha+\\sigma+\\zeta+\\tau', '(((\\alpha + \\sigma) + \\zeta) + \\tau)'],
  ['d(t)', '\\delta\\left(t\\right)', 'delta<t>'],
  ['sqrt(s)+1', '\\sqrt{s}+1', '(sqrt<s> + 1)'],
  ['exp(-2t)*u(t)', '\\exp\\left(-2t\\right)\\cdot u\\left(t\\right)', '[exp<[-1 [2 t]]> u<t>]'],
  ['sinc(t)+tri(t)', '\\operatorname{sinc}\\left(t\\right)+\\operatorname{tri}\\left(t\\right)', '(sinc<t> + tri<t>)'],
  ['triangle(t)', '\\operatorname{triangle}\\left(t\\right)', 'triangle<t>'],
  ['square(2t)+saw(t)', '\\operatorname{square}\\left(2t\\right)+\\operatorname{saw}\\left(t\\right)', '(square<[2 t]> + saw<t>)'],
  ['cos^2(t)', '\\cos^{2}\\left(t\\right)', 'cos<t>^2'],
  ['cos(5t', '\\cos\\left(5t\\right)', 'cos<[5 t]>'],
  ['s**2', 's^{2}', 's^2'],
  ['1-e^-t/2', '1-e^{-\\frac{t}{2}}', '(1 + [-1 e^[-1 {t / 2}]])'],
];

test('typing gives the expected formula', async ({ page }) => {
  await open(page);
  for (const [keys, latex, tree] of typed) {
    const result = await enter(page, 'System', keys);
    expect.soft(result, keys).toBe(latex);
    expect.soft(outline(parse(result)), keys).toBe(tree);
  }
});

test('units give one message and no sliders', async ({ page }) => {
  await open(page);
  for (const keys of ['10 Hz', '10kHz', '1kohm', '5sec', '2rad/s', '1uF', '3e-3sec']) {
    const result = await enter(page, 'System', keys);
    expect.soft(() => parse(result), keys).toThrow('Leave out units.');
  }
  // These can still be the Laplace variable and a slider.
  expect(outline(parse('5s'))).toBe('[5 s]');
  expect(outline(parse('2\\mathrm{k}A'))).toBe('[2000 A]');
});

test('Enter and Escape leave the focus in the field, and put the keys of a phone away', async ({ page, isMobile }) => {
  await open(page);
  await empty(page, 'System');
  await page.keyboard.type('s');
  await page.keyboard.press('Enter');
  if (isMobile) {
    const keypad = page.locator('#keypad');
    await expect(page.getByRole('textbox', { name: 'System', exact: true })).not.toBeFocused();
    await expect(keypad).toBeHidden();
    await field(page, 'System').tap();
    await expect(keypad).toBeVisible();
    return;
  }
  await page.keyboard.press('Escape');
  await page.keyboard.type('+1');
  expect(await latexOf(page, 'System')).toBe('s+1');
});

test('typing gives lists of poles', async ({ page }) => {
  await open(page);
  await page.locator('#mode-roots').click();
  for (const [keys, latex, tree] of [
    ['-1+-2j', '-1\\pm2j', '([-1 1] + [2 j]); ([-1 1] + [-1 [2 j]])'],
    ['-1k, -2+-3j,0', '-1\\mathrm{k},-2\\pm3j,0', '[-1 1000]; ([-1 2] + [3 j]); ([-1 2] + [-1 [3 j]]); 0'],
    ['+-j,-1/2,3', '\\pm j,-\\frac{1}{2},3', 'j; [-1 j]; [-1 {1 / 2}]; 3'],
  ]) {
    const result = await enter(page, 'Poles', keys);
    expect.soft(result, keys).toBe(latex);
    expect.soft(parseList(result).map(outline).join('; '), keys).toBe(tree);
  }
});

test('a key typed right after the click is kept', async ({ page }) => {
  await open(page);
  await empty(page, 'Input');
  await field(page, 'System').click();
  await field(page, 'Input').click();
  await page.keyboard.type('t+1');
  expect(await latexOf(page, 'Input')).toBe('t+1');
  await expect(page.getByRole('textbox', { name: 'Input', exact: true })).toBeFocused();
});

test('pasting text and LaTeX works', async ({ page }) => {
  await open(page);
  for (const [text, latex] of [
    ['1/(1+(1k)(1u)s)', '\\frac{1}{1+\\left(1\\mathrm{k}\\right)\\left(1\\mathrm{\\mu}\\right)s}'],
    ['(s+1)/(s^2+2s+5)', '\\frac{s+1}{s^{2}+2s+5}'],
    ['exp(-2t)*u(t)', '\\exp\\left(-2t\\right)\\cdot u\\left(t\\right)'],
    ['1/s+1', '\\frac{1}{s}+1'],
    ['e^-3tcos(5t)u(t)', 'e^{-3t}\\cos\\left(5t\\right)u\\left(t\\right)'],
    ['3e-3*s**2', '3\\times10^{-3}\\cdot s^{2}'],
    ['δ(t−1)+3·ω²', '\\delta\\left(t-1\\right)+3\\cdot\\omega^{2}'],
    ['$$\\dfrac{\\omega_n^2}{s^2 + 2\\zeta\\omega_n s + \\omega_n^2}$$', '\\frac{\\omega_{n}^{2}}{s^{2}+2\\zeta\\omega_{n}s+\\omega_{n}^{2}}'],
    ['e^{-t/\\tau} \\, u(t)', 'e^{-t/\\tau}u\\left(t\\right)'],
    ['H(s) = \\frac{1}{s}', '\\frac{1}{s}'],
    ['\\[ x\\left(t\\right) = 2u(t) \\]', '2u\\left(t\\right)'],
    ['H(j\\omega)=\\frac{1}{1+j\\omega}', '\\frac{1}{1+j\\omega}'],
    ['x(t)=3u(t)', '3u\\left(t\\right)'],
    ['$1/(s+1)$', '\\frac{1}{s+1}'],
    ['\\cos\\left(2t-14.5^\\circ\\right)', '\\cos\\left(2t-\\frac{14.5\\pi}{180}\\right)'],
    ['\\left[1-e^{-t}\\right]u(t)', '\\left(1-e^{-t}\\right)u\\left(t\\right)'],
    ["\\delta'\\left(t\\right)", '\\delta\\operatorname{prime}\\left(t\\right)'],
    ['e⁻²ᵗu(t)', 'e^{-2t}u\\left(t\\right)'],
    ['ω₀²/(s²+ω₀²)', '\\frac{\\omega_{0}^{2}}{s^{2}+\\omega_{0}^{2}}'],
    ['cos(3t − 30°)', '\\cos\\left(3t-\\frac{30\\pi}{180}\\right)'],
    ['cos(2\\pi t)', '\\cos\\left(2\\pi t\\right)'],
    ['e^{-2t}cos(3t)u(t)', 'e^{-2t}\\cos\\left(3t\\right)u\\left(t\\right)'],
    ['2sin(\\omega_0 t)', '2\\sin\\left(\\omega_{0}t\\right)'],
    ['sqrt(2)/(s+\\sqrt{2})', '\\sqrt{2}/\\left(s+\\sqrt{2}\\right)'],
    ['2∮t', '2\\operatorname{unreadable}t'],
    // Stays in sight as a word that the parser does not know.
    ['\\operatorname{\\kern}2', '\\operatorname{kern}2'],
  ]) expect.soft(await paste(page, 'System', text), text).toBe(latex);
});

test('an entry stops nesting before typesetting gets slow', async ({ page }) => {
  await open(page);
  await empty(page, 'System');
  await page.keyboard.type('('.repeat(14));
  expect((await latexOf(page, 'System')).split('(').length - 1).toBe(10);
  expect(await paste(page, 'System', '(1+'.repeat(40) + 's' + ')^2'.repeat(40))).toBe('');
});

test('a screen reader finds the formula of a field', async ({ page }) => {
  await open(page);
  const box = page.locator('#system-field [part=keyboard-sink]');
  await expect(box).toHaveAttribute('aria-description', /fraction 4 over/);
  await enter(page, 'System', 'cos(t)');
  await expect(box).toHaveAttribute('aria-description', /cosine/i);
});

test('links, markup and macros never reach the editor or a name', async ({ page }) => {
  await open(page);
  const result = await paste(page, 'System',
    '\\href{javascript:alert(1)}{s}+\\url{x}+\\htmlData{a=1}{s}+\\class{a}{s}+\\cssId{a}{s}+\\style{color:red}{s}+\\def\\x{y}1+\\newcommand{\\z}{2}3');
  expect(result).toBe('s++s+s+s+s+1+3');
  expect(await field(page, 'System').evaluate((element) => element.shadowRoot!.querySelectorAll('[data-href], a, #a, .a, [data-a]').length)).toBe(0);
  for (const name of ['k_{\\href{x}{y}}', 'k_{<img>}', 'k_{"}', "k_{'}", 'k_\\url', 'k_{a b=c}', 'k_{}']) {
    expect(() => parse(name), name).toThrow(EntryError);
  }
  expect(outline(parse('k_{max}+k_1+\\omega_{\\alpha2}'))).toBe('((k_{max} + k_{1}) + \\omega_{\\alpha2})');
});

test('copy, cut and paste round trip', async ({ page, browserName }) => {
  test.skip(browserName === 'webkit', 'This build of WebKit drops what a page puts on the clipboard.');
  await open(page);
  await enter(page, 'System', '1/(s+1)+e^-2s');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+x');
  expect(await latexOf(page, 'System')).toBe('');
  await page.keyboard.press('ControlOrMeta+v');
  expect(await latexOf(page, 'System')).toBe('\\frac{1}{s+1}+e^{-2s}');
});

test('undo and redo work inside the field', async ({ page }) => {
  await open(page);
  await empty(page, 'System');
  await page.keyboard.type('s+4');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await latexOf(page, 'System')).toBe('s+');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await latexOf(page, 'System')).toBe('s');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await page.keyboard.press('ControlOrMeta+y');
  expect(await latexOf(page, 'System')).toBe('s+4');
});

test('a backslash and Escape do not open another mode', async ({ page }) => {
  await open(page);
  await empty(page, 'System');
  await page.keyboard.type('s\\');
  await page.keyboard.press('Escape');
  await page.keyboard.type('+1');
  expect(await latexOf(page, 'System')).toBe('s+1');
});

test('Backspace takes a formula apart step by step', async ({ page }) => {
  await open(page);
  await empty(page, 'System');
  await page.keyboard.type('(s+1)/2');
  const press = async (times: number) => {
    for (let i = 0; i < times; i += 1) await page.keyboard.press('Backspace');
    // An open parenthesis shows its partner only as a hint.
    return (await latexOf(page, 'System')).replace('\\right?', '\\right)');
  };
  expect(await press(2), 'without the fraction').toBe('\\left(s+1\\right)');
  expect(await press(2), 'inside the parenthesis').toBe('\\left(s+\\right)');
  expect(await press(3), 'nothing left').toBe('');
});

test('typing a fraction does not move the page', async ({ page }) => {
  await open(page);
  await empty(page, 'System');
  const height = () => page.locator('#system-field').evaluate((element) => element.closest('.entry')!.getBoundingClientRect().height);
  const before = await height();
  await page.keyboard.type('1/(s+1)');
  await page.waitForTimeout(200);
  expect(await height()).toBeCloseTo(before, 0);
});

test('a long entry scrolls with the caret', async ({ page }) => {
  await open(page);
  await empty(page, 'System');
  await page.keyboard.type('s+1+s+2+s+3+s+4+s+5+s+6+s+7+s+8+s+9+s+10+s+11+s+12+s+13+s+14+s+15+s+16');
  const caretShows = () => field(page, 'System').evaluate((element) => {
    const content = element.shadowRoot!.querySelector('[part=content]')!.getBoundingClientRect();
    const caret = element.shadowRoot!.querySelector('.ML__caret')!.getBoundingClientRect();
    return caret.left >= content.left - 1 && caret.right <= content.right + 1;
  });
  await expect.poll(caretShows).toBe(true);
  await page.keyboard.press('Home');
  await expect.poll(caretShows).toBe(true);
});

test('keys act on the field used last and leave the focus there', async ({ page, isMobile }) => {
  await open(page);
  await openKeypad(page, isMobile);
  await empty(page, 'Input');
  const key = (name: string) => page.locator('#keypad').getByRole('button', { name, exact: true });
  await key('Power of e').click();
  await page.keyboard.type('-2');
  await key('t, time').click();
  await key('Cosine').click();
  await page.keyboard.type('3t');
  await key('Close parenthesis').click();
  await key('Unit step').click();
  expect(await latexOf(page, 'Input')).toBe('e^{-2t}\\cos\\left(3t\\right)u\\left(t\\right)');
  await expect(page.getByRole('textbox', { name: 'Input', exact: true })).toBeFocused();

  await empty(page, 'System');
  await page.keyboard.type('s+1');
  await page.keyboard.press('ControlOrMeta+a');
  await key('Fraction').click();
  await page.keyboard.type('4');
  await key('kilo').click();
  await key('Move right').click();
  await key('Squared').click();
  expect(await latexOf(page, 'System')).toBe('\\left(\\frac{s+1}{4\\mathrm{k}}\\right)^{2}');
  await key('Clear').click();
  expect(await latexOf(page, 'System')).toBe('');
});

test('the keypad has one tab stop and arrow keys move inside it', async ({ page, isMobile }) => {
  await open(page);
  await openKeypad(page, isMobile);
  // The keypad may show only during editing. It has to stay while the focus moves to it.
  await field(page, 'System').click();
  const keypad = page.locator('#keypad');
  await expect(keypad.locator('button[tabindex="0"]')).toHaveCount(1);
  await keypad.locator('button[tabindex="0"]').focus();
  await page.keyboard.press('ArrowRight');
  await expect(keypad.getByRole('button', { name: 'Squared', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(keypad.getByRole('button', { name: 'Close parenthesis', exact: true })).toBeFocused();
  await expect(keypad.locator('button[tabindex="0"]')).toHaveCount(1);
});

test('keys are large enough and a phone brings up its keyboard', async ({ page, isMobile }) => {
  await open(page);
  await openKeypad(page, isMobile);
  await field(page, 'Input').click();
  const heights = await page.locator('#keypad button').evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().height));
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(isMobile ? 44 : 36);
  const exponents = await page.locator('#keypad small sup').evaluateAll((parts) => parts.map((part) => parseFloat(getComputedStyle(part).fontSize)));
  expect(Math.min(...exponents)).toBeGreaterThanOrEqual(11);
  const box = page.getByRole('textbox', { name: 'System', exact: true });
  await expect(box).toHaveAttribute('inputmode', 'text');
  if (!isMobile) return;
  await field(page, 'System').tap();
  await expect(box).toBeFocused();
});

test('a phone keyboard that composes words types the same formula', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium lets a test compose text.');
  await open(page);
  await empty(page, 'System');
  const client = await page.context().newCDPSession(page);
  for (const word of ['cos', '(', 'wt', ')', '+', '1', '/', 's']) {
    for (let i = 1; i <= word.length; i += 1) {
      await client.send('Input.imeSetComposition', { text: word.slice(0, i), selectionStart: i, selectionEnd: i });
    }
    await client.send('Input.insertText', { text: word });
  }
  expect(await latexOf(page, 'System')).toBe('\\cos\\left(\\omega t\\right)+\\frac{1}{s}');
});
