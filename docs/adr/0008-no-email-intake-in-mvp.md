# ADR 0008: No email intake in the MVP; invoices arrive only through the upload page

- Status: accepted (decided by the repository owner on 2026-12-25, issue #30)
- Date: 2026-12-25
- Review: revisit when the MVP is deployed (spec 006) or a pilot user asks for email forwarding. Vendor limits below
  were read on 2026-12-25 and change often: check the linked pages again before relying on them.

## Context
Approval Desk receives invoices only through the signed-in upload page (spec 002). The product brief left "email
intake in MVP or later?" open. Email is a different trust boundary from a signed-in upload:

- **Who sent it is not proven.** The `From` header can be forged. SPF, DKIM and DMARC results help but are not
  enforced by every sender's domain, and a forwarded message carries the forwarder's identity, not the supplier's.
- **Which organization it belongs to must be inferred.** An upload happens inside `/[orgSlug]` as a member, so RLS
  decides the organization. An email would be routed by its recipient address, so a guessable or leaked address lets
  anyone add invoices to an organization.
- **Bodies and attachments are untrusted text** (constitution principle 6): they may carry instructions aimed at the
  agent, links, or files that are not invoices.
- **Something privileged must write the row.** There is no signed-in user. The receiver would need a trusted recorder
  (like the bridge in ADR 0007), which spec 004 has not built yet.

## Options considered
1. **No email intake in the MVP (uploads only).**
   - Cost: none.
   - Trust: unchanged; every invoice comes from a signed-in member, checked by the spec 002 pipeline and RLS.
   - Spoofing risk: none added. Routing confidence: certain (the member's organization).
   - Con: suppliers' emailed PDFs must be downloaded and uploaded by hand.
2. **A forwarding address per organization, handled by an inbound-email service.**
   - Cost, as published on 2026-12-25:
     - Cloudflare Email Routing: inbound email is listed as unlimited on Workers Free
       (https://developers.cloudflare.com/email-service/platform/pricing/); messages over 25 MiB are rejected
       (https://developers.cloudflare.com/email-service/platform/limits/); a Worker that processes email counts
       against the Workers Free CPU and memory limits, and the domain must use Cloudflare as its nameserver
       (https://developers.cloudflare.com/email-routing/limits/).
     - Postmark: the free Developer plan is 100 emails a month with no overage (https://postmarkapp.com/pricing).
       Whether inbound processing is included on the free plan could not be confirmed from the vendor page: treat it
       as unknown.
   - Trust: attachments and bodies are untrusted; only the attachment could enter the pipeline, never the body.
   - Spoofing risk: high unless the sender is checked against an allow-list per organization and DMARC passes.
   - Routing confidence: as strong as the secrecy of the address (a long random token, rotatable by an owner).
   - Con: needs a public webhook, a trusted recorder with privileged database access, and a quarantine for unknown
     senders.
3. **Polling a mailbox** (for example the Gmail API, or IMAP).
   - Cost: the Gmail API has no extra charge on the default Standard Tier today, but charges are announced for usage
     beyond a daily no-charge allowance from 1 April 2027 (https://developers.google.com/workspace/gmail/api/guides/quotas).
   - Trust and spoofing: the same as option 2, plus a long-lived mailbox credential (an OAuth refresh token or an
     app password) held by our service.
   - Routing confidence: weakest, because one shared mailbox must be split by sub-address or subject, which senders
     control.
   - Con: a scheduled job and a credential to guard; delay of up to one polling interval.

## Decision
No email intake in the MVP. Invoices enter only through the upload page. If email intake is added later, use
option 2 (a per-organization, rotatable random forwarding address on an inbound-email service), never option 3.

## Consequences
- Nothing new to secure now: no public webhook, no mailbox credential, no privileged writer outside spec 004's plan.
- The product brief's open question is closed (`docs/product-brief.md`).
- A later email spec must reuse the spec 002 pipeline unchanged, only for the attachment: the type checked from the
  first bytes, the 4 MB limit, the SHA-256 duplicate rule per organization, the 200-invoice and 200 MB organization
  limits, and the pending-row-first storage of ADR 0004. The body is never stored or sent to the agent. Such an
  invoice has no member as uploader, so its source (email, with sender and authentication results) must be recorded,
  and it must go through the trusted recorder of ADR 0007.
- Watch: if pilot users ask for forwarding, write that spec with a sender allow-list, a quarantine for unknown
  senders, address rotation by owners, and a per-organization rate limit (issue #23).
