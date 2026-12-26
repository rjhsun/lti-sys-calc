/** Types shared by the math engine, the plots and the page. */
import type { Node } from './entry/parse';
import type { Complex } from './math/complex';
import type { Factored, Mode, Pole, Source } from './math/rational';

/** Stands in for something that does not exist. The sentence goes straight to the page. */
export interface Missing {
  missing: string;
}
export const isMissing = (value: object): value is Missing => 'missing' in value;

export type Interval = readonly [number, number];
export type Tone = 'input' | 'system' | 'output';

/** weight · δ(t − t0), or a derivative of δ for a higher order. */
export interface Impulse {
  t: number;
  weight: Complex;
  order: number;
}

export interface TimeView {
  /** The regular part. Impulses are listed apart. */
  at: (t: number) => Complex;
  /** Jumps and corners inside the interval, in order. */
  breaks: (lo: number, hi: number) => number[];
  impulses: readonly Impulse[];
  /** True when the imaginary part is worth drawing. */
  complex: boolean;
  /** True when the values come from numerical integration. */
  approximate: boolean;
  /** For the output only: the shares that follow the poles of the input and of the system. They add up to the whole. */
  parts: readonly { source: Source | 'both'; at: (t: number) => Complex }[];
}

/** One everlasting exponential weight · e^(jωt). */
export interface SpectralLine {
  omega: number;
  weight: Complex;
}

export interface SpectrumView {
  /** The ordinary Fourier transform along jω, or null when there are only lines. */
  at: ((omega: number) => Complex) | null;
  /** Lines with |ω| up to the limit. */
  lines: (limit: number) => readonly SpectralLine[];
  /** Frequencies inside the interval where the curve has a null, a jump or a sharp peak. */
  knots: (lo: number, hi: number) => number[];
  /** Frequencies where the density is infinite, because a pole sits on the jω axis there. */
  singular?: readonly number[];
  /** The phase in degrees with its full turns, for one fraction. It starts from the integrators and follows every root from there. */
  phase?: (omega: number) => number;
  /** Frequencies where the slope of the magnitude changes. The range in dB reaches them. */
  corners?: readonly number[];
  approximate: boolean;
}

/** A zero, with where it comes from when that is known. */
export type Zero = Complex & { source?: Source };

export interface PlaneView {
  poles: readonly Pole[];
  zeros: readonly Zero[];
  /** Zeros of a transform that has endlessly many, up to a size. They cannot be dragged. */
  zerosWithin?: (limit: number) => readonly Zero[];
  /** True when there are zeros that could not be found. */
  zerosUnlisted?: boolean;
  /** Real parts between which the transform converges. Null when there is no transform. */
  roc: { lower: number; upper: number } | null;
  /** Values of s that an everlasting signal is made of. It has no Laplace transform to draw. */
  dots: readonly Complex[];
  at: ((s: Complex) => Complex) | null;
}

export interface Picture {
  time: TimeView | Missing;
  spectrum: SpectrumView | Missing;
  plane: PlaneView | Missing;
}

export interface Notice {
  /** good: a fact. caution: there is an output, with a catch. stop: this entry prevents an output. */
  level: 'good' | 'caution' | 'stop';
  text: string;
  /** Offers to multiply the entry by u(t). */
  fix?: 'switch-on' | 'start-over';
}

export type Domain = 'time' | 's' | 'omega';
/** How the input is entered. It decides only what an entry without t, s or ω stands for. */
export type InputForm = 'time' | 'transform';

/** Everlasting terms hold for all time. Each switched group starts at its delay, with modes counted from there. */
export interface TimeFormula {
  everlasting: readonly Mode[];
  switched: readonly { delay: number; modes: readonly Mode[]; impulses: readonly Complex[] }[];
}

export interface Side {
  /** Which variable the entry uses. Null when there is nothing to read. */
  domain: Domain | null;
  picture: Picture;
  /** Most important first. */
  notices: readonly Notice[];
  /** Null when there is no exact formula. */
  timeFormula: TimeFormula | null;
  /** A sum of factored fractions. Null when there is no exact formula. */
  transform: readonly Factored[] | null;
}

/** What one entry holds before the math starts. */
export type Entry = { kind: 'empty' } | { kind: 'error'; message: string } | { kind: 'formula'; node: Node }
  | { kind: 'roots'; poles: readonly Node[]; zeros: readonly Node[]; gain: Node };

export interface SolveRequest {
  input: Entry;
  system: Entry;
  /** What a constant input is. Left out, it is x(t). */
  inputAs?: InputForm;
  /** Slider values by variable name. */
  values: ReadonlyMap<string, number>;
}

export interface Solution {
  input: Side;
  system: Side;
  output: Side;
  /** Axis ranges that show everything worth seeing. */
  fit: {
    time: Interval;
    /** Positive frequencies, for a logarithmic axis. */
    omega: Interval;
    /** Largest |ω| on a linear axis. */
    linear: number;
    /** Largest |ω| in the s-plane view. */
    plane: number;
  };
}
