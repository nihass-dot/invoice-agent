# 008 Request limits and idempotency keys

- Status: implemented (owner decisions 2026-12-25, issue #23)
- Owner: nihass-dot
- Related ADRs: 0001 (tenancy and RLS), 0009 (Redis for request limits)

## Goal
The database already caps what an organization can hold and spend (200 invoices a month, 200 MiB, 5 pending uploads per
member, 3 counted runs per invoice, 50 runs per organization per day). Nothing stops a burst of requests inside those
caps, and a double-submitted form can start the same work twice. This spec adds short-window request limits per person
and per organization for uploads and extraction starts, and one-time keys so a repeated submission gets the first
answer instead of a second side effect.

## User stories
- As a member, if I double-click "Upload" or my connection retries the request, only one upload happens and I see
  its result.
- As an organization, one person or script cannot flood uploads or readings within a minute.

## Rules and behavior
1. **Limits (sliding window of 60 seconds).** Uploads: 10 per person, 30 per organization. Requests for another
   reading: 5 per person, 20 per organization. The person's window is checked first; a request refused for the person does not count
   against the organization. Limits are per action. The organization's window is its own; a person has one window across all their organizations, so creating more organizations does not raise it.
   A refused request still counts in the person's own window, so someone who keeps retrying stays refused until they
   pause for a minute.
2. **A refused request** changes nothing (no row, no file, no run) and gets a plain message: "You have started a lot of
   uploads in the last minute. Wait a minute, then try again." (or "Your organization has ..."), with no numbers.
3. **Idempotency keys.** The upload form sends a random key, made in the browser at the first
   submit of an attempt and cleared when the answer arrives. The server remembers a key for 10 minutes, scoped to the
   action, organization and person. A repeat with the same key gets the first answer and causes no second upload or
   run; a repeat while the first is still running gets "This upload is already being processed". (A request for another reading needs no key: a second one is recognised by the
   database, spec 004.) No key or an invalid key: the request is handled normally. A replayed answer does not count against
   the limits.
4. **Redis down or slow (over 500 ms):** the request goes ahead without a limit check or key (fail open), and
   `rate_limit_unavailable` is logged. After a failed connection Redis is not tried again for 30 seconds, so an
   outage adds no delay to requests. The database limits still apply. If the key was claimed but cannot be read back,
   the repeat is answered "already being processed" rather than run twice.
5. **No Redis configured** (`REDIS_URL` unset): nothing is rate limited, keys are not remembered, the database limits
   apply. Local development and the browser tests run this way.
6. Redis holds only counters and answers already shown to the same person; it is never an authorization source.
   Membership is checked before any limit, as before, and RLS still decides.

## Edge cases
- Requests at the same moment: each counts once (one atomic Redis transaction per hit).
- Two submissions with the same key at the same moment: exactly one runs.
- A stored answer of the wrong shape (tampered or old): treated as "already being processed", never replayed.

## Acceptance criteria
1. A person's 11th upload in a minute, or 6th extraction start, is refused with the message; the 10th (5th) is allowed.
2. An organization's 31st upload (21st extraction start) in a minute is refused, whoever sends it.
3. The same key twice creates one invoice (or one run) and both requests get the first answer.
4. With Redis unreachable, requests are allowed quickly and the failure is reported.
5. The existing database limits pass unchanged.
6. Only `features/limits/store.ts` talks to Redis; browser code never imports it; `REDIS_URL` is read only in
   `src/lib/env.ts` and the store.

## Out of scope
- Replacing the database limits or RLS; limits on sign-in, invitations or downloads; per-IP limits.

## Open questions
None. Decided on 2026-12-25: any Redis through `REDIS_URL`, fail open, the moderate limits above, 10-minute keys.
