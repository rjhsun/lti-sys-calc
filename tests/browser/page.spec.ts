import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { examples, starting, toHash } from '../../src/state';
import type { State } from '../../src/state';

const home = '/lti-sys-calc/';
const link = (state: Partial<State>) => home + toHash({ ...starting, values: {}, ...state });

async function open(page: Page, path = home) {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });
  await page.goto(path);
  await page.locator('body.ready').waitFor();
  return problems;
}

async function enter(page: Page, id: string, keys: string) {
  const field = page.locator('#' + id + ' math-field');
  await field.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.type(keys);
}

const planeCell = (page: Page, tone: string) => page.locator('[data-row="plane"] .cell[data-tone="' + tone + '"]');
/** Picks a view with the buttons of a wide window or the menu of a small one. */
async function view(page: Page, tone: string, name: string) {
  const tools = planeCell(page, tone);
  const menu = tools.locator('.view-menu');
  if (await menu.isVisible()) await menu.selectOption({ label: name });
  else await tools.locator('.view-tools').getByRole('button', { name, exact: true }).click();
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('the first view shows all nine plots and the output formula', async ({ page }) => {
  const problems = await open(page);
  await expect(page.locator('.cell-plot:visible')).toHaveCount(9);
  await expect(page.locator('#output-formula')).not.toHaveClass(/formula-note/);
  await expect(page.locator('#output-notices')).toContainText('Settles to 1');
  expect(problems).toEqual([]);
});

test('typing a system with SI prefixes changes the output', async ({ page }) => {
  await open(page);
  await enter(page, 'system-field', '1/1+(1k)(1u)s');
  await expect(page.locator('#system-notices')).toContainText('−1 k');
  await expect(page.locator('.slider')).toHaveCount(0);
});

test('a new letter brings a slider and removing it takes the slider away', async ({ page }) => {
  await open(page, link({ system: '\\frac{1}{s+1}' }));
  await expect(page.locator('.slider')).toHaveCount(0);
  await enter(page, 'system-field', 'b/(s+b)');
  const slider = page.getByRole('slider', { name: 'b', exact: true });
  await expect(slider).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Value of b' });
  await box.fill('4.7k');
  await box.press('Enter');
  await expect(page.locator('#system-notices')).toContainText('−4.7 k');
  await enter(page, 'system-field', '1/(s+1)');
  await expect(page.locator('.slider')).toHaveCount(0);
});

test('the page says why there is no output', async ({ page }) => {
  await open(page, link({ input: '\\cos\\left(2t\\right)', system: '\\frac{1}{s^2+4}' }));
  await expect(page.locator('#output-notices li[data-level="stop"]')).toBeVisible();
  await expect(page.locator('[data-row="time"] .cell[data-tone="output"] .cell-missing')).toBeVisible();
  await page.locator('#input-notices').getByRole('button', { name: 'Multiply by u(t)' }).click();
  await expect(page.locator('#output-notices li[data-level="stop"]')).toHaveCount(0);
  await expect(page.locator('[data-row="time"] .cell[data-tone="output"] .cell-plot')).toBeVisible();
});

const inputLatex = (page: Page) => page.locator('#input-field math-field').evaluate((field) => (field as unknown as { value: string }).value);
const inputAs = (page: Page, name: 'Time' | 'Transform') => page.getByRole('group', { name: 'Enter the input as' }).getByRole('button', { name });

test('the input converts to a transform and back', async ({ page }) => {
  const problems = await open(page, link({ input: 'e^{-at}u\\left(t\\right)', system: '\\frac{1}{s+1}', values: { a: 3 } }));
  const output = page.locator('#output-formula');
  const before = await output.innerText();
  const slider = page.getByRole('slider', { name: 'a', exact: true });
  await expect(slider).toBeVisible();

  await inputAs(page, 'Transform').click();
  await expect(inputAs(page, 'Transform')).toHaveAttribute('aria-pressed', 'true');
  await expect(slider).toBeHidden();
  expect(await inputLatex(page)).toBe('\\frac{1}{s+3}');
  expect(await output.innerText()).toBe(before);

  // Nothing was edited, so the letter and its value return.
  await inputAs(page, 'Time').click();
  await expect(slider).toBeVisible();
  expect(await inputLatex(page)).toContain('-at');
  expect(await output.innerText()).toBe(before);

  // An edited transform converts afresh.
  await enter(page, 'input-field', '1/(s+2)');
  await expect(inputAs(page, 'Transform')).toHaveAttribute('aria-pressed', 'true');
  await inputAs(page, 'Time').click();
  expect(await inputLatex(page)).toBe('e^{-2t}u\\left(t\\right)');
  await page.locator('#undo').click();
  await expect(inputAs(page, 'Transform')).toHaveAttribute('aria-pressed', 'true');
  expect(await inputLatex(page)).toContain('s+2');
  expect(problems).toEqual([]);
});

test('a constant is an impulse once the input is a transform', async ({ page }) => {
  await open(page, link({ input: 'u\\left(t\\right)', system: '\\frac{1}{s+1}' }));
  await inputAs(page, 'Transform').click();
  await enter(page, 'input-field', '1');
  await expect(page.locator('#output-notices')).toContainText('Decays to zero');
  await expect(page).toHaveURL(/x=1&d=s/);
  await page.reload();
  await page.locator('body.ready').waitFor();
  await expect(inputAs(page, 'Transform')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#output-notices')).toContainText('Decays to zero');
  await inputAs(page, 'Time').click();
  expect(await inputLatex(page)).toContain('delta');
});

test('an input without a short transform stays, and can make room for X(s)', async ({ page }) => {
  await open(page, link({ input: 'te^{-t^2}', system: '\\frac{1}{s+1}' }));
  await inputAs(page, 'Transform').click();
  await expect(page.locator('#input-notices')).toContainText('No short formula found for X(s)');
  await expect(inputAs(page, 'Time')).toHaveAttribute('aria-pressed', 'true');
  expect(await inputLatex(page)).toContain('e^{-t');
  await expect(page.locator('.cell-plot:visible')).toHaveCount(9);
  await page.getByRole('button', { name: 'Clear and enter X(s)' }).click();
  await expect(page.locator('#input-notices')).toContainText('press Time to go back');
  expect(await inputLatex(page)).toBe('');
  await expect(page.locator('#input-field math-field')).toBeFocused();
  await page.keyboard.type('1/s');
  await expect(page.locator('#output-notices')).toContainText('Settles to 1');
  await inputAs(page, 'Time').click();
  expect(await inputLatex(page)).toContain('u');
  await page.locator('#undo').click();
  await page.locator('#undo').click();
  await expect(page.locator('#input-notices')).toContainText('press Time to go back');
  await inputAs(page, 'Time').click();
  // The editor adds braces of its own.
  expect((await inputLatex(page)).replace('^{2}', '^2')).toBe('te^{-t^2}');
});

test('an input that cannot convert says why', async ({ page }) => {
  await open(page, link({ input: 'e^{-2t}', system: '\\frac{1}{s+3}' }));
  await inputAs(page, 'Transform').click();
  await expect(page.locator('#input-notices')).toContainText('has no Fourier transform');
  await page.locator('#input-notices').getByRole('button', { name: 'Multiply by u(t)' }).click();
  await inputAs(page, 'Transform').click();
  await expect(inputAs(page, 'Transform')).toHaveAttribute('aria-pressed', 'true');
  expect(await inputLatex(page)).toBe('\\frac{1}{s+2}');
  // A typo keeps its own message.
  await inputAs(page, 'Time').click();
  await enter(page, 'input-field', 'u(t)+');
  await inputAs(page, 'Transform').click();
  await expect(page.locator('#input-notices')).toContainText('missing after the +');
  expect(await inputLatex(page)).toBe('u\\left(t\\right)+');
});

test('the lines under the input and the system stand at one height', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  const gap = () => page.evaluate(() => {
    const [input, system] = ['input-field', 'system-field'].map((id) => document.getElementById(id)!.getBoundingClientRect().bottom);
    return Math.abs(input - system);
  });
  expect(await gap()).toBeLessThan(0.1);
  await enter(page, 'system-field', '1/1+1/1+1/s');
  await expect.poll(gap).toBeLessThan(0.1);
  await page.setViewportSize({ width: 820, height: 1000 });
  await expect.poll(gap).toBeLessThan(0.1);
});

test('LaTeX copies from every formula and the output pastes into a field', async ({ page, context, browserName }) => {
  test.skip(browserName === 'webkit', 'This build of WebKit gives tests no clipboard.');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page);
  const copied = () => page.evaluate(() => navigator.clipboard.readText());
  const copy = async (what: string) => {
    await page.getByRole('button', { name: 'Copy the ' + what + ' as LaTeX' }).click();
    await expect(page.locator('#copy-' + what)).toContainText('Copied');
    return copied();
  };
  expect(await copy('input')).toBe('u\\left(t\\right)');
  expect(await copy('system')).toBe('\\frac{4}{s^{2}+as+4}');
  await page.locator('#mode-roots').click();
  await expect(page.locator('.slider')).toHaveCount(0);
  expect(await copy('system')).toBe('\\frac{4}{s^2+s+4}');
  const output = await copy('output');
  expect(output).toMatch(/\\cos\\left\(1\.94t-14\.5\^\\circ\\right\)/);
  // A click selects the formula, and Ctrl+C gives the same LaTeX.
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await page.locator('#output-formula').click();
  await page.keyboard.press('ControlOrMeta+c');
  expect(await copied()).toBe(output);

  await page.locator('#mode-formula').click();
  await enter(page, 'system-field', '1');
  await page.locator('#input-field math-field').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+v');
  await expect(page.locator('#output-notices')).toContainText('Settles to 1');
  expect(await copy('output')).toBe(output);
});

