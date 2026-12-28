# 0011 Copied interface components

- Status: accepted
- Supersedes: 0010

## Context
Spec 010 wants a livelier interface with parts from React Bits, Bencho and Watermelon UI. These projects are made to be
copied into a codebase, not installed.

## Decision
Copy the few components we use into `src/vendor/`, each project's licence beside them, and recolour them with our palette.
They need `motion`, `lucide-react` and `three` (all free; `three` is loaded only by the folding invoice). `animejs` is
removed: the page entrance is now plain CSS.

## Consequences
Updates are by hand. The folder is type-checked but not linted, so it stays close to its source. React Bits has the Commons
Clause: fine inside this product, but its components may not be sold or published on their own.
