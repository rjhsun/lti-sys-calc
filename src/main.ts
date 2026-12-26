import './tokens.css';
import 'mathlive/static.css';
import './entry/entry.css';
import './views/plots.css';
import './views/plane.css';
import './style.css';
import { convertLatexToMarkup } from 'mathlive';
import { convertInput, withFewestDigits } from './entry/convert';
import { cleanLatex, mountField } from './entry/field';
import type { Field } from './entry/field';
import { entryLatex, entryNumber, entryRoots, timeFormulaLatex, transformLatex } from './entry/format';
import { fadeEdges, mountKeypad } from './entry/keypad';
import { EntryError, parse, parseList } from './entry/parse';
import { spokenText } from './entry/spoken';
import { magnitude, subtract } from './math/complex';
import type { Complex } from './math/complex';
import { domainOf } from './math/exact';
import type { Factored } from './math/rational';
import { addRoot, moveRoot, removeRoot, sliderNames, solve, systemFactored } from './math/solve';
import { isMissing } from './model';
import type { Domain, Entry, InputForm, Interval, Notice, Side, Solution, Tone } from './model';
import { mountSliders } from './sliders';
import { examples, fromHash, History, starting, toHash } from './state';
import type { State } from './state';
import { mountFrequencyPlot } from './views/frequency';
import { mountPlane } from './views/plane';
import { mountSpectra } from './views/spectrum';
import { mountSurface } from './views/surface';
import type { SurfaceView } from './views/surface';
import type { SpectrumAngle } from './views/spectrum-trace';
import { mountTimePlot } from './views/time';
import { mountViewTools } from './views/view-tools';

const byId = <T extends HTMLElement>(id: string): T => {
  const found = document.getElementById(id);
  if (!found) throw new Error('Missing element ' + id);
  return found as T;
};
const tones: readonly Tone[] = ['input', 'system', 'output'];
const symbols: Record<Tone, { time: string; transform: string }> = {
  input: { time: 'x', transform: 'X' }, system: { time: 'h', transform: 'H' }, output: { time: 'y', transform: 'Y' },
};

const entryKeys = ['input', 'system', 'poles', 'zeros', 'gain'] as const;
let state: State = fromLink() ?? structuredClone(starting);
let solution: Solution;
/** What the plots show, which is an older solution while an entry is half typed. */
let shown: Solution;
/** Values of sliders that are gone, for when their letter returns. */
const remembered = new Map<string, number>();
type Fit = Solution['fit'];
/** Ranges set by zooming or panning. Null follows the fit. */
let timeWindow: Interval | null = null;
let omegaWindow: Interval | null = null;
let linearLimit: number | null = null;
let planeLimit: number | null = null;
let fitWhenZoomed: Fit | null = null;
/** The ranges from before a drag. They hold still until it ends, since moving scales hide what the drag does. */
let heldFit: Fit | null = null;
/** The scale of the maps when somebody last edited one. It stays, so that nothing jumps under the pointer. */
let keptPlane: number | null = null;
/** Set when a slider asked for that scale. Its maps fit again at the end. */
let slid = false;
let glide: { from: Fit; start: number } | null = null;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
/** The ranges to show where nobody has zoomed. */
function fitNow(): Fit {
  let fit = heldFit ?? shown.fit;
  if (glide) {
    const part = Math.min(1, (performance.now() - glide.start) / 260);
    if (part === 1) glide = null;
    else {
      const share = part * part * (3 - 2 * part);
      const { from } = glide;
      const to = fit;
      const level = (a: number, b: number) => a + (b - a) * share;
      const grown = (a: number, b: number) => a * (b / a) ** share;
      fit = {
        time: [level(from.time[0], to.time[0]), level(from.time[1], to.time[1])],
        omega: [grown(from.omega[0], to.omega[0]), grown(from.omega[1], to.omega[1])],
        linear: grown(from.linear, to.linear), plane: grown(from.plane, to.plane),
      };
      schedule();
    }
  }
  return keptPlane === null ? fit : { ...fit, plane: keptPlane };
}
const keepPlane = () => { keptPlane ??= planeLimit ?? fitNow().plane; };
let timeCursor: number | null = null;
let probe = 1;
let quantity: 'magnitude' | 'phase' = 'magnitude';
let scale: 'log' | 'linear' = 'log';
let planeMode: 'map' | 'surface' = 'map';
let signalMode: 'map' | 'spectrum' = 'map';
/** What the next click on the map of the system does. */
let tool: 'pole' | 'zero' | 'remove' | null = null;
let outputAs: 'time' | 'transform' = 'time';

// Entries

/** Takes only what the fields can show, so that no link calculates one thing and shows another. */
function fromLink(): State | null {
  const next = fromHash(location.hash);
  if (next) for (const key of entryKeys) next[key] = cleanLatex(next[key]);
  return next;
}
function read(latex: string): Entry {
  try {
    const node = parse(latex);
    return node ? { kind: 'formula', node } : { kind: 'empty' };
  } catch (error) {
    if (error instanceof EntryError) return { kind: 'error', message: error.message };
    throw error;
  }
}
function readRoots(from: Pick<State, 'poles' | 'zeros' | 'gain'>): Entry {
  try {
    const poles = parseList(from.poles);
    const zeros = parseList(from.zeros);
    const gain = parse(from.gain);
    if (!gain) return { kind: 'error', message: 'Enter a gain.' };
    return { kind: 'roots', poles, zeros, gain };
  } catch (error) {
    if (error instanceof EntryError) return { kind: 'error', message: error.message };
    throw error;
  }
}
const inputEntry = () => read(state.input);
const systemEntry = () => state.mode === 'roots' ? readRoots(state) : read(state.system);
const sliderValues = () => new Map(Object.entries(state.values));
/** The letter in the input decides. An entry without t, s or ω stays in the form it was in. */
function formOf(input: Entry): InputForm {
  try {
    const domain = input.kind === 'formula' ? domainOf(input.node) : null;
    return domain ? (domain === 'time' ? 'time' : 'transform') : state.form;
  } catch {
    return state.form;
  }
}
/** Gives each letter in the entries a value and drops the values of other letters. */
function settleValues() {
  const [input, system] = [inputEntry(), systemEntry()];
  state.form = formOf(input);
  if (input.kind === 'error' || system.kind === 'error') return;
  for (const [each, value] of Object.entries(state.values)) remembered.set(each, value);
  state.values = Object.fromEntries(sliderNames(input, system).map((each) => [each, state.values[each] ?? remembered.get(each) ?? 1]));
}
settleValues();
const history = new History(state);