test('with a mouse the keypad opens only from its button and stays as it was left', async ({ page, isMobile }) => {
  test.skip(isMobile, 'A phone brings the keys up with the field.');
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page);
  const keypad = page.locator('#keypad');
  await page.locator('#system-field math-field').click();
  await page.waitForTimeout(300);
  await expect(keypad).toBeHidden();
  await page.locator('#keypad-toggle').click();
  await page.reload();
  await page.locator('body.ready').waitFor();
  await expect(keypad).toBeVisible();
});

test('a new system does not begin out of sight', async ({ page }) => {
  await open(page);
  const row = page.locator('[data-row="time"]');
  const plot = row.locator('.cell[data-tone="output"] .plot-frame, .cell[data-tone="output"] svg').first();
  await plot.scrollIntoViewIfNeeded();
  await plot.focus().catch(() => {});
  const box = (await row.locator('.cell[data-tone="output"]').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  const fit = row.locator('[data-zoom="fit"]');
  await expect(fit).toHaveAttribute('data-moved');
  await enter(page, 'system-field', '2/(s+2)');
  await expect(fit).not.toHaveAttribute('data-moved');
});

test('an impulse in a frequency plot names its scale', async ({ page }) => {
  await open(page, link({ input: '\\cos\\left(5t\\right)', system: '\\frac{1}{s+1}' }));
  await page.locator('[data-scale="linear"]').click();
  await expect(page.locator('[data-row="frequency"] .cell[data-tone="input"]')).toContainText('0.5 · 2πδ');
});

test('the output formula has words for a screen reader', async ({ page }) => {
  await open(page);
  await page.locator('#output-transform').click();
  await expect(page.getByRole('math', { name: /Output formula\. .*4 over/ })).toBeVisible();
});

test('a tablet shows cause and effect side by side', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await open(page);
  const top = async (tone: string) => (await page.locator('[data-row="time"] .cell[data-tone="' + tone + '"]').boundingBox())!.y;
  expect(await top('output')).toBeCloseTo(await top('input'), 0);
});

test('on a phone the output floats over the page while a slider moves', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await open(page);
  const slider = page.getByRole('slider', { name: 'a', exact: true });
  await slider.scrollIntoViewIfNeeded();
  const plot = page.locator('[data-row="time"] .cell[data-tone="output"] .cell-plot');
  const height = () => page.evaluate(() => document.documentElement.scrollHeight);
  const before = await height();
  await slider.evaluate((range: HTMLInputElement) => { range.value = '300'; range.dispatchEvent(new Event('input')); });
  await expect(plot).toHaveCSS('position', 'fixed');
  await expect(plot).toBeInViewport({ ratio: 1 });
  expect(await height()).toBe(before);
  await slider.dispatchEvent('change');
  await expect(plot).toHaveCSS('position', 'absolute');
});

test('a swipe beside a pole scrolls the page and leaves the system alone', async ({ browser, browserName, baseURL }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium lets a test swipe.');
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await open(page, link({ system: '\\frac{4}{s^2+s+4}' }));
  const client = await context.newCDPSession(page);
  const system = page.locator('#system-field math-field');
  const latex = () => system.evaluate((field) => (field as unknown as { value: string }).value);
  const map = page.locator('[data-row="plane"] .cell[data-tone="system"]');
  const drag = async (aside: number, dx: number, dy: number) => {
    await map.evaluate((cell) => window.scrollTo({ top: cell.getBoundingClientRect().top + scrollY - 250, behavior: 'instant' }));
    const at = (await map.getByRole('button', { name: /pole/i }).first().boundingBox())!;
    const [x, y] = [at.x + at.width / 2 - aside, at.y + at.height / 2];
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 10; i += 1) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 10, y: y + dy * i / 10 }] });
      await page.waitForTimeout(16);
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(200);
  };
  const before = await latex();
  const from = await page.evaluate(() => scrollY);
  await drag(18, 0, 120);
  expect(await latex()).toBe(before);
  expect(await page.evaluate(() => scrollY)).not.toBe(from);
  await drag(18, -40, 4);
  expect(await latex()).not.toBe(before);
  await context.close();
});

test('an unfinished entry says what is missing and keeps the last plots', async ({ page }) => {
  await open(page);
  await enter(page, 'system-field', '1/');
  await expect(page.locator('#system-notices li[data-level="stop"]')).toBeVisible();
  await expect(page.locator('#plots')).toHaveClass(/stale/);
  await expect(page.locator('.cell-plot:visible')).toHaveCount(9);
});

test('poles and zeros can replace the formula and return', async ({ page }) => {
  await open(page, link({ system: '\\frac{10}{s^2+2s+10}' }));
  await page.locator('#mode-roots').click();
  await expect(page.locator('#poles-field math-field')).toBeVisible();
  await enter(page, 'poles-field', '-1+-2j');
  await enter(page, 'gain-field', '5');
  await expect(page.locator('#output-notices')).toContainText('Settles to 1');
  await page.locator('#mode-formula').click();
  await expect(page.locator('#system-notices')).toContainText('−1 ± 2j');
});

