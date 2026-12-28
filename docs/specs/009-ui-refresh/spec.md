# 009 UI refresh

- Status: implemented
- Owner: nihass-dot

## Goal
Every page looks like one product in light and dark mode, without changing what any page does.

## Rules
1. One palette (since spec 010: ledger green, canary, pink) defined once in `src/app/globals.css`; pages use the named colours.
2. Buttons, inputs, cards, links and badges share the classes defined there.
3. Text meets 4.5 to 1 contrast in both themes, and keyboard focus is always visible.
4. Motion is short, decorative, and off for people who ask for reduced motion.
5. All libraries are free to use.

## Out of scope
Behaviour, data, permissions, charts and new features. The organization home page only shows what the invoice list
already provides.

## Acceptance
Existing unit and end-to-end tests pass unchanged; visible text used by tests is kept.