function field(id: string, label: string, key: 'input' | 'system' | 'poles' | 'zeros' | 'gain', list = false): Field {
  const made = mountField(byId(id), {
    label, list, value: state[key],
    onChange(latex) {
      state[key] = latex;
      typedAt = performance.now();
      unrecorded = true;
      changed();
    },
    onFocus() { active = made; },
    onEnter: finishEntry,
    onEscape: finishEntry,
    onUndo: step,
  });
  return made;
}
let active: Field;
/** True while typing waits for its step of undo. */
let unrecorded = false;
/** Closes the step for typing before another kind of change starts. */
function finishTyping() {
  if (!unrecorded) return;
  clearTimeout(recordLater);
  record();
}
/** When the last key changed an entry. Half typed entries get a moment before the page reacts to them. */
let typedAt = -Infinity;
const pause = 600;
const typing = () => performance.now() - typedAt < pause;
let settleLater = 0;
/** A mouse or a trackpad. Without one, fingers do the typing. */
const precise = matchMedia('(pointer: fine)');
function finishEntry() {
  delete byId('app').dataset.editing;
  // On a phone this also puts the system keyboard away. The next tap brings both back.
  if (!precise.matches && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  settle();
}
function settle() {
  clearTimeout(settleLater);
  if (typedAt === -Infinity) return;
  typedAt = -Infinity;
  schedule(true);
}
const fields = {
  input: field('input-field', 'Input', 'input'),
  system: field('system-field', 'System', 'system'),
  poles: field('poles-field', 'Poles', 'poles', true),
  zeros: field('zeros-field', 'Zeros', 'zeros', true),
  gain: field('gain-field', 'Gain', 'gain'),
};
active = fields.system;
mountKeypad(byId('keypad'), () => active);

const sliders = mountSliders({ input: byId('input-sliders'), system: byId('system-sliders') }, (name, value, done) => {
  finishTyping();
  // Take the output from before the move first.
  showLive(done);
  state.values[name] = value;
  changed(done);
});

/** Writes the state into the page after a drag, an example, undo or a link. */
function showEntries() {
  for (const key of entryKeys) {
    if (fields[key].value !== state[key]) fields[key].setValue(state[key]);
  }
  byId('formula-row').hidden = state.mode === 'roots';
  byId('roots-rows').hidden = state.mode === 'formula';
  byId('mode-formula').setAttribute('aria-pressed', String(state.mode === 'formula'));
  byId('mode-roots').setAttribute('aria-pressed', String(state.mode === 'roots'));
}

// Changes

let recordLater = 0;
function changed(settled = false) {
  schedule(true);
  clearTimeout(recordLater);
  recordLater = window.setTimeout(settled ? record : recordAtRest, settled ? 0 : pause + 150);
}
/** A drag that pauses with the button down is still one step for undo. */
let pressed = false;
for (const [type, down] of [['pointerdown', true], ['pointerup', false], ['pointercancel', false]] as const) {
  window.addEventListener(type, () => {
    pressed = down;
    // A slider that comes back to where it began reports no end of its own.
    if (!down && moving) setTimeout(() => { if (moving && !pressed) showLive(true); });
  }, { capture: true, passive: true });
}
function recordAtRest() {
  if (pressed) recordLater = window.setTimeout(recordAtRest, pause);
  else record();
}
function record() {
  unrecorded = false;
  // Drop the values of letters that are gone first. Undo would take that for a change of its own.
  settleValues();
  history.record(state);
  showHistory();
  // Other apps can block this inside a frame.
  try { window.history.replaceState(null, '', toHash(state)); } catch { /* The page works without it. */ }
}
function showHistory() {
  byId<HTMLButtonElement>('undo').disabled = !history.canUndo;
  byId<HTMLButtonElement>('redo').disabled = !history.canRedo;
}
function replace(next: State | null) {
  if (!next) {
    showHistory();
    return;
  }
  clearTimeout(recordLater);
  releaseRoot();
  endLive(false);
  keptPlane = null;
  thawEntries();
  typedAt = -Infinity;
  unrecorded = false;
  refit = true;
  state = next;
  settleValues();
  showEntries();
  schedule(true);
  showHistory();
}
function step(direction: 'undo' | 'redo') {
  // Keep what was typed in the last moment.
  clearTimeout(recordLater);
  settleValues();
  history.record(state);
  replace(history[direction]());
  try { window.history.replaceState(null, '', toHash(state)); } catch { /* The page works without it. */ }
}

let frame = 0;
let stale = true;
/** Set when values come from outside the sliders, so that their ranges follow. */
let refit = false;
function schedule(solveAgain = false) {
  stale ||= solveAgain;
  if (!frame) frame = requestAnimationFrame(refresh);
}

// Plots

interface Cell {
  host: HTMLElement;
  box: HTMLElement;
  missing: HTMLElement;
}
const plots = byId('plots');
const cells = new Map<string, Cell>();
/** The bars of the font are too thin to notice at this size, so they are drawn as borders. */
const sizeOf = (latex: string) => '<span class="size">' + convertLatexToMarkup(latex) + '</span>';
for (const row of ['time', 'frequency', 'plane'] as const) {
  tones.forEach((tone) => {
    const box = plots.querySelector<HTMLElement>('[data-row="' + row + '"] .cell[data-tone="' + tone + '"]')!;
    const { time, transform } = symbols[tone];
    // The contours and the surface show the size of H(s).
    const symbol = row === 'time' ? convertLatexToMarkup(time + '(t)') : row === 'frequency' ? sizeOf(transform + '(j\\omega)')
      : tone === 'system' ? sizeOf(transform + '(s)') : convertLatexToMarkup(transform + '(s)');
    const words = row === 'time' ? time + '(t)' : row === 'frequency' ? transform + '(jω)' : transform + '(s)';
    box.innerHTML = '<div class="cell-plot"></div><p class="cell-missing" hidden></p><span class="cell-name" aria-hidden="true"></span>'
      + '<button type="button" class="icon-button enlarge" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true">'
      + '<path d="M14 5h5v5M19 5l-6 6M10 19H5v-5M5 19l6-6"/></svg></button>';
    box.querySelector('.cell-name')!.innerHTML = symbol;
    const enlarge = box.querySelector<HTMLButtonElement>('.enlarge')!;
    enlarge.setAttribute('aria-label', 'Enlarge ' + words);
    enlarge.title = 'Enlarge';
    enlarge.addEventListener('click', () => setEnlarged(box.classList.contains('enlarged') ? null : box));
    cells.set(row + '-' + tone, { box, host: box.querySelector<HTMLElement>('.cell-plot')!, missing: box.querySelector<HTMLElement>('.cell-missing')! });
  });
}
const cell = (row: string, tone: Tone) => cells.get(row + '-' + tone)!;

function nameFrequency() {
  for (const tone of tones) {
    const symbol = symbols[tone].transform + '(j\\omega)';
    cell('frequency', tone).box.querySelector('.cell-name')!.innerHTML = quantity === 'phase' ? convertLatexToMarkup('\\angle ' + symbol) : sizeOf(symbol);
  }
}

function setEnlarged(box: HTMLElement | null) {
  if (box && box !== cell('plane', 'system').box) setTool(null);
  const before = plots.querySelector<HTMLElement>('.cell.enlarged');
  for (const each of [before, box]) {
    const button = each?.querySelector<HTMLButtonElement>('.enlarge');
    if (!button) continue;
    const word = each === box ? 'Shrink' : 'Enlarge';
    button.setAttribute('aria-label', button.getAttribute('aria-label')!.replace(/^\w+/, word));
    button.title = word;
    button.querySelector('path')!.setAttribute('d', each === box ? 'M19 10h-5V5M14 10l6-6M5 14h5v5M10 14l-6 6' : 'M14 5h5v5M19 5l-6 6M10 19H5v-5M5 19l6-6');
  }
  if (before) {
    before.classList.remove('enlarged');
    before.closest('.row')!.classList.remove('has-enlarged');
    before.querySelector('.enlarge')!.setAttribute('aria-pressed', 'false');
  }
  plots.classList.toggle('has-enlarged', box !== null);
  if (box) {
    box.classList.add('enlarged');
    box.closest('.row')!.classList.add('has-enlarged');
    box.querySelector('.enlarge')!.setAttribute('aria-pressed', 'true');
  } else before?.querySelector<HTMLButtonElement>('.enlarge')!.focus();
}

const remember = () => { fitWhenZoomed ??= shown.fit; };
const setTimeWindow = (next: Interval) => { remember(); timeWindow = next; schedule(); };
const setOmegaWindow = (next: Interval) => {
  remember();
  if (scale === 'linear') linearLimit = next[1];
  else omegaWindow = next;
  schedule();
};
const shownOmega = (fit: Solution['fit']): Interval => {
  if (scale === 'log') return omegaWindow ?? fit.omega;
  const limit = linearLimit ?? fit.linear;
  return [limit / 1000, limit];
};
function fitPlane() {
  planeLimit = keptPlane = null;
  schedule();
}
const setPlaneLimit = (next: number) => { remember(); planeLimit = next; schedule(); };
const setProbe = (omega: number | null) => {
  if (omega === null) return;
  probe = omega;
  schedule();
};

const timePlots = tones.map((tone) => mountTimePlot(cell('time', tone).host, {
  name: symbols[tone].time + '(t)', tone,
  onCursor(t) { timeCursor = t; schedule(); },
  onWindow: setTimeWindow,
}));
const frequencyPlots = tones.map((tone) => mountFrequencyPlot(cell('frequency', tone).host, {
  name: symbols[tone].transform + '(jω)', tone, onCursor: setProbe, onWindow: setOmegaWindow,
}));

/** Each s-plane cell holds a map and one other view, and shows one of them. */
function layers(tone: Tone) {
  const [map, other] = [document.createElement('div'), document.createElement('div')];
  map.className = other.className = 'plane-layer';
  other.hidden = true;
  cell('plane', tone).host.append(map, other);
  return { map, other };
}
const planeLayers = { input: layers('input'), system: layers('system'), output: layers('output') };
const { map: mapHost, other: surfaceHost } = planeLayers.system;
const systemTools = mountViewTools<SurfaceView>(cell('plane', 'system').box, {
  label: 'System view', mapTitle: 'Poles and zeros in the s‑plane', space: { name: 'Surface', title: 'Size of H(s) over the s‑plane in 3D' },
  angles: [{ value: 'angle', name: 'Angled' }, { value: 'along', name: 'Side' }],
  onView: showSurface,
  onAngle(angle) { surface.setView(angle); },
});
let surfaceAngle: SurfaceView | null = 'angle';
const surface = mountSurface(surfaceHost, {
  onProbe: setProbe,
  onView(view) {
    surfaceAngle = view;
    systemTools.show(planeMode === 'surface', view);
  },
});
function showSurface(on: boolean) {
  planeMode = on ? 'surface' : 'map';
  mapHost.hidden = on;
  surfaceHost.hidden = !on;
  addTools.hidden = on;
  wholeLabel.hidden = !on;
  systemTools.show(on, surfaceAngle);
  if (on) setTool(null);
  schedule();
}
// These tools work on the system map alone, so they stand on it.
const addTools = document.createElement('div');
addTools.className = 'add-tools';
addTools.innerHTML = ([['pole', 'Pole', 'M6 6l12 12M18 6 6 18'], ['zero', 'Zero', 'M12 5a7 7 0 1 0 .1 0']] as const).map(([kind, word, path]) =>
  '<button type="button" id="add-' + kind + '" aria-pressed="false" aria-label="Add ' + kind + '" title="Add a ' + kind + '. Click, then place it on the map.">'
  + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + path + '"/></svg><span>' + word + '</span></button>').join('')
  + '<button type="button" id="remove-root" aria-pressed="false" aria-label="Remove pole or zero" title="Remove a pole or zero. Click, then click it on the map.">'
  + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 7h15M9.500 7V4h5v3M6.500 7l1 13h9l1-13"/></svg><span>Remove</span></button>';
const wholeLabel = document.createElement('label');
wholeLabel.className = 'check whole-surface';
wholeLabel.hidden = true;
wholeLabel.innerHTML = '<input type="checkbox" id="whole-surface"> Whole surface';
cell('plane', 'system').box.append(addTools, wholeLabel);

const signals = ['input', 'output'] as const;
let spectrumAngle: SpectrumAngle | null = 'angle';
const signalTools = signals.map((tone) => mountViewTools<SpectrumAngle>(cell('plane', tone).box, {
  label: 'Input and output view', mapTitle: 'Poles and zeros in the s‑plane', space: { name: 'Spectrum', title: 'Complex spectrum along jω in 3D' },
  angles: [
    { value: 'angle', name: 'Angled' }, { value: 'real', name: 'Real', title: 'Look along Im' },
    { value: 'imaginary', name: 'Imaginary', title: 'Look along Re' }, { value: 'end', name: 'End', title: 'Look along ω' },
  ],
  onView: showSpectra,
  onAngle(angle) { spectra.setAngle(angle); },
}));
const showSignalTools = () => { for (const tools of signalTools) tools.show(signalMode === 'spectrum', spectrumAngle); };
const spectra = mountSpectra(signals.map((tone, i) => ({ host: planeLayers[tone].other, name: symbols[tone].transform + '(jω)', tone, corner: signalTools[i].corner })), {
  onProbe: setProbe,
  onLimit: setPlaneLimit,
  onFit: fitPlane,
  onAngle(angle) {
    spectrumAngle = angle;
    showSignalTools();
  },
});
/** The input and the output always change together, so that they can be compared. */
function showSpectra(inSpace: boolean) {
  signalMode = inSpace ? 'spectrum' : 'map';
  for (const tone of signals) {
    planeLayers[tone].map.hidden = inSpace;
    planeLayers[tone].other.hidden = !inSpace;
    const { box } = cell('plane', tone);
    const { transform } = symbols[tone];
    box.querySelector('.cell-name')!.innerHTML = convertLatexToMarkup(transform + (inSpace ? '(j\\omega)' : '(s)'));
    const enlarge = box.querySelector('.enlarge')!;
    const word = box.classList.contains('enlarged') ? 'Shrink ' : 'Enlarge ';
    enlarge.setAttribute('aria-label', word + transform + (inSpace ? '(jω) in 3D' : '(s)'));
  }
  showSignalTools();
  schedule();
}
showSignalTools();

const planes = tones.map((tone) => mountPlane(planeLayers[tone].map, {
  name: symbols[tone].transform + '(s)', tone, onProbe: setProbe, onLimit: setPlaneLimit,
  onFit: fitPlane,
  ...(tone === 'system' ? { onMove: moveTo, onCancel: cancelMove, onAdd: addAt, onRemove: removeAt } : {}),
}));

// Editing the system on the map

/** The system as it was when a drag began, so that rounding does not pile up from frame to frame. */
let dragged: { system: Factored; index: number; before: State } | null = null;
function releaseRoot() {
  dragged = null;
  for (const plane of planes) plane.release();
}
/** Escape, or a root back in its place, changes nothing. The formula returns as it was typed. */
function cancelMove() {
  if (!dragged) return;
  state = dragged.before;
  dragged = null;
  clearTimeout(writeLater);
  showEntries();
  zoomedText = entriesText();
  showLive(true, true);
  changed(true);
}

function nearestRoot(system: Factored, kind: 'pole' | 'zero', index: number): number {
  const view = shown.system.picture.plane;
  if (isMissing(view)) return -1;
  const mark = kind === 'pole' ? view.poles[index]?.at : view.zeros[index];
  const roots = kind === 'pole' ? system.poles.map(({ at }) => at) : system.zeros;
  if (!mark || !roots.length) return -1;
  return roots.reduce((best, root, i) => magnitude(subtract(root, mark)) < magnitude(subtract(roots[best], mark)) ? i : best, 0);
}
function moveTo(kind: 'pole' | 'zero', index: number, to: Complex, done: boolean) {
  if (!dragged) {
    finishTyping();
    const system = systemFactored(systemEntry(), sliderValues());
    if (!system) return;
    const found = nearestRoot(system, kind, index);
    if (found < 0) return;
    dragged = { system, index: found, before: structuredClone(state) };
    freezeEntries();
  }
  const next = moveRoot(dragged.system, kind, dragged.index, to);
  if (done) dragged = null;
  showLive(done, true);
  writeSystem(next, done);
}
function addAt(kind: 'pole' | 'zero', at: Complex) {
  finishTyping();
  const system = systemFactored(systemEntry(), sliderValues());
  if (system) {
    freezeEntries();
    keepPlane();
    writeSystem(addRoot(system, kind, at), true);
  }
  setTool(null);
}
function removeAt(kind: 'pole' | 'zero', index: number) {
  finishTyping();
  setTool(null);
  const system = systemFactored(systemEntry(), sliderValues());
  if (!system) return;
  const found = nearestRoot(system, kind, index);
  if (found < 0) return;
  freezeEntries();
  keepPlane();
  writeSystem(removeRoot(system, kind, found), true);
}
/** An edit on the map can take a slider away. The entries keep their height until the pointer leaves, so that the map stays under it. */
const entriesBox = document.querySelector<HTMLElement>('.entries')!;
function freezeEntries() {
  if (entriesBox.style.minHeight) return;
  entriesBox.style.minHeight = entriesBox.getBoundingClientRect().height + 'px';
  entriesBox.style.alignContent = 'start';
}
function thawEntries() {
  if (entriesBox.style.minHeight) entriesBox.style.minHeight = entriesBox.style.alignContent = '';
}
for (const type of ['pointermove', 'pointerdown', 'focusin'] as const) {
  window.addEventListener(type, ({ target }) => {
    if (dragged || (target instanceof Node && cell('plane', 'system').box.contains(target))) return;
    thawEntries();
  }, { capture: true, passive: true });
}
window.addEventListener('resize', thawEntries);
let wroteAt = -Infinity;
let writeLater = 0;
function writeSystem(system: Factored, done: boolean) {
  if (state.mode === 'roots' && !system.delay) writeRoots(system);
  else {
    state.mode = 'formula';
    state.system = entryLatex(system);
  }
  // The fields are slow to typeset, so during a drag they follow at a lower rate than the plots.
  clearTimeout(writeLater);
  if (done || performance.now() - wroteAt > 100) {
    wroteAt = performance.now();
    showEntries();
  } else writeLater = window.setTimeout(showEntries, 120);
  zoomedText = entriesText();
  changed(done);
}
/** On a phone the output is off screen while a pole or slider moves. This lets it float over the page until the drag ends. */
const phone = matchMedia('(max-width: 44rem)');
let touchedAt = 0;
let liveEnds = 0;
/** The output from before a pole or slider began to move. It stays behind the new one for comparison. */
let past: Side['picture'] | null = null;
let moving = false;
function currentOutput(): Side['picture'] {
  const [input, system] = [inputEntry(), systemEntry()];
  // Right after typing, the plots can still show the entry from before.
  if (!typing() || unfinished(input) || unfinished(system)) return shown.output.picture;
  const values = new Map(sliderNames(input, system).map((each) => [each, state.values[each] ?? remembered.get(each) ?? 1]));
  return solve({ input, system, values, inputAs: formOf(input) }).output.picture;
}
function endLive(gently = true) {
  clearTimeout(liveEnds);
  moving = false;
  past = null;
  const from = heldFit && fitNow();
  heldFit = null;
  if (slid) keptPlane = null;
  slid = false;
  glide = from && gently && !calm.matches ? { from, start: performance.now() } : null;
  if (from) settleProbe();
  delete byId('app').dataset.live;
  schedule();
}
window.addEventListener('pointerdown', ({ clientY }) => { touchedAt = clientY; }, { capture: true, passive: true });
function showLive(done: boolean, onMap = false) {
  const { dataset } = byId('app');
  clearTimeout(liveEnds);
  if (done) {
    moving = false;
    liveEnds = window.setTimeout(() => endLive(), 900);
    return;
  }
  // Repeated arrow keys count as one move. A new press of the mouse starts another.
  if (!past || (!moving && pressed)) past = currentOutput();
  moving = true;
  if (!heldFit) {
    slid = !onMap && keptPlane === null;
    heldFit = fitNow();
    glide = null;
    keepPlane();
  } else if (onMap) slid = false;
  if ('live' in dataset || !phone.matches || plots.classList.contains('has-enlarged')) return;
  const { top, bottom } = cell('time', 'output').box.getBoundingClientRect();
  if (top >= 0 && bottom <= innerHeight) return;
  dataset.live = touchedAt < innerHeight * 0.45 ? 'bottom' : 'top';
}
const rootsOf = (system: Factored, digits = 4) => ({
  poles: entryRoots(system.poles.map(({ at }) => at), digits), zeros: entryRoots(system.zeros, digits), gain: entryNumber(system.gain.re, digits),
});
const writeRoots = (system: Factored) => { Object.assign(state, rootsOf(system)); };
// A change of form is no edit, so these take more digits than a drag where they matter.
const shortRoots = (system: Factored) => withFewestDigits(system, (digits) => rootsOf(system, digits), readRoots);
const shortFormula = (system: Factored) => withFewestDigits(system, (digits) => entryLatex(system, digits), read);
/** The other form of the system, to return to when nothing was edited in between. */
let kept: { shown: string; state: State } | null = null;
const rootsText = () => [state.poles, state.zeros, state.gain].join('|');
function switchMode(mode: State['mode']) {
  if (state.mode === mode) return;
  finishTyping();
  typedAt = -Infinity;
  const before = structuredClone(state);
  const shown = state.mode === 'roots' ? rootsText() : state.system;
  const system = systemFactored(systemEntry(), sliderValues());
  if (kept && kept.state.mode === mode && kept.shown === shown) {
    const { system: formula, poles, zeros, gain, values } = kept.state;
    state = { ...state, system: formula, poles, zeros, gain, values: { ...values, ...state.values } };
  } else if (system) {
    if (mode === 'roots') Object.assign(state, shortRoots(system));
    else state.system = shortFormula(system);
  } else if (mode === 'roots') {
    explainLocked();
    return;
  }
  else {
    // The formula from before would come back without a word. Stay with the entry that needs attention.
    const broken = (['poles', 'zeros'] as const).find((key) => { try { parseList(state[key]); return false; } catch { return true; } });
    fields[broken ?? 'gain'].focus();
    return;
  }
  state.mode = mode;
  zoomedText = entriesText();
  kept = { shown: mode === 'roots' ? rootsText() : state.system, state: before };
  showEntries();
  changed(true);
}
/** The state before each conversion, by what the conversion wrote. It returns when nothing was edited in between. */
const keptInputs = new Map<string, State>();
const keptInput = () => keptInputs.get(state.form + ' ' + state.input);
/** An input that has no formula in the other form. It stays as it is, and a notice says why. */
let refused: { input: string; form: InputForm } | null = null;
function switchInput(form: InputForm) {
  finishTyping();
  typedAt = -Infinity;
  settleValues();
  if (state.form === form) return;
  const entry = inputEntry();
  if (entry.kind === 'error') {
    // Its own notice says what to correct.
    schedule(true);
    fields.input.focus();
    return;
  }
  const before = structuredClone(state);
  const kept = keptInput();
  // The system can use the same letter. Once its slider has moved, the entry from before is another signal.
  if (kept && Object.entries(kept.values).every(([each, value]) => (state.values[each] ?? value) === value)) {
    state = { ...state, input: kept.input, values: { ...kept.values, ...state.values } };
  } else if (entry.kind !== 'empty') {
    const next = convertInput(state.input, before.form, form, sliderValues());
    if (next === null) {
      refused = { input: state.input, form };
      schedule(true);
      announce(refusedNotice(refused).text);
      return;
    }
    state.input = next;
  }
  state.form = form;
  zoomedText = entriesText();
  keptInputs.set(form + ' ' + state.input, before);
  // The signal is the same, so leave the marked frequency alone.
  if (state.input) followed = state.input;
  showEntries();
  changed(true);
  if (!state.input) fields.input.focus();
}
const signalName = (form: InputForm) => form === 'time' ? 'x(t)' : 'X(s)';
function refusedNotice({ form }: { form: InputForm }): Notice {
  const { timeFormula, picture: { spectrum } } = solution.input;
  if (form === 'transform' && isMissing(spectrum) && timeFormula?.everlasting.length) return { level: 'caution', text: spectrum.missing, fix: 'switch-on' };
  return { level: 'caution', text: 'No short formula found for ' + signalName(form) + '.', fix: 'start-over' };
}
/** Clears the field for an entry in the other form. The way back stays open. */
function startOver(form: InputForm) {
  finishTyping();
  const before = structuredClone(state);
  state.input = '';
  state.form = form;
  keptInputs.set(form + ' ', before);
  showEntries();
  changed(true);
  fields.input.focus();
}
/** Says how to go on after the field was cleared for the other form. */
function emptiedNotice(): Notice | null {
  if (state.input || !keptInput()?.input) return null;
  const [name, back] = state.form === 'time' ? ['x(t)', 'Transform'] : ['X(s) or X(ω)', 'Time'];
  return { level: 'stop', text: 'Enter ' + name + ', or press ' + back + ' to go back.' };
}
/** Why the tools for poles and zeros do nothing. Null while they work. */
let locked: string | null = null;
/** Why Remove does nothing. */
let removeLocked: string | null = null;
/** The answer somebody asked for, and the entries it belongs to. */
let explained: { why: string; entries: string } | null = null;
function lockedReason(system: Entry): string {
  if (system.kind === 'empty') return 'Enter a system first.';
  if (system.kind === 'error') return 'Correct the system first.';
  return 'Poles and zeros can be edited only while H(s) is one fraction with real coefficients.';
}
/** The buttons can still be pressed, since a finger has no other way to ask for the reason. */
function showLocked(reason: string | null, removeReason: string | null) {
  if (locked === reason && removeLocked === removeReason) return;
  locked = reason;
  removeLocked = removeReason;
  for (const id of ['mode-roots', 'add-pole', 'add-zero', 'remove-root']) {
    const button = byId(id);
    const why = id === 'remove-root' ? removeReason : id === 'mode-roots' && state.mode === 'roots' ? null : reason;
    button.dataset.title ??= button.title;
    button.title = why ?? button.dataset.title;
    if (why) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
  }
}
function explainLocked(why = locked) {
  if (!why) return;
  explained = { why, entries: entriesText() };
  schedule(true);
  announce(why);
}
function setTool(next: typeof tool) {
  tool = next;
  byId('add-pole').setAttribute('aria-pressed', String(next === 'pole'));
  byId('add-zero').setAttribute('aria-pressed', String(next === 'zero'));
  byId('remove-root').setAttribute('aria-pressed', String(next === 'remove'));
  schedule();
}

// Notices and formulas

const marks: Record<Notice['level'], string> = {
  good: '<path d="m5 12.500 4.500 4.500L19 7.500"/>',
  caution: '<path d="M12 4 2.800 20h18.400zM12 10v4.500M12 17.200v.1"/>',
  stop: '<circle cx="12" cy="12" r="8.500"/><path d="m8.800 8.800 6.400 6.400M15.200 8.800l-6.400 6.400"/>',
};
const words: Record<Notice['level'], string> = { good: '', caution: 'Caution. ', stop: 'No output. ' };

const shownNotices = new Map<Tone, string>();
function showNotices(tone: Tone, notices: readonly Notice[]) {
  const key = JSON.stringify(notices);
  if (shownNotices.get(tone) === key) return;
  shownNotices.set(tone, key);
  const list = byId(tone + '-notices');
  list.replaceChildren(...notices.map((notice) => {
    const item = document.createElement('li');
    item.dataset.level = notice.level;
    item.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + marks[notice.level] + '</svg><span></span>';
    const text = item.querySelector('span')!;
    text.textContent = notice.text;
    if (words[notice.level] && tone === 'output') {
      const prefix = document.createElement('span');
      prefix.className = 'screen-reader';
      prefix.textContent = words[notice.level];
      text.prepend(prefix);
    }
    if (notice.fix === 'switch-on' && tone !== 'output') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'fix';
      button.textContent = '× u(t)';
      button.setAttribute('aria-label', 'Multiply by u(t)');
      button.addEventListener('click', (event) => {
        switchOn(tone);
        // The button goes away with its notice, so keep the place of a keyboard user.
        if (event.detail === 0) fields[tone].focus();
      });
      item.append(button);
    }
    if (notice.fix === 'start-over') {
      const form = state.form === 'time' ? 'transform' : 'time';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'fix';
      button.textContent = 'Clear and enter ' + signalName(form);
      button.addEventListener('click', () => startOver(form));
      item.append(button);
    }
    return item;
  }));
}
/** Speaks after changes pause, and only when there is something new to say. */
const announcer = byId('announcer');
let announceLater = 0;
let spoken = '';
function announce(text: string) {
  clearTimeout(announceLater);
  announcer.textContent = text;
}
function announceResult() {
  clearTimeout(announceLater);
  announceLater = window.setTimeout(() => {
    const { input, system, output } = solution;
    const stop = [['Input', input], ['System', system]].flatMap(([who, side]) =>
      (side as Side).notices.filter(({ level }) => level === 'stop').map(({ text }) => who + '. ' + text));
    const result = output.notices.map(({ level, text }) => words[level] + text);
    const next = (stop.length ? stop : result).join(' ');
    if (next === spoken) return;
    spoken = next;
    announcer.textContent = next;
  }, 1000);
}
function switchOn(tone: 'input' | 'system') {
  finishTyping();
  const entry = read(state[tone]);
  if (entry.kind !== 'formula') return;
  state[tone] = (entry.node.kind === 'sum' ? '\\left(' + state[tone] + '\\right)' : state[tone]) + 'u\\left(t\\right)';
  showEntries();
  changed(true);
}

