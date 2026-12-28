# 0010 anime.js for interface motion

- Status: superseded by 0011

## Context
Spec 009 wants a short staggered entrance on pages. The owner suggested a list of UI libraries, all to be free.

## Decision
Add `animejs` (MIT, no dependencies of its own that we use) and keep it behind one component, `src/app/reveal.tsx`.
Components are written in the project with Tailwind rather than copied from several libraries, so they share one palette.

## Consequences
One small client dependency. Charts (for example ECharts) are not added until there is data worth charting.
