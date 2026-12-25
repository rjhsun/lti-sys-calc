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
  await expect(page.locator('#sliders')).toBeHidden();
});

test('a new letter brings a slider and removing it takes the slider away', async ({ page }) => {
  await open(page, link({ system: '\\frac{1}{s+1}' }));
  await expect(page.locator('#sliders')).toBeHidden();
  await enter(page, 'system-field', 'b/(s+b)');
  const slider = page.getByRole('slider', { name: 'b', exact: true });
  await expect(slider).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Value of b' });
  await box.fill('4.7k');
  await box.press('Enter');
  await expect(page.locator('#system-notices')).toContainText('−4.7 k');
  await enter(page, 'system-field', '1/(s+1)');
  await expect(page.locator('#sliders')).toBeHidden();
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

test('an input without a short transform leaves an empty field and a way back', async ({ page }) => {
  await open(page, link({ input: 'e^{-t^2}', system: '\\frac{1}{s+1}' }));
  await inputAs(page, 'Transform').click();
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
  expect((await inputLatex(page)).replace('^{2}', '^2')).toBe('e^{-t^2}');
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
  await expect(page.locator('#sliders')).toBeHidden();
  await page.locator('#undo').click();
  await expect(page.getByRole('slider', { name: 'a', exact: true })).toBeVisible();
  await page.locator('#redo').click();
  await expect(page.locator('#sliders')).toBeHidden();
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
  await expect(page.locator('#sliders')).toBeHidden();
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
  await expect(page.locator('#sliders')).toBeVisible();
  expect(Math.abs(await top() - before)).toBeLessThan(1);
  await page.mouse.up();
  await expect(page.locator('#sliders')).toBeHidden();
  await page.locator('#undo').click();
  await expect(page.getByRole('textbox', { name: 'Value of a' })).toHaveValue('3');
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
});

test('folding the row of an enlarged plot brings the others back', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Enlarge y(t)' }).click();
  await page.locator('[data-row="time"] .fold').click();
  await expect(page.locator('.cell:visible')).toHaveCount(6);
});

test('the toolbar places a pole on a system map that is folded away or behind another plot', async ({ page }) => {
  await open(page);
  const map = page.locator('[data-row="plane"] .cell[data-tone="system"]');
  await page.locator('#plane-title button').click();
  await expect(map).toBeHidden();
  await page.locator('#add-pole').click();
  await expect(map).toBeVisible();
  await expect(page.locator('#move-tool')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#move-tool').click();
  await expect(page.locator('#add-pole')).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Enlarge y(t)' }).click();
  await expect(map).toBeHidden();
  await page.locator('#add-zero').click();
  await expect(map).toBeVisible();
  await expect(page.locator('#add-zero')).toHaveAttribute('aria-pressed', 'true');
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
    await page.locator('[data-plane="surface"]').click();
    await page.locator('[data-signals="spectrum"]').click();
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
  await page.locator('[data-signals="spectrum"]').click();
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
  await expect(page.locator('#spectrum-views [aria-pressed="true"]')).toHaveCount(0);
  await page.locator('[data-signals="map"]').click();
  await expect(cell('input').getByRole('group', { name: /X\(s\)/ })).toBeVisible();
  await expect(page.locator('#spectrum-views')).toBeHidden();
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
  await page.locator('[data-plane="surface"]').click();
  const surface = page.locator('.surface-view');
  await surface.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  // The name of σ stands on the near side.
  const near = async () => Number(await surface.locator('.plane-name', { hasText: 'σ' }).getAttribute('x'));
  const before = await near();
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + 12, box.y + box.height - 12);
  await page.mouse.down();
  await page.mouse.move(box.x + 52, box.y + box.height - 12, { steps: 4 });
  await page.mouse.up();
  await expect.poll(near).toBeGreaterThan(before + 3);
});

test('nothing sticks out sideways', async ({ page }) => {
  await open(page);
  await page.locator('[data-signals="spectrum"]').click();
  await page.locator('[data-plane="surface"]').click();
  for (const width of [320, 375, 430, 540, 640, 700, 768, 1024, 1280, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await overflow(page), 'at ' + width).toBeLessThanOrEqual(0);
  }
});