const name = (tone: Tone, domain: Domain) => domain === 'time' ? symbols[tone].time + '\\left(t\\right)'
  : symbols[tone].transform + (domain === 's' ? '\\left(s\\right)' : '\\left(\\omega\\right)');
const shownMarkup = new Map<string, string>();
function typeset(id: string, latex: string) {
  if (shownMarkup.get(id) === latex) return;
  shownMarkup.set(id, latex);
  // Match the tight spacing of the entry fields.
  byId(id).innerHTML = '<span aria-hidden="true">' + convertLatexToMarkup(latex, { registers: { thinmuskip: { glue: { dimension: 1, unit: 'mu' } } } })
    + '</span>';
  if (id === 'output-formula') return;
  const words = document.createElement('span');
  words.className = 'screen-reader';
  words.textContent = spokenText(latex);
  byId(id).append(words);
}

/** LaTeX of the output as it stands on the page. */
let outputLatex: string | null = null;
const formulaBox = byId('output-formula');
const fadeFormula = fadeEdges(formulaBox);
/** A long formula gets smaller type before it has to scroll. */
function fitFormula() {
  formulaBox.style.fontSize = '';
  const { clientWidth, scrollWidth } = formulaBox;
  if (outputLatex && scrollWidth > clientWidth) formulaBox.style.fontSize = 1.1 * Math.max(0.72, (clientWidth - 1) / scrollWidth) + 'rem';
  fadeFormula();
}
new ResizeObserver(fitFormula).observe(formulaBox.parentElement!);
// The formula is wider in its own font, which arrives late.
document.fonts.addEventListener('loadingdone', fitFormula);
formulaBox.addEventListener('wheel', (event) => {
  const step = event.deltaY;
  const { scrollLeft, clientWidth, scrollWidth } = formulaBox;
  if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(step) || (step < 0 ? scrollLeft <= 0 : scrollLeft + clientWidth >= scrollWidth - 1)) return;
  event.preventDefault();
  formulaBox.scrollLeft += step;
}, { passive: false });
// The letters on the page would copy in a jumble.
document.addEventListener('copy', (event) => {
  const within = formulaBox.contains(getSelection()?.anchorNode ?? null) || document.activeElement === formulaBox;
  if (!outputLatex || !within) return;
  event.clipboardData?.setData('text/plain', outputLatex);
  event.preventDefault();
});

