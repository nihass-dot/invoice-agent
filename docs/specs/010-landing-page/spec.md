# 010 Landing page and livelier interface

- Status: implemented
- Owner: nihass-dot

## Goal
A visitor understands the product from the home page and can try parts of it, and the signed-in pages share its look.

## Rules
1. The theme is carbon-copy paperwork: ledger green, a canary sheet and a pink sheet. It replaces the palette of spec 009,
   whose other rules still hold. Canary is for what you can press, green for approved or linked, pink for "look at this".
2. The landing page only claims what the product does today.
3. Samples are labelled as made up. No invented customers, numbers or quotes.
4. Nothing drawn or folded on the landing page is sent or stored, and the page makes no API calls.
5. The 3D invoice loads after the page, and a flat sheet takes its place where WebGL is missing.
6. Motion is off, or reduced to its end state, for people who ask for reduced motion.
7. Signed-in pages have a dark side panel (a top bar on small screens) with the page as one sheet beside it. The home page
   shows an upload button and one list from the newest page of invoices: all that need a look, with the reason, then the
   latest others. A later failed reading does not hide an earlier result.
8. The dashboard makes two reads: the newest invoices and the readings of those invoices.
9. The dashboard, the invoice list and the invoice page say where an invoice stands in the same words: Not read yet, Being
   read, Read, Needs review, Could not be read. The list makes one extra read for this. The words stay visible on phones.
10. The file's hash, model, prompt version and token counts sit in a closed "Technical details" section on the invoice page.
    Dates read "28 Dec 2026" and roles are capitalized on every page.
11. Quiet craft: size makes the hierarchy, so nothing is heavier than semibold; every page title has one size; icons have one line
    weight; figures line up; nothing pulses, bounces or animates "everything". Checked in `src/test/guardrails.test.ts`.

## Out of scope
Changes to existing behaviour, tables and permissions. Charts, totals by status, due dates and team figures on the dashboard.

## Acceptance
Existing unit and end-to-end tests pass unchanged. Text meets 4.5 to 1 contrast in both themes.
