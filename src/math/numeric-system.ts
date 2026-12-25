/** A causal system from fractions and delays, with the poles that cancel between its delays set apart. */
import { add, exp, magnitude, multiply, real, scale } from './complex';
import type { Complex } from './complex';
import { bankOf } from './numeric-response';
import type { Bank, Window } from './numeric-response';
import { expand, factorial, isZero, same, valueAt } from './rational';
import type { Factored, Mode, Pole } from './rational';

export interface Channel {
  delay: number;
  modes: Mode[];
  bank: Bank;
  /** Weights of x, x′ and so on in the output. */
  direct: Complex[];
}

export interface CausalSystem {
  /** One for each delay, with true poles only. */
  channels: readonly Channel[];
  /** Shares that forget their input after the last delay. */
  windows: readonly Window[];
  /** The true poles, repeated as often as they count. */
  poles: readonly Pole[];
  at: (s: Complex) => Complex;
  delays: readonly number[];
  /** Sizes that set a scale: the poles of every piece and the length of each window. */
  speeds: readonly number[];
}

const alike = (a: Complex, b: Complex) => same(a, b, 1e-7);

function choose(n: number, k: number): number {
  return factorial(n) / factorial(k) / factorial(n - k);
}

/** What the modes add up to after the last delay: coefficient k belongs to tᵏ·e^(at) from there on. */
function remains(taps: readonly { delay: number; modes: readonly Mode[] }[], a: Complex, last: number, most: number) {
  return Array.from({ length: most }, (_, k) => {
    let total = real(0);
    let size = 0;
    for (const { delay, modes } of taps) {
      const late = last - delay;
      const grown = exp(scale(a, late));
      for (const { c, n } of modes) {
        if (n < k) continue;
        const share = scale(multiply(c, grown), choose(n, k) * late ** (n - k));
        total = add(total, share);
        size += magnitude(share);
      }
    }
    return { total, vanishes: magnitude(total) <= 1e-9 * size };
  });
}

/** The known poles are those that are left once the pieces are added up. Without them the cancellation is found here. */
export function causalSystem(system: readonly Factored[], known?: readonly Pole[]): CausalSystem {
  const groups = new Map<number, { modes: Mode[]; direct: Complex[] }>();
  const groupAt = (delay: number) => {
    const group = groups.get(delay) ?? { modes: [], direct: [] };
    groups.set(delay, group);
    return group;
  };
  for (const piece of system) {
    const { modes, impulses } = expand(piece);
    const group = groupAt(piece.delay);
    group.modes.push(...modes);
    impulses.forEach((weight, i) => { group.direct[i] = add(group.direct[i] ?? real(0), weight); });
  }
  const places: Complex[] = [];
  for (const { modes } of groups.values()) for (const { a } of modes) if (!places.some((other) => alike(other, a))) places.push(a);

  const windows: Window[] = [];
  const canceled: { at: Complex; span: number }[] = [];
  for (const a of places) {
    const taps = [...groups].map(([delay, { modes }]) => ({ delay, modes: modes.filter((mode) => alike(mode.a, a)).map((mode) => ({ ...mode, a })) }))
      .filter(({ modes }) => modes.length);
    if (taps.length < 2) continue;
    const most = 1 + Math.max(...taps.flatMap(({ modes }) => modes.map(({ n }) => n)));
    const [first, last] = [Math.min(...taps.map(({ delay }) => delay)), Math.max(...taps.map(({ delay }) => delay))];
    const rest = remains(taps, a, last, most);
    let left = most;
    if (known) left = Math.min(most, known.filter((pole) => alike(pole.at, a)).length);
    else while (left > 0 && rest[left - 1].vanishes) left -= 1;
    if (left === most) continue;
    // Follow the window alone, and start what is left of the pole at the last delay.
    const tail: Mode[] = rest.slice(0, left).map(({ total }, n) => ({ c: total, n, a, source: 'system' as const })).filter(({ c }) => !isZero(c));
    const closing = tail.length ? [{ delay: last, bank: bankOf(tail.map((mode) => ({ ...mode, c: scale(mode.c, -1) }))) }] : [];
    windows.push({ first, last, taps: [...taps.map(({ delay, modes }) => ({ delay, bank: bankOf(modes) })), ...closing] });
    for (const group of groups.values()) group.modes = group.modes.filter((mode) => !alike(mode.a, a));
    groupAt(last).modes.push(...tail);
    if (!left) canceled.push({ at: a, span: last - first });
  }

  const channels = [...groups].map(([delay, { modes, direct }]): Channel => ({ delay, modes, direct, bank: bankOf(modes) }));
  const counts = places.flatMap((a) => {
    const times = Math.max(0, ...channels.flatMap(({ bank }) => bank.poles.filter((pole) => alike(pole.a, a)).map(({ gains }) => gains.length)));
    return Array.from({ length: times }, (): Pole => ({ at: a, source: 'system' }));
  });
  const direct = (s: Complex) => system.reduce((total, piece) => add(total, valueAt(piece, s)), real(0));
  return {
    channels, windows, delays: [...groups.keys()],
    poles: known ?? (system.length === 1 ? system[0].poles : counts),
    speeds: [...places.map(magnitude), ...windows.map(({ first, last }) => 1 / (last - first))].filter((size) => size > 0),
    at: (s) => {
      const near = canceled.find(({ at, span }) => Math.hypot(s.re - at.re, s.im - at.im) * span < 0.05);
      if (!near) return direct(s);
      // Right at a canceled pole the pieces are infinite, but the mean around a circle is exact.
      const count = 12;
      const radius = 0.3 / near.span;
      let total = real(0);
      for (let i = 0; i < count; i += 1) {
        const angle = 2 * Math.PI * (i + 0.5) / count;
        total = add(total, direct({ re: s.re + radius * Math.cos(angle), im: s.im + radius * Math.sin(angle) }));
      }
      return scale(total, 1 / count);
    },
  };
}