test('undo and redo cover typing and examples', async ({ page }) => {
  await open(page);
  await page.locator('#examples').selectOption({ label: 'Resonance' });
  await expect(page.locator('#undo')).toBeEnabled();
  await expect(page.locator('.slider')).toHaveCount(0);
  await page.locator('#undo').click();
  await expect(page.getByRole('slider', { name: 'a', exact: true })).toBeVisible();
  await page.locator('#redo').click();
  await expect(page.locator('.slider')).toHaveCount(0);
});

test('the address keeps the entries', async ({ page }) => {
  await open(page);
  await enter(page, 'input-field', 'cos(3t)u(t)');
  await expect.poll(() => page.url()).toContain('cos');
  await page.reload();
  await page.locator('body.ready').waitFor();
  const value = await page.locator('#input-field math-field').evaluate((field) => (field as HTMLElement & { value: string }).value);
  expect(value).toContain('\\cos');
});

test('spaces around a denominator give the same system', async ({ page }) => {
  await open(page);
  await enter(page, 'system-field', '1 / 1 + (1k)(1u)s');
  await expect(page.locator('#system-notices')).toContainText('−1 k');
});

test('no error shows while typing goes on', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    for (const id of ['input-notices', 'system-notices', 'output-notices']) {
      new MutationObserver(() => {
        for (const item of document.querySelectorAll('#' + id + ' li[data-level="stop"]')) seen.push(item.textContent ?? '');
      }).observe(document.getElementById(id)!, { childList: true, subtree: true });
    }
  });
  const field = page.locator('#system-field math-field');
  await field.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('10/(s^2+2s+10)', { delay: 60 });
  await expect(page.locator('#system-notices')).toContainText('−1 ± 3j');
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
});

test('switching to poles and back keeps the formula and its slider', async ({ page }) => {
  await open(page, link({ system: '\\frac{a}{s+a}', values: { a: 3 } }));
  const value = () => page.locator('#system-field math-field').evaluate((field) => (field as HTMLElement & { value: string }).value);
  const before = await value();
  await page.locator('#mode-roots').click();
  await expect(page.locator('.slider')).toHaveCount(0);
  await page.locator('#mode-formula').click();
  await expect(page.getByRole('slider', { name: 'a', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Value of a' })).toHaveValue('3');
  expect(await value()).toBe(before);
});

test('Ctrl+Z works right after a slider moves', async ({ page }) => {
  await open(page, link({ system: '\\frac{a}{s+a}', values: { a: 3 } }));
  const slider = page.getByRole('slider', { name: 'a', exact: true });
  const box = page.getByRole('textbox', { name: 'Value of a' });
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(box).not.toHaveValue('3');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(box).toHaveValue('3');
});

test('dragging a pole keeps the page still and can be undone', async ({ page }) => {
  await open(page, link({ system: '\\frac{a}{s+a}', values: { a: 3 } }));
  const map = page.locator('[data-row="plane"] .cell[data-tone="system"] .cell-plot');
  await map.scrollIntoViewIfNeeded();
  const pole = map.getByRole('button', { name: /pole/i }).first();
  const at = (await pole.boundingBox())!;
  const top = async () => (await map.boundingBox())!.y;
  const before = await top();
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + at.width / 2 - 30, at.y + at.height / 2, { steps: 5 });
  // A pause this long would end a step of typing. It must not end the drag.
  await page.waitForTimeout(1000);
  await expect(page.locator('.slider')).toHaveCount(1);
  expect(Math.abs(await top() - before)).toBeLessThan(1);
  await page.mouse.up();
  await expect(page.locator('.slider')).toHaveCount(0);
  await page.locator('#undo').click();
  await expect(page.getByRole('textbox', { name: 'Value of a' })).toHaveValue('3');
});

const centerOf = async (page: Page, name: RegExp) => {
  const box = (await planeCell(page, 'system').getByRole('button', { name }).first().boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
};
const hashOf = (page: Page) => page.evaluate(() => new URLSearchParams(location.hash.slice(1)).get('h'));

test('Escape and a pole that comes back leave the typed formula alone', async ({ page }) => {
  await open(page);
  await planeCell(page, 'system').scrollIntoViewIfNeeded();
  for (const end of ['Escape', 'return']) {
    const [x, y] = await centerOf(page, /pole/i);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 25, y, { steps: 5 });
    if (end === 'Escape') await page.keyboard.press('Escape');
    else await page.mouse.move(x, y, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByRole('textbox', { name: 'Value of a' }), end).toHaveValue('1');
    await expect(page.locator('#system-field math-field'), end).toHaveJSProperty('value', '\\frac{4}{s^{2}+as+4}');
    await expect(page.locator('#undo'), end).toBeDisabled();
  }
});

test('an example replaces a system whose pole and zero were dragged together', async ({ page }) => {
  await open(page, link({ system: '\\frac{s+1}{(s+2)(s+4)}' }));
  await planeCell(page, 'system').scrollIntoViewIfNeeded();
  const zero = await centerOf(page, /^zero/i);
  const pole = await centerOf(page, /^pole at −2/i);
  await page.mouse.move(...zero);
  await page.mouse.down();
  await page.mouse.move(...pole, { steps: 8 });
  await page.mouse.up();
  await expect(planeCell(page, 'system').getByRole('button', { name: /^zero/i })).toHaveCount(0);
  await page.locator('#examples').selectOption({ label: 'Step into a ringing system' });
  await expect(page.locator('.slider')).toHaveCount(1);
  await expect(page.locator('#system-notices')).toContainText('−0.5 ± 1.94j');
  const [x, y] = await centerOf(page, /pole/i);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 20, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => hashOf(page)).not.toContain('s+4)');
  expect(await hashOf(page)).toContain('s^2');
});

test('a double pole leaves the real axis as a pair', async ({ page }) => {
  await open(page, link({ system: '\\frac{4}{(s+2)^2}' }));
  await planeCell(page, 'system').scrollIntoViewIfNeeded();
  const [x, y] = await centerOf(page, /pole/i);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 30, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('#system-notices')).toContainText('±');
});

/** The numbers on the axes of one plot, by what follows them. */
const axisText = (page: Page, row: string, tone: string) => page.locator('[data-row="' + row + '"] .cell[data-tone="' + tone + '"] svg text')
  .evaluateAll((all) => all.map((each) => each.textContent ?? '').filter((each) => /^−?[\d.]+( [kµmn]| dB)?$/.test(each)));

test('ranges hold still while a slider moves and fit again afterward', async ({ page }) => {
  await open(page, link({ system: '\\frac{a}{s+a}', values: { a: 1 } }));
  // The input stays the same, so its numbers change only with the ranges.
  const all = () => Promise.all(['time', 'plane'].map((row) => axisText(page, row, 'input')));
  const slider = (await page.getByRole('slider', { name: 'a', exact: true }).boundingBox())!;
  const x = (share: number) => slider.x + share * slider.width;
  const y = slider.y + slider.height / 2;
  const before = await all();
  await page.mouse.move(x(0.12), y);
  await page.mouse.down();
  for (const share of [0.15, 0.2, 0.25, 0.3]) {
    await page.mouse.move(x(share), y, { steps: 2 });
    await page.waitForTimeout(60);
    expect(await all(), 'at ' + share).toEqual(before);
  }
  await expect(page.getByRole('textbox', { name: 'Value of a' })).not.toHaveValue('1');
  await page.mouse.up();
  await expect.poll(all).not.toEqual(before);
});

