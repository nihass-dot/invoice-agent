// Email reminders against the real database functions, with a sender that only remembers.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createDb } from "../src/db.ts";
import type { Mail, MailResult } from "../src/mail.ts";
import { remindOnce } from "../src/reminders.ts";
import { key, requireLocalStack, sql, url } from "./local.ts";

const org = randomUUID();
const slug = `remind-${org.slice(0, 8)}`;
const [uploader, approver, invoice] = [randomUUID(), randomUUID(), randomUUID()];
const db = createDb({ url, serviceRoleKey: key });

/** Sends everything that is due, and returns this organization's mail only: others' may be in the local database. */
async function remind(result: MailResult = "sent"): Promise<Mail[]> {
  const mails: Mail[] = [];
  const send = async (mail: Mail) => (mail.text.includes(`/${slug}/`) ? (mails.push(mail), result) : "sent");
  while ((await remindOnce({ db, mailer: { send }, appUrl: "https://desk.example.com", dailyCap: 1000 })).claimed === 10);
  return mails;
}

beforeAll(() => {
  requireLocalStack();
  sql(`insert into auth.users (id, email, email_confirmed_at) values ('${uploader}', '${uploader}@example.com', now()), ('${approver}', '${approver}@example.com', now());
    insert into public.organizations (id, name, slug, created_by) values ('${org}', 'Remind', '${slug}', '${uploader}');
    insert into public.memberships (org_id, user_id, role) values ('${org}', '${uploader}', 'approver'), ('${org}', '${approver}', 'approver');
    insert into public.invoices (id, org_id, uploaded_by, file_name, content_type, size_bytes, content_sha256, status, uploaded_at)
    values ('${invoice}', '${org}', '${uploader}', 'secret-vendor.pdf', 'application/pdf', 10, encode(sha256('${invoice}'::bytea), 'hex'), 'uploaded', now());`);
  const run = sql(`select public.enqueue_approval_run('${invoice}')`);
  sql(`update public.workflow_outbox set delivered_at = now() where run_id = '${run}';
    select public.wf_start_run('${run}', '${invoice}'); select public.wf_evaluate_rules('${run}', '${invoice}'); select public.wf_create_task('${run}', '${invoice}');
    update public.approval_tasks set created_at = now() - interval '30 hours', due_at = now() + interval '18 hours' where run_id = '${run}';`);
});

afterAll(() => {
  if (!url || !key) return;
  sql(`delete from public.organizations where id = '${org}'; delete from auth.users where id in ('${uploader}', '${approver}');`);
});

it("reminds the approver once, and not the approver who uploaded it", async () => {
  const [mail, ...more] = await remind("unknown");
  expect(more).toEqual([]);
  expect(mail).toMatchObject({ to: `${approver}@example.com`, subject: "1 invoice due for approval soon (Remind)" });
  expect(`${mail!.text}${mail!.html}`).not.toContain("secret-vendor");
  expect(await remind()).toEqual([]); // lent out for five minutes
  sql(`update public.reminder_emails set available_at = now() where org_id = '${org}'`);
  expect((await remind()).map(({ id }) => id)).toEqual([mail!.id]); // nobody knew, so the same email again
  sql(`update public.reminder_emails set available_at = now() where org_id = '${org}'`);
  expect(await remind()).toEqual([]);
});
