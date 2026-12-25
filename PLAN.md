# LTISysCalc plan

A graphing calculator for linear time invariant systems. Enter an input and a system, and see the output. One static page, no server code, nothing about circuits.

## Decisions

- **Entry:** accept time or frequency domain in both the input and system panes.
- **Omega:** accept s and ω. Typing `w` gives ω, so w cannot name a slider.
- **Everlasting signals:** read `cos(5t)` without `u(t)` as everlasting and show the steady state. Offer "× u(t)" to show the transient.
- **Causality:** systems written in s are causal. There is no choice of region of convergence.
- **Fourier entry:** an expression in ω describes the frequency response itself, so its time response may be noncausal.
- **Sliders:** an unknown letter becomes a slider.
- **SI prefixes:** a prefix letter right after a number scales it. `2k` is 2000 and `2·k` uses the slider k. `2u(t)` is twice a step.
- **Dragging a pole or zero:** rewrite the formula in factored form, with undo. Conjugates move together. Hold the DC gain where it is finite and nonzero.
- **Numerical math:** support arbitrary inputs through systems that are fractions in s. Leave systems such as 1/√s for later.
- **One system at a time:** no comparison and no frozen traces.
- **Equation editor:** MathLive, bundled with the site. Keep its license notice in the published files.

## Left out

- Initial conditions
- Discrete time
- Feedback diagrams
- Circuits

## Layout

Three panes run side by side. The input is on the left, the system in the center and the output on the right. Each pane shows the same three views in the same rows:

- Time
- Frequency
- s-plane

The panes stack on a phone.

## Status messages

| Situation | Message |
|---|---|
| Incomplete entry, or t and s mixed | No output. Mark the spot |
| Everlasting input that the system never settles for | No output. Name the pole responsible |
| Unstable system with an input that switches on | Warn that the output grows without bound |
| Pole on the jω axis | Warn that ringing or an offset never dies out |
| Unstable pole canceled by a zero | Warn that a hidden mode remains |
| Input with no Laplace transform | Show y(t) and explain why Y(s) is missing |

## Build order

1. Mockup of the three panes with the real equation editor
2. Exact math for fractions in s, delays, impulses, and polynomials times exponentials or sinusoids. Check it against numerical convolution
3. Plots and status messages
4. Pole and zero visuals: draggable map, magnitude surface, vectors to a probe, pole origins across the panes
5. Numerical inputs, frequency responses in ω, sharing by link, phone layout