test('edits on the map move neither the rows nor the scale', async ({ page }) => {
  await open(page);
  const map = planeCell(page, 'system');
  await map.scrollIntoViewIfNeeded();
  const place = async () => (await map.locator('.cell-plot').boundingBox())!;
  const top = () => map.evaluate((element) => element.getBoundingClientRect().y + scrollY);
  const before = await place();
  const start = await top();
  const numbers = await axisText(page, 'plane', 'input');
  const [x, y] = await centerOf(page, /pole/i);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 40, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.slider')).toHaveCount(0);
  await page.waitForTimeout(1400);
  expect(await top()).toBeCloseTo(start, 1);
  expect(await axisText(page, 'plane', 'input')).toEqual(numbers);
  await map.getByRole('button', { name: 'Add pole' }).click();
  // The page can still be scrolling to the map. This click waits for that.
  await map.locator('.plane-marks').first().click({ position: { x: 0.2 * before.width, y: before.height / 2 } });
  await expect(map.locator('.plane-root')).toHaveCount(3);
  await page.waitForTimeout(400);
  expect(await axisText(page, 'plane', 'input')).toEqual(numbers);
  // Undo brings the slider and its room back.
  await page.locator('#undo').click();
  await page.locator('#undo').click();
  await expect(page.locator('.slider')).toHaveCount(1);
  expect(await top()).toBeCloseTo(start, 0);
});

test('phase starts from the integrators, and a square wave keeps a readable scale', async ({ page }) => {
  await open(page, link({ system: '\\frac{100}{s^2(s+10)}' }));
  await page.locator('[data-quantity="phase"]').click();
  const cell = (tone: string) => page.locator('[data-row="frequency"] .cell[data-tone="' + tone + '"]');
  await expect(cell('system')).toContainText('−225°');
  await page.locator('[data-quantity="magnitude"]').click();
  await open(page, link({ input: '\\operatorname{square}(2\\pi1000t)u(t)', system: '\\frac{1}{1+(4.7k)(10n)s}' }));
  const highest = async () => parseFloat((await axisText(page, 'frequency', 'input')).find((each) => each.endsWith(' dB'))?.replace('−', '-') ?? 'NaN');
  await expect.poll(highest).toBeLessThan(40);
});

test('a swipe that begins on a slider scrolls and keeps its value', async ({ browser, browserName, baseURL }) => {
  test.skip(browserName !== 'chromium', 'Only Chromium lets a test swipe.');
  const context = await browser.newContext({ baseURL, viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await open(page, link({ system: '\\frac{a}{s+a}', values: { a: 2 } }));
  const box = (await page.getByRole('slider', { name: 'a', exact: true }).boundingBox())!;
  const client = await context.newCDPSession(page);
  const [x, y] = [box.x + 0.7 * box.width, box.y + box.height / 2];
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 12; i += 1) await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 25 * i }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(50);
  await page.waitForTimeout(300);
  await expect(page.getByRole('textbox', { name: 'Value of a' })).toHaveValue('2');
  await context.close();
});

test('entries keep apart in the poles and zeros form, and the map tools cover no pole', async ({ page }) => {
  for (const width of [320, 390, 768, 1024, 1100]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page);
    const system = planeCell(page, 'system');
    const tools = (await system.locator('.add-tools').boundingBox())!;
    const plot = (await system.locator('.plane-marks').first().boundingBox())!;
    expect.soft(tools.y >= plot.y + plot.height - 1 || tools.y + tools.height <= plot.y + 4, 'tools at ' + width).toBe(true);
    await page.locator('#mode-roots').click();
    await expect(page.locator('#poles-field')).toBeVisible();
    const [input, entry] = await Promise.all(['input', 'system'].map(async (tone) => (await page.locator('.entry[data-tone="' + tone + '"]').boundingBox())!));
    expect.soft(input.x + input.width <= entry.x || input.y + input.height <= entry.y, 'entries at ' + width).toBe(true);
    expect.soft(await overflow(page), 'sideways at ' + width).toBeLessThanOrEqual(0);
  }
});

for (const [width, height] of [[1280, 720], [1440, 900]]) {
  test('the keypad opens and closes at ' + width + ' by ' + height, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    const toggle = page.locator('#keypad-toggle');
    const keypad = page.locator('#keypad');
    const shown = await keypad.isVisible();
    await toggle.click();
    await expect(keypad).toBeVisible({ visible: !shown });
    await toggle.click();
    await expect(keypad).toBeVisible({ visible: shown });
  });
}

const pastCurve = (page: Page, row: string, tone = 'output') => page.locator('[data-row="' + row + '"] .cell[data-tone="' + tone + '"] .plot-past');

test('the old output stays behind the new one while a pole moves', async ({ page }) => {
  await open(page, link({ system: '\\frac{4}{s^2+s+4}' }));
  const line = page.locator('[data-row="time"] .cell[data-tone="output"] .plot-data > .plot-line');
  const before = await line.getAttribute('d');
  const map = page.locator('[data-row="plane"] .cell[data-tone="system"] .cell-plot');
  await map.scrollIntoViewIfNeeded();
  const at = (await map.getByRole('button', { name: /pole/i }).first().boundingBox())!;
  const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
  await expect(page.locator('.plot-past')).toHaveCount(0);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 4, y, { steps: 3 });
  await expect(pastCurve(page, 'time')).toHaveCount(1);
  await expect(pastCurve(page, 'frequency')).toHaveCount(1);
  // Only the output keeps its old curve.
  await expect(page.locator('.plot-past')).toHaveCount(2);
  await expect(line).not.toHaveAttribute('d', before!);
  // The old curve holds still while the pole goes on.
  await page.mouse.move(x - 7, y, { steps: 3 });
  await page.waitForTimeout(1000);
  await expect(pastCurve(page, 'time')).toHaveCount(1);
  await page.mouse.up();
  await expect(page.locator('.plot-past')).toHaveCount(0);
});

test('the old output goes away after a slider returns to where it began', async ({ page }) => {
  await open(page, link({ system: '\\frac{a}{s+a}', values: { a: 3 } }));
  const slider = page.getByRole('slider', { name: 'a', exact: true });
  await slider.scrollIntoViewIfNeeded();
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.5, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, y, { steps: 4 });
  await expect(pastCurve(page, 'time')).toHaveCount(1);
  await page.mouse.move(box.x + box.width * 0.5, y, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator('.plot-past')).toHaveCount(0);
  // Without a change event, only the release ends the move.
  await slider.dispatchEvent('pointerdown');
  await slider.evaluate((range: HTMLInputElement) => { range.value = '700'; range.dispatchEvent(new Event('input')); });
  await expect(pastCurve(page, 'time')).toHaveCount(1);
  await slider.dispatchEvent('pointerup');
  await expect(page.locator('.plot-past')).toHaveCount(0);
});

