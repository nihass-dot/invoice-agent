# 009 Plan

- Colour tokens and component classes in `globals.css` (Tailwind v4 `@theme` and `@layer components`).
- `src/app/reveal.tsx` for entrance motion (plain CSS since ADR 0011).
- `src/app/[orgSlug]/nav-link.tsx` marks the current section.
- Organization home shows the invoice count and recent uploads through the existing `getInvoicePage`.

The look takes its cues from KokonutUI (cards) and React Bits (grid and glow backdrop); no code is copied from either.
