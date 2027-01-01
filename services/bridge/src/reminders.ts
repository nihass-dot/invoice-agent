// Emails the people who may decide when approvals are due soon or overdue (spec 004 rule 25). It asks the database, not
// the workflow, so waiting approvals are not touched and mail trouble cannot hold one up. An email names the
// organization and how many wait. Never add anything that was read from an invoice.
import type { Answer, Db } from "./db.ts";
import type { Mail, Mailer } from "./mail.ts";
import { pause } from "./waiting.ts";

/** Sent one after the other, each within 10 seconds: well inside the five minutes the database lends them for. */
const BATCH = 10;
const EVERY_MS = 60_000;

export type Reminder = Answer<"wf_claim_reminders">[number];
type Deps = { db: Db; mailer: Mailer; appUrl: string; dailyCap: number };
export type ReminderReport = { claimed: number; sent: number; notSent: number; unknown: number };

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (character) => ESCAPES[character]!);

function describe({ waiting, overdue }: Reminder): string {
  const invoices = waiting === 1 ? "1 invoice" : `${waiting} invoices`;
  if (overdue === 0) return `${invoices} due for approval soon`;
  if (overdue === waiting) return `${invoices} overdue for approval`;
  return `${invoices} waiting for approval, ${overdue} overdue`;
}

export function writeReminder(reminder: Reminder, appUrl: string): Mail {
  const organization = reminder.organization_name || "your organization";
  const what = describe(reminder);
  const link = `${appUrl.replace(/\/+$/, "")}/${reminder.organization_slug}/approvals`;
  const why = `You get this because you can approve invoices in ${organization}.`;
  return {
    id: reminder.email_id,
    to: reminder.recipient,
    subject: `${what} (${organization})`,
    text: `${what} in ${organization}.\n\nOpen the approvals: ${link}\n\n${why}\n`,
    html:
      `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(what)}</title></head><body>` +
      `<p>${escapeHtml(`${what} in ${organization}.`)}</p><p><a href="${escapeHtml(link)}">Open the approvals</a></p>` +
      `<p>${escapeHtml(why)}</p></body></html>`,
  };
}

/** One round. Throws only when nothing could be claimed. */
export async function remindOnce({ db, mailer, appUrl, dailyCap }: Deps, signal?: AbortSignal): Promise<ReminderReport> {
  const reminders = await db.call("wf_claim_reminders", { batch: BATCH, daily_cap: dailyCap });
  const report: ReminderReport = { claimed: reminders.length, sent: 0, notSent: 0, unknown: 0 };
  for (const reminder of reminders) {
    if (signal?.aborted) break; // the rest is lent out again
    const result = await mailer.send(writeReminder(reminder, appUrl));
    if (result === "unknown") {
      report.unknown++;
      continue;
    }
    report[result === "sent" ? "sent" : "notSent"]++;
    // Not marked: it is lent out again, and the provider knows its id.
    await db.call("wf_mark_reminder", { email: reminder.email_id, result }).catch(() => {});
  }
  return report;
}

/** Runs until `signal` is aborted and finishes the email it is at. Never throws: what did not work is tried in a later round. */
export async function runReminders(deps: Deps & { signal: AbortSignal; everyMs?: number; pause?: typeof pause }): Promise<void> {
  const wait = deps.pause ?? pause;
  while (!deps.signal.aborted) {
    await remindOnce(deps, deps.signal).catch(() => {});
    await wait(deps.everyMs ?? EVERY_MS, deps.signal);
  }
}