test('the old output shows lines, impulses and phase, and undo removes it', async ({ page }) => {
  await open(page, link({ input: '\\cos\\left(2t\\right)', system: '\\frac{a}{s+a}', values: { a: 3 } }));
  const move = (name: string, value: string) => page.getByRole('slider', { name, exact: true })
    .evaluate((range: HTMLInputElement, to) => { range.value = to; range.dispatchEvent(new Event('input')); }, value);
  await move('a', '900');
  await expect(pastCurve(page, 'frequency').locator('.plot-stem')).toHaveCount(1);
  await page.locator('[data-quantity="phase"]').click();
  await expect(pastCurve(page, 'frequency').locator('.plot-stem')).toHaveCount(1);
  await page.getByRole('slider', { name: 'a', exact: true }).dispatchEvent('change');
  await expect(page.locator('.plot-past')).toHaveCount(0);
  await move('a', '100');
  await expect(pastCurve(page, 'time')).toHaveCount(1);
  await page.locator('#undo').click();
  await expect(page.locator('.plot-past')).toHaveCount(0, { timeout: 400 });
  await enter(page, 'input-field', 'u(t)');
  await enter(page, 'system-field', 's/(s+a)');
  await expect(pastCurve(page, 'time')).toHaveCount(0);
  await enter(page, 'input-field', 'd(t)');
  await move('a', '200');
  await expect(pastCurve(page, 'time').locator('.plot-head')).toHaveCount(1);
});

test('undo takes back one action when a slider moves right after typing', async ({ page }) => {
  await open(page, link({ system: '\\frac{a}{s+a}', values: { a: 1 } }));
  await enter(page, 'input-field', '3u(t)');
  const box = page.getByRole('textbox', { name: 'Value of a' });
  await page.getByRole('slider', { name: 'a', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(box).not.toHaveValue('1');
  await page.locator('#undo').click();
  await expect(box).toHaveValue('1');
  const value = await page.locator('#input-field math-field').evaluate((field) => (field as HTMLElement & { value: string }).value);
  expect(value).toContain('3');
});

test('Delete removes a pole after a click opens its menu', async ({ page }) => {
  await open(page, link({ system: '\\frac{1}{(s+1)(s+3)}' }));
  const map = page.locator('[data-row="plane"] .cell[data-tone="system"] .cell-plot');
  await map.scrollIntoViewIfNeeded();
  const at = (await map.getByRole('button', { name: /pole at −3/i }).boundingBox())!;
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(page.getByRole('menuitem')).toBeVisible();
  await page.keyboard.press('Delete');
  await expect(page.locator('#system-notices')).toContainText('Pole at −1.');
});

test('the phase right at a pole on the axis is not given a value', async ({ page }) => {
  await open(page, link({ input: '\\cos\\left(5t\\right)', system: '\\frac{1}{s^2+25}' }));
  await page.locator('[data-quantity="phase"]').click();
  await expect(page.locator('[data-row="frequency"] .cell[data-tone="system"]')).toContainText('no phase');
});

test('a slider at zero keeps its range', async ({ page }) => {
  await open(page, link({ system: '\\frac{a}{s+a}', values: { a: 3 } }));
  const slider = page.getByRole('slider', { name: 'a', exact: true });
  const box = page.getByRole('textbox', { name: 'Value of a' });
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(box).toHaveValue('0');
  await page.keyboard.press('ArrowRight');
  await expect(box).toHaveValue('0.01');
  await page.keyboard.press('End');
  await expect(box).toHaveValue('10');
});

test('a half typed entry keeps the zoom', async ({ page }) => {
  await open(page, link({ system: '\\frac{1}{100s+1}' }));
  await page.locator('[data-row="time"] [data-zoom="in"]').click();
  const axis = () => page.locator('[data-row="time"] .cell[data-tone="output"] svg').first().evaluate((svg) => svg.textContent);
  await page.waitForTimeout(400);
  const before = await axis();
  await page.locator('#system-field math-field').click();
  await page.keyboard.press('End');
  await page.keyboard.type('+');
  await expect(page.locator('#system-notices li[data-level="stop"]')).toBeVisible();
  await page.keyboard.press('Backspace');
  await expect(page.locator('#system-notices li[data-level="stop"]')).toHaveCount(0);
  await expect.poll(axis).toBe(before);
});

test('a broken root list keeps the poles and zeros open', async ({ page }) => {
  await open(page);
  await page.locator('#mode-roots').click();
  await enter(page, 'zeros-field', '-1,-(');
  await page.locator('#mode-formula').click();
  await expect(page.locator('#zeros-field math-field')).toBeVisible();
  await expect(page.locator('#system-notices li[data-level="stop"]')).toBeVisible();
});

test('links that ask for too much still open a working page', async ({ page }) => {
  const nested = link({ system: '('.repeat(260) + 's' + ')'.repeat(260) });
  await open(page, nested);
  await expect(page.locator('[data-row="time"] .cell[data-tone="input"] .cell-plot')).toBeVisible();
  await page.goto('about:blank');
  await open(page, home + '#x=u(t)&h=%5Cfrac%7B1%7D%7Bs%2Ba%7D&v.a=1e308');
  await expect(page.getByRole('textbox', { name: 'Value of a' })).toHaveValue('1');
  for (const input of [
    '\\exp('.repeat(40) + '-t' + ')'.repeat(40), '(1+'.repeat(20) + 't' + ')^2'.repeat(20), '\\exp('.repeat(10) + '-t' + ')'.repeat(10),
    '['.repeat(256) + 't' + ']'.repeat(256), '\\frac1'.repeat(160) + 't', '\\sqrt'.repeat(399) + 't',
  ]) {
    await page.goto('about:blank');
    const start = Date.now();
    await open(page, link({ input }));
    expect(Date.now() - start, input.slice(0, 20)).toBeLessThan(5000);
  }
});

test('a link calculates what it shows', async ({ page }) => {
  await open(page, link({ input: '1\\operatorname{\\kern}000\\cdot u(t)', system: '1' }));
  // The command used to vanish from the field while the 1000 went into the result.
  expect(await inputLatex(page)).toContain('kern');
  await expect(page.locator('#input-notices li[data-level="stop"]')).toContainText('kern');
});

test('folding the row of an enlarged plot brings the others back', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Enlarge y(t)' }).click();
  await page.locator('[data-row="time"] .fold').click();
  await expect(page.locator('.cell:visible')).toHaveCount(6);
});

test('Pole and Zero stand on the system map and let go with it', async ({ page }) => {
  await open(page);
  const map = planeCell(page, 'system');
  const pole = map.getByRole('button', { name: 'Add pole' });
  const zero = map.getByRole('button', { name: 'Add zero' });
  await pole.click();
  await expect(pole).toHaveAttribute('aria-pressed', 'true');
  await zero.click();
  await expect(pole).toHaveAttribute('aria-pressed', 'false');
  // A second press lets go.
  await zero.click();
  await expect(zero).toHaveAttribute('aria-pressed', 'false');
  await pole.click();
  await page.locator('#plane-title button').click();
  await page.locator('#plane-title button').click();
  await expect(pole).toHaveAttribute('aria-pressed', 'false');
  await pole.click();
  await view(page, 'system', 'Surface');
  await expect(pole).toBeHidden();
  await view(page, 'system', 'Map');
  await expect(pole).toHaveAttribute('aria-pressed', 'false');
  await pole.click();
  const plot = map.locator('.cell-plot');
  await plot.scrollIntoViewIfNeeded();
  const box = (await plot.boundingBox())!;
  await plot.click({ position: { x: box.width * 0.2, y: box.height / 2 } });
  await expect(page.locator('#system-notices')).toContainText('Poles at');
  await expect(page.locator('.slider')).toHaveCount(0);
  await expect(pole).toHaveAttribute('aria-pressed', 'false');
});

test('Remove takes out the root that is clicked next', async ({ page }) => {
  await open(page, link({ system: '\\frac{1}{(s+1)(s+3)}' }));
  const map = planeCell(page, 'system');
  const remove = map.getByRole('button', { name: 'Remove pole or zero' });
  const notices = page.locator('#system-notices');
  await map.scrollIntoViewIfNeeded();
  await remove.click();
  await expect(remove).toHaveAttribute('aria-pressed', 'true');
  const at = (await map.getByRole('button', { name: /pole at −3/i }).boundingBox())!;
  const [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
  // A click beside the roots changes nothing, and a drag moves nothing.
  await page.mouse.click(x, y - 50);
  await expect(remove).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(x, y);
  await expect(map.locator('[data-removing]')).toHaveCount(1);
  await expect(map.locator('.plane-bubble')).toHaveText('Remove pole');
  await page.mouse.down();
  await page.mouse.move(x - 25, y, { steps: 4 });
  await page.mouse.up();
  await expect(notices).toContainText('−3');
  await page.mouse.click(x, y);
  await expect(notices).toContainText('Pole at −1.');
  await expect(remove).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('menuitem')).toBeHidden();
  await page.locator('#undo').click();
  await expect(notices).toContainText('−3');
  // Escape lets go.
  await remove.click();
  await page.keyboard.press('Escape');
  await expect(remove).toHaveAttribute('aria-pressed', 'false');
});

test('Remove takes a pair together and then has nothing left', async ({ page }) => {
  const problems = await open(page, link({ system: '\\frac{4}{s^2+s+4}' }));
  const map = planeCell(page, 'system');
  const remove = map.getByRole('button', { name: 'Remove pole or zero' });
  // From the keyboard, focus goes straight to a root.
  await remove.focus();
  await page.keyboard.press('Enter');
  await expect(map.locator('.plane-root:focus')).toHaveCount(1);
  // The map learns of the tool one frame later.
  await expect(map.locator('.plane-root:focus')).toHaveAttribute('aria-description', 'Enter removes.');
  await page.keyboard.press('Enter');
  await expect(map.locator('.plane-root')).toHaveCount(0);
  await expect(remove).toBeDisabled();
  await expect(map.getByRole('button', { name: 'Add pole' })).toBeEnabled();
  await remove.click({ force: true });
  await expect(page.locator('#system-notices')).toContainText('H(s) has no poles or zeros to remove.');
  await expect(remove).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#undo').click();
  await expect(remove).toBeEnabled();
  await expect(page.locator('#system-notices')).not.toContainText('to remove');
  expect(problems).toEqual([]);
});

test('names of plots say magnitude or phase', async ({ page }) => {
  await open(page);
  const name = (row: string, tone: string) => page.locator('[data-row="' + row + '"] .cell[data-tone="' + tone + '"] .cell-name');
  const plot = page.locator('[data-row="frequency"] .cell[data-tone="output"] [role="slider"]');
  for (const [tone, letter] of [['input', 'X'], ['system', 'H'], ['output', 'Y']]) await expect(name('frequency', tone).locator('.size')).toHaveText(new RegExp('^' + letter + '\\(jω\\)'));
  await expect(name('plane', 'system').locator('.size')).toHaveText(/^H\(s\)/);
  await expect(name('plane', 'system').locator('.size')).toHaveCSS('border-left-style', 'solid');
  await expect(plot).toHaveAccessibleName(/Magnitude in dB/);
  await page.locator('[data-quantity="phase"]').click();
  for (const [tone, letter] of [['input', 'X'], ['system', 'H'], ['output', 'Y']]) await expect(name('frequency', tone)).toHaveText(new RegExp('^∠' + letter + '\\(jω\\)'));
  await expect(plot).toHaveAccessibleName(/Phase in degrees/);
  await page.locator('[data-quantity="magnitude"]').click();
  // The value at the probe never runs into the name.
  for (const width of [320, 768, 975, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForTimeout(150);
    for (const tone of ['input', 'system', 'output']) {
      const readout = page.locator('[data-row="frequency"] .cell[data-tone="' + tone + '"] .plot-readout');
      const [a, b] = [(await name('frequency', tone).boundingBox())!, (await readout.boundingBox())!];
      expect(b.x - a.x - a.width, tone + ' at ' + width).toBeGreaterThan(-2);
    }
  }
});

test('a tablet on its side has menus too', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'A mouse gets buttons in a wide window.');
  await page.setViewportSize({ width: 1180, height: 820 });
  await open(page);
  for (const tone of ['input', 'system', 'output']) {
    await expect(planeCell(page, tone).getByRole('combobox')).toBeVisible();
    await expect(planeCell(page, tone).locator('.view-tools .segments')).toBeHidden();
  }
});