/** What the LaTeX button of each pane copies. */
function latexFor(tone: Tone): string | null {
  if (tone === 'output') return outputLatex;
  if (tone === 'input') return fields.input.value || null;
  if (state.mode === 'formula') return fields.system.value || null;
  const system = systemFactored(systemEntry(), sliderValues());
  return system && shortFormula(system);
}
for (const tone of tones) {
  const button = byId<HTMLButtonElement>('copy-' + tone);
  const word = button.querySelector('span')!;
  const icon = button.querySelector('path')!;
  const before = icon.getAttribute('d')!;
  let later = 0;
  button.addEventListener('click', async () => {
    const latex = latexFor(tone);
    if (!latex) return;
    let copied = true;
    try { await navigator.clipboard.writeText(latex); } catch { copied = false; }
    word.textContent = copied ? 'Copied' : 'Blocked';
    icon.setAttribute('d', copied ? 'm5 12.5 4.5 4.500L19 7.500' : 'M7 7l10 10M17 7 7 17');
    announce(copied ? 'LaTeX copied.' : 'The browser blocked the clipboard.');
    clearTimeout(later);
    later = window.setTimeout(() => {
      word.textContent = 'LaTeX';
      icon.setAttribute('d', before);
    }, 1800);
  });
}

function showOutputFormula(side: Side) {
  const asTime = outputAs === 'time';
  typeset('output-label', name('output', asTime ? 'time' : 's') + '=');
  const latex = asTime ? side.timeFormula && timeFormulaLatex(side.timeFormula) : side.transform && transformLatex(side.transform);
  const box = formulaBox;
  outputLatex = latex || null;
  byId<HTMLButtonElement>('copy-output').disabled = !latex;
  if (latex) {
    box.classList.remove('formula-note');
    if (shownMarkup.get('output-formula') === latex) return;
    typeset('output-formula', latex);
    box.setAttribute('role', 'math');
    box.setAttribute('aria-label', 'Output formula. ' + spokenText(latex));
    fitFormula();
    return;
  }
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Output formula');
  shownMarkup.delete('output-formula');
  box.classList.add('formula-note');
  const { time, plane } = side.picture;
  box.textContent = isMissing(time) ? 'No output' : asTime ? 'No short formula. See the plot.'
    : isMissing(plane) ? plane.missing : 'No short formula.';
  fitFormula();
}

