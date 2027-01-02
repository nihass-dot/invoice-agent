# The demo server: free, and without a domain

Decided on 2027-01-02: first a demo with **invented invoices only**, on Oracle's free server, with Brevo for email and two free names from
DuckDNS. This page says what is different from `docs/release.md`; the steps themselves are there. Nothing of it has been done yet.

## 1. Accounts (the owner, in any order)
Put every password and key in a password manager. None of them belongs in the repository, an issue or a chat.

| Account | Do | Know before |
|---|---|---|
| [Oracle Cloud](https://www.oracle.com/cloud/free/) | Sign up. Choose a home region in western Europe, because the database is in Ireland (`eu-west-1`) | Most people need a phone number and a credit card. It is not charged unless you upgrade. Free servers exist only in the home region, so choose it carefully |
| [DuckDNS](https://www.duckdns.org/) | Sign in and take two names: one for the app, one for Coolify, for example `NAME-desk` and `NAME-coolify` | The token on that page can move your names to another server: keep it secret |
| [Brevo](https://www.brevo.com/) | Sign up for the free plan. Add your own email address as a sender and confirm it. Make an SMTP key | Without a domain the emails can land in spam: look there first. Brevo's help pages could not be read by a program, so check the daily limit and whether the account must be activated on its own pages |

## 2. Hosted database (issue #22)
1. Done on 2027-01-02: all migrations. Left: the sign-in settings in `docs/dev-setup.md`, in the order given there. **Site URL** is `https://NAME-desk.duckdns.org`.
2. **Authentication, Emails, SMTP**: the host, port, login and key from Brevo, and the confirmed address as sender. Supabase then allows 30 emails an
   hour; before that 2.
3. In GitHub, Settings, Secrets and variables, Actions, **Variables** (not secrets; they are public): `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `NEXT_PUBLIC_APP_URL` (the same as Site URL). The next merge to `main` then also stores the web image.

## 3. The server
- Shape `VM.Standard.A1.Flex`, **2 cores and 12 GB in all, not more**: after the 30 days of trial Oracle switches off, and then deletes, ARM servers above
  the free amount. Image: Ubuntu 24.04 LTS for ARM. Up to 200 GB of disk are free.
- "Out of host capacity" means that no free server is left at the moment. Try another availability domain, or later.
- Oracle's images do not let `root` sign in, and have a firewall of their own switched on, besides the one in Oracle's console. Coolify's page
  [Add Server](https://coolify.io/docs/knowledge-base/server/oracle-cloud) says what to change. Open 80 and 443 in both.
- Point both DuckDNS names to the server's public address. Then go on with `docs/release.md`, "Setting up the server", from step 3.
- Oracle may take back a free server that is idle for 7 days: processor, network and memory all under 20%. All our parts together need about 600 MB
  (spec 006 plan), which is 5% of 12 GB, so this can happen to a quiet demo. Keep the list of settings, and the backup once real data exists.

## 4. What the demo may not do
No real invoices: the free Gemini plan may use what it is sent. Automatic approval stays off until issue #51 is done. Before real customers: a paid
server, a domain, backups with a practised restore, a retention period, and a model plan that does not learn from the invoices.

Sources, read 2027-01-02: [Oracle Free Tier](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier.htm),
[Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm),
[Coolify](https://coolify.io/docs/start-with-self-hosted), [Supabase SMTP](https://supabase.com/docs/guides/auth/auth-smtp), [DuckDNS](https://www.duckdns.org/faqs.jsp).