test('views change with buttons in a wide window and with a menu in a small one', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Touch screens always get the menu.');
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  const [input, system, output] = ['input', 'system', 'output'].map((tone) => planeCell(page, tone));
  const button = (cell: typeof input, name: string) => cell.getByRole('button', { name, exact: true });
  await button(output, 'Spectrum').click();
  await button(input, 'Imaginary').click();
  for (const cell of [input, output]) {
    await expect(cell.locator('.view-menu')).toBeHidden();
    await expect(button(cell, 'Spectrum')).toHaveAttribute('aria-pressed', 'true');
    await expect(button(cell, 'Imaginary')).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(button(system, 'Map')).toHaveAttribute('aria-pressed', 'true');

  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(button(input, 'Spectrum')).toBeHidden();
  const menu = (cell: typeof input) => cell.getByRole('combobox');
  await expect(menu(output)).toHaveValue('imaginary');
  await menu(input).selectOption({ label: 'Map' });
  await expect(menu(output)).toHaveValue('map');
  await expect(output.getByRole('group', { name: /Y\(s\)/ })).toBeVisible();
  await menu(system).selectOption({ label: 'Surface, side' });
  await expect(system.locator('.surface-view')).toBeVisible();
  await expect(system.getByRole('checkbox', { name: 'Whole surface' })).toBeVisible();
});