// Drawing

const lastGood: { solution: Solution | null } = { solution: null };
const unfinished = (entry: Entry) => entry.kind === 'error';
/** True while the page shows the state from before the last few keys. */
let held = false;

function ratio(a: number, b: number) { return Math.max(a / b, b / a); }
const entriesText = () => [state.mode, state.input, state.mode === 'roots' ? rootsText() : state.system].join('|');
/** The entries that the zoom belongs to. A drag or a conversion moves it along. Typing does not. */
let zoomedText = entriesText();
/** Drops a zoom once the entries have changed so much that it no longer fits. */
function checkZoom() {
  const typed = entriesText() !== zoomedText;
  zoomedText = entriesText();
  if (typed) keptPlane = null;
  keepInView(typed);
  if (!fitWhenZoomed) return;
  const { fit } = solution;
  const span = ([lo, hi]: Interval) => hi - lo;
  // A new signal must not begin out of sight.
  const starts = fit.time[0] <= 0 && fit.time[1] >= 0 ? 0 : fit.time[0];
  const hidesStart = ([lo, hi]: Interval) => lo > starts + 0.02 * span(fit.time) || hi <= starts;
  const middle = Math.sqrt(fit.omega[0] * fit.omega[1]);
  if (timeWindow && ((typed && hidesStart(timeWindow)) || ratio(span(fit.time), span(fitWhenZoomed.time)) > 4)) timeWindow = null;
  if (omegaWindow && ((typed && (omegaWindow[0] > middle || omegaWindow[1] < middle)) || ratio(fit.omega[1], fitWhenZoomed.omega[1]) > 30)) omegaWindow = null;
  if (linearLimit && ratio(fit.linear, fitWhenZoomed.linear) > 4) linearLimit = null;
  if (planeLimit && ratio(fit.plane, fitWhenZoomed.plane) > 4) planeLimit = null;
  if (!timeWindow && !omegaWindow && !linearLimit && !planeLimit) fitWhenZoomed = null;
}

