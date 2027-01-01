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
6. Every flow works with the keyboard alone, and every result is read out by a screen reader (issue #56):
   - A button that waits for an answer stays focusable (`SubmitButton`); a disabled button would drop the focus.
   - An error is an alert, and the same error twice is announced twice.
   - A result without a visible change of its own is said in a status line: a changed role, a removed person, a revoked or
     created invitation, a copied link.
   - When the control that was used disappears with its row, the line that says so takes the focus.
   - After a form that leads to another page, the focus is on that page's heading (create an organization, accept an
     invitation) or on the line with the result (left an organization, deleted an invoice).

## Out of scope
Behaviour, data, permissions, charts and new features. The organization home page only shows what the invoice list
already provides.

## Acceptance
Rule 6: `e2e/keyboard.spec.ts` goes through the flows with Tab, Shift+Tab, arrow keys and Enter only, and checks where the
focus is and where the result is written. It cannot hear a screen reader: a person still has to listen once with NVDA.

Existing unit and end-to-end tests pass unchanged; visible text used by tests is kept.