test('the tools on the s-plane plots never cover each other', async ({ page }) => {
  await open(page, link({ input: '\\cos\\left(5t\\right)' }));
  const clashes = () => page.evaluate(() => [...document.querySelectorAll('[data-row="plane"] .cell')].flatMap((cell) => {
    const all = [...cell.querySelectorAll('button, select, .check, .cell-name')].filter((each) => !each.closest('.cell-plot') && each.getClientRects().length > 0);
    const inside = cell.getBoundingClientRect();
    return all.flatMap((a, i) => {
      const r = a.getBoundingClientRect();
      const out = r.left < inside.left - 1 || r.right > inside.right + 1 ? [a.className + ' sticks out'] : [];
      return [...out, ...all.slice(i + 1).filter((b) => {
        const s = b.getBoundingClientRect();
        return Math.min(r.right, s.right) - Math.max(r.left, s.left) > 2 && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 2;
      }).map((b) => (a.textContent || a.className) + ' / ' + (b.textContent || b.className))];
    });
  }));
  for (const width of [320, 353, 375, 390, 540, 704, 706, 768, 960, 962, 1024, 1100, 1122, 1230, 1234, 1280, 1438, 1440, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    await view(page, 'input', 'Map');
    await view(page, 'system', 'Map');
    expect(await clashes(), 'maps at ' + width).toEqual([]);
    // Both menus say Map. The one with less room must not get cut.
    const [free, tight] = await Promise.all(['input', 'system'].map((tone) => planeCell(page, tone).locator('.view-menu').evaluate((menu) => menu.getBoundingClientRect().width)));
    expect(tight, 'menu at ' + width).toBeCloseTo(free, 0);
    await view(page, 'input', 'Spectrum');
    await view(page, 'system', 'Surface');
    expect(await clashes(), '3D at ' + width).toEqual([]);
  }
});

test('each slider stands under the formula with its letter', async ({ page }) => {
  await open(page, link({ input: '\\cos\\left(bt\\right)', system: '\\frac{a}{s+a}', values: { a: 1, b: 2 } }));
  const letters = (id: string) => page.locator('#' + id + ' .slider').evaluateAll((all) => all.map((each) => (each as HTMLElement).dataset.slider));
  expect(await letters('input-sliders')).toEqual(['b']);
  expect(await letters('system-sliders')).toEqual(['a']);
  // A shared letter belongs to the system, and keeps its value.
  await enter(page, 'system-field', 'b/(s+b)');
  await expect.poll(() => letters('system-sliders')).toEqual(['b']);
  expect(await letters('input-sliders')).toEqual([]);
  await expect(page.getByRole('textbox', { name: 'Value of b' })).toHaveValue('2');
});

test('an open keypad stands between the formulas and the plots', async ({ page, isMobile }) => {
  test.skip(isMobile, 'A phone puts the keys at the bottom.');
  for (const height of [720, 1000]) {
    await page.setViewportSize({ width: 1280, height });
    await open(page);
    if (!await page.locator('#keypad').isVisible()) await page.locator('#keypad-toggle').click();
    const [entries, keypad, plots] = await Promise.all(['.entries', '#keypad', '#plots'].map(async (id) => (await page.locator(id).boundingBox())!));
    expect(keypad.y).toBeGreaterThanOrEqual(entries.y + entries.height);
    expect(plots.y).toBeGreaterThanOrEqual(keypad.y + keypad.height);
  }
});

test('only the system map hatches its region of convergence', async ({ page }) => {
  await open(page, link({ input: 'e^{-\\left|t\\right|}', system: '\\frac{1}{s+3}' }));
  const map = (tone: string) => page.locator('[data-row="plane"] .cell[data-tone="' + tone + '"]');
  const reach = () => map('system').evaluate((cell) => {
    const [hatch, axis, all] = ['.plane-roc', '.plane-omega', '.plane-marks'].map((name) => cell.querySelector(name)!.getBoundingClientRect());
    return { left: hatch.left - axis.left, end: hatch.right - all.right };
  });
  const { left, end } = await reach();
  expect(left).toBeLessThan(-10);
  expect(Math.abs(end)).toBeLessThan(2);
  for (const tone of ['input', 'output']) {
    await expect(map(tone).locator('.plane-omega')).toHaveAttribute('data-inside', 'true');
    await expect(map(tone).locator('.plane-roc, .plane-edge')).toHaveCount(0);
  }
  // An unstable system leaves the jω axis outside.
  await enter(page, 'system-field', '1/(s-3)');
  await expect(map('system').locator('.plane-omega')).toHaveAttribute('data-inside', 'false');
  await expect.poll(async () => (await reach()).left).toBeGreaterThan(10);
});

test('Fit all undoes the zoom of every row', async ({ page }) => {
  await open(page);
  const labels = () => page.locator('.row [data-tone="system"] svg text').allTextContents();
  const before = await labels();
  for (const row of ['time', 'frequency', 'plane']) await page.locator('[data-row="' + row + '"] [data-zoom="out"]').click();
  await expect.poll(labels).not.toEqual(before);
  await page.locator('#fit-all').click();
  await expect.poll(labels).toEqual(before);
});

test('Add pole lets go when the system can no longer be edited', async ({ page }) => {
  await open(page);
  await page.locator('#add-pole').click();
  await expect(page.locator('#add-pole')).toHaveAttribute('aria-pressed', 'true');
  await enter(page, 'system-field', 'rect(w)');
  await expect(page.locator('#add-pole')).toBeDisabled();
  await expect(page.locator('#add-pole')).toHaveAttribute('aria-pressed', 'false');
});

for (const example of examples) {
  test('example draws without errors: ' + example.name, async ({ page }) => {
    const problems = await open(page, link(example.state));
    await expect(page.locator('.cell-plot:visible').first()).toBeVisible();
    await view(page, 'system', 'Surface');
    await view(page, 'input', 'Spectrum');
    await page.locator('[data-scale="linear"]').click();
    await page.locator('[data-quantity="phase"]').click();
    await page.locator('#show-parts').check();
    await page.locator('#show-vectors').check();
    await page.waitForTimeout(250);
    expect(problems).toEqual([]);
  });
}

test('a plot can fill the area and Escape brings the rest back', async ({ page }) => {
  await open(page);
  const cell = page.locator('[data-row="time"] .cell[data-tone="output"]');
  const before = (await cell.boundingBox())!;
  await cell.getByRole('button', { name: 'Enlarge y(t)' }).click();
  await expect(page.locator('.cell:visible')).toHaveCount(1);
  expect((await cell.boundingBox())!.height).toBeGreaterThan(before.height * 1.8);
  await page.keyboard.press('Escape');
  await expect(page.locator('.cell:visible')).toHaveCount(9);
});

test('a row can fold', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Frequency', exact: true }).click();
  await expect(page.locator('.cell:visible')).toHaveCount(6);
});