/** Moves a held range on only when the picture has outgrown it, and then in one step. */
function keepInView(typed: boolean) {
  const { fit } = solution;
  if (heldFit) {
    const span = ([lo, hi]: Interval) => hi - lo;
    const { time, omega, linear } = heldFit;
    heldFit = typed ? fit : {
      time: ratio(span(fit.time), span(time)) > 4 ? fit.time : time,
      omega: ratio(fit.omega[0], omega[0]) > 10 || ratio(fit.omega[1], omega[1]) > 10 ? fit.omega : omega,
      linear: ratio(fit.linear, linear) > 4 ? fit.linear : linear, plane: heldFit.plane,
    };
  }
  if (keptPlane === null) return;
  const { plane } = solution.system.picture;
  while (keptPlane < fit.plane && !isMissing(plane) && !planes[1].shows(plane, keptPlane)) keptPlane = Math.min(fit.plane, 1.5 * keptPlane);
  // On a map this large the roots would shrink to one spot.
  if (keptPlane > 4 * fit.plane) keptPlane = fit.plane;
}
/** A new system can leave the probe far from anything of interest. */
function settleProbe() {
  const [slow, fast] = solution.fit.omega;
  const margin = (fast / slow) ** 0.05;
  if (Math.abs(probe) > fast / margin || (probe !== 0 && Math.abs(probe) < slow * margin)) probe = Math.sqrt(slow * fast);
}

