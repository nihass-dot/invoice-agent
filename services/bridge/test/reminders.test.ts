import { describe, expect, it } from "vitest";
import { StepError } from "../src/errors.ts";
import type { Mail, MailResult } from "../src/mail.ts";
import { remindOnce, runReminders, writeReminder, type Reminder } from "../src/reminders.ts";
import { fakeDb, uuid } from "./helpers.ts";

const APP = "https://desk.example.com/";
const reminder = (n: number, more: Partial<Reminder> = {}): Reminder => ({
  email_id: uuid(n), recipient: `person-${n}@example.com`, organization_name: "Acme", organization_slug: "acme", waiting: 1, overdue: 0, ...more,
});

function fakeMailer(answer: (mail: Mail) => MailResult = () => "sent") {
  const mails: Mail[] = [];
  return { mails, mailer: { send: async (mail: Mail) => (mails.push(mail), answer(mail)) } };
}

describe("a reminder's words", () => {
  it.each([
    [1, 0, "1 invoice due for approval soon"],
    [3, 0, "3 invoices due for approval soon"],
    [1, 1, "1 invoice overdue for approval"],
    [3, 3, "3 invoices overdue for approval"],
    [3, 1, "3 invoices waiting for approval, 1 overdue"],
  ])("%i waiting, %i overdue", (waiting, overdue, words) => {
    const mail = writeReminder(reminder(1, { waiting, overdue }), APP);
    expect(mail.subject).toBe(`${words} (Acme)`);
    expect(mail.text).toBe(`${words} in Acme.\n\nOpen the approvals: https://desk.example.com/acme/approvals\n\nYou get this because you can approve invoices in Acme.\n`);
  });

  it("shows an organization's name as text", () => {
    const { html } = writeReminder(reminder(1, { organization_name: `<b>"A" & 'B'</b>` }), APP);
    expect(html).toContain("&lt;b&gt;&quot;A&quot; &amp; &#39;B&#39;&lt;/b&gt;");
    expect(html).not.toContain("<b>");
  });

  it("does without a name that had nothing visible in it", () => {
    expect(writeReminder(reminder(1, { organization_name: "" }), APP).subject).toContain("(your organization)");
  });
});

describe("a round of reminders", () => {
  it("sends each under its own id and marks what the provider said", async () => {
    const { db, calls } = fakeDb({ wf_claim_reminders: () => [reminder(1), reminder(2), reminder(3)], wf_mark_reminder: () => undefined });
    const { mails, mailer } = fakeMailer((mail) => ({ [uuid(1)]: "sent", [uuid(2)]: "not_sent", [uuid(3)]: "unknown" })[mail.id] as MailResult);
    expect(await remindOnce({ db, mailer, appUrl: APP, dailyCap: 7 })).toEqual({ claimed: 3, sent: 1, notSent: 1, unknown: 1 });
    expect(mails.map((mail) => [mail.id, mail.to])).toEqual([1, 2, 3].map((n) => [uuid(n), `person-${n}@example.com`]));
    expect(calls).toEqual([
      { name: "wf_claim_reminders", args: { batch: 10, daily_cap: 7 } },
      { name: "wf_mark_reminder", args: { email: uuid(1), result: "sent" } },
      { name: "wf_mark_reminder", args: { email: uuid(2), result: "not_sent" } }, // nobody can tell about the third
    ]);
  });

  it("goes on when one cannot be marked", async () => {
    const { db } = fakeDb({
      wf_claim_reminders: () => [reminder(1), reminder(2)],
      wf_mark_reminder: () => {
        throw new StepError("unavailable", true);
      },
    });
    const { mails, mailer } = fakeMailer();
    await remindOnce({ db, mailer, appUrl: APP, dailyCap: 7 });
    expect(mails).toHaveLength(2);
  });

  it("sends no more once it is told to stop", async () => {
    const stop = new AbortController();
    const { db } = fakeDb({ wf_claim_reminders: () => [reminder(1), reminder(2)], wf_mark_reminder: () => undefined });
    const { mails, mailer } = fakeMailer(() => (stop.abort(), "sent"));
    await remindOnce({ db, mailer, appUrl: APP, dailyCap: 7 }, stop.signal);
    expect(mails).toHaveLength(1);
  });

  it("keeps going while the database is away, until it is stopped", async () => {
    const stop = new AbortController();
    const waits: number[] = [];
    const { db } = fakeDb({
      wf_claim_reminders: () => {
        throw new StepError("unavailable", true);
      },
    });
    const pause = async (ms: number) => void (waits.push(ms), waits.length === 3 && stop.abort());
    await runReminders({ db, mailer: fakeMailer().mailer, appUrl: APP, dailyCap: 7, signal: stop.signal, pause });
    expect(waits).toEqual([60_000, 60_000, 60_000]);
  });

  it("says when it stops and starts working, once each, without an address or the provider's words", async () => {
    const stop = new AbortController();
    const rounds: (MailResult[] | "away")[] = [["sent"], ["not_sent", "sent"], [], ["not_sent"], "away", "away", [], ["unknown"], ["sent"], ["sent"]];
    let round = -1;
    const { db } = fakeDb({
      wf_claim_reminders: () => {
        const answers = rounds[++round]!;
        if (answers === "away") throw new StepError("unavailable", true);
        return answers.map((_, n) => reminder(n + 1));
      },
      wf_mark_reminder: () => undefined,
    });
    const { mailer } = fakeMailer((mail) => (rounds[round] as MailResult[])[Number(mail.id.slice(-1)) - 1]!);
    const said: string[] = [];
    const pause = async () => void (round === rounds.length - 1 && stop.abort());
    await runReminders({ db, mailer, appUrl: APP, dailyCap: 7, signal: stop.signal, pause, report: (words) => said.push(words) });
    expect(said).toEqual([
      "email reminders: the provider refused 1 email and took 1",
      "email reminders: the database did not answer",
      "email reminders: the database answers again",
      "email reminders: no clear answer from the provider for 1 email",
      "email reminders: the provider takes emails again",
    ]);
  });
});
