export interface Complex {
  re: number;
  im: number;
}

export const tau = 2 * Math.PI;

export function magnitude(value: Complex): number {
  return Math.hypot(value.re, value.im);
}

export function polar(radius: number, angle: number): Complex {
  return { re: radius * Math.cos(angle), im: radius * Math.sin(angle) };
}

export function phase(value: Complex): number | null {
  return magnitude(value) === 0 ? null : Math.atan2(value.im, value.re);
}

export function multiply(a: Complex, b: Complex): Complex {
  return { re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re };
}

export const real = (re: number): Complex => ({ re, im: 0 });
export const add = (a: Complex, b: Complex): Complex => ({ re: a.re + b.re, im: a.im + b.im });
export const scale = (z: Complex, gain: number): Complex => ({ re: gain * z.re, im: gain * z.im });
export const subtract = (a: Complex, b: Complex): Complex => add(a, scale(b, -1));
export const exp = (z: Complex): Complex => polar(Math.exp(z.re), z.im);
export function divide(a: Complex, b: Complex): Complex {
  const denominator = b.re ** 2 + b.im ** 2;
  return { re: (a.re * b.re + a.im * b.im) / denominator, im: (a.im * b.re - a.re * b.im) / denominator };
}