function refresh() {
  frame = 0;
  const input = inputEntry();
  const system = systemEntry();
  if (stale) {
    stale = false;
    const names = sliderNames(input, system);
    const waiting = typing();
    const values = new Map(names.map((each) => [each, state.values[each] ?? remembered.get(each) ?? 1]));
    // While an entry is half typed, keep its sliders and the last plots.
    // During a drag they stay too, so that the map does not move under the pointer.
    if (!unfinished(input) && !unfinished(system) && !dragged && !waiting) {
      for (const [each, value] of Object.entries(state.values)) remembered.set(each, value);
      state.values = Object.fromEntries(values);
      // A letter in both entries belongs to the system.
      const ofSystem = sliderNames({ kind: 'empty' }, system);
      sliders.update({ input: names.filter((each) => !ofSystem.includes(each)), system: ofSystem }, state.values, refit);
      refit = false;
    }
    const form = formOf(input);
    if (!waiting) state.form = form;
    solution = solve({ input, system, values, inputAs: form });
    const emptied = emptiedNotice();
    if (emptied) solution.input = { ...solution.input, notices: [emptied] };
    if (refused && refused.input !== state.input) refused = null;
    if (refused) {
      const notice = refusedNotice(refused);
      solution.input = { ...solution.input, notices: [...solution.input.notices.filter(({ fix }) => fix !== notice.fix), notice] };
    }
    const factored = systemFactored(system, values);
    const reason = factored ? null : lockedReason(system);
    const removeReason = !factored || factored.poles.length || factored.zeros.length ? reason : 'H(s) has no poles or zeros to remove.';
    if (explained?.entries !== entriesText()) explained = null;
    // An entry with an error already says what to correct.
    if (explained && system.kind !== 'error' && system.kind !== 'empty' && (explained.why === reason || explained.why === removeReason)) {
      solution.system = { ...solution.system, notices: [...solution.system.notices, { level: 'caution', text: explained.why }] };
    }
    clearTimeout(settleLater);
    if (waiting) settleLater = window.setTimeout(settle, pause);
    const doubtful = tones.some((tone) => solution[tone].notices.some(({ level }) => level !== 'good'));
    if (waiting && doubtful && lastGood.solution) {
      // Hold everything until typing pauses, so that no error flashes by.
      held = true;
      plots.classList.add('stale');
      shown = lastGood.solution;
      draw();
      return;
    }
    held = false;
    if (!unfinished(input) && !unfinished(system)) {
      checkZoom();
      if (!heldFit) settleProbe();
      followTone();
    }
    typeset('input-label', name('input', solution.input.domain ?? (form === 'time' ? 'time' : 's')) + '=');
    byId('input-time').setAttribute('aria-pressed', String(form === 'time'));
    byId('input-transform').setAttribute('aria-pressed', String(form === 'transform'));
    typeset('system-label', name('system', solution.system.domain ?? 's') + '=');
    showNotices('input', solution.input.notices);
    showNotices('system', solution.system.notices);
    showNotices('output', solution.output.notices);
    showOutputFormula(solution.output);
    announceResult();
    byId<HTMLButtonElement>('copy-input').disabled = !state.input;
    byId<HTMLButtonElement>('copy-system').disabled = state.mode === 'roots' ? reason !== null : !state.system;
    showLocked(reason, removeReason);
    if (tool === 'remove' ? removeReason : tool && reason) setTool(null);
  }
  const half = held || unfinished(input) || unfinished(system);
  if (!half) lastGood.solution = solution;
  plots.classList.toggle('stale', half);
  shown = half && lastGood.solution ? lastGood.solution : solution;
  draw();
}

/** Starts the probe on the slowest tone of an everlasting input, since the spectrum is empty elsewhere. */
let followed = '';
function followTone() {
  const { spectrum } = solution.input.picture;
  const key = state.input;
  if (followed === key || isMissing(spectrum)) return;
  followed = key;
  if (spectrum.at) return;
  const tones = spectrum.lines(solution.fit.omega[1]).map(({ omega }) => Math.abs(omega)).filter((omega) => omega > 0);
  if (tones.length) probe = Math.min(...tones);
}

function present(row: string, tone: Tone, view: object, reason = true): boolean {
  const { host, missing } = cell(row, tone);
  const gone = isMissing(view);
  host.hidden = gone;
  missing.hidden = !gone;
  if (gone) missing.textContent = reason ? view.missing : 'No output';
  return !gone;
}

function draw() {
  const fit = fitNow();
  const time = timeWindow ?? fit.time;
  const omega = shownOmega(fit);
  const limit = planeLimit ?? fit.plane;
  const moved = { time: timeWindow !== null, frequency: (scale === 'linear' ? linearLimit : omegaWindow) !== null, plane: planeLimit !== null || (!heldFit && ratio(fit.plane, shown.fit.plane) > 1.02 && keptPlane !== null) };
  for (const [row, away] of Object.entries(moved)) plots.querySelector('[data-row="' + row + '"] [data-zoom="fit"]')!.toggleAttribute('data-moved', away);
  byId('fit-all').toggleAttribute('data-moved', Object.values(moved).includes(true));
  const parts = byId<HTMLInputElement>('show-parts').checked;
  const vectors = byId<HTMLInputElement>('show-vectors').checked;
  const open = (row: string) => !plots.querySelector('[data-row="' + row + '"]')!.classList.contains('folded');
  tones.forEach((tone, i) => {
    const { picture } = shown[tone];
    const before = tone === 'output' ? past : null;
    if (open('time') && present('time', tone, picture.time) && !isMissing(picture.time)) {
      timePlots[i].update({ view: picture.time, window: time, cursor: timeCursor, parts: parts && tone === 'output', past: before && !isMissing(before.time) ? before.time : null });
    }
    if (open('frequency') && present('frequency', tone, picture.spectrum, tone !== 'output' || !isMissing(picture.time)) && !isMissing(picture.spectrum)) {
      frequencyPlots[i].update({ view: picture.spectrum, window: omega, scale, quantity, cursor: probe, past: before && !isMissing(before.spectrum) ? before.spectrum : null });
    }
    if (tone !== 'system' && signalMode === 'spectrum') return;
    if (open('plane') && present('plane', tone, picture.plane, tone !== 'output' || !isMissing(picture.time)) && !isMissing(picture.plane)) {
      if (tone === 'system' && planeMode === 'surface') {
        surface.update({ view: picture.plane, limit, probe, vectors, whole: byId<HTMLInputElement>('whole-surface').checked });
      } else {
        const editable = tone === 'system' && !locked;
        planes[i].update({ view: picture.plane, limit, probe, vectors, editable, adding: editable && tool !== 'remove' ? tool : null, removing: editable && tool === 'remove' });
      }
    }
  });
  if (open('plane') && signalMode === 'spectrum') {
    spectra.update({ limit, probe, views: signals.map((tone) => {
      const { spectrum, time: signal } = shown[tone].picture;
      return present('plane', tone, spectrum, tone !== 'output' || !isMissing(signal)) && !isMissing(spectrum) ? spectrum : null;
    }) });
  }
}

// Controls

byId('mode-formula').addEventListener('click', () => switchMode('formula'));
byId('mode-roots').addEventListener('click', () => switchMode('roots'));
for (const as of ['time', 'transform'] as const) {
  byId('input-' + as).addEventListener('click', () => switchInput(as));
  byId('output-' + as).addEventListener('click', () => {
    outputAs = as;
    byId('output-time').setAttribute('aria-pressed', String(as === 'time'));
    byId('output-transform').setAttribute('aria-pressed', String(as === 'transform'));
    showOutputFormula(solution.output);
  });
}

function choices(attribute: string, pick: (value: string) => void) {
  const buttons = [...plots.querySelectorAll<HTMLButtonElement>('button[data-' + attribute + ']')];
  for (const button of buttons) {
    button.addEventListener('click', () => {
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
      pick(button.dataset[attribute]!);
      schedule();
    });
  }
}
choices('quantity', (value) => {
  quantity = value as typeof quantity;
  nameFrequency();
});
choices('scale', (value) => { scale = value as typeof scale; });
for (const id of ['show-parts', 'show-vectors', 'whole-surface']) byId(id).addEventListener('change', () => schedule());
byId('fit-all').addEventListener('click', () => { for (const kind of ['time', 'frequency', 'plane']) zoom(kind, 'fit'); });
byId('add-pole').addEventListener('click', (event) => startTool('pole', event.detail === 0));
byId('add-zero').addEventListener('click', (event) => startTool('zero', event.detail === 0));
byId('remove-root').addEventListener('click', (event) => startTool('remove', event.detail === 0));
function startTool(kind: 'pole' | 'zero' | 'remove', byKeyboard: boolean) {
  const why = kind === 'remove' ? removeLocked : locked;
  if (why) {
    explainLocked(why);
    return;
  }
  setTool(tool === kind ? null : kind);
  // The lower part of the map can lie below the screen.
  if (tool) mapHost.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  // A click from the keyboard reports no press count. Go to the map, where the arrows place a root and Tab finds the ones to remove.
  if (tool && byKeyboard) mapHost.querySelector<HTMLElement>((tool === 'remove' ? '.plane-root' : '') + '[tabindex="0"]')?.focus();
}

