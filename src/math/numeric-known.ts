/** Fourier transforms with a formula. The result is an expression in the other variable. */
import { add, divide, multiply, real, scale } from './complex';
import type { Complex } from './complex';
import {
  axisPoles, call, complexPower, constant, exponential, lineOf, polyOf, power, product, substitute, sum, variable,
} from './numeric-expression';
import type { Expr } from './numeric-expression';
import { demodulate } from './numeric-shape';
import { expand, factor, isZero, polyMultiply } from './rational';
import type { Poly } from './rational';

/** weight times a derivative of δ(ω − at). */
export interface Spike {
  at: number;
  order: number;
  weight: Complex;
}
export interface Known {
  density: Expr;
  spikes: Spike[];
}

const j: Complex = { re: 0, im: 1 };
const twoPi = 2 * Math.PI;

/** Numerator and denominator, or null when it is not a fraction of polynomials. */
export function fractionOf(e: Expr): { top: Poly; bottom: Poly } | null {
  const whole = polyOf(e);
  if (whole) return { top: whole, bottom: [real(1)] };
  if (e.kind === 'power' && Number.isInteger(e.exponent)) {
    const bottom = polyOf(power(e.base, -e.exponent));
    return bottom && { top: [real(1)], bottom };
  }
  if (e.kind !== 'product' && e.kind !== 'sum') return null;
  const parts = e.parts.map(fractionOf);
  if (!parts.every((part) => part !== null)) return null;
  if (e.kind === 'product') {
    return parts.reduce((a, b) => ({ top: polyMultiply(a.top, b.top), bottom: polyMultiply(a.bottom, b.bottom) }));
  }
  return null;
}

/** ∫ x·e^(−jωt) dt = |1/slope| · Y(ω/slope) · e^(jω·shift/slope) for x(t) = y(slope·t + shift). */
function placed(density: Expr, { slope, shift }: { slope: number; shift: number }): Expr {
  return product([constant(1 / Math.abs(slope)), substitute(density, 1 / slope, 0), exponential(product([constant({ re: 0, im: shift / slope }), variable]))]);
}

/**
 * Partial fractions. A root above the axis gives a term for ω < 0, and one below gives a term for ω > 0.
 * A root on the axis counts as just above it, as in the transform of a step.
 */
function fractionTransform(top: Poly, bottom: Poly): Known {
  const { modes, impulses } = expand(factor(top, bottom, 0, 'input'));
  const density = sum(modes.map(({ c, n, a: z }) => {
    const side = z.im >= -1e-12 * Math.abs(z.re) ? 1 : -1;
    return product([
      constant(scale(multiply(j, c), side * twoPi)),
      power(product([constant({ re: 0, im: -1 }), variable]), n),
      exponential(product([constant({ re: z.im, im: -z.re }), variable])),
      call('u', product([constant(-side), variable])),
    ]);
  }));
  // The transform of tⁿ is 2π·jⁿ times the n-th derivative of δ.
  const spikes = impulses.map((c, n) => ({ at: 0, order: n, weight: scale(multiply(c, complexPower(j, n)), twoPi) })).filter(({ weight }) => !isZero(weight));
  return { density, spikes };
}

const plain = (density: Expr): Known => ({ density, spikes: [] });
const half = product([constant(0.5), variable]);

function baseTransform(e: Expr, onAxis: boolean): Known | null {
  if (e.kind === 'call') {
    const line = lineOf(e.argument);
    if (!line) return null;
    if (e.name === 'rect') return plain(placed(call('sinc', half), line));
    if (e.name === 'tri') return plain(placed(power(call('sinc', half), 2), line));
    if (e.name === 'sinc') return plain(placed(product([constant(Math.PI), call('rect', half)]), line));
    return null;
  }
  if (e.kind === 'power' && e.exponent === 2 && e.base.kind === 'call' && e.base.name === 'sinc') {
    const line = lineOf(e.base.argument);
    return line && plain(placed(product([constant(Math.PI), call('tri', half)]), line));
  }
  if (e.kind === 'exp') {
    const p = polyOf(e.argument);
    if (p && p.length === 3) {
      const [c, b, a] = p;
      if (a.re > 0 || (a.re === 0 && a.im === 0)) return null;
      // √(π/−a) · e^(c − (b − jω)²/(4a))
      const slope = sum([constant(b), product([constant({ re: 0, im: -1 }), variable])]);
      return plain(product([
        constant(complexPower(divide(real(Math.PI), scale(a, -1)), 0.5)),
        exponential(sum([constant(c), product([constant(divide(real(-0.25), a)), power(slope, 2)])])),
      ]));
    }
    if (e.argument.kind === 'product' && e.argument.parts.length === 2) {
      const [gain, distance] = e.argument.parts;
      const line = distance.kind === 'call' && distance.name === 'abs' ? lineOf(distance.argument) : null;
      if (!line || gain.kind !== 'constant' || gain.value.re >= 0) return null;
      const { value } = gain;
      return plain(placed(product([
        constant(scale(value, -2)), power(sum([power(variable, 2), constant(multiply(value, value))]), -1),
      ]), line));
    }
    return null;
  }
  const fraction = fractionOf(e);
  if (!fraction || fraction.bottom.length < 2 || (!onAxis && axisPoles(e, Infinity).length)) return null;
  return fractionTransform(fraction.top, fraction.bottom);
}

function shareTransform(e: Expr, onAxis: boolean): Known | null {
  if (e.kind === 'constant') return { density: constant(0), spikes: [{ at: 0, order: 0, weight: scale(e.value, twoPi) }] };
  if (e.kind === 'sum') {
    const parts = e.parts.map((part) => knownTransform(part, onAxis));
    return parts.every((part) => part !== null) ? merged(parts) : null;
  }
  const direct = baseTransform(e, onAxis);
  if (direct) return direct;
  if (e.kind !== 'product' || e.parts[0].kind !== 'constant') return null;
  const gain = e.parts[0].value;
  const rest = shareTransform(product(e.parts.slice(1)), onAxis);
  return rest && {
    density: product([constant(gain), rest.density]),
    spikes: rest.spikes.map((spike) => ({ ...spike, weight: multiply(spike.weight, gain) })),
  };
}

function merged(parts: readonly Known[]): Known {
  const spikes: Spike[] = [];
  for (const spike of parts.flatMap((part) => part.spikes)) {
    const twin = spikes.find(({ at, order }) => at === spike.at && order === spike.order);
    if (twin) twin.weight = add(twin.weight, spike.weight);
    else spikes.push({ ...spike });
  }
  return { density: sum(parts.map(({ density }) => density)), spikes };
}

/** With onAxis, a real root of a denominator counts as just above the axis. Otherwise there is no transform. */
export function knownTransform(e: Expr, onAxis = false): Known | null {
  const shares = demodulate(e, true);
  if (!shares) return null;
  const parts = shares.map(({ rate, g }) => {
    const known = shareTransform(g, onAxis);
    return known && {
      density: substitute(known.density, 1, -rate.im),
      spikes: known.spikes.map((spike) => ({ ...spike, at: spike.at + rate.im })),
    };
  });
  return parts.every((part) => part !== null) ? merged(parts) : null;
}