test('the input and the output switch to 3D spectra and back', async ({ page }) => {
  const problems = await open(page, link({ input: '\\cos\\left(5t\\right)', system: '\\frac{10}{s+10}' }));
  const cell = (tone: string) => page.locator('[data-row="plane"] .cell[data-tone="' + tone + '"]');
  await view(page, 'input', 'Spectrum');
  for (const tone of ['input', 'output']) await expect(cell(tone).locator('.spectrum-stem')).toHaveCount(2);
  await expect(cell('system').getByRole('group', { name: /H\(s\)/ })).toBeVisible();
  await expect(cell('input').getByRole('button', { name: 'Enlarge X(jω) in 3D' })).toBeVisible();
  // Both turn together.
  const stem = (tone: string) => cell(tone).locator('.spectrum-stem').first().getAttribute('d');
  const [input, output] = [await stem('input'), await stem('output')];
  await cell('input').getByRole('img', { name: /X\(jω\) in 3D/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => stem('input')).not.toBe(input);
  await expect.poll(() => stem('output')).not.toBe(output);
  await expect(cell('output').locator('.view-angles [aria-pressed="true"]')).toHaveCount(0);
  await expect(cell('output').locator('.view-menu')).toHaveValue('turned');
  await view(page, 'input', 'Map');
  await expect(cell('input').getByRole('group', { name: /X\(s\)/ })).toBeVisible();
  await expect(cell('input').locator('.view-angles')).toBeHidden();
  expect(problems).toEqual([]);
});

test('known transform pairs convert both ways', async ({ page }) => {
  const problems = await open(page);
  for (const [typed, partner, back] of [
    ['sinc(t)', 'rect', 'sinc'], ['e^(-t^2)', '\\sqrt{\\pi}', 'e^{-t^{2}}'], ['1/(1+t^2)', '\\pi', '\\frac{1}{t^{2}+1}'],
  ]) {
    await enter(page, 'input-field', typed);
    await page.click('#input-transform');
    await expect.poll(() => inputLatex(page)).toContain(partner);
    const there = await inputLatex(page);
    await expect(page.locator('#input-notices')).not.toContainText('No short formula');
    // A link holds no memory of the entry before, so this conversion starts from the transform alone.
    await page.goto('about:blank');
    await page.goto('./#x=' + encodeURIComponent(there) + '&h=1');
    await page.locator('body.ready').waitFor();
    expect(await inputLatex(page)).toBe(there);
    await page.click('#input-time');
    await expect.poll(() => inputLatex(page)).toContain(back);
  }
  expect(problems).toEqual([]);
});

test('locked tools for poles and zeros say why', async ({ page }) => {
  const problems = await open(page);
  await enter(page, 'system-field', 'rect(w)');
  const notices = page.locator('#system-notices');
  const reason = 'Poles and zeros can be edited only while H(s) is one fraction with real coefficients.';
  for (const id of ['#mode-roots', '#add-pole', '#add-zero']) {
    await expect(page.locator(id)).toBeDisabled();
    await expect(page.locator(id)).toHaveAttribute('title', reason);
  }
  await expect(notices).not.toContainText(reason);
  await page.locator('#mode-roots').focus();
  await page.keyboard.press('Enter');
  await expect(notices).toContainText(reason);
  await expect(page.locator('#mode-formula')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#add-pole').click({ force: true });
  await expect(page.locator('#add-pole')).toHaveAttribute('aria-pressed', 'false');
  await enter(page, 'system-field', '4/(s^2+s+4)');
  await expect(notices).not.toContainText(reason);
  await expect(page.locator('#add-pole')).toBeEnabled();
  await expect(page.locator('#add-pole')).toHaveAttribute('title', /Click, then place/);
  await page.locator('#mode-roots').click();
  await expect(page.locator('#poles-field')).toContainText('1.9365');
  expect(problems).toEqual([]);
});

test('time plots say what they show', async ({ page }) => {
  await open(page);
  await expect(page.locator('[data-row="time"] .cell[data-tone="output"] [role="slider"]')).toHaveAttribute('aria-label', /^y\(t\), time cursor\. Shown from .* s\. Highest 1\.\d+ at .* s, lowest 0 at .* s, last [\d.]+\.$/);
});

test('fields and chosen buttons stand out from the page', async ({ page }) => {
  await open(page);
  for (const theme of ['light', 'dark']) {
    await page.locator('#theme').selectOption(theme);
    const ratios = await page.evaluate(() => {
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const light = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((n) => n / 255 <= 0.04045 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const back = light(getComputedStyle(document.documentElement).backgroundColor);
      const style = (id: string) => getComputedStyle(document.getElementById(id)!);
      return [style('system-field').borderBottomColor, style('mode-formula').borderTopColor].map((color) => {
        const line = light(color);
        return (Math.max(line, back) + 0.05) / (Math.min(line, back) + 0.05);
      });
    });
    for (const ratio of ratios) expect(ratio, theme).toBeGreaterThan(3);
  }
});

test('titles, buttons and arrows keep apart at every width', async ({ page }) => {
  await open(page);
  for (const width of [768, 961, 975, 1024, 1100, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const { over, arrows } = await page.evaluate(() => ({
      over: [...document.querySelectorAll('.entry')].map((entry) => entry.querySelector('.copy')!.getBoundingClientRect().right - entry.getBoundingClientRect().right),
      arrows: [...document.querySelectorAll('.entries .operator')].filter((arrow) => arrow.getClientRects().length).map((arrow) => {
        const range = document.createRange();
        range.selectNodeContents(arrow);
        const middle = range.getBoundingClientRect();
        return Math.min(middle.left - arrow.previousElementSibling!.getBoundingClientRect().right, arrow.nextElementSibling!.getBoundingClientRect().left - middle.right);
      }),
    }));
    expect(Math.max(...over), String(width)).toBeLessThanOrEqual(0.5);
    expect(Math.min(...arrows), String(width)).toBeGreaterThan(5);
  }
});

test('impulses in 3D fill each plot and name their size', async ({ page, isMobile }) => {
  const problems = await open(page);
  await view(page, 'input', 'Spectrum');
  const size = (tone: string) => planeCell(page, tone).locator('.spectrum-size');
  const long = (tone: string) => planeCell(page, tone).locator('.spectrum-stem').last().evaluate((stem) => (stem as SVGPathElement).getTotalLength());
  // The average of u(t) is an arrow of a good length, and not a stub beside the tall curve.
  await expect(size('input')).toHaveText('0.5 · 2πδ');
  await expect.poll(() => long('input')).toBeGreaterThan(20);
  await enter(page, 'input-field', 'cos(5t)');
  await enter(page, 'system-field', '0.001/(s+1)');
  await expect(size('input')).toHaveText('0.5 · 2πδ');
  await expect(size('output')).toHaveText(/^98\.1 μ · 2πδ$/);
  await expect.poll(() => long('output')).toBeGreaterThan(20);
  if (isMobile) return;
  // Buttons and labels keep apart, also where an arrow points down at them.
  await enter(page, 'input-field', 'square(2t)');
  await enter(page, 'system-field', '5/(s+5)');
  await expect(size('output')).toContainText('0.591');
  for (const [width, height] of [[1280, 800], [1000, 700], [1600, 900]]) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(200);
    for (const tone of ['input', 'output']) {
      const label = (await size(tone).boundingBox())!;
      const buttons = (await planeCell(page, tone).locator('.view-angles').boundingBox())!;
      const apart = label.x > buttons.x + buttons.width || label.x + label.width < buttons.x || label.y + label.height < buttons.y + 3;
      expect(apart, tone + ' at ' + width).toBe(true);
    }
  }
  expect(problems).toEqual([]);
});

test('DC shows on the linear scale, and on the log scale only by itself', async ({ page }) => {
  await open(page);
  const input = page.locator('[data-row="frequency"] .cell[data-tone="input"]');
  await expect(input.locator('.plot-main').first()).toBeVisible();
  await expect(input.locator('.plot-tip')).toHaveCount(0);
  await expect(input).not.toContainText('DC');
  await page.locator('[data-scale="linear"]').click();
  await expect(input.locator('.plot-tip')).toHaveCount(1);
  await page.locator('[data-scale="log"]').click();
  await enter(page, 'input-field', '1');
  await expect(input.locator('.plot-tip')).toHaveCount(1);
  await expect(input).toContainText('DC');
});

test('a drag to the right moves the near side of the surface to the right', async ({ page }) => {
  await open(page, link({ system: '\\frac{1}{s+1}' }));
  await view(page, 'system', 'Surface');
  const surface = page.locator('.surface-view');
  await surface.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  // The name of σ stands on the near side.
  const near = async () => Number(await surface.locator('.plane-name', { hasText: 'σ' }).getAttribute('x'));
  const before = await near();
  const box = (await surface.boundingBox())!;
  // The buttons for the viewing angle stand in the left corner.
  const start = box.x + box.width * 0.45;
  await page.mouse.move(start, box.y + box.height - 12);
  await page.mouse.down();
  await page.mouse.move(start + 40, box.y + box.height - 12, { steps: 4 });
  await page.mouse.up();
  await expect.poll(near).toBeGreaterThan(before + 3);
});

test('nothing sticks out sideways', async ({ page }) => {
  await open(page);
  await view(page, 'input', 'Spectrum');
  await view(page, 'system', 'Surface');
  for (const width of [320, 375, 430, 540, 640, 700, 768, 1024, 1280, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await overflow(page), 'at ' + width).toBeLessThanOrEqual(0);
  }
});