for (const row of plots.querySelectorAll<HTMLElement>('.row')) {
  const kind = row.dataset.row!;
  for (const button of row.querySelectorAll<HTMLButtonElement>('[data-zoom]')) {
    button.addEventListener('click', () => zoom(kind, button.dataset.zoom!));
  }
  const fold = row.querySelector<HTMLButtonElement>('.fold')!;
  fold.addEventListener('click', () => {
    if (plots.classList.contains('has-enlarged')) {
      setEnlarged(null);
      fold.focus();
    }
    const folded = row.classList.toggle('folded');
    fold.setAttribute('aria-expanded', String(!folded));
    if (kind === 'plane') setTool(null);
    schedule();
  });
}
function zoom(kind: string, how: string) {
  const factor = how === 'in' ? 0.5 : 2;
  const fit = fitNow();
  if (kind === 'time') {
    if (how === 'fit') timeWindow = null;
    else {
      const [lo, hi] = timeWindow ?? fit.time;
      // Zoom about zero while it is in view, since signals start there.
      const about = lo <= 0 && hi >= 0 ? 0 : (lo + hi) / 2;
      setTimeWindow([about + (lo - about) * factor, about + (hi - about) * factor]);
    }
  } else if (kind === 'frequency') {
    if (how === 'fit') omegaWindow = linearLimit = null;
    else {
      const [lo, hi] = shownOmega(fit);
      if (scale === 'linear') setOmegaWindow([lo * factor, hi * factor]);
      else {
        const middle = Math.sqrt(lo * hi);
        const reach = Math.max(0.15, Math.log(hi / lo) / 2 * factor);
        setOmegaWindow([middle * Math.exp(-reach), middle * Math.exp(reach)]);
      }
    }
  } else if (how === 'fit') fitPlane();
  else setPlaneLimit((planeLimit ?? fit.plane) * factor);
  schedule();
}

/** With a mouse the keypad opens only from its button, and the choice is kept. Fingers get it in a tall window, or while a field has focus. */
const keypadToggle = byId('keypad-toggle');
const tall = matchMedia('(min-height: 54rem)');
let keypadChoice: 'open' | 'closed' | null = null;
try {
  const saved = localStorage.getItem('ltisyscalc-keypad');
  if (saved === 'open' || saved === 'closed') keypadChoice = saved;
} catch { /* Storage can be off. */ }
function showKeypad() {
  const { dataset } = byId('app');
  dataset.keypad = keypadChoice ?? (precise.matches ? 'closed' : tall.matches ? 'open' : 'auto');
  keypadToggle.setAttribute('aria-pressed', String(dataset.keypad === 'open' || (dataset.keypad === 'auto' && 'editing' in dataset)));
}
showKeypad();
for (const query of [tall, precise]) query.addEventListener('change', showKeypad);
new MutationObserver(showKeypad).observe(byId('app'), { attributes: true, attributeFilter: ['data-editing'] });
// Leave the caret in its field.
keypadToggle.addEventListener('pointerdown', (event) => event.preventDefault());
keypadToggle.addEventListener('click', () => {
  keypadChoice = keypadToggle.getAttribute('aria-pressed') === 'true' ? 'closed' : 'open';
  try { localStorage.setItem('ltisyscalc-keypad', keypadChoice); } catch { /* The choice lasts until the page closes. */ }
  showKeypad();
});
// Focus passes through nothing on its way from a field to a key, so wait a moment before hiding the keys.
let leaving = 0;
const editing = (event: FocusEvent) => event.target instanceof Element && event.target.closest('.entry-field, .keypad') !== null;
byId('app').addEventListener('focusin', (event) => {
  if (!editing(event)) return;
  clearTimeout(leaving);
  byId('app').dataset.editing = '';
});
// Enter can close the keys while the field keeps the focus. A tap brings them back.
byId('app').addEventListener('click', (event) => {
  if (event.target instanceof Element && event.target.closest('.entry-field')) byId('app').dataset.editing = '';
});
byId('app').addEventListener('focusout', (event) => {
  if (!editing(event)) return;
  clearTimeout(leaving);
  leaving = window.setTimeout(() => { delete byId('app').dataset.editing; }, 150);
  settle();
});
// On a phone the keypad sits on top of the system keyboard.
if (visualViewport) {
  const view = visualViewport;
  const follow = () => {
    const covered = Math.max(0, innerHeight - view.height - view.offsetTop);
    byId('app').style.setProperty('--keyboard', covered + 'px');
  };
  view.addEventListener('resize', follow);
  view.addEventListener('scroll', follow);
}

const picker = byId<HTMLSelectElement>('examples');
picker.append(...examples.map((example, i) => new Option(example.name, String(i))));
picker.addEventListener('change', () => {
  const chosen = examples[Number(picker.value)];
  picker.value = '';
  if (!chosen) return;
  clearTimeout(recordLater);
  releaseRoot();
  endLive(false);
  keptPlane = null;
  thawEntries();
  history.record(state);
  state = structuredClone({ ...starting, values: {}, ...chosen.state });
  timeWindow = omegaWindow = linearLimit = planeLimit = fitWhenZoomed = null;
  probe = 1;
  followed = '';
  refit = true;
  showEntries();
  changed(true);
});

byId('undo').addEventListener('click', () => step('undo'));
byId('redo').addEventListener('click', () => step('redo'));
document.addEventListener('keydown', (event) => {
  const typing = event.composedPath().some((node) => (node instanceof HTMLInputElement && node.type === 'text')
    || (node instanceof HTMLElement && node.tagName === 'MATH-FIELD'));
  if (event.key === 'Escape' && !byId<HTMLDialogElement>('help-dialog').open) {
    if (tool) setTool(null);
    else if (plots.classList.contains('has-enlarged')) setEnlarged(null);
  }
  if (typing || !(event.ctrlKey || event.metaKey) || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  event.preventDefault();
  step(key === 'y' || event.shiftKey ? 'redo' : 'undo');
});

const share = byId<HTMLButtonElement>('share');
share.addEventListener('click', async () => {
  record();
  const link = location.origin + location.pathname + toHash(state);
  try {
    await navigator.clipboard.writeText(link);
    share.textContent = 'Copied';
    announce('Link copied.');
  } catch {
    // Without clipboard access the address bar still has the link.
    share.textContent = 'Link is in the address bar';
  }
  setTimeout(() => { share.textContent = 'Copy link'; }, 1800);
});
window.addEventListener('pagehide', record);
window.addEventListener('hashchange', () => {
  const next = fromLink();
  if (!next || toHash(next) === toHash(state)) return;
  history.record(state);
  replace(next);
  record();
});

const help = byId<HTMLDialogElement>('help-dialog');
byId('help').addEventListener('click', () => help.showModal());
help.addEventListener('click', (event) => { if (event.target === help) help.close(); });

const theme = byId<HTMLSelectElement>('theme');
theme.value = document.documentElement.dataset.theme ?? 'system';
theme.addEventListener('change', () => {
  document.documentElement.dataset.theme = theme.value;
  try { localStorage.setItem('ltisyscalc-theme', theme.value); } catch { /* The choice lasts until the page closes. */ }
});

showEntries();
refresh();
document.body.classList.add('ready');
