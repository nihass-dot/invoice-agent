# 010 Plan

- `src/app/page.tsx` with its interactive parts in `src/app/landing/`.
- Free components are copied into `src/vendor/` with their licences and a list of changes (ADR 0011).
- `glow-card.tsx`, `brand-mark.tsx` and the `copies`, `night` and `dropzone` classes are shared by all pages.
- `src/features/dashboard/` turns invoices and their readings into the rows of the list (pure, unit tested). It reads
  `invoice_extractions` directly: row level security already limits it to members, so no migration is needed.
- `invoice-sheet.tsx` draws the list. The layout follows Watermelon UI's Agndex dashboard; no code is copied from it.
