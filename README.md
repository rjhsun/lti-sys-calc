# LTISysCalc

A graphing calculator for linear time invariant systems. Enter an input and a system, and see the output in time, in frequency and in the s-plane.

- Enter either one in t, s or ω, or enter the system as poles and zeros.
- Type `/`, `^` and names such as `sqrt` to typeset as you go.
- Use SI prefixes right after a number, as in `1/(1+(1k)(1u)s)`.
- Use any free letter to get a slider.
- Drag the poles and zeros of the system.
- Read why an input or a system gives no output.

## Develop

Use Node 24.22 and pnpm.

```sh
pnpm install
pnpm dev
```

| Command | Does |
|---|---|
| `pnpm build` | Checks types and builds the site into `dist` |
| `pnpm test` | Runs the unit tests |
| `pnpm test:browser` | Runs the browser tests against the built site |

## Files

| Path | Holds |
|---|---|
| `src/entry` | Equation field, keypad, parser and number format |
| `src/math` | Exact math for fractions, delays and impulses, and numerical math for the rest |
| `src/views` | Time plot, frequency plot, s-plane map, magnitude surface and 3D spectra |
| `src/main.ts` | The page |
| `PLAN.md` | Decisions and scope |

A push to `main` publishes the site with GitHub Pages.

## Credits

[MathLive](https://github.com/arnog/mathlive) provides the equation editor under the MIT license. The build publishes its license notice in `licenses/mathlive.txt`.
